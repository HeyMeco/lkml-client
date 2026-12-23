import { mkdirSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isStable, parseSubject } from "../shared/subject.ts";
import type { Account, Addr, Draft, ListInfo, McpAccess, Message, PatchNews, SubmissionStatus, ThreadSummary, Trailer } from "../shared/types.ts";
import type { Parsed } from "./parse.ts";
import { dataDir } from "./paths.ts";

mkdirSync(dataDir, { recursive: true, mode: 0o700 });
chmodSync(dataDir, 0o700);

const db = new DatabaseSync(join(dataDir, "mail.db"), { timeout: 5000 }); // the app and the MCP server may both be open
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, thread TEXT NOT NULL, subject TEXT NOT NULL,
  from_name TEXT NOT NULL, from_addr TEXT NOT NULL, to_json TEXT NOT NULL, cc_json TEXT NOT NULL,
  reply_to_json TEXT NOT NULL, date INTEGER NOT NULL, in_reply_to TEXT, refs_json TEXT NOT NULL,
  body TEXT, trailers_json TEXT NOT NULL, attachments_json TEXT NOT NULL, raw BLOB,
  read INTEGER NOT NULL DEFAULT 0, imap INTEGER NOT NULL DEFAULT 0, added INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_thread ON messages(thread);
CREATE INDEX IF NOT EXISTS messages_from ON messages(from_addr);
CREATE INDEX IF NOT EXISTS messages_imap ON messages(imap) WHERE imap = 1;
CREATE TABLE IF NOT EXISTS refs (ref TEXT NOT NULL, msg TEXT NOT NULL, PRIMARY KEY (ref, msg)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS msg_lists (list TEXT NOT NULL, msg TEXT NOT NULL, PRIMARY KEY (list, msg)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, followed INTEGER NOT NULL DEFAULT 0, archived_at INTEGER NOT NULL DEFAULT 0, fetched_at INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS lists (name TEXT PRIMARY KEY, address TEXT NOT NULL, newsgroup TEXT NOT NULL, high INTEGER NOT NULL DEFAULT 0, low INTEGER NOT NULL DEFAULT 0, synced INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS drafts (id TEXT PRIMARY KEY, updated INTEGER NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS outbox (draft TEXT NOT NULL, seq INTEGER NOT NULL, msg_json TEXT NOT NULL, sent INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (draft, seq));
CREATE TABLE IF NOT EXISTS patch_news (thread TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);
chmodSync(join(dataDir, "mail.db"), 0o600);

/** Windows cannot delete the folder while the database is open. */
export const close = (): void => db.close();

type Row = Record<string, any>;
const cache = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
const q = (sql: string) => {
  let s = cache.get(sql);
  if (!s) cache.set(sql, (s = db.prepare(sql)));
  return s;
};
const marks = (n: number): string => Array(n).fill("?").join(",");

export function transaction<T>(fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export function getKv<T>(key: string): T | null {
  const row = q("SELECT value FROM kv WHERE key = ?").get(key) as Row | undefined;
  return row ? (JSON.parse(row.value) as T) : null;
}
export function setKv(key: string, value: unknown): void {
  q("INSERT INTO kv VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
}

export const getAccount = (): Account | null => getKv<Account>("account");
export const mcpAccess = (): McpAccess => getKv<McpAccess>("mcp") ?? "draft";
export function myAddresses(): string[] {
  const a = getAccount();
  return a ? [a.email, ...a.aliases].map((s) => s.toLowerCase()) : [];
}

/** Joins every thread that shares an ancestor with this message, however out of order mail arrives. */
function threadFor(id: string, refs: string[]): string {
  const known = new Set<string>();
  const keys = [id, ...refs];
  for (let i = 0; i < keys.length; i += 200) {
    const part = keys.slice(i, i + 200);
    for (const r of db.prepare(`SELECT DISTINCT thread FROM messages WHERE id IN (${marks(part.length)})`).all(...part) as Row[]) known.add(r.thread);
    for (const r of db.prepare(`SELECT DISTINCT m.thread FROM refs r JOIN messages m ON m.id = r.msg WHERE r.ref IN (${marks(part.length)})`).all(...part) as Row[]) known.add(r.thread);
  }
  const target = refs[0] ?? id;
  for (const old of known) {
    if (old === target) continue;
    q("UPDATE messages SET thread = ? WHERE thread = ?").run(target, old);
    const t = q("SELECT * FROM threads WHERE id = ?").get(old) as Row | undefined;
    if (t) {
      q(`INSERT INTO threads VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET followed = MAX(followed, excluded.followed), archived_at = MAX(archived_at, excluded.archived_at)`).run(target, t.followed, t.archived_at, 0);
      q("DELETE FROM threads WHERE id = ?").run(old);
    }
  }
  return target;
}

export interface SaveOptions {
  list?: string;
  imap?: boolean;
  read?: boolean;
}

/** Adds or completes a message. Returns true when it had not been seen before. */
export function saveMessage(m: Parsed, opts: SaveOptions = {}): boolean {
  const old = q("SELECT id, body IS NOT NULL AS full FROM messages WHERE id = ?").get(m.id) as Row | undefined;
  if (opts.list) q("INSERT OR IGNORE INTO msg_lists VALUES (?, ?)").run(opts.list, m.id);
  if (old) {
    if (!old.full && m.body !== null) {
      q("UPDATE messages SET to_json=?, cc_json=?, reply_to_json=?, body=?, trailers_json=?, attachments_json=?, raw=? WHERE id=?").run(
        JSON.stringify(m.to), JSON.stringify(m.cc), JSON.stringify(m.replyTo), m.body, JSON.stringify(m.trailers), JSON.stringify(m.attachments), m.raw, m.id,
      );
    }
    if (opts.imap) q("UPDATE messages SET imap = 1 WHERE id = ?").run(m.id);
    if (opts.read) q("UPDATE messages SET read = 1 WHERE id = ?").run(m.id);
    return false;
  }
  const thread = threadFor(m.id, m.refs);
  const mine = myAddresses().includes(m.from.address.toLowerCase());
  q("INSERT INTO messages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
    m.id, thread, m.subject, m.from.name, m.from.address.toLowerCase(), JSON.stringify(m.to), JSON.stringify(m.cc), JSON.stringify(m.replyTo),
    m.date, m.inReplyTo, JSON.stringify(m.refs), m.body, JSON.stringify(m.trailers), JSON.stringify(m.attachments), m.raw,
    opts.read || mine ? 1 : 0, opts.imap ? 1 : 0, Date.now(),
  );
  for (const r of m.refs) q("INSERT OR IGNORE INTO refs VALUES (?, ?)").run(r, m.id);
  return true;
}

const LIGHT = "id, thread, subject, from_name, from_addr, date, in_reply_to, trailers_json, read, added, imap";

function toMessage(r: Row, mine: string[]): Message {
  return {
    id: r.id, threadId: r.thread, subject: r.subject, from: { name: r.from_name, address: r.from_addr },
    to: JSON.parse(r.to_json) as Addr[], cc: JSON.parse(r.cc_json) as Addr[], replyTo: JSON.parse(r.reply_to_json) as Addr[],
    date: r.date, inReplyTo: r.in_reply_to, refs: JSON.parse(r.refs_json) as string[], body: r.body,
    trailers: JSON.parse(r.trailers_json) as Trailer[], attachments: JSON.parse(r.attachments_json) as string[],
    read: !!r.read, mine: mine.includes(r.from_addr),
  };
}

export const lastRow = (): number => (q("SELECT COALESCE(MAX(rowid), 0) AS n FROM messages").get() as Row).n as number;
/** Unread mail from others, stored after `row`, in threads you follow or started. Old mail being imported is left out. */
export function newReplies(row: number, maxAge = 3 * 86_400_000): { id: string; thread: string; subject: string; from: string }[] {
  const mine = myAddresses();
  return q(`SELECT id, thread, subject, from_name, from_addr FROM messages m WHERE rowid > ? AND read = 0 AND date > ?
    AND (thread IN (SELECT id FROM threads WHERE followed = 1) OR EXISTS (SELECT 1 FROM messages r WHERE r.id = m.thread AND r.from_addr IN (SELECT value FROM json_each(?))))
    ORDER BY date`)
    .all(row, Date.now() - maxAge, JSON.stringify(mine))
    .map((r) => r as Row)
    .filter((r) => !mine.includes(r.from_addr))
    .map((r) => ({ id: r.id, thread: r.thread, subject: r.subject, from: r.from_name || r.from_addr }));
}

/** Takes a message or a thread. A thread is named after its first message, which may itself be missing. */
export const threadOf = (id: string): string | null =>
  ((q("SELECT thread FROM messages WHERE id = ? UNION ALL SELECT thread FROM messages WHERE thread = ? LIMIT 1").get(id, id) as Row | undefined)?.thread as string) ?? null;
export function threadMessages(thread: string): Message[] {
  const mine = myAddresses();
  return (q("SELECT * FROM messages WHERE thread = ? ORDER BY date").all(thread) as Row[]).map((r) => toMessage(r, mine));
}
/** Did you post a later version of this patch or series? */
export function hasNewerVersion(title: string, version: number): boolean {
  const mine = myAddresses();
  if (!mine.length) return false;
  const rows = db.prepare(`SELECT subject FROM messages WHERE from_addr IN (${marks(mine.length)}) AND subject LIKE ? ESCAPE '\\'`).all(...mine, `[%] ${title.replace(/[\\%_]/g, "\\$&")}`) as Row[];
  return rows.some((r) => parseSubject(r.subject).version > version);
}
export function rawMessage(id: string): Buffer | null {
  const r = q("SELECT raw FROM messages WHERE id = ?").get(id) as Row | undefined;
  return r?.raw ? Buffer.from(r.raw as Uint8Array) : null;
}
export const hasBody = (id: string): boolean => !!q("SELECT 1 FROM messages WHERE id = ? AND body IS NOT NULL").get(id);

/** Forgets mailbox copies of threads that never touched a kernel list. The mailbox itself is not changed. */
export function dropImapThreads(keep: (to: Addr[], raw: Buffer | null) => boolean): void {
  const threads = new Map<string, boolean>();
  for (const { thread } of q("SELECT DISTINCT thread FROM messages WHERE imap = 1").all() as Row[]) {
    const rows = q("SELECT id, to_json, cc_json, raw FROM messages WHERE thread = ?").all(thread) as Row[];
    threads.set(thread, rows.some((r) => keep([...JSON.parse(r.to_json), ...JSON.parse(r.cc_json)] as Addr[], r.raw ? Buffer.from(r.raw as Uint8Array) : null)));
  }
  transaction(() => {
    for (const [thread, ok] of threads) {
      if (ok) continue;
      q("DELETE FROM refs WHERE msg IN (SELECT id FROM messages WHERE thread = ? AND imap = 1)").run(thread);
      q("DELETE FROM messages WHERE thread = ? AND imap = 1").run(thread);
    }
  });
}
export const knownMessage = (id: string): boolean => !!q("SELECT 1 FROM messages WHERE id = ?").get(id);

export function threadMeta(id: string): { followed: boolean; archivedAt: number; fetchedAt: number } {
  const t = q("SELECT * FROM threads WHERE id = ?").get(id) as Row | undefined;
  return { followed: !!t?.followed, archivedAt: t?.archived_at ?? 0, fetchedAt: t?.fetched_at ?? 0 };
}
export function setThread(id: string, patch: { followed?: boolean; archived?: boolean; fetched?: boolean }): void {
  q("INSERT OR IGNORE INTO threads (id) VALUES (?)").run(id);
  if (patch.followed !== undefined) q("UPDATE threads SET followed = ? WHERE id = ?").run(patch.followed ? 1 : 0, id);
  if (patch.archived !== undefined) q("UPDATE threads SET archived_at = ? WHERE id = ?").run(patch.archived ? Date.now() : 0, id);
  if (patch.fetched) q("UPDATE threads SET fetched_at = ? WHERE id = ?").run(Date.now(), id);
}
export const setRead = (thread: string, read: boolean): void => void q("UPDATE messages SET read = ? WHERE thread = ?").run(read ? 1 : 0, thread);

export type View = "inbox" | "following" | "submissions" | "list" | "ids";

function viewThreads(view: View, arg: { list?: string; ids?: string[]; text?: string; limit: number }): string[] {
  const mine = myAddresses();
  const text = arg.text?.trim() ? `%${arg.text.trim().replace(/[\\%_]/g, "\\$&")}%` : null;
  const like = text ? " AND (m.subject LIKE ? ESCAPE '\\' OR m.from_name LIKE ? ESCAPE '\\' OR m.from_addr LIKE ? ESCAPE '\\')" : "";
  const likeArgs = text ? [text, text, text] : [];
  let from = "messages m";
  let where: string;
  let args: string[] = [];
  if (view === "list") {
    from = "msg_lists l JOIN messages m ON m.id = l.msg";
    where = "l.list = ?";
    args = [arg.list ?? ""];
  } else if (view === "ids") {
    const list = arg.ids ?? [];
    if (!list.length) return [];
    where = `m.id IN (${marks(list.length)})`;
    args = list;
  } else if (view === "inbox") where = "m.imap = 1";
  else if (view === "following") where = "m.thread IN (SELECT id FROM threads WHERE followed = 1)";
  else {
    if (!mine.length) return [];
    where = `m.from_addr IN (${marks(mine.length)}) AND m.subject LIKE '[%' AND (m.subject LIKE '%PATCH%' OR m.subject LIKE '%RFC%')`;
    args = mine;
  }
  const rows = db.prepare(`SELECT m.thread AS t, MAX(m.date) AS d FROM ${from} WHERE ${where}${like} GROUP BY m.thread ORDER BY d DESC LIMIT ?`).all(...args, ...likeArgs, arg.limit) as Row[];
  return rows.map((r) => r.t as string);
}

const seriesKey = (title: string): string => title.toLowerCase().replace(/\W+/g, " ").trim();

function summarize(rows: Row[], mine: string[]): ThreadSummary & { lastAdded: number; key: string; mineRoot: boolean } {
  rows.sort((a, b) => a.date - b.date);
  const infos = rows.map((r) => ({ r, s: parseSubject(r.subject as string) }));
  const patches = infos.filter((i) => i.s.isPatch && !i.s.isReply);
  const version = Math.max(1, ...patches.map((p) => p.s.version));
  const latest = patches.filter((p) => p.s.version === version);
  const inThread = new Set(rows.map((r) => r.id as string));
  const root = infos.find((i) => !i.r.in_reply_to || !inThread.has(i.r.in_reply_to)) ?? infos[0];
  const head = latest.find((p) => p.s.index === 0) ?? latest.find((p) => p.s.index === 1) ?? latest[0] ?? root;
  const latestIds = new Set(latest.map((p) => p.r.id as string));
  const tags = { reviewed: 0, acked: 0, tested: 0 };
  const covered = new Set<string>();
  let replies = 0;
  let applied = false;
  const seen = new Set<string>();
  for (const { r, s } of infos) {
    if (!s.isReply) continue;
    if (!mine.includes(r.from_addr)) replies++;
    if (/patchwork-bot/.test(r.from_addr)) applied = true;
    for (const t of JSON.parse(r.trailers_json) as Trailer[]) {
      const kind = ({ "Reviewed-by": "reviewed", "Acked-by": "acked", "Tested-by": "tested" } as const)[t.key as "Reviewed-by"];
      const key = `${t.key}${t.value}${r.in_reply_to}`;
      if (!kind || seen.has(key)) continue;
      seen.add(key);
      tags[kind]++;
      if (latestIds.has(r.in_reply_to)) covered.add(r.in_reply_to);
    }
  }
  const real = latest.filter((p) => p.s.index !== 0);
  const allCovered = real.length > 0 && (covered.has(head.r.id) || real.every((p) => covered.has(p.r.id)));
  let status: SubmissionStatus | null = null;
  if (latest.length && !isStable(head.s.prefix)) status = applied ? "applied" : allCovered ? "reviewed" : replies ? "in review" : "waiting";
  return {
    id: rows[0].thread, subject: head.r.subject, from: { name: head.r.from_name, address: head.r.from_addr },
    date: head.r.date, lastDate: rows.at(-1)!.date, count: rows.length, unread: rows.filter((r) => !r.read).length,
    patches: real.length || latest.length, version, isPatch: patches.length > 0, followed: false, archived: false, tags, status, release: null,
    lastAdded: Math.max(...rows.map((r) => r.added as number)), key: seriesKey(head.s.title), mineRoot: mine.includes(head.r.from_addr),
  };
}

export function getNews(thread: string): PatchNews | null {
  const r = q("SELECT json FROM patch_news WHERE thread = ?").get(thread) as Row | undefined;
  return r ? (JSON.parse(r.json) as PatchNews) : null;
}
export const setNews = (thread: string, news: PatchNews): void =>
  void q("INSERT INTO patch_news VALUES (?, ?) ON CONFLICT(thread) DO UPDATE SET json = excluded.json").run(thread, JSON.stringify(news));

type Status = Pick<ThreadSummary, "status" | "release">;
/** Adds what lore knows beyond the thread itself. */
function currentStatus(s: Status & Pick<ThreadSummary, "id" | "version">): Status {
  const news = s.status && getNews(s.id);
  if (!news || news.version !== s.version) return { status: s.status, release: null };
  const applied = s.status === "applied" || news.applied;
  if (news.newer && !applied) return { status: "superseded", release: null };
  return news.merged ? { status: "merged", release: news.merged.release } : { status: applied ? "applied" : s.status, release: null };
}
export function threadStatus(thread: string): Status {
  const rows = q(`SELECT ${LIGHT} FROM messages WHERE thread = ?`).all(thread) as Row[];
  return rows.length ? currentStatus(summarize(rows, myAddresses())) : { status: null, release: null };
}

export function listThreads(view: View, arg: { list?: string; ids?: string[]; text?: string; limit: number; archived?: boolean }): ThreadSummary[] {
  const mine = myAddresses();
  const found = viewThreads(view, arg);
  const groups = new Map<string, Row[]>(found.map((id) => [id, []]));
  for (let i = 0; i < found.length; i += 400) {
    const part = found.slice(i, i + 400);
    for (const r of db.prepare(`SELECT ${LIGHT} FROM messages WHERE thread IN (${marks(part.length)})`).all(...part) as Row[]) groups.get(r.thread)?.push(r);
  }
  const out: ThreadSummary[] = [];
  const newest = new Map<string, number>();
  for (const [id, rows] of groups) {
    if (!rows.length) continue;
    const s = summarize(rows, mine);
    Object.assign(s, currentStatus(s));
    const meta = threadMeta(id);
    s.followed = meta.followed;
    s.archived = meta.archivedAt >= s.lastAdded;
    if (view === "submissions") {
      if (!s.mineRoot) continue;
      if ((newest.get(s.key) ?? 0) > s.version && s.status !== "applied") s.status = "superseded";
      newest.set(s.key, Math.max(newest.get(s.key) ?? 0, s.version));
    }
    if (view !== "list" && view !== "ids" && s.archived !== !!arg.archived) continue;
    out.push(s);
  }
  return out;
}

export const listInfos = (): (ListInfo & { newsgroup: string; high: number; low: number })[] =>
  (q("SELECT * FROM lists ORDER BY rowid").all() as Row[]).map((r) => ({ name: r.name, address: r.address, lastSync: r.synced, newsgroup: r.newsgroup, high: r.high, low: r.low }));
export const addList = (name: string, address: string, newsgroup: string): void => void q("INSERT OR IGNORE INTO lists (name, address, newsgroup) VALUES (?,?,?)").run(name, address, newsgroup);
export const removeList = (name: string): void => {
  q("DELETE FROM msg_lists WHERE list = ?").run(name);
  q("DELETE FROM lists WHERE name = ?").run(name);
};
export const markList = (name: string, low: number, high: number): void => void q("UPDATE lists SET low = ?, high = ?, synced = ? WHERE name = ?").run(low, high, Date.now(), name);

export const listDrafts = (): Draft[] => (q("SELECT json FROM drafts ORDER BY updated DESC").all() as Row[]).map((r) => JSON.parse(r.json) as Draft);
export function getDraft(id: string): Draft | null {
  const r = q("SELECT json FROM drafts WHERE id = ?").get(id) as Row | undefined;
  return r ? (JSON.parse(r.json) as Draft) : null;
}
export function putDraft(d: Draft): void {
  q("INSERT INTO drafts VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET updated = excluded.updated, json = excluded.json").run(d.id, d.updated, JSON.stringify(d));
}
export function deleteDraft(id: string): void {
  q("DELETE FROM drafts WHERE id = ?").run(id);
  q("DELETE FROM outbox WHERE draft = ?").run(id);
}

export interface OutboxRow {
  seq: number;
  json: string;
  sent: boolean;
}
export const outbox = (draft: string): OutboxRow[] =>
  (q("SELECT * FROM outbox WHERE draft = ? ORDER BY seq").all(draft) as Row[]).map((r) => ({ seq: r.seq, json: r.msg_json, sent: !!r.sent }));
export function fillOutbox(draft: string, messages: string[]): void {
  transaction(() => {
    q("DELETE FROM outbox WHERE draft = ?").run(draft);
    messages.forEach((m, i) => q("INSERT INTO outbox VALUES (?, ?, ?, 0)").run(draft, i, m));
  });
}
export const markSent = (draft: string, seq: number): void => void q("UPDATE outbox SET sent = 1 WHERE draft = ? AND seq = ?").run(draft, seq);
