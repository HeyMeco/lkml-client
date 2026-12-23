import { isStable, parseSubject, type SubjectInfo } from "./subject.ts";
import { nextVersion } from "./cycle.ts";
import type { Message, PatchNews, ReleaseTag } from "./types.ts";

type Mail = Pick<Message, "id" | "subject" | "from" | "date">;
interface Patch {
  m: Mail & Pick<Message, "body">;
  s: SubjectInfo;
}

const plain = (title: string): string => title.toLowerCase().replace(/\s+/g, " ").trim();
const FAILED = /^FAILED: patch "(.+)" failed to apply to \S+-stable tree/i;

export const statusLabel = (t: { status: string | null; release: string | null }): string => (t.status === "merged" && t.release ? `merged in ${t.release}` : (t.status ?? ""));

/** Written by b4. It stays the same when a new version changes the title. */
const changeIds = (series: Patch[]): string[] => [...new Set(series.flatMap((p) => p.m.body?.match(/^change-id: ([\w.-]{12,})$/m)?.[1] ?? []))];

/** The cover letter names the series, and the first patch is what stable trees pick up. */
const heads = (series: Patch[]): Patch[] => series.filter((p) => (p.s.index ?? 1) <= 1 && p.s.title);

/** A lore query for other mails about the same series, or null when there is nothing to go by. */
export function searchFor(series: Patch[]): string | null {
  const phrase = (s: string): string => `"${s.replace(/["\s]+/g, " ").trim()}"`;
  const terms = [...new Set(heads(series).map((p) => `s:${phrase(p.s.title)}`)), ...changeIds(series).slice(0, 1).map((id) => `b:${phrase(id)}`)];
  return terms.length ? `(${terms.join(" OR ")}) NOT s:Re` : null;
}

export function newerVersion(series: Patch[], found: Mail[]): PatchNews["newer"] {
  const titles = new Set(heads(series).map((p) => plain(p.s.title)));
  const ours = series[0].s.version;
  const since = Math.min(...series.map((p) => p.m.date));
  const authors = new Set(series.flatMap((p) => [p.m.from.address.toLowerCase(), plain(p.m.from.name.replace(/ via .*$/, ""))]).filter(Boolean));
  const tracked = changeIds(series).length > 0;
  const next = found
    .map((m) => ({ m, s: parseSubject(m.subject) }))
    .filter(({ m, s }) => {
      if (!s.isPatch || s.isReply || isStable(s.prefix) || s.version <= ours || m.date <= since) return false;
      const same = authors.has(m.from.address.toLowerCase()) || authors.has(plain(m.from.name.replace(/ via .*$/, "")));
      // Others do take over a series, but a short title such as "Fix typo" is not proof of that.
      return titles.has(plain(s.title)) ? same || s.title.length >= 30 : same && tracked;
    })
    .sort((a, b) => b.s.version - a.s.version || (a.s.index ?? 0) - (b.s.index ?? 0) || a.m.date - b.m.date)[0];
  return next ? { id: next.m.id, version: next.s.version, date: next.m.date } : null;
}

/** Stable trees only take what is in mainline, so a mail about a backport shows that it was merged. */
export function patchMerged(series: Patch[], found: Mail[]): PatchNews["merged"] {
  const patch = series.find((p) => (p.s.index ?? 1) === 1);
  if (!patch) return null;
  const mails = found.map((m) => ({ m, s: parseSubject(m.subject) }))
    .filter(({ m, s }) => {
      const failed = m.subject.match(FAILED)?.[1];
      const title = failed ? parseSubject(failed).title : (s.isPatch && !s.isReply && isStable(s.prefix)) ? s.title : null;
      return title !== null && plain(title) === plain(patch.s.title) && m.date > patch.m.date;
    })
    .sort((a, b) => a.m.date - b.m.date);
  if (!mails.length) return null;
  // AUTOSEL mails only propose a backport.
  const versions = mails.filter(({ s }) => !/AUTOSEL/.test(s.prefix)).flatMap(({ s }) => s.prefix.match(/\d+\.\d+/g) ?? []);
  const backports = [...new Set(versions)].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  return { id: mails[0].m.id, date: mails[0].m.date, title: (patch.s.total ?? 1) > 1 ? patch.s.title : null, release: null, backports };
}

/** The mainline commit a stable mail is about. */
export const upstreamCommit = (body: string): string | null =>
  body.match(/^\[ Upstream commit ([0-9a-f]{40}) \]|^commit ([0-9a-f]{40}) upstream|^From ([0-9a-f]{40}) Mon Sep 17|^\(cherry picked from commit ([0-9a-f]{40})\)/m)?.slice(1).find(Boolean) ?? null;

/**
 * The first release with a commit that is known to be in mainline. `has` tells whether a tag contains it.
 * Null when the patch is older than the known releases.
 */
export async function firstRelease(posted: number, tags: ReleaseTag[], has: (tag: string) => Promise<boolean>): Promise<string | null> {
  const finals = tags.filter((t) => t.rc === null);
  const later = finals.filter((t) => Date.parse(t.date) + 86_400_000 > posted);
  if (!finals.length || later.length === finals.length) return null;
  for (const t of later) if (await has(`v${t.version}`)) return t.version;
  return nextVersion(finals.at(-1)!.version);
}
