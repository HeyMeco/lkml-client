import type { Message, Trailer } from "./types.ts";
import { parseDiff } from "./diff.ts";

export const TRAILER = /^([A-Z][A-Za-z-]*-by|Fixes|Closes|Link|Cc):\s+(\S.*)$/;
export const REVIEW_TRAILERS = ["Reviewed-by", "Acked-by", "Tested-by", "Nacked-by"];

export const isQuote = (line: string): boolean => /^\s?>/.test(line);

/** Trailers the sender wrote themselves; quoted ones belong to someone else. */
export function findTrailers(body: string): Trailer[] {
  const out: Trailer[] = [];
  for (const line of body.split("\n")) {
    if (line.startsWith("diff --git ") || line === "---") break;
    const m = line.trimEnd().match(TRAILER);
    if (m) out.push({ key: m[1], value: m[2] });
  }
  return out;
}

export function quoteLine(line: string): string {
  if (line === "") return ">";
  return line.startsWith(">") ? `>${line}` : `> ${line}`;
}

const pad = (n: number): string => String(n).padStart(2, "0");

export function attribution(msg: Pick<Message, "from" | "date">): string {
  const d = new Date(msg.date);
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()];
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()];
  const when = `${day}, ${month} ${pad(d.getUTCDate())}, ${d.getUTCFullYear()} at ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
  return `On ${when}, ${msg.from.name || msg.from.address} wrote:`;
}

function bodyLines(msg: Pick<Message, "body">): string[] {
  const lines = (msg.body ?? "").split("\n");
  const sig = lines.lastIndexOf("-- ");
  if (sig > 0) lines.length = sig;
  while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
  return lines;
}

export function quoteAll(msg: Pick<Message, "from" | "date" | "body">): string {
  return `${attribution(msg)}\n${bodyLines(msg).map(quoteLine).join("\n")}\n\n`;
}

export function quoteRange(msg: Pick<Message, "body">, start: number, end: number): string {
  return (msg.body ?? "")
    .split("\n")
    .slice(start, end + 1)
    .map(quoteLine)
    .join("\n");
}

export interface InlineComment {
  start: number;
  end: number;
  text: string;
}

const CONTEXT = 4;

/** Turns comments made in the diff viewer into a normal, trimmed, interleaved list reply. */
export function buildReview(msg: Pick<Message, "from" | "date" | "body">, comments: InlineComment[]): string {
  const lines = (msg.body ?? "").split("\n");
  const files = parseDiff(msg.body ?? "");
  const sorted = comments.filter((c) => c.text.trim()).sort((a, b) => a.end - b.end || a.start - b.start);
  const out: string[] = [attribution(msg)];
  let cursor = 0;
  for (const c of sorted) {
    const file = files.find((f) => c.start >= f.at && c.start < f.end);
    const hunk = file?.hunks.filter((h) => h.at <= c.start).pop();
    const from = Math.max(cursor, Math.min(c.start, c.start - CONTEXT), hunk ? hunk.at + 1 : 0);
    const head: number[] = [];
    if (file && file.at >= cursor) {
      for (let i = file.at; i < (file.hunks[0]?.at ?? file.end); i++) head.push(i);
    }
    if (hunk && hunk.at >= cursor) head.push(hunk.at);
    const wanted = [...head.filter((i) => i < from), ...Array.from({ length: Math.max(0, c.end - from + 1) }, (_, i) => from + i)];
    let prev = cursor - 1;
    for (const i of wanted) {
      if (i > prev + 1 && prev >= 0) out.push("> [...]");
      out.push(quoteLine(lines[i] ?? ""));
      prev = i;
    }
    out.push("", c.text.trim(), "");
    cursor = Math.max(cursor, c.end + 1);
  }
  return `${out.join("\n")}\n`;
}

export interface Anchored {
  /** Line in the root body this comment sits under. */
  line: number;
  text: string;
}

export interface ReplyMap {
  /** For each line of the reply, the matching line in the root body. */
  lines: (number | null)[];
  comments: Anchored[];
}

const norm = (s: string): string => s.replace(/\s+/g, " ").trim();
export const ATTRIBUTION = /(wrote|writes|said|schrieb)\s*:\s*$/i;

/**
 * Works out which parent lines a reply quotes, then hangs each unquoted block off the line above it.
 * `parentMap` carries positions through deeper replies, so a whole discussion lands on one patch line.
 */
export function mapReply(parentBody: string, replyBody: string, parentMap?: (number | null)[]): ReplyMap {
  const parent = parentBody.split("\n").map(norm);
  const index = new Map<string, number[]>();
  parent.forEach((l, i) => {
    if (l) index.set(l, [...(index.get(l) ?? []), i]);
  });
  const reply = replyBody.split("\n");
  const map: (number | null)[] = reply.map(() => null);
  const comments: Anchored[] = [];
  const resolve = (p: number): number | null => (parentMap ? (parentMap[p] ?? null) : p);

  let pos = 0;
  let anchor: number | null = null;
  let block: string[] = [];
  const flush = () => {
    const text = block.join("\n").replace(/^\s*\n/, "").trimEnd();
    if (text.trim() && anchor !== null) comments.push({ line: anchor, text });
    block = [];
  };

  let i = 0;
  while (i < reply.length) {
    if (reply[i] === "-- ") break;
    if (!isQuote(reply[i])) {
      const nextQuote = reply.slice(i + 1, i + 3).some(isQuote);
      if (!(ATTRIBUTION.test(reply[i]) && nextQuote)) block.push(reply[i]);
      map[i] = anchor;
      i++;
      continue;
    }
    flush();
    let stop = i;
    while (stop < reply.length && isQuote(reply[stop])) stop++;
    const quoted = reply.slice(i, stop).map((l) => norm(l.replace(/^\s?>\s?/, "")));
    let q = 0;
    while (q < quoted.length) {
      if (!quoted[q]) {
        q++;
        continue;
      }
      let best = -1;
      let bestLen = 0;
      let bestWeight = 0;
      for (const at of index.get(quoted[q]) ?? []) {
        let n = 0;
        let weight = 0;
        while (q + n < quoted.length && at + n < parent.length && quoted[q + n] === parent[at + n]) weight += quoted[q + n++].length;
        // Prefer longer runs; on a tie prefer the first one at or after the last match.
        if (n > bestLen || (n === bestLen && best < pos && at >= pos)) {
          best = at;
          bestLen = n;
          bestWeight = weight;
        }
      }
      if (best < 0 || bestWeight < 4) {
        q++;
        continue;
      }
      for (let n = 0; n < bestLen; n++) map[i + q + n] = resolve(best + n);
      pos = best + bestLen;
      const last = resolve(pos - 1);
      if (last !== null) anchor = last;
      q += bestLen;
    }
    i = stop;
  }
  flush();
  return { lines: map, comments };
}

/**
 * Drops quoted text after the last thing you wrote, and all but the end of long quotes above an answer.
 * Until you have written something there is no telling what you will answer, so nothing is dropped.
 */
export function trimQuotes(body: string, keep = 12): string {
  const lines = body.split("\n");
  const cut = lines.lastIndexOf("-- ");
  const sig = cut >= 0 ? lines.splice(cut) : [];
  const last = lines.findLastIndex((l) => l.trim() && !isQuote(l) && !ATTRIBUTION.test(l));
  if (last < 0 || !lines.slice(0, last).some(isQuote)) return body;
  const head = lines.slice(0, last + 1);
  const out: string[] = [];
  let i = 0;
  while (i < head.length) {
    if (!isQuote(head[i])) {
      out.push(head[i++]);
      continue;
    }
    let stop = i;
    while (stop < head.length && isQuote(head[stop])) stop++;
    if (stop - i > keep + 1) out.push("> [...]", ...head.slice(stop - keep, stop));
    else out.push(...head.slice(i, stop));
    i = stop;
  }
  return [...out, "", ...sig].join("\n");
}

/** Re-wraps your own prose. Quotes, code, trailers and lists are left exactly as typed. */
export function wrapText(body: string, width = 72): string {
  const out: string[] = [];
  let para: string[] = [];
  const flush = () => {
    let line = "";
    for (const word of para.join(" ").split(/\s+/).filter(Boolean)) {
      if (line && line.length + word.length + 1 > width) {
        out.push(line);
        line = word;
      } else line = line ? `${line} ${word}` : word;
    }
    if (line) out.push(line);
    para = [];
  };
  let sig = false;
  for (const line of body.split("\n")) {
    if (line === "-- ") sig = true;
    const fixed = sig || !line.trim() || /^[\s>+@*|-]/.test(line) || /^\d+[.)]\s/.test(line) || TRAILER.test(line) || ATTRIBUTION.test(line);
    if (fixed) {
      flush();
      out.push(line);
    } else para.push(line);
  }
  flush();
  return out.join("\n");
}
