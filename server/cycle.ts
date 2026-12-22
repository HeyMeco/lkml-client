import { addDays, compareTags, daysBetween } from "../shared/cycle.ts";
import type { NetNext, ReleaseTag, ReleaseTags } from "../shared/types.ts";
import { getKv, setKv } from "./db.ts";
import { searchPage } from "./lore.ts";

const TAGS = "https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/refs/tags";
const NET_NEXT = "https://netdev.bots.linux.dev/net-next.html";
const MINUTE = 60_000;
const KEEP = 9; // final releases, so eight complete cycles

/** Reads the tag list of git.kernel.org. There is no API for it. */
export function parseTags(html: string): ReleaseTag[] {
  const tags: ReleaseTag[] = [];
  for (const row of html.split("<tr>")) {
    const name = row.match(/\?h=v(\d+\.\d+)(?:-rc(\d+))?'/);
    const date = row.match(/title='(\d{4}-\d\d-\d\d) /);
    if (name && date) tags.push({ version: name[1], rc: name[2] ? Number(name[2]) : null, date: date[1], announcement: null });
  }
  tags.sort(compareTags);
  const first = tags.filter((t) => t.rc === null).at(-KEEP);
  return first ? tags.slice(tags.indexOf(first)) : tags;
}

export const tagName = (t: Pick<ReleaseTag, "version" | "rc">): string => `${t.version}${t.rc === null ? "" : `-rc${t.rc}`}`;

/** The tag a subject such as "Linux 7.4-rc7" or "Linux v7.4" announces. */
export const announced = (subject: string): string | null => subject.match(/^Linux v?(\d+\.\d+(?:-rc\d+)?)$/)?.[1] ?? null;

interface Saved {
  at: number;
  tags: ReleaseTag[];
  /** Whether lore has been asked for the older announcements. Some do not exist, so it is asked only once. */
  searched: boolean;
}

async function refresh(saved: Saved | null): Promise<Saved> {
  const res = await fetch(TAGS, { headers: { "User-Agent": "lkml-client/0.1" }, signal: AbortSignal.timeout(45_000) });
  if (!res.ok) throw new Error(`git.kernel.org answered ${res.status}`);
  const tags = parseTags(await res.text());
  if (!tags.some((t) => t.rc === null)) throw new Error("git.kernel.org sent a tag list this app cannot read");
  const known = new Map(saved?.tags.map((t) => [tagName(t), t.announcement]));
  for (const t of tags) t.announcement = known.get(tagName(t)) ?? null;

  let searched = saved?.searched ?? false;
  const today = new Date().toISOString().slice(0, 10);
  const missing = tags.filter((t) => !t.announcement && (!searched || daysBetween(t.date, today) < 7));
  if (missing.length) {
    const since = addDays(missing[0].date, -1).replaceAll("-", "");
    // The page works without the announcements, so a busy lore only delays the links.
    const found = await searchPage("lkml", `f:torvalds@linux-foundation.org s:Linux d:${since}.. NOT s:Re`).catch(() => null);
    if (found) {
      searched = true;
      const ids = new Map(found.map((m) => [announced(m.subject), m.id]));
      for (const t of missing) t.announcement = ids.get(tagName(t)) ?? null;
    }
  }
  const next = { at: Date.now(), tags, searched };
  setKv("release-tags", next);
  return next;
}

let running: Promise<Saved> | null = null;

export async function releaseTags(force = false): Promise<ReleaseTags> {
  const saved = getKv<Saved>("release-tags");
  if (saved && Date.now() - saved.at < (force ? 1 : 60) * MINUTE) return { tags: saved.tags, checked: saved.at, warning: null };
  try {
    const { tags, at } = await (running ??= refresh(saved).finally(() => (running = null)));
    return { tags, checked: at, warning: null };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    if (!saved) throw new Error(`Could not load the releases from git.kernel.org: ${why}`);
    return { tags: saved.tags, checked: saved.at, warning: `Showing the last saved copy: ${why}` };
  }
}

/** Reads the page netdev maintainers keep up to date. */
export function parseNetNext(html: string): Pick<NetNext, "open" | "note"> | null {
  const state = html.match(/<title>\s*net-next is (open|closed)\b/i)?.[1].toLowerCase();
  if (!state) return null;
  const note = (html.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
  return { open: state === "open", note: note.slice(0, 200) };
}

/** Null when the status is not known. It is advice, so failing to load it never gets in the way. */
export async function netNext(force = false): Promise<NetNext | null> {
  const saved = getKv<NetNext>("net-next");
  const age = saved ? Date.now() - saved.checked : Infinity;
  if (age < (force ? 1 : 10) * MINUTE) return saved;
  try {
    const res = await fetch(NET_NEXT, { headers: { "User-Agent": "lkml-client/0.1" }, signal: AbortSignal.timeout(15_000) });
    const found = res.ok ? parseNetNext(await res.text()) : null;
    if (!found) throw new Error("unreadable");
    const status = { ...found, checked: Date.now() };
    setKv("net-next", status);
    return status;
  } catch {
    return age < 12 * 60 * MINUTE ? saved : null;
  }
}
