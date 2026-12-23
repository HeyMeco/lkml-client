import { useEffect, useState } from "react";
import type { Addr, SubmissionStatus } from "../shared/types.ts";

export async function api<T = unknown>(name: string, body: unknown = {}): Promise<T> {
  const res = await fetch(`/api/${name}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Lkml-Client": "1" }, body: JSON.stringify(body) }).catch(() => {
    throw new Error("The lkml-client server is not running");
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);
  return data;
}

export const STATUS: Record<SubmissionStatus, string> = {
  waiting: "No replies yet",
  "in review": "People have replied",
  reviewed: "Every patch has a review tag",
  applied: "A maintainer took it into their tree",
  merged: "In Linus' tree, going by mails about stable backports",
  superseded: "A later version was posted",
};
export const statusClass = (s: SubmissionStatus): string => `pill st-${s.replace(" ", "-")}`;

/** Set in the desktop app only, where there is no browser around the page. */
export const desktop = location.protocol === "app:";

export const mac = navigator.platform.startsWith("Mac");
export const windows = navigator.platform.startsWith("Win");

/** Runs when the window is hidden, closed or quit, so the last keystrokes are not lost. */
export function onHide(fn: () => void): () => void {
  const on = () => document.hidden && fn();
  document.addEventListener("visibilitychange", on);
  return () => document.removeEventListener("visibilitychange", on);
}

export const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
export const who = (a: Addr): string => a.name || a.address;

export function ago(ms: number): string {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d`;
  const d = new Date(ms);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

export interface Route {
  view: string;
  arg: string;
  thread: string | null;
  tab: string;
}
export function readRoute(): Route {
  const [path, query] = location.hash.replace(/^#\/?/, "").split("?");
  const [view, ...rest] = path.split("/");
  const p = new URLSearchParams(query);
  return { view: view || "", arg: decodeURIComponent(rest.join("/")), thread: p.get("t"), tab: p.get("tab") ?? "talk" };
}
export function go(r: Partial<Route>, replace = false): void {
  const p = new URLSearchParams();
  if (r.thread) p.set("t", r.thread);
  if (r.tab && r.tab !== "talk") p.set("tab", r.tab);
  const hash = `#/${r.view ?? "inbox"}${r.arg ? `/${encodeURIComponent(r.arg)}` : ""}${p.size ? `?${p}` : ""}`;
  if (replace) location.replace(hash);
  else location.hash = hash;
}
export function useRoute(): Route {
  const [route, set] = useState(readRoute);
  useEffect(() => {
    const on = () => set(readRoute());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
}

export function useStored<T>(key: string, initial: T): [T, (v: T) => void] {
  const read = (): T => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  };
  const [state, set] = useState<{ key: string; v: T }>(() => ({ key, v: read() }));
  const current = state.key === key ? state.v : read();
  return [
    current,
    (v) => {
      localStorage.setItem(key, JSON.stringify(v));
      set({ key, v });
    },
  ];
}

/** Where the last series came from, offered again for the next one. */
export const lastSource = (): { repo: string; range: string } => ({ repo: localStorage.getItem("repo") ?? "", range: localStorage.getItem("range") ?? "origin/master..HEAD" });

export function download(name: string, base64: string): void {
  const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: "application/mbox" }));
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
