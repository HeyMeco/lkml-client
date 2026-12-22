// Mail, lore, git and the database run in this process, so slow work never freezes the window.
import { parseSubject } from "../shared/subject.ts";
import { routes, startBackgroundSync } from "../server/api.ts";
import * as db from "../server/db.ts";
import type { Call, FromBackend } from "./protocol.ts";

// Apps started from the Finder get a bare PATH without Homebrew's git.
if (process.platform === "darwin") {
  const path = (process.env.PATH ?? "/usr/bin:/bin").split(":");
  process.env.PATH = [...["/opt/homebrew/bin", "/usr/local/bin"].filter((p) => !path.includes(p)), ...path].join(":");
}

const post = (m: FromBackend): void => process.parentPort.postMessage(m);

let unread = -1;
function badge(): void {
  const n = db.listThreads("following", { limit: 300 }).filter((t) => t.unread).length;
  if (n !== unread) post({ type: "badge", unread: (unread = n) });
}

let seen = db.lastRow();
function synced(): void {
  const fresh = db.newReplies(seen);
  seen = db.lastRow();
  const byThread = Map.groupBy(fresh, (m) => m.thread);
  const replies = [...byThread].map(([thread, list]) => ({
    title: list.length > 1 ? `${list.length} new replies` : list[0].from,
    body: parseSubject(list[0].subject).title || list[0].subject,
    hash: `#/following?t=${encodeURIComponent(thread)}`,
  }));
  post({ type: "synced", replies });
  badge();
}

const QUIET = new Set(["state", "threads", "drafts", "drafts/get", "drafts/put", "send/preview", "cycle", "net-next"]);

process.parentPort.on("message", async ({ data }: { data: Call }) => {
  let status = 200;
  let out: unknown;
  try {
    if (!Object.hasOwn(routes, data.name)) status = 404;
    out = status === 404 ? { error: "Not found" } : await routes[data.name](data.body ? JSON.parse(data.body) : {});
  } catch (e) {
    status = 400;
    out = { error: e instanceof Error ? e.message : String(e) };
  }
  post({ type: "result", id: data.id, status, json: JSON.stringify(out ?? null) });
  if (!QUIET.has(data.name)) badge();
});

badge();
startBackgroundSync(synced);
