import type { ReleaseTag } from "./types.ts";

const DAY = 86_400_000;
const LAST_RC = 7; // rc8 happens, but only when Linus decides late that he needs it

export const addDays = (date: string, n: number): string => new Date(Date.parse(date) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

/** Releases come out on Sundays; one that slipped a day or two does not move the ones after it. */
function sundayAfter(date: string, weeks: number): string {
  const day = new Date(date).getUTCDay();
  return addDays(date, weeks * 7 + (day > 3 ? 7 - day : -day));
}

/** The minor number stops at 19: 5.19 was followed by 6.0 and 6.19 by 7.0. */
export function nextVersion(version: string): string {
  const [major, minor] = version.split(".").map(Number);
  return minor >= 19 ? `${major + 1}.0` : `${major}.${minor + 1}`;
}

/** Oldest first, with a final release after its candidates. */
export function compareTags(a: ReleaseTag, b: ReleaseTag): number {
  const [a1, a2] = a.version.split(".").map(Number);
  const [b1, b2] = b.version.split(".").map(Number);
  return a1 - b1 || a2 - b2 || (a.rc ?? 999) - (b.rc ?? 999);
}

/** A stretch of the cycle, from one tag to the next. */
export interface Step {
  /** 0 is the merge window, null the final release. */
  rc: number | null;
  start: string;
  estimated: boolean;
  announcement: string | null;
}
export interface PastCycle {
  version: string;
  opened: string;
  released: string;
  rcs: number;
  announcement: string | null;
}
export interface Cycle {
  version: string;
  steps: Step[];
  /** Index in steps of the stretch we are in. The next step is always an estimate. */
  current: number;
  /** Newest first. */
  past: PastCycle[];
}

/** Works out where development is now. Tags must be sorted; returns null without a final release to start from. */
export function releaseCycle(tags: ReleaseTag[]): Cycle | null {
  const finals = tags.filter((t) => t.rc === null);
  const last = finals.at(-1);
  if (!last) return null;
  const rcs = tags.slice(tags.indexOf(last) + 1);
  const steps: Step[] = [
    { rc: 0, start: last.date, estimated: false, announcement: last.announcement },
    ...rcs.map((t) => ({ rc: t.rc, start: t.date, estimated: false, announcement: t.announcement })),
  ];
  const current = steps.length - 1;
  const add = (rc: number | null): void => {
    const prev = steps.at(-1)!;
    steps.push({ rc, start: sundayAfter(prev.start, prev.rc === 0 ? 2 : 1), estimated: true, announcement: null });
  };
  for (let rc = (steps[current].rc ?? 0) + 1; rc <= LAST_RC; rc++) add(rc);
  add(null);
  const past = finals.slice(1).map((t, i) => ({
    version: t.version,
    opened: finals[i].date,
    released: t.date,
    rcs: tags.filter((x) => x.version === t.version && x.rc !== null).length,
    announcement: t.announcement,
  }));
  return { version: rcs.at(-1)?.version ?? nextVersion(last.version), steps, current, past: past.reverse() };
}
