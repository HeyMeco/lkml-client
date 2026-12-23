import { firstRelease, newerVersion, patchMerged, searchFor, upstreamCommit } from "../shared/news.ts";
import { isStable, parseSubject } from "../shared/subject.ts";
import type { PatchNews, SubmissionStatus } from "../shared/types.ts";
import * as db from "./db.ts";
import { loadKernelTest } from "./kernel.ts";
import { releaseTags } from "./cycle.ts";
import { fetchMessage, searchPage } from "./lore.ts";
import { isQuote } from "../shared/quote.ts";

const HOUR = 3_600_000;
const THANKS = /^(applied|queued|merged|pushed)\b(?!.*\btest)[^\n]{0,80}\b(thanks|thank you)\b/i;
const COMPARE = "https://api.github.com/repos/torvalds/linux/compare";

/** git.kernel.org has no such question, so ask GitHub's copy of the same tree. It only gets the commit id. */
async function contains(tag: string, commit: string): Promise<boolean> {
  const res = await fetch(`${COMPARE}/${tag}...${commit}?per_page=1&page=2`, { headers: { "User-Agent": "lkml-client/0.1" }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`api.github.com answered ${res.status}`);
  const { status } = (await res.json()) as { status: string };
  return status === "behind" || status === "identical";
}
async function release(mail: string, posted: number): Promise<string | null> {
  const commit = upstreamCommit((await fetchMessage(mail))?.body ?? "");
  return commit ? firstRelease(posted, (await releaseTags()).tags, (tag) => contains(tag, commit)) : null;
}

const running = new Map<string, Promise<PatchNews | null>>();

async function look(thread: string): Promise<PatchNews | null> {
  const messages = db.threadMessages(thread);
  const all = messages.map((m) => ({ m, s: parseSubject(m.subject) }));
  const patches = all.filter((p) => p.s.isPatch && !p.s.isReply && !isStable(p.s.prefix));
  if (!patches.length) return null;
  const version = Math.max(...patches.map((p) => p.s.version));
  const latest = patches.filter((p) => p.s.version === version);
  const since = Math.min(...latest.map((p) => p.m.date));
  const authors = new Set(latest.map((p) => p.m.from.address));
  // Maintainers without a bot say it themselves.
  const applied = all.some(({ m, s }) => s.isReply && m.date >= since && !authors.has(m.from.address) && (m.body ?? "").split("\n").some((l) => !isQuote(l) && THANKS.test(l)));

  const old = db.getNews(thread);
  const known = old?.version === version ? old : null;
  const age = Date.now() - (known?.checked ?? 0);
  if (known && age < ((known.merged ? known.merged.release : known.newer) ? 24 : 6) * HOUR) {
    if (known.applied !== applied) db.setNews(thread, { ...known, applied });
    return { ...known, applied };
  }
  // The titles of private mail stay private.
  if (!db.threadMeta(thread).fetchedAt) {
    const isPublic = await loadKernelTest();
    if (!messages.some((m) => isPublic([...m.to, ...m.cc]))) return null;
  }
  const query = searchFor(latest);
  if (!query) return null;
  const found = await searchPage("all", query).catch(() => null);
  // lore is busy or out of reach: what was known before still holds.
  if (!found) return known;
  const merged = patchMerged(latest, found);
  // Without the release it still says merged, and is looked up again next time.
  if (merged) merged.release = known?.merged?.release ?? (await release(merged.id, since).catch(() => null));
  const news = { checked: Date.now(), version, applied, newer: newerVersion(latest, found), merged };
  db.setNews(thread, news);
  return news;
}

/** When the message being answered is about an older version than the newest one in its own thread. */
function newerInThread(thread: string, message: string): PatchNews["newer"] {
  const all = db.threadMessages(thread).map((m) => ({ m, s: parseSubject(m.subject) }));
  const about = all.find((p) => p.m.id === message);
  const next = all
    .filter((p) => about?.s.isPatch && p.s.isPatch && !p.s.isReply && !isStable(p.s.prefix) && p.s.version > about.s.version)
    .sort((a, b) => b.s.version - a.s.version || (a.s.index ?? 0) - (b.s.index ?? 0))[0];
  return next ? { id: next.m.id, version: next.s.version, date: next.m.date } : null;
}

/** Asks lore, at most every few hours, whether a patch has a later version or was merged. */
export async function patchNews(ref: string, message?: string): Promise<{ news: PatchNews | null; status: SubmissionStatus | null; release: string | null }> {
  const thread = db.threadOf(ref);
  if (!thread) return { news: null, status: null, release: null };
  let job = running.get(thread);
  if (!job) running.set(thread, (job = look(thread).finally(() => running.delete(thread))));
  let news = await job;
  const newer = message && !news?.newer ? newerInThread(thread, message) : null;
  if (newer) news = { ...(news ?? { checked: 0, version: newer.version, applied: false, merged: null }), newer };
  return { news, ...db.threadStatus(thread) };
}
