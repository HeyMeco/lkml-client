import { useEffect, useState } from "react";
import { dedupe, formatAddrs } from "../shared/address.ts";
import { attribution, quoteAll } from "../shared/quote.ts";
import { parseSubject, replySubject } from "../shared/subject.ts";
import type { Account, Addr, Message, ReplyDraft, SeriesDraft } from "../shared/types.ts";

export async function api<T = unknown>(name: string, body: unknown = {}): Promise<T> {
  const res = await fetch(`/api/${name}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Lkml-Client": "1" }, body: JSON.stringify(body) }).catch(() => {
    throw new Error("The lkml-client server is not running");
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);
  return data;
}

export const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
export const who = (a: Addr): string => a.name || a.address;

export function ago(ms: number): string {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d`;
  const d = new Date(ms);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

export interface Route {
  view: string;
  arg: string;
  thread: string | null;
  tab: string;
}
export function readRoute(): Route {
  const [path, query] = location.hash.replace(/^#\/?/, "").split("?");
  const [view, ...rest] = path.split("/");
  const p = new URLSearchParams(query);
  return { view: view || "", arg: decodeURIComponent(rest.join("/")), thread: p.get("t"), tab: p.get("tab") ?? "talk" };
}
export function go(r: Partial<Route>, replace = false): void {
  const p = new URLSearchParams();
  if (r.thread) p.set("t", r.thread);
  if (r.tab && r.tab !== "talk") p.set("tab", r.tab);
  const hash = `#/${r.view ?? "inbox"}${r.arg ? `/${encodeURIComponent(r.arg)}` : ""}${p.size ? `?${p}` : ""}`;
  if (replace) location.replace(hash);
  else location.hash = hash;
}
export function useRoute(): Route {
  const [route, set] = useState(readRoute);
  useEffect(() => {
    const on = () => set(readRoute());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
}

export function useStored<T>(key: string, initial: T): [T, (v: T) => void] {
  const read = (): T => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  };
  const [state, set] = useState<{ key: string; v: T }>(() => ({ key, v: read() }));
  const current = state.key === key ? state.v : read();
  return [
    current,
    (v) => {
      localStorage.setItem(key, JSON.stringify(v));
      set({ key, v });
    },
  ];
}

export const newId = (): string => crypto.randomUUID();

export function replyTo(m: Message, account: Account, body?: string): ReplyDraft {
  const mine = [account.email, ...account.aliases];
  const lower = mine.map((a) => a.toLowerCase());
  const from = [...m.to, ...m.cc, m.from].find((a) => lower.includes(a.address.toLowerCase()))?.address ?? account.email;
  // Following up on your own mail goes to the people it was sent to, not back to you.
  const to = dedupe(m.mine ? m.to : m.replyTo.length ? m.replyTo : [m.from], m.mine ? mine : []);
  const cc = dedupe([...(m.mine ? [] : m.to), ...m.cc], [...mine, ...to.map((a) => a.address)]);
  const sig = account.signature.trim() ? `\n-- \n${account.signature.trim()}\n` : "";
  return {
    kind: "reply", id: newId(), updated: 0, from, to: formatAddrs(to), cc: formatAddrs(cc), subject: replySubject(m.subject),
    body: (body ?? quoteAll(m)) + sig, inReplyTo: m.id, refs: [...m.refs.filter((r) => r !== m.id), m.id], threadId: m.threadId,
  };
}

export const quotedReply = (m: Message, quoted: string): string => `${attribution(m)}\n${quoted}\n\n`;

export function newSeries(account: Account | null): SeriesDraft {
  return {
    kind: "series", id: newId(), updated: 0, from: account?.email ?? "", to: "", cc: "", repo: localStorage.getItem("repo") ?? "", range: localStorage.getItem("range") ?? "origin/master..HEAD",
    prefix: "PATCH", version: 1, cover: { enabled: true, title: "", blurb: "", stats: "" }, patches: [], previous: null, sent: 0, total: 0,
  };
}

/** Starts vN+1 with the same recipients, prefix and cover text, plus a changelog linking back. */
export function nextVersion(account: Account, head: Message): SeriesDraft {
  const s = parseSubject(head.subject);
  const cover = s.index === 0;
  const body = (head.body ?? "").split(/^\S.* \(\d+\):$/m)[0].trim();
  const log = `Changes in v${s.version + 1}:\n- \n\nLink to v${s.version}: https://lore.kernel.org/r/${head.id}`;
  return {
    ...newSeries(account), from: head.from.address, to: formatAddrs(head.to), cc: formatAddrs(head.cc), prefix: s.prefix || "PATCH", version: s.version + 1,
    cover: { enabled: cover, title: cover ? s.title : "", blurb: cover ? `${body}\n\n${log}` : "", stats: "" }, previous: head.id,
  };
}

export function download(name: string, base64: string): void {
  const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: "application/mbox" }));
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
