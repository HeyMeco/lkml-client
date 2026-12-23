import { join } from "node:path";
import { validAddress } from "../shared/address.ts";
import type { McpSetup } from "../shared/mcp.ts";
import { parseSubject } from "../shared/subject.ts";
import type { Account, AppState, Draft, McpAccess, SeriesDraft, SeriesPatch, ThreadDetail } from "../shared/types.ts";
import { kernelSupport, netNext, releaseTags } from "./cycle.ts";
import * as db from "./db.ts";
import { assemble, checkpatch, loadRange, maintainers } from "./git.ts";
import { importState, startImport } from "./history.ts";
import { imapFolders, syncImap } from "./imap.ts";
import { fetchThread, searchLore, subscribe, syncList } from "./lore.ts";
import { patchNews } from "./news.ts";
import { homeEnv } from "./paths.ts";
import { getPassword, peekSecret, setPassword } from "./secrets.ts";
import { preview, requireAccount, sendDraft, sendTest } from "./send.ts";
import { Smtp } from "./smtp.ts";

const MINUTE = 60_000;
const problem = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function readAccount(a: Account): Account {
  const addresses = [a.email, ...a.aliases];
  const bad = addresses.find((x) => !validAddress(x));
  if (bad !== undefined) throw new Error(bad ? `"${bad}" is not a valid address` : "Enter your email address");
  if (!a.name.trim()) throw new Error("Enter the name to send as");
  for (const s of [a.smtp, a.imap]) {
    if (s && (!s.host.trim() || !Number.isInteger(s.port) || s.port < 1 || s.port > 65535)) throw new Error("Check the server host and port");
  }
  return a;
}

async function state(): Promise<AppState> {
  const account = db.getAccount();
  const secret = await peekSecret(account?.email ?? "probe");
  const unread = (v: db.View): number => db.listThreads(v, { limit: 300 }).filter((t) => t.unread).length;
  return {
    account,
    hasPassword: !!account && !!secret?.password,
    secretStore: secret?.store ?? "waiting",
    lists: db.listInfos().map(({ name, address, lastSync }) => ({ name, address, lastSync })),
    unread: { inbox: unread("inbox"), following: unread("following"), submissions: unread("submissions") },
    drafts: db.listDrafts().length,
    mcp: db.mcpAccess(),
    import: importState(),
  };
}

function detail(id: string, warning: string | null): ThreadDetail {
  const messages = db.threadMessages(id);
  const meta = db.threadMeta(id);
  const heads = messages.filter((m) => m.mine).map((m) => parseSubject(m.subject)).filter((s) => s.isPatch && !s.isReply);
  const newest = Math.max(1, ...heads.map((s) => s.version));
  const superseded = heads.some((s) => s.version === newest && (s.index ?? 1) <= 1 && db.hasNewerVersion(s.title, newest));
  return { id, ...(superseded ? { status: "superseded", release: null } : db.threadStatus(id)), followed: meta.followed, archived: meta.archivedAt > 0, messages, stale: Date.now() - meta.fetchedAt > 5 * MINUTE, warning };
}

export async function openThread(ref: string, force: boolean): Promise<ThreadDetail> {
  const thread = db.threadOf(ref);
  const missing = !thread || db.threadMessages(thread).some((m) => m.body === null);
  let warning: string | null = null;
  let found = thread;
  if (missing || force) {
    try {
      // Ask for a message we know exists; the thread root itself may be missing from the archive.
      const probe = thread ? (db.threadMessages(thread).at(-1)?.id ?? ref) : ref;
      found = (await fetchThread(probe)) ?? thread;
    } catch (e) {
      if (!thread) throw e;
      warning = `Showing your local copy: ${problem(e)}`;
    }
  }
  if (!found) throw new Error("That message is not on lore.kernel.org or in your mail");
  return detail(found, warning);
}

