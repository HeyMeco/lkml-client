import { addDays, compareTags, daysBetween } from "../shared/cycle.ts";
import type { KernelSupport, NetNext, ReleaseTag, ReleaseTags, SupportedKernel } from "../shared/types.ts";
import { getKv, setKv } from "./db.ts";
import { searchPage } from "./lore.ts";

const TAGS = "https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/refs/tags";
const NET_NEXT = "https://netdev.bots.linux.dev/net-next.html";
const RELEASES = "https://www.kernel.org/releases.json";
const LONGTERM = "https://www.kernel.org/category/releases.html";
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

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Projected end of life by version, such as 6.18 → 2028-12. Only the longterm table of kernel.org has these. */
export function parseEol(html: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const row of html.split(/<tr\b[^>]*>/)) {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]*>/g, "").trim());
    const date = cells.at(-1)?.match(/^([A-Z][a-z]{2})[a-z]*\.?,? (\d{4})$/);
    const month = date ? MONTHS.indexOf(date[1]) + 1 : 0;
    if (/^\d+\.\d+$/.test(cells[0] ?? "") && date && month) found.set(cells[0], `${date[2]}-${String(month).padStart(2, "0")}`);
  }
  return found;
}

interface Release {
  moniker: string;
  version: string;
  iseol: boolean;
  released: { isodate: string };
}

/** Joins releases.json, which knows what is still maintained, with the projected dates. */
export function supportedKernels(releases: Release[], eol: Map<string, string>): SupportedKernel[] {
  return releases
    .filter((r) => r.moniker === "stable" || r.moniker === "longterm")
    .map((r) => {
      const version = r.version.split(".").slice(0, 2).join(".");
      // A new longterm kernel is still called stable in releases.json until the next one replaces it.
      const longterm = r.moniker === "longterm" || eol.has(version);
      return { version, longterm, latest: r.version, updated: r.released.isodate, eol: eol.get(version) ?? null, ended: r.iseol };
    });
}

/** Null when it could not be loaded. The rest of the page works without it. */
export async function kernelSupport(force = false): Promise<KernelSupport | null> {
  const saved = getKv<KernelSupport>("kernel-support");
  if (saved && Date.now() - saved.checked < (force ? 1 : 60) * MINUTE) return saved;
  try {
    const [releases, longterm] = await Promise.all(
      [RELEASES, LONGTERM].map(async (url) => {
        const res = await fetch(url, { headers: { "User-Agent": "lkml-client/0.1" }, signal: AbortSignal.timeout(15_000) });
        if (!res.ok) throw new Error(`kernel.org answered ${res.status}`);
        return res.text();
      }),
    );
    const eol = parseEol(longterm);
    const kernels = supportedKernels((JSON.parse(releases) as { releases: Release[] }).releases, eol);
    if (!eol.size || !kernels.length) throw new Error("unreadable");
    const support = { kernels, checked: Date.now() };
    setKv("kernel-support", support);
    return support;
  } catch {
    return saved;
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
