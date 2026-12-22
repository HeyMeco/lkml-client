import { parseSubject } from "../shared/subject.ts";
import type { ImportState } from "../shared/types.ts";
import { getKv, hasBody, myAddresses, setKv } from "./db.ts";
import { loadKernelTest } from "./kernel.ts";
import { fetchThread, LoreBusy, searchPage } from "./lore.ts";

const PAGES = 50;
const DAY = 86_400_000;
let current: ImportState = { running: false, done: 0, total: 0, error: null };
export const importState = (): ImportState => current;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Keeps a steady, polite pace and waits out rate limits. */
async function gently<T>(run: () => Promise<T>): Promise<T> {
  for (const wait of [15_000, 60_000, 120_000]) {
    try {
      const out = await run();
      await sleep(400);
      return out;
    } catch (e) {
      if (!(e instanceof LoreBusy)) throw e;
      await sleep(wait);
    }
  }
  return run();
}

/**
 * Finds every patch you ever posted and downloads each thread with its replies. Later runs stop at
 * the first page that holds nothing new, which also picks up series sent with git send-email.
 */
async function importAddress(address: string, full: boolean): Promise<void> {
  const kernel = await loadKernelTest();
  const skipped = new Set(getKv<string[]>("import-skipped") ?? []);
  const wanted: string[] = [];
  let reachedEnd = false;
  for (let page = 0; page < PAGES; page++) {
    const results = await gently(() => searchPage("all", `f:${address} AND (s:PATCH OR s:RFC)`, page));
    const fresh = results.filter((m) => {
      const s = parseSubject(m.subject);
      return m.from.address.toLowerCase() === address && s.isPatch && !s.isReply && !hasBody(m.id) && !skipped.has(m.id);
    });
    wanted.push(...fresh.map((m) => m.id));
    current = { ...current, total: current.total + fresh.length };
    if (results.length < 200 || (!full && !fresh.length)) {
      reachedEnd = true;
      break;
    }
  }
  for (const id of wanted) {
    // One download brings the whole series, so most of its patches are already here by now.
    if (!hasBody(id) && !(await gently(() => fetchThread(id, { read: full, keep: kernel })))) skipped.add(id);
    current = { ...current, done: current.done + 1 };
  }
  setKv("import-skipped", [...skipped]);
  setKv(`imported:${address}`, Date.now());
  if (!reachedEnd) throw new Error(`Only your newest ${PAGES * 200} matching messages were searched`);
}

/** Runs in the background. Without `force`, does nothing for addresses checked in the last day. */
export function startImport(force = false): void {
  if (current.running) return;
  const due = myAddresses().filter((a) => force || Date.now() - (getKv<number>(`imported:${a}`) ?? 0) > DAY);
  if (!due.length) return;
  current = { running: true, done: 0, total: 0, error: null };
  void (async () => {
    let error: string | null = null;
    for (const a of due) await importAddress(a, getKv(`imported:${a}`) === null).catch((e: Error) => (error = e instanceof LoreBusy ? "lore.kernel.org is busy. The rest is fetched automatically later." : e.message));
    current = { ...current, running: false, error };
  })();
}
