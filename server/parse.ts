import PostalMime, { type Address, type Mailbox } from "postal-mime";
import { findTrailers } from "../shared/quote.ts";
import type { Addr, Trailer } from "../shared/types.ts";

export interface Parsed {
  id: string;
  subject: string;
  from: Addr;
  to: Addr[];
  cc: Addr[];
  replyTo: Addr[];
  date: number;
  inReplyTo: string | null;
  refs: string[];
  body: string | null;
  trailers: Trailer[];
  attachments: string[];
  raw: Buffer | null;
}

export const ids = (text: string | undefined): string[] => [...(text ?? "").matchAll(/<([^<>\s]+)>/g)].map((m) => m[1]);

const flat = (list: Address[] | undefined): Addr[] =>
  (list ?? []).flatMap((a) => (a.group ? a.group : [a as Mailbox])).map((a) => ({ name: a.name, address: a.address })).filter((a) => a.address);

function stripHtml(html: string): string {
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

export async function parseMessage(raw: Buffer): Promise<Parsed | null> {
  const mail = await PostalMime.parse(raw);
  const id = ids(mail.messageId)[0];
  if (!id) return null;
  let body = (mail.text ?? (mail.html ? stripHtml(mail.html) : "")).replace(/\r\n/g, "\n");
  const attachments: string[] = [];
  for (const a of mail.attachments) {
    const name = a.filename ?? a.mimeType;
    attachments.push(name);
    const content = typeof a.content === "string" ? a.content : Buffer.from(a.content as Uint8Array).toString("utf8");
    // Attached patches are common enough that they should be reviewable like inline ones.
    if ((/^text\/(x-)?(patch|diff|plain)/.test(a.mimeType) || /\.(patch|diff)$/.test(name)) && content.length < 500_000) {
      body = `${body.trimEnd()}\n\n${content.replace(/\r\n/g, "\n")}`;
    }
  }
  body = body.replace(/\s+$/, "");
  const inReplyTo = ids(mail.inReplyTo)[0] ?? null;
  const refs = ids(mail.references);
  if (inReplyTo && !refs.includes(inReplyTo)) refs.push(inReplyTo);
  const date = Date.parse(mail.date ?? "");
  return {
    id,
    subject: (mail.subject ?? "(no subject)").replace(/\s+/g, " "),
    from: flat(mail.from ? [mail.from] : [])[0] ?? { name: "", address: "unknown" },
    to: flat(mail.to),
    cc: flat(mail.cc),
    replyTo: flat(mail.replyTo),
    date: Number.isNaN(date) ? Date.now() : Math.min(date, Date.now() + 86_400_000),
    inReplyTo: inReplyTo ?? refs.at(-1) ?? null,
    refs,
    body,
    trailers: findTrailers(body),
    attachments,
    raw,
  };
}

/** Splits an mboxrd file. Works on latin1 text so message bytes survive untouched. */
export function splitMbox(data: Buffer): Buffer[] {
  const text = data.toString("latin1");
  const starts = [...text.matchAll(/(?:^|\n)From [^\n]*\n/g)].filter((m) => m.index === 0 || text[m.index - 1] === "\n" || text.slice(m.index - 2, m.index) === "\n\r");
  return starts.map((m, i) => {
    const chunk = text.slice(m.index + m[0].length, starts[i + 1]?.index ?? text.length);
    return Buffer.from(chunk.replace(/^>(>*From )/gm, "$1"), "latin1");
  });
}
