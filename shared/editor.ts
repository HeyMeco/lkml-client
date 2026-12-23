import { ATTRIBUTION, isQuote, TRAILER } from "./quote.ts";

/** One line of a mail being written. The quote marks are shown beside the text, not in it. */
export interface Line {
  /** Exactly as in the mail, such as "> " or ">> ". Empty for your own text. */
  mark: string;
  text: string;
}

const MARK = /^\s?>(?: ?>)* ?/;

export function splitLine(raw: string): Line {
  const mark = raw.match(MARK)?.[0] ?? "";
  return { mark, text: raw.slice(mark.length) };
}
export const depth = (l: Line): number => l.mark.split(">").length - 1;
/** splitBody and joinBody are exact opposites, so lines you do not touch are sent byte for byte. */
export const splitBody = (body: string): Line[] => body.split("\n").map(splitLine);
export const joinBody = (lines: Line[]): string => lines.map((l) => l.mark + l.text).join("\n");
export const visible = (lines: Line[]): string => lines.map((l) => l.text).join("\n");

/** Line and column of an offset in the visible text. */
export function locate(lines: Line[], offset: number): { line: number; col: number } {
  let left = offset;
  for (let line = 0; line < lines.length; line++) {
    if (left <= lines[line].text.length) return { line, col: left };
    left -= lines[line].text.length + 1;
  }
  return { line: lines.length - 1, col: lines[lines.length - 1].text.length };
}

/** Typing ">" at the start of a line quotes it, and quoted text keeps one space after its marks. */
function tidy(mark: string, text: string): Line {
  if (!mark) return splitLine(text);
  if (!text) return { mark: mark.trimEnd(), text };
  return splitLine(/ $/.test(mark) || /^[ >]/.test(text) ? mark + text : `${mark} ${text}`);
}

/**
 * Applies an edit made to the visible text and works out which lines stay quoted.
 * `caret` is where the edit left the caret; everything after it is unchanged.
 */
export function editLines(lines: Line[], next: string, caret: number): { lines: Line[]; caret: number } {
  const old = visible(lines);
  let after = 0;
  const maxAfter = Math.min(old.length, next.length - caret);
  while (after < maxAfter && old[old.length - 1 - after] === next[next.length - 1 - after]) after++;
  let before = 0;
  const maxBefore = Math.min(old.length, next.length) - after;
  while (before < maxBefore && old[before] === next[before]) before++;

  const a = locate(lines, before);
  const b = locate(lines, old.length - after);
  const first = lines[a.line];
  const last = lines[b.line];
  const head = first.text.slice(0, a.col);
  const tail = last.text.slice(b.col);
  const added = next.slice(before, next.length - after).split("\n");
  const made: Line[] = [];
  if (added.length === 1) {
    let mark = first.mark;
    // Joining an emptied line with the next one keeps that one as it was. Replacing whole lines is writing your own.
    if (a.line !== b.line && !head) mark = tail || !added[0] ? last.mark : "";
    made.push(tidy(mark, head + added[0] + tail));
  } else {
    // A new line is yours, unless it holds the rest of a quoted line that was split.
    const end = added.pop()!;
    const start = added.shift()!;
    const own = !head && (start !== "" || tail !== "");
    made.push(tidy(own ? "" : first.mark, head + start), ...added.map((t) => tidy("", t)), tidy(!tail || isQuote(end) ? "" : last.mark, end + tail));
  }
  const out = [...lines.slice(0, a.line), ...made, ...lines.slice(b.line + 1)];
  // Marks that were typed or pasted have left the text, so count the caret from the end.
  const row = a.line + made.length - 1;
  const start = row ? visible(out.slice(0, row)).length + 1 : 0;
  return { lines: out, caret: Math.max(start, visible(out).length - (next.length - caret)) };
}

/** Puts a paragraph at the caret, set off by a blank line. A quoted line is never split. */
export function insertBlock(body: string, caret: number, block: string): { body: string; caret: number } {
  const lines = splitBody(body);
  const { line, col } = locate(lines, caret);
  let at = joinBody(lines.slice(0, line)).length + (line ? 1 : 0);
  if (col) at += lines[line].mark ? lines[line].mark.length + lines[line].text.length : col;
  const before = body.slice(0, at);
  const lead = !before || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const head = before + lead + block;
  return { body: head + body.slice(at), caret: visible(splitBody(head)).length };
}

/** What a copied selection looks like in the mail, or null when it holds no quote marks. */
export function copyRange(lines: Line[], start: number, end: number): string | null {
  const a = locate(lines, start);
  const b = locate(lines, end);
  if (a.line === b.line) return null;
  const part = lines.slice(a.line, b.line + 1).map((l, i, all) => {
    const text = l.text.slice(i ? 0 : a.col, i === all.length - 1 ? b.col : undefined);
    return (i === 0 && a.col) || (i === all.length - 1 && !b.col && l.text) ? text : l.mark + text;
  });
  return part.some(isQuote) ? part.join("\n") : null;
}

