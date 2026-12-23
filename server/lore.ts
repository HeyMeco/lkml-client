import { connect, type TLSSocket } from "node:tls";
import { gunzipSync } from "node:zlib";
import { decodeWords } from "postal-mime";
import { parseAddrs } from "../shared/address.ts";
import type { Addr } from "../shared/types.ts";
import { addList, listInfos, markList, saveMessage, setThread, threadOf, transaction } from "./db.ts";
import { ids, parseMessage, splitMbox, type Parsed } from "./parse.ts";

const LORE = "https://lore.kernel.org";
const NNTP = { host: "nntp.lore.kernel.org", port: 563 };
const PAGE = 200;

/** lore is rate limiting or overloaded; the same request will work later. */
export class LoreBusy extends Error {
  constructor() {
    super("lore.kernel.org is busy right now, try again in a few minutes");
  }
}

let queue: Promise<unknown> = Promise.resolve();

/** One request at a time: lore is a shared community service. */
function request(path: string, init: RequestInit = {}): Promise<Response> {
  const run = queue.then(async () => {
    const res = await fetch(`${LORE}${path}`, { ...init, headers: { "User-Agent": "lkml-client/0.1", ...init.headers }, signal: AbortSignal.timeout(45_000) });
    if ([403, 429, 502, 503, 504].includes(res.status)) throw new LoreBusy();
    return res;
  });
  queue = run.catch(() => {});
  return run;
}

function gunzip(data: Buffer): Buffer {
  return data[0] === 0x1f && data[1] === 0x8b ? gunzipSync(data, { maxOutputLength: 400_000_000 }) : data;
}

const enc = (id: string): string => encodeURIComponent(id).replace(/%40/g, "@");

/** Downloads a whole thread and returns its local id, or null when lore does not have it. */
export async function fetchThread(messageId: string, opts: IngestOptions = {}): Promise<string | null> {
  const res = await request(`/all/${enc(messageId)}/t.mbox.gz`);
  if (res.status === 404 || res.status === 300) return null;
  if (!res.ok) throw new Error(`lore.kernel.org answered ${res.status}`);
  await ingest(Buffer.from(await res.arrayBuffer()), opts);
  const thread = threadOf(messageId);
  if (thread) setThread(thread, { fetched: true });
  return thread;
}

interface IngestOptions {
  read?: boolean;
  /** Drops the whole thread unless some message in it was sent to a list this accepts. */
  keep?: (to: Addr[]) => boolean;
}

async function ingest(data: Buffer, { read, keep }: IngestOptions): Promise<void> {
  const parsed: Parsed[] = [];
  for (const raw of splitMbox(gunzip(data))) {
    const m = await parseMessage(raw);
    if (m) parsed.push(m);
  }
  if (keep && !parsed.some((m) => keep([...m.to, ...m.cc]))) return;
  transaction(() => parsed.forEach((m) => saveMessage(m, { read })));
}

/** One message by itself, without storing it. */
export async function fetchMessage(id: string): Promise<Parsed | null> {
  const res = await request(`/all/${enc(id)}/raw`);
  return res.ok ? parseMessage(Buffer.from(await res.arrayBuffer())) : null;
}

const unescapeXml = (s: string): string =>
  s.replace(/&#(x?)([0-9a-f]+);/gi, (_, x: string, n: string) => String.fromCodePoint(parseInt(n, x ? 16 : 10)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

/** One page of up to 200 search results, newest first. Headers only. */
export async function searchPage(list: string, query: string, page = 0): Promise<Parsed[]> {
  const res = await request(`/${encodeURIComponent(list)}/?${new URLSearchParams({ q: query, x: "A", o: String(page * 200) })}`);
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`lore.kernel.org answered ${res.status}`);
  const found: Parsed[] = [];
  for (const [, entry] of (await res.text()).matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const pick = (re: RegExp): string => unescapeXml(entry.match(re)?.[1] ?? "");
    const link = (re: RegExp): string | null => {
      const m = entry.match(re)?.[1];
      return m ? decodeURIComponent(unescapeXml(m).replace(/\/$/, "").split("/").pop()!) : null;
    };
    const id = link(/<link\s+href="([^"]+)"/);
    if (!id) continue;
    const parent = link(/<thr:in-reply-to[^>]*href="([^"]+)"/);
    found.push({
      id, subject: pick(/<title[^>]*>([\s\S]*?)<\/title>/).replace(/\s+/g, " "), from: { name: pick(/<name>([\s\S]*?)<\/name>/), address: pick(/<email>([\s\S]*?)<\/email>/) },
      to: [], cc: [], replyTo: [], date: Date.parse(pick(/<updated>([^<]+)</)) || Date.now(), inReplyTo: parent, refs: parent ? [parent] : [],
      body: null, trailers: [], attachments: [], raw: null,
    });
  }
  return found;
}

/** Searches lore and stores what it finds; bodies arrive when a thread is opened. */
export async function searchLore(list: string, query: string): Promise<string[]> {
  const found = await searchPage(list, query);
  transaction(() => found.forEach((m) => saveMessage(m, { read: true })));
  return found.map((m) => m.id);
}

