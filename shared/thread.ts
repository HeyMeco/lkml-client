import { mapReply, REVIEW_TRAILERS } from "./quote.ts";
import { parseSubject, type SubjectInfo } from "./subject.ts";
import type { Message, PreviousVersion } from "./types.ts";

export interface PlacedComment {
  line: number;
  text: string;
  author: string;
  date: number;
  messageId: string;
}

export interface Item {
  m: Message;
  s: SubjectInfo;
  depth: number;
}

export function order(messages: Message[]): Item[] {
  const ids = new Set(messages.map((m) => m.id));
  const kids = new Map<string, Message[]>();
  const roots: Message[] = [];
  for (const m of messages) {
    const parent = [m.inReplyTo, ...[...m.refs].reverse()].find((r) => r && r !== m.id && ids.has(r));
    if (parent) kids.set(parent, [...(kids.get(parent) ?? []), m]);
    else roots.push(m);
  }
  const out: Item[] = [];
  const seen = new Set<string>();
  const walk = (list: Message[], depth: number) => {
    const rank = (m: Message) => parseSubject(m.subject);
    const sorted = [...list].sort((a, b) => {
      const x = rank(a);
      const y = rank(b);
      if (!x.isReply && !y.isReply && x.version === y.version && x.index !== null && y.index !== null) return x.index - y.index;
      return a.date - b.date;
    });
    for (const m of sorted) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      out.push({ m, s: rank(m), depth });
      walk(kids.get(m.id) ?? [], depth + 1);
    }
  };
  walk(roots, 0);
  walk(messages.filter((m) => !seen.has(m.id)), 0); // reference loops
  return out;
}

/** Finds the patch each reply is about and pins its comments to lines of that patch. */
export function placeComments(items: Item[]): Map<string, PlacedComment[]> {
  const by = new Map(items.map((i) => [i.m.id, i]));
  const maps = new Map<string, { patch: string; lines: (number | null)[] }>();
  const out = new Map<string, PlacedComment[]>();
  for (const { m, s } of items) {
    if (!s.isReply || m.body === null) continue;
    const parent = m.inReplyTo ? by.get(m.inReplyTo) : undefined;
    if (!parent?.m.body) continue;
    const up = maps.get(parent.m.id);
    if (parent.s.isReply && !up) continue;
    const patch = up?.patch ?? parent.m.id;
    const r = mapReply(parent.m.body, m.body, up?.lines);
    maps.set(m.id, { patch, lines: r.lines });
    const list = out.get(patch) ?? [];
    for (const c of r.comments) list.push({ ...c, author: m.from.name || m.from.address, date: m.date, messageId: m.id });
    out.set(patch, list);
  }
  return out;
}

/** Review tags given to one patch, directly or through its cover letter. */
export function tagsFor(items: Item[], patch: Item): string[] {
  const cover = items.find((i) => i.s.isPatch && !i.s.isReply && i.s.version === patch.s.version && i.s.index === 0);
  const tags = items
    .filter((i) => i.s.isReply && (i.m.inReplyTo === patch.m.id || (cover && i.m.inReplyTo === cover.m.id)))
    .flatMap((i) => i.m.trailers.filter((t) => REVIEW_TRAILERS.includes(t.key)).map((t) => `${t.key}: ${t.value}`));
  return [...new Set(tags)];
}

export function previousVersion(items: Item[], version: number): PreviousVersion {
  const series = items.filter((i) => i.s.isPatch && !i.s.isReply && i.s.version === version);
  const since = Math.min(...series.map((p) => p.m.date));
  const robots = /bot@|^bot|robot|noreply|no-reply|-bot\b|^sashiko/i;
  return {
    date: Math.max(...series.map((p) => p.m.date)),
    reviewers: [...new Set(items.filter((i) => i.s.isReply && !i.m.mine && i.m.date >= since && !robots.test(i.m.from.address)).map((i) => i.m.from.address))],
    tags: series.filter((p) => p.s.index !== 0).map((p) => ({ title: p.s.title, tags: tagsFor(items, p).filter((t) => !t.startsWith("Nacked-by")) })),
  };
}
