import { dedupe, formatAddrs, parseAddrs, validAddress } from "../shared/address.ts";
import { patchSubject } from "../shared/subject.ts";
import { lintReply, lintSeries } from "../shared/lint.ts";
import type { Account, Addr, Draft, PreviewMail, ReplyDraft, SendResult, SeriesDraft } from "../shared/types.ts";
import { buildMessage, messageIdBase, type Outgoing } from "./build.ts";
import { deleteDraft, fillOutbox, getAccount, markSent, outbox, putDraft, saveMessage, setThread, threadOf } from "./db.ts";
import { saveToSent } from "./imap.ts";
import { parseMessage } from "./parse.ts";
import { getPassword } from "./secrets.ts";
import { Smtp } from "./smtp.ts";

export function requireAccount(): Account {
  const a = getAccount();
  if (!a) throw new Error("Add your email account in Settings first");
  return a;
}

/** Only addresses you configured can be used as a sender. */
function sender(from: string, account: Account): Addr {
  const allowed = [account.email, ...account.aliases];
  const address = parseAddrs(from)[0]?.address ?? account.email;
  if (!allowed.some((a) => a.toLowerCase() === address.toLowerCase())) throw new Error(`${address} is not one of your addresses`);
  return { name: account.name, address };
}

export function compose(d: Draft, account: Account, keepIds: string[] = []): Outgoing[] {
  const from = sender(d.from, account);
  const to = dedupe(parseAddrs(d.to));
  const cc = dedupe(parseAddrs(d.cc), to.map((a) => a.address));
  const bad = [...to, ...cc].find((a) => !validAddress(a.address));
  if (bad) throw new Error(`"${bad.address}" is not a valid address`);
  const base = messageIdBase();
  const makeId = (n: number): string => keepIds[n] ?? `${base}-${n + 1}-${from.address}`;
  if (d.kind === "reply") {
    return [{ id: makeId(0), from, to, cc, subject: d.subject, date: new Date(), inReplyTo: d.inReplyTo, refs: d.refs, body: d.body }];
  }
  const total = d.patches.length;
  const start = Date.now();
  const items = d.patches.map((p, i) => {
    let body = p.body;
    // Credit the real author when sending someone else's patch, as git send-email does.
    if (p.author.address.toLowerCase() !== from.address.toLowerCase() && !/^From: /.test(body)) body = `From: ${p.author.name} <${p.author.address}>\n\n${body}`;
    if (p.notes.trim()) {
      const cut = body.search(/^---\n/m);
      if (cut < 0) throw new Error(`Patch ${i + 1} has no --- line to put notes under`);
      body = `${body.slice(0, cut + 4)}${p.notes.trim()}\n\n${body.slice(cut + 4)}`;
    }
    return { subject: patchSubject(d.prefix, d.version, i + 1, total, p.title), body };
  });
  if (d.cover.enabled) {
    items.unshift({ subject: patchSubject(d.prefix, d.version, 0, total, d.cover.title.trim()), body: `${d.cover.blurb.trim()}\n\n${d.cover.stats}`.trimEnd() });
  }
  const root = makeId(0);
  return items.map((it, i) => ({
    id: makeId(i), from, to, cc, subject: it.subject, body: it.body,
    // One second apart so archives and mail clients sort the series correctly.
    date: new Date(start + i * 1000), inReplyTo: i ? root : null, refs: i ? [root] : [],
  }));
}

export const preview = (d: Draft): PreviewMail[] =>
  compose(d, requireAccount()).map((m) => ({
    from: formatAddrs([m.from]), to: formatAddrs(m.to), cc: formatAddrs(m.cc), subject: m.subject, body: m.body,
    raw: buildMessage(m).toString("utf8").replace(/\r\n/g, "\n"),
  }));

/** Mails the draft to yourself only, so you can check how it survives your provider. */
export async function sendTest(d: Draft): Promise<SendResult> {
  const account = requireAccount();
  const messages = compose(d, account);
  const me = messages[0].from;
  const smtp = await Smtp.open(account.smtp, await getPassword(account.email));
  try {
    for (const m of messages) await smtp.send({ ...m, to: [me], cc: [] }, [me.address]);
  } finally {
    smtp.close();
  }
  return { sent: messages.length, total: messages.length, threadId: null, error: null, warnings: [] };
}

const sending = new Set<string>();

/**
 * Sends for real. Every message is recorded before the first byte leaves and ticked off as the
 * server accepts it, so a dropped connection resumes where it stopped instead of re-sending.
 */
export async function sendDraft(d: ReplyDraft | SeriesDraft): Promise<SendResult> {
  const account = requireAccount();
  if (sending.has(d.id)) throw new Error("This draft is already being sent");
  sending.add(d.id);
  try {
    const old = outbox(d.id);
    if (!old.some((o) => o.sent)) {
      const problem = (d.kind === "reply" ? lintReply(d) : lintSeries(d)).find((i) => i.level === "error");
      if (problem) throw new Error(problem.text);
      putDraft(d);
      const messages = compose(d, account, old.map((o) => (JSON.parse(o.json) as Outgoing).id));
      fillOutbox(d.id, messages.map((m) => JSON.stringify(m)));
    }
    const rows = outbox(d.id);
    const warnings = new Set<string>();
    const copies: Buffer[] = [];
    const first = JSON.parse(rows[0].json) as Outgoing;
    let sent = rows.filter((r) => r.sent).length;
    let error: string | null = null;
    let smtp: Smtp | null = null;
    try {
      smtp = await Smtp.open(account.smtp, await getPassword(account.email));
      for (const row of rows.filter((r) => !r.sent)) {
        const m = JSON.parse(row.json) as Outgoing;
        m.date = new Date(m.date);
        const { raw, rejected } = await smtp.send(m, [...m.to, ...m.cc].map((a) => a.address));
        markSent(d.id, row.seq);
        sent++;
        rejected.forEach((r) => warnings.add(`${r} was refused by your mail server`));
        copies.push(raw);
        const parsed = await parseMessage(raw);
        if (parsed) saveMessage(parsed, { read: true });
      }
    } catch (e) {
      error = (e as Error).message;
    } finally {
      smtp?.close();
    }
    const threadId = threadOf(first.id);
    if (threadId) setThread(threadId, { followed: true });
    if (copies.length && account.imap?.saveSent) {
      await saveToSent(account.imap, (await getPassword(account.email)) ?? "", copies).catch((e: Error) => warnings.add(`Sent, but not copied to ${account.imap?.sentFolder}: ${e.message}`));
    }
    if (error) {
      if (d.kind === "series") putDraft({ ...d, sent, total: rows.length });
    } else deleteDraft(d.id);
    return { sent, total: rows.length, threadId, error, warnings: [...warnings] };
  } finally {
    sending.delete(d.id);
  }
}