export function messageRef(text: string): string {
  const t = text.trim();
  const url = t.match(/^https?:\/\/(?:lore\.kernel\.org\/[^/]+|patch\.msgid\.link|lkml\.kernel\.org\/r)\/([^/?#]+)/);
  if (url) return decodeURIComponent(url[1]);
  return t.replace(/^(message-id:|mid:|id:)\s*/i, "").replace(/^<|>$/g, "");
}

async function syncMail(): Promise<number> {
  const a = requireAccount();
  if (!a.imap) return 0;
  return syncImap(a.imap, (await getPassword(a.email)) ?? "");
}

/** Checks lore for new replies on threads you follow or sent. */
async function syncFollowed(force: boolean): Promise<number> {
  const threads = [...db.listThreads("following", { limit: 100 }), ...db.listThreads("submissions", { limit: 100 })];
  const recent = [...new Map(threads.map((t) => [t.id, t])).values()].filter((t) => Date.now() - t.lastDate < 45 * 24 * 60 * MINUTE);
  let done = 0;
  for (const t of recent) {
    if (Date.now() - db.threadMeta(t.id).fetchedAt < (force ? 1 : 10) * MINUTE) continue;
    const probe = db.threadMessages(t.id).at(-1);
    if (probe) await fetchThread(probe.id);
    done++;
  }
  return done;
}

let busy = false;
export function startBackgroundSync(onDone?: () => void): void {
  const tick = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    startImport();
    try {
      if (db.getAccount()?.imap) await syncMail().catch((e) => console.error(`mail sync: ${problem(e)}`));
      await syncFollowed(false).catch((e) => console.error(`lore sync: ${problem(e)}`));
    } finally {
      busy = false;
      onDone?.();
    }
  };
  startImport();
  setTimeout(tick, 5000).unref();
  setInterval(tick, 5 * MINUTE).unref();
}

type Handler = (body: any) => unknown;

export const routes: Record<string, Handler> = {
  state,
  "account/save": async (b: { account: Account; password?: string }) => {
    const account = readAccount(b.account);
    if (b.password) await setPassword(account.email, b.password);
    db.setKv("account", account);
    startImport();
    return state();
  },
  "account/test": async (b: { account: Account; password?: string }) => {
    const a = readAccount(b.account);
    const pass = b.password || (await getPassword(a.email)) || "";
    const smtp = await Smtp.open(a.smtp, pass).then(
      (s) => (s.close(), null),
      (e) => problem(e),
    );
    let folders: Awaited<ReturnType<typeof imapFolders>> = [];
    let imap: string | null = null;
    if (a.imap) {
      try {
        folders = await imapFolders(a.imap, pass);
      } catch (e) {
        imap = problem(e);
      }
    }
    return { smtp, imap, folders };
  },
  "lists/add": async (b: { name: string }) => {
    await subscribe(b.name.trim().toLowerCase());
    await syncList(b.name.trim().toLowerCase());
    return state();
  },
  "lists/remove": (b: { name: string }) => (db.removeList(b.name), state()),
  "lists/sync": async (b: { name: string; older?: boolean }) => ({ added: await syncList(b.name, b.older) }),
  "mcp/access": (b: { access: McpAccess }) => {
    if (!["off", "read", "draft"].includes(b.access)) throw new Error("Choose what assistants may do");
    db.setKv("mcp", b.access);
    return state();
  },
  /** The desktop app answers this itself, because there the app is the MCP server. */
  "mcp/setup": (): McpSetup => ({ command: "node", args: [join(import.meta.dirname, "mcp.ts")], env: homeEnv() }),
  "sync/mail": async () => ({ added: await syncMail() }),
  "sync/followed": async () => ({ checked: await syncFollowed(true) }),
  "sync/mine": () => {
    requireAccount();
    startImport(true);
    return state();
  },
  threads: (b: { view: db.View; list?: string; text?: string; limit?: number; archived?: boolean }) =>
    db.listThreads(b.view, { list: b.list, text: b.text, archived: b.archived, limit: Math.min(b.limit ?? 200, 2000) }),
  search: async (b: { list: string; query: string }) => db.listThreads("ids", { ids: await searchLore(b.list, b.query), limit: 200 }),
  thread: (b: { id: string; force?: boolean }) => openThread(messageRef(b.id), !!b.force),
  /** Separate from "thread", which should not wait for a search. */
  "thread/news": (b: { id: string; message?: string }) => patchNews(b.id, b.message),
  "thread/set": (b: { id: string; followed?: boolean; archived?: boolean; read?: boolean }) => {
    if (b.read !== undefined) db.setRead(b.id, b.read);
    if (b.followed !== undefined || b.archived !== undefined) db.setThread(b.id, { followed: b.followed, archived: b.archived });
    return {};
  },
  /** Base64, because old mail is not always UTF-8 and `git am` needs the original bytes. */
  "thread/mbox": (b: { ids: string[] }) => ({
    base64: Buffer.from(
      b.ids
        .map((id) => db.rawMessage(id)?.toString("latin1").replace(/\r\n/g, "\n"))
        .filter((m) => m !== undefined)
        .map((m) => `From mboxrd@z Thu Jan  1 00:00:00 1970\n${m.replace(/^(>*From )/gm, ">$1").trimEnd()}\n\n`)
        .join(""),
      "latin1",
    ).toString("base64"),
  }),
  cycle: (b: { force?: boolean }) => releaseTags(!!b.force),
  "kernel-support": (b: { force?: boolean }) => kernelSupport(!!b.force),
  "net-next": (b: { force?: boolean }) => netNext(!!b.force),
  drafts: () => db.listDrafts(),
  "drafts/get": (b: { id: string }) => db.getDraft(b.id),
  "drafts/put": (b: { draft: Draft }) => {
    const draft = { ...b.draft, updated: Date.now() } as Draft;
    if (db.outbox(draft.id).some((o) => o.sent)) throw new Error("Part of this series is already sent, so it can no longer be edited");
    db.putDraft(draft);
    return { updated: draft.updated };
  },
  "drafts/delete": (b: { id: string }) => (db.deleteDraft(b.id), {}),
  "send/preview": (b: { draft: Draft }) => preview(b.draft),
  "send/test": (b: { draft: Draft }) => sendTest(b.draft),
  "send/real": (b: { draft: Draft }) => sendDraft(b.draft),
  "series/load": (b: { repo: string; range: string }) => loadRange(b.repo.trim(), b.range),
  "series/upload": (b: { files: { name: string; base64: string }[] }) => assemble(b.files.map((f) => ({ name: f.name, data: Buffer.from(f.base64, "base64") }))),
  "series/maintainers": (b: { repo: string; patches: SeriesPatch[] }) => maintainers(b.repo.trim(), b.patches),
  "series/checkpatch": (b: { repo: string; patches: SeriesDraft["patches"] }) => checkpatch(b.repo.trim(), b.patches),
};
