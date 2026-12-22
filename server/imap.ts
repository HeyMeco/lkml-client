import { ImapFlow } from "imapflow";
import type { Account } from "../shared/types.ts";
import { dropImapThreads, getKv, knownMessage, saveMessage, setKv } from "./db.ts";
import { loadKernelTest, SEARCH_DOMAINS } from "./kernel.ts";
import { ids, parseMessage } from "./parse.ts";

type ImapConfig = NonNullable<Account["imap"]>;
const RECENT = 1000;
const HISTORY = 5000;
const FILTER = "kernel-only";

const listId = (headers: string): string => headers.replace(/\r?\n[ \t]+/g, " ").match(/^list-id:(.*)$/im)?.[1] ?? "";

/** The library only says "Command failed"; the server's own words are what helps. */
function readable(e: unknown): Error {
  const err = e as Error & { responseText?: string };
  return new Error(err.responseText || err.message);
}

async function connect(cfg: ImapConfig, pass: string): Promise<ImapFlow> {
  const client = new ImapFlow({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.security === "tls",
    doSTARTTLS: cfg.security === "starttls" ? true : cfg.security === "none" ? false : undefined,
    auth: { user: cfg.user, pass },
    logger: false,
    disableAutoIdle: true,
  });
  client.on("error", () => {}); // surfaced through the pending command instead
  try {
    await client.connect();
  } catch (e) {
    throw readable(e);
  }
  return client;
}

async function withClient<T>(cfg: ImapConfig, pass: string, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const client = await connect(cfg, pass);
  try {
    return await fn(client);
  } catch (e) {
    throw readable(e);
  } finally {
    await client.logout().catch(() => client.close());
  }
}

export const imapFolders = (cfg: ImapConfig, pass: string): Promise<{ path: string; use: string | null }[]> =>
  withClient(cfg, pass, async (c) => (await c.list()).map((f) => ({ path: f.path, use: f.specialUse ?? null })));

/**
 * Pulls kernel list mail, plus private replies in threads already known. Headers are checked first,
 * so nothing else in the folder is ever downloaded or stored.
 */
export async function syncImap(cfg: ImapConfig, pass: string): Promise<number> {
  const kernel = await loadKernelTest();
  return withClient(cfg, pass, async (c) => {
    const lock = await c.getMailboxLock(cfg.folder, { readOnly: true });
    try {
      const box = c.mailbox;
      if (!box) throw new Error(`Cannot open ${cfg.folder}`);
      const key = `imap:${FILTER}:${cfg.user}@${cfg.host}/${cfg.folder}`;
      const state = getKv<{ validity: string; next: number }>(key);
      const validity = String(box.uidValidity);
      const next = box.uidNext ?? 1;
      const known = state?.validity === validity ? state.next : 0;
      if (!box.exists || known >= next) {
        setKv(key, { validity, next });
        return 0;
      }
      if (!state) dropImapThreads((to, raw) => kernel(to, listId(raw?.toString("latin1").split(/\r?\n\r?\n/, 1)[0] ?? "")));

      // First visit: recent mail by position, plus older kernel mail if the server can search for it.
      const scans: { range: string; uid: boolean }[] = [{ range: known ? `${known}:*` : `${Math.max(1, box.exists - RECENT + 1)}:*`, uid: known > 0 }];
      if (!known && box.exists > RECENT) {
        const or = SEARCH_DOMAINS.flatMap((d) => [{ to: d }, { cc: d }]);
        const older = (await c.search({ or }, { uid: true })) || [];
        for (let i = Math.max(0, older.length - HISTORY); i < older.length; i += 200) scans.push({ range: older.slice(i, i + 200).join(","), uid: true });
      }
      const candidates: { uid: number; read: boolean; ok: boolean; refs: string[]; id: string }[] = [];
      const seen = new Set<number>();
      for (const scan of scans) {
        for await (const m of c.fetch(scan.range, { uid: true, flags: true, envelope: true, headers: ["list-id", "references", "in-reply-to"] }, { uid: scan.uid })) {
          if (m.uid < known || seen.has(m.uid)) continue;
          seen.add(m.uid);
          const headers = m.headers?.toString("latin1") ?? "";
          const to = [...(m.envelope?.to ?? []), ...(m.envelope?.cc ?? [])].map((a) => ({ name: "", address: a.address ?? "" }));
          candidates.push({ uid: m.uid, read: !!m.flags?.has("\\Seen"), ok: kernel(to, listId(headers)), refs: ids(headers.replace(/^list-id:.*$/gim, "")), id: ids(m.envelope?.messageId)[0] ?? "" });
        }
      }
      candidates.sort((x, y) => x.uid - y.uid);
      // A private reply counts when it answers kernel mail, including mail from this same batch.
      const batch = new Set(candidates.filter((m) => m.ok).map((m) => m.id));
      for (const m of candidates) {
        if (m.ok || !m.refs.some((r) => batch.has(r) || knownMessage(r))) continue;
        m.ok = true;
        batch.add(m.id);
      }
      const wanted = candidates.filter((m) => m.ok).map((m) => m.uid);
      const read = new Set(candidates.filter((m) => m.read).map((m) => m.uid));
      let added = 0;
      for (let i = 0; i < wanted.length; i += 50) {
        for await (const m of c.fetch(wanted.slice(i, i + 50).join(","), { uid: true, source: true }, { uid: true })) {
          const parsed = m.source ? await parseMessage(m.source) : null;
          if (parsed && saveMessage(parsed, { imap: true, read: read.has(m.uid) })) added++;
        }
      }
      setKv(key, { validity, next });
      return added;
    } finally {
      lock.release();
    }
  });
}

export const saveToSent = (cfg: ImapConfig, pass: string, messages: Buffer[]): Promise<void> =>
  withClient(cfg, pass, async (c) => {
    for (const m of messages) await c.append(cfg.sentFolder, m, ["\\Seen"]);
  });
