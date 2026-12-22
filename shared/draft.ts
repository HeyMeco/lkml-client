import { dedupe, formatAddrs } from "./address.ts";
import { attribution, quoteAll } from "./quote.ts";
import { parseSubject, replySubject } from "./subject.ts";
import { previousVersion, type Item } from "./thread.ts";
import type { Account, Message, ReplyDraft, SeriesDraft } from "./types.ts";

const newId = (): string => crypto.randomUUID();

export function replyTo(m: Message, account: Account, body?: string): ReplyDraft {
  const mine = [account.email, ...account.aliases];
  const lower = mine.map((a) => a.toLowerCase());
  const from = [...m.to, ...m.cc, m.from].find((a) => lower.includes(a.address.toLowerCase()))?.address ?? account.email;
  // Following up on your own mail goes to the people it was sent to, not back to you.
  const to = dedupe(m.mine ? m.to : m.replyTo.length ? m.replyTo : [m.from], m.mine ? mine : []);
  const cc = dedupe([...(m.mine ? [] : m.to), ...m.cc], [...mine, ...to.map((a) => a.address)]);
  const sig = account.signature.trim() ? `\n-- \n${account.signature.trim()}\n` : "";
  return {
    kind: "reply", id: newId(), updated: 0, from, to: formatAddrs(to), cc: formatAddrs(cc), subject: replySubject(m.subject),
    body: (body ?? quoteAll(m)) + sig, inReplyTo: m.id, refs: [...m.refs.filter((r) => r !== m.id), m.id], threadId: m.threadId,
    context: { date: m.date, mine: m.mine, recipients: [...to, ...cc].map((a) => a.address) },
  };
}

export const quotedReply = (m: Message, quoted: string): string => `${attribution(m)}\n${quoted}\n\n`;

interface Source {
  repo: string;
  range: string;
}

export function newSeries(account: Account | null, source: Source): SeriesDraft {
  return {
    kind: "series", id: newId(), updated: 0, from: account?.email ?? "", to: "", cc: "", ...source,
    prefix: "PATCH", version: 1, cover: { enabled: true, title: "", blurb: "", stats: "" }, patches: [], previous: null, sent: 0, total: 0,
  };
}

/** Starts vN+1 with the same recipients, prefix and cover text, plus a changelog linking back. */
export function nextVersion(account: Account, head: Message, source: Source, thread: Item[]): SeriesDraft {
  const s = parseSubject(head.subject);
  const cover = s.index === 0;
  const body = (head.body ?? "").split(/^\S.* \(\d+\):$/m)[0].trim();
  const log = `Changes in v${s.version + 1}:\n- \n\nLink to v${s.version}: https://lore.kernel.org/r/${head.id}`;
  return {
    ...newSeries(account, source), from: head.from.address, to: formatAddrs(head.to), cc: formatAddrs(head.cc), prefix: s.prefix || "PATCH", version: s.version + 1,
    cover: { enabled: cover, title: cover ? s.title : "", blurb: cover ? `${body}\n\n${log}` : "", stats: "" }, previous: head.id, context: previousVersion(thread, s.version),
  };
}