/** Rows a selection covers. One that ends at the start of a line does not cover that line. */
function rows(lines: Line[], start: number, end: number): [from: number, to: number] {
  const a = locate(lines, start);
  const b = locate(lines, end);
  return [a.line, b.line > a.line && !b.col ? b.line - 1 : b.line];
}
export function selectsQuote(lines: Line[], start: number, end: number): boolean {
  if (start === end) return false;
  const [from, to] = rows(lines, start, end);
  return lines.slice(from, to + 1).some((l) => l.mark);
}

/**
 * Cuts a quote down to the lines a selection touches. Your own text stays, and so do quotes elsewhere
 * in the mail, which you may have answered already. The caret goes below, ready for the answer.
 */
export function trimToSelection(lines: Line[], start: number, end: number): { lines: Line[]; caret: number } {
  const [from, to] = rows(lines, start, end);
  let first = from;
  let last = to;
  if (lines[from].mark) while (lines[first - 1]?.mark) first--;
  if (lines[to].mark) while (lines[last + 1]?.mark) last++;
  const out = [...lines.slice(0, first), ...lines.slice(from, to + 1), ...lines.slice(last + 1)];
  let row = first + to - from;
  // Past a blank line when there is one, as an answer is set off from its quote.
  if (lines[to].mark) for (let n = 0; n < 2 && out[row + 1] && !out[row + 1].mark && !out[row + 1].text; n++) row++;
  return { lines: out, caret: visible(out.slice(0, row + 1)).length };
}

const ITEM = /^ *([-*]|\d{1,2}[.)]) +/;

/** What a wrapped line continues with, or null for text that must stay on its line, such as code and tags. */
function hang(lines: Line[], i: number): string | null {
  const { mark, text } = lines[i];
  if (mark || TRAILER.test(text) || (ATTRIBUTION.test(text) && lines[i + 1]?.mark)) return null;
  const item = text.match(ITEM);
  if (item) return " ".repeat(item[0].length);
  if (/^[^\s+@|*-]/.test(text)) return "";
  // Indented text is code, unless it continues a list item.
  const indent = text.match(/^ +(?=\S)/)?.[0];
  if (!indent) return null;
  let up = i - 1;
  while (up >= 0 && !lines[up].mark && !ITEM.test(lines[up].text) && lines[up].text.match(/^ +(?=\S)/)?.[0] === indent) up--;
  return up >= 0 && !lines[up].mark && lines[up].text.match(ITEM)?.[0].length === indent.length ? indent : null;
}

/** Index of the space to break at, or -1 when the text fits or is one long word, such as a link. */
function breakAt(text: string, width: number): number {
  const all = text.trimEnd();
  if (all.length <= width) return -1;
  const start = (all.match(ITEM)?.[0] ?? all.match(/^ */)![0]).length;
  const at = all.lastIndexOf(" ", width);
  return at > start ? at : all.indexOf(" ", Math.max(width, start));
}

/**
 * Breaks the line being typed once it passes `width`. Words that no longer fit move to the next line of the
 * paragraph. Lines that were already too long, such as a pasted log, are left alone.
 */
export function wrapTyped(before: Line[], after: Line[], caret: number, width = 72): { lines: Line[]; caret: number } {
  const same = { lines: after, caret };
  let { line, col } = locate(after, caret);
  const sig = after.findIndex((l) => !l.mark && l.text === "-- ");
  if ((sig >= 0 && line >= sig) || before.length !== after.length || breakAt(before[line].text, width) >= 0) return same;
  const indent = hang(after, line);
  if (indent === null || breakAt(after[line].text, width) < 0) return same;
  const out = [...after];
  for (let i = line; ; i++) {
    const { text } = out[i];
    const at = breakAt(text, width);
    if (at < 0) break;
    const rest = text.slice(at).trimStart();
    const gap = text.length - at - rest.length;
    let head = text.slice(0, at).trimEnd();
    if (line === i && col > at) {
      line++;
      col = indent.length + Math.max(0, col - at - gap);
    } else if (line === i) head = text.slice(0, Math.max(head.length, col));
    out[i] = { mark: "", text: head };
    const next = out[i + 1];
    const joins = next && i + 1 !== sig && !ITEM.test(next.text) && hang(out, i + 1) === indent && breakAt(next.text, width) < 0;
    if (joins) out[i + 1] = { mark: "", text: `${indent}${rest.trimEnd()} ${next.text.slice(indent.length)}` };
    else out.splice(i + 1, 0, { mark: "", text: indent + rest });
  }
  return { lines: out, caret: visible(out.slice(0, line)).length + (line ? 1 : 0) + col };
}
