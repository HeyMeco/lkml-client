import { isListAddress, parseAddrs, validAddress } from "./address.ts";
import { findTrailers, isQuote } from "./quote.ts";
import type { ReplyDraft, SeriesDraft } from "./types.ts";

export interface Issue {
  level: "error" | "warn";
  text: string;
}

function recipients(to: string, cc: string): Issue[] {
  const all = [...parseAddrs(to), ...parseAddrs(cc)];
  const bad = all.filter((a) => !validAddress(a.address));
  const out: Issue[] = bad.map((a) => ({ level: "error", text: `"${a.address}" is not a valid address` }));
  if (!all.length) out.push({ level: "error", text: "Add at least one recipient" });
  else if (!all.some((a) => isListAddress(a.address))) out.push({ level: "warn", text: "No mailing list in To or Cc, so this will not be archived" });
  return out;
}

export function lintReply(d: ReplyDraft): Issue[] {
  const out = recipients(d.to, d.cc);
  const sig = d.body.split("\n").indexOf("-- ");
  const lines = sig >= 0 ? d.body.split("\n").slice(0, sig) : d.body.split("\n");
  const own = lines.filter((l) => l.trim() && !isQuote(l) && !/wrote:\s*$/.test(l));
  const quoted = lines.filter(isQuote).length;
  if (!d.subject.trim()) out.push({ level: "error", text: "Subject is empty" });
  if (!own.length) out.push({ level: "error", text: "You have not written anything yet" });
  const firstOwn = lines.findIndex((l) => own.includes(l));
  const lastOwn = lines.findLastIndex((l) => own.includes(l));
  const firstQuote = lines.findIndex(isQuote);
  if (own.length && firstQuote >= 0 && firstOwn < firstQuote && lastOwn < firstQuote) {
    out.push({ level: "warn", text: "Top-posted: reply below the text you are answering" });
  }
  if (quoted > 60 && quoted > own.length * 10) out.push({ level: "warn", text: `${quoted} quoted lines: trim what you are not answering` });
  const long = own.filter((l) => l.length > 80 && !/https?:|^\s|^[+\-@]/.test(l) && !findTrailers(l).length).length;
  if (long) out.push({ level: "warn", text: `${long} line${long > 1 ? "s" : ""} over 80 columns: use Wrap` });
  return out;
}

export function lintSeries(d: SeriesDraft): Issue[] {
  const out = recipients(d.to, d.cc);
  if (!d.patches.length) out.push({ level: "error", text: "Load at least one patch" });
  if (d.cover.enabled) {
    if (!d.cover.title.trim() || d.cover.title.includes("***")) out.push({ level: "error", text: "Cover letter needs a subject" });
    if (!d.cover.blurb.trim() || d.cover.blurb.includes("*** BLURB")) out.push({ level: "error", text: "Cover letter needs a description" });
  } else if (d.patches.length > 1) out.push({ level: "warn", text: "A multi-patch series usually has a cover letter" });
  d.patches.forEach((p, i) => {
    const n = `Patch ${i + 1}`;
    const sob = p.body.split(/^---$/m)[0].match(/^Signed-off-by:.*<(.+)>/gim) ?? [];
    if (!p.title.trim()) out.push({ level: "error", text: `${n} has no subject` });
    if (!sob.length) out.push({ level: "error", text: `${n} has no Signed-off-by` });
    else if (!sob.some((s) => s.toLowerCase().includes(p.author.address.toLowerCase()))) {
      out.push({ level: "warn", text: `${n}: no Signed-off-by from its author, ${p.author.address}` });
    }
    if (p.title.length > 75) out.push({ level: "warn", text: `${n}: subject is ${p.title.length} characters, aim for 75 or fewer` });
    if (!/^\S[^:]*:\s/.test(p.title)) out.push({ level: "warn", text: `${n}: subject has no subsystem prefix` });
  });
  if (d.version > 1) {
    const text = d.cover.enabled ? d.cover.blurb : d.patches.map((p) => p.notes).join("\n");
    if (!/change|v\d/i.test(text)) out.push({ level: "warn", text: `v${d.version} has no changelog describing what changed` });
  }
  return out;
}
