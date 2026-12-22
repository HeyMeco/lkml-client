import { dialog, utilityProcess, type UtilityProcess } from "electron";
import { join } from "node:path";
import type { Call, FromBackend } from "./protocol.ts";

type Result = { status: number; json: string };
const waiting = new Map<number, { name: string; done: (r: Result) => void }>();
let child: UtilityProcess | null = null;
let nextId = 0;
let crashes: number[] = [];
let listener: (m: Exclude<FromBackend, { type: "result" }>) => void = () => {};

export const onBackend = (fn: typeof listener): void => void (listener = fn);
export const pending = (name: string): boolean => [...waiting.values()].some((w) => w.name === name);

export function startBackend(): void {
  const p = utilityProcess.fork(join(import.meta.dirname, "backend.js"), [], { serviceName: "LKML Client Mail" });
  child = p;
  p.on("message", (m: FromBackend) => {
    if (m.type !== "result") return listener(m);
    waiting.get(m.id)?.done(m);
    waiting.delete(m.id);
  });
  // Only a crash ends it: on quit the whole app goes at once.
  p.on("exit", (code) => {
    child = null;
    for (const w of waiting.values()) w.done({ status: 500, json: '{"error":"The mail process stopped. Try again"}' });
    waiting.clear();
    if (code === 0) return;
    crashes = [...crashes.filter((t) => Date.now() - t < 60_000), Date.now()];
    if (crashes.length < 4) startBackend();
    else dialog.showErrorBox("LKML Client cannot reach your mail", "Its mail process keeps stopping. Quit and open the app again. Your mail and drafts are safe on disk.");
  });
}

export function call(name: string, body: string): Promise<Result> {
  return new Promise((done) => {
    if (!child) return done({ status: 500, json: '{"error":"The mail process is not running. Quit and open the app again"}' });
    const id = nextId++;
    waiting.set(id, { name, done });
    child.postMessage({ id, name, body } satisfies Call);
  });
}