export async function subscribe(name: string): Promise<void> {
  const res = await request(`/${encodeURIComponent(name)}/_/text/config/raw`);
  const text = res.ok ? await res.text() : "";
  const get = (k: string): string | undefined => text.match(new RegExp(`^\\s*${k} = (.+)$`, "m"))?.[1].trim();
  const address = get("address");
  const group = get("newsgroup");
  if (!address || !group) throw new Error(`lore.kernel.org has no list called "${name}"`);
  addList(name, address, group);
}

class Nntp {
  #sock: TLSSocket;
  #buf = "";
  #wake: (() => void) | null = null;
  #err: Error | null = null;

  constructor() {
    this.#sock = connect({ ...NNTP, servername: NNTP.host });
    this.#sock.setEncoding("utf8");
    this.#sock.setTimeout(30_000, () => this.#sock.destroy(new Error("nntp.lore.kernel.org timed out")));
    this.#sock.on("data", (d: string) => {
      this.#buf += d;
      this.#wake?.();
    });
    const stop = (e?: Error) => {
      this.#err ??= e ?? new Error("nntp.lore.kernel.org closed the connection");
      this.#wake?.();
    };
    this.#sock.on("error", stop);
    this.#sock.on("close", () => stop());
  }

  async #until(end: string): Promise<string> {
    let from = 0;
    for (;;) {
      const at = this.#buf.indexOf(end, from);
      if (at >= 0) {
        const out = this.#buf.slice(0, at);
        this.#buf = this.#buf.slice(at + end.length);
        return out;
      }
      if (this.#err) throw this.#err;
      from = Math.max(0, this.#buf.length - end.length);
      await new Promise<void>((r) => (this.#wake = r));
    }
  }

  async status(): Promise<string> {
    return this.#until("\r\n");
  }
  async command(line: string): Promise<string> {
    this.#sock.write(`${line}\r\n`);
    return this.status();
  }
  async lines(): Promise<string[]> {
    const text = await this.#until("\r\n.\r\n");
    return text.split("\r\n").map((l) => (l.startsWith("..") ? l.slice(1) : l));
  }
  close(): void {
    this.#sock.end("QUIT\r\n");
  }
}

function fromOverview(line: string): Parsed | null {
  const [, subject, from, date, mid, refText] = line.split("\t");
  const id = ids(mid)[0];
  if (!id) return null;
  const refs = ids(refText);
  return {
    id, subject: decodeWords(subject).replace(/\s+/g, " ").trim() || "(no subject)", from: parseAddrs(from).map((a) => ({ ...a, name: decodeWords(a.name) }))[0] ?? { name: "", address: "unknown" },
    to: [], cc: [], replyTo: [], date: Math.min(Date.parse(date) || Date.now(), Date.now()), inReplyTo: refs.at(-1) ?? null, refs, body: null, trailers: [], attachments: [], raw: null,
  };
}

/** Every newsgroup on lore, e.g. org.kernel.vger.netdev. */
export async function listGroups(): Promise<string[]> {
  const nntp = new Nntp();
  try {
    await nntp.status();
    const res = await nntp.command("LIST");
    if (!res.startsWith("215")) throw new Error(`nntp.lore.kernel.org: ${res}`);
    return (await nntp.lines()).map((l) => l.split(" ")[0]).filter(Boolean);
  } finally {
    nntp.close();
  }
}

/** Reads list overviews over NNTP: headers for hundreds of messages in one cheap round trip. */
export async function syncList(name: string, older = false): Promise<number> {
  const info = listInfos().find((l) => l.name === name);
  if (!info) throw new Error(`Not subscribed to ${name}`);
  const nntp = new Nntp();
  try {
    await nntp.status();
    const group = (await nntp.command(`GROUP ${info.newsgroup}`)).split(" ");
    if (group[0] !== "211") throw new Error(`nntp.lore.kernel.org: ${group.join(" ")}`);
    const first = Number(group[2]);
    const last = Number(group[3]);
    let lo: number;
    let hi: number;
    if (older && info.low) [lo, hi] = [Math.max(first, info.low - PAGE), info.low - 1];
    else [lo, hi] = [info.high ? Math.max(info.high + 1, last - PAGE * 5) : Math.max(first, last - PAGE + 1), last];
    let added = 0;
    if (hi >= lo) {
      const res = await nntp.command(`OVER ${lo}-${hi}`);
      if (res.startsWith("224")) {
        const rows = (await nntp.lines()).map(fromOverview).filter((m) => m !== null);
        transaction(() => rows.forEach((m) => void (saveMessage(m, { list: name }) && added++)));
      } else if (!res.startsWith("423")) throw new Error(`nntp.lore.kernel.org: ${res}`);
    }
    const gap = info.high > 0 && lo > info.high + 1;
    markList(name, older || !info.low || gap ? lo : info.low, Math.max(info.high, hi));
    return added;
  } finally {
    nntp.close();
  }
}
