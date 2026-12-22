import { randomBytes } from "node:crypto";
import type { Addr } from "../shared/types.ts";

export interface Outgoing {
  id: string;
  from: Addr;
  to: Addr[];
  cc: Addr[];
  subject: string;
  date: Date;
  inReplyTo: string | null;
  refs: string[];
  body: string;
}

const isAscii = (s: string): boolean => /^[\x00-\x7f]*$/.test(s);
const clean = (s: string): string => s.replace(/[\r\n\0]+/g, " ").trim();

/** RFC 2047 words, split on code points and kept below the 75 character limit. */
export function encodeWords(text: string): string {
  if (isAscii(text)) return text;
  const words: string[] = [];
  let chunk = "";
  for (const ch of text) {
    if (Buffer.byteLength(chunk + ch) > 42) {
      words.push(chunk);
      chunk = "";
    }
    chunk += ch;
  }
  words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString("base64")}?=`).join("\n ");
}

function headerAddr(a: Addr): string {
  const name = clean(a.name);
  const address = clean(a.address);
  if (!name) return address;
  if (!isAscii(name)) return `${encodeWords(name)} <${address}>`;
  return `${/[^\w !#$%&'*+/=?^`{|}~-]/.test(name) ? `"${name.replace(/(["\\])/g, "\\$1")}"` : name} <${address}>`;
}

export function rfcDate(d: Date): string {
  const off = -d.getTimezoneOffset();
  const local = new Date(d.getTime() + off * 60_000).toUTCString().replace(/ GMT$/, "");
  const abs = Math.abs(off);
  return `${local} ${off < 0 ? "-" : "+"}${String(Math.floor(abs / 60)).padStart(2, "0")}${String(abs % 60).padStart(2, "0")}`;
}

export function messageIdBase(): string {
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
  return `${stamp}.${randomBytes(4).readUInt32BE()}`;
}

export function quotedPrintable(body: string): string {
  return body
    .split("\n")
    .map((line) => {
      const bytes = Buffer.from(line);
      let out = "";
      let col = 0;
      bytes.forEach((b, i) => {
        const last = i === bytes.length - 1;
        const plain = (b >= 33 && b <= 126 && b !== 61) || ((b === 32 || b === 9) && !last);
        const tok = plain ? String.fromCharCode(b) : `=${b.toString(16).toUpperCase().padStart(2, "0")}`;
        if (col + tok.length > 75) {
          out += "=\n";
          col = 0;
        }
        out += tok;
        col += tok.length;
      });
      return out;
    })
    .join("\n");
}

/**
 * Builds the exact bytes that go on the wire. Libraries like to add format=flowed or re-wrap long
 * lines, which corrupts patches, so the body is only ever encoded when transport demands it.
 */
export function buildMessage(m: Outgoing, allow8bit = true): Buffer {
  let body = m.body.endsWith("\n") ? m.body : `${m.body}\n`;
  const ascii = isAscii(body);
  const needsQp = body.includes("\r") || body.split("\n").some((l) => Buffer.byteLength(l) > 990) || (!ascii && !allow8bit);
  const encoding = needsQp ? "quoted-printable" : ascii ? "7bit" : "8bit";
  if (needsQp) body = quotedPrintable(body);
  const headers: string[] = [`From: ${headerAddr(m.from)}`];
  if (m.to.length) headers.push(`To: ${m.to.map(headerAddr).join(",\n\t")}`);
  if (m.cc.length) headers.push(`Cc: ${m.cc.map(headerAddr).join(",\n\t")}`);
  headers.push(`Subject: ${encodeWords(clean(m.subject))}`, `Date: ${rfcDate(m.date)}`, `Message-ID: <${clean(m.id)}>`);
  if (m.inReplyTo) headers.push(`In-Reply-To: <${clean(m.inReplyTo)}>`);
  if (m.refs.length) headers.push(`References: ${m.refs.map((r) => `<${clean(r)}>`).join("\n ")}`);
  headers.push("User-Agent: lkml-client/0.1", "MIME-Version: 1.0", `Content-Type: text/plain; charset=${ascii ? "US-ASCII" : "UTF-8"}`, `Content-Transfer-Encoding: ${encoding}`);
  return Buffer.from(`${headers.join("\n")}\n\n${body}`.replace(/\n/g, "\r\n"));
}
