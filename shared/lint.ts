import { isListAddress, parseAddrs, validAddress } from "./address.ts";
import { parseDiff } from "./diff.ts";
import { findTrailers, isQuote, REVIEW_TRAILERS } from "./quote.ts";
import type { Item } from "./thread.ts";
import type { Account, NetNext, PatchNews, ReplyDraft, SeriesDraft } from "./types.ts";

export interface Issue {
  /** Errors block sending. Warnings break a documented rule. Tips are advice. */
  level: "error" | "warn" | "tip";
  text: string;
  why?: string;
  link?: string;
  /** A one-click repair the reply editor offers. */
  fix?: "trim" | "wrap" | "restore";
  /** The message this is about. */
  messageId?: string;
}

const DOCS = "https://docs.kernel.org/process/";
const PATCHES = `${DOCS}submitting-patches.html`;
const NETDEV = `${DOCS}maintainer-netdev.html`;
const DAY = 86_400_000;
const RANK = { error: 0, warn: 1, tip: 2 };
const sorted = (list: Issue[]): Issue[] => list.sort((a, b) => RANK[a.level] - RANK[b.level]);
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;
const days = (n: number): string => (n < 1 ? "less than a day" : plural(Math.floor(n), "day"));
const NOREPLY = /@users\.noreply\.github\.com$|^no-?reply@/i;
const CONFIDENTIAL = /\b(confidential|privileged)\b[\s\S]{0,300}\b(intended|recipient|disclos|unauthori[sz]ed)/i;

const confidential: Issue = {
  level: "warn", text: "Contains a confidentiality notice", why: "List mail is public and archived forever. Many maintainers will not take patches or replies that claim to be confidential.",
};

function recipients(to: string, cc: string): Issue[] {
  const all = [...parseAddrs(to), ...parseAddrs(cc)];
  const out: Issue[] = all.filter((a) => !validAddress(a.address)).map((a) => ({ level: "error", text: `"${a.address}" is not a valid address` }));
  if (!all.length) out.push({ level: "error", text: "Add at least one recipient" });
  else if (!all.some((a) => isListAddress(a.address))) {
    out.push({ level: "warn", text: "No mailing list in To or Cc", why: "Discussion happens on the lists. Without one, other reviewers never see this and it is not archived.", link: `${PATCHES}#select-the-recipients-for-your-patch` });
  }
  return out;
}

const onDay = (ms: number): string => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

/** Tells you when the discussion has moved on from the patch you are looking at. */
export function newsIssues(news: PatchNews | null): Issue[] {
  const out: Issue[] = [];
  if (news?.newer) {
    out.push({ level: "warn", text: `v${news.newer.version} of this patch was posted on ${onDay(news.newer.date)}`, why: "Comments on an old version are easily missed. Check whether yours still applies and reply to the new one.", messageId: news.newer.id });
  }
  if (news?.merged) {
    const { title, date, id, release, backports } = news.merged;
    out.push({ level: "warn", text: `${title ? `"${title}" from this series` : "This patch"} was already merged${release ? ` in ${release}` : ""}`, why: `${backports.length ? `Backports were posted for ${backports.join(", ")}.` : `The stable maintainers handled it on ${onDay(date)}, and they only take patches that are in mainline.`} To report a problem with it, name the kernel version you tested.`, messageId: id });
  }
  return out;
}

export function lintReply(d: ReplyDraft, now = Date.now(), news: PatchNews | null = null): Issue[] {
  const out = recipients(d.to, d.cc);
  const all = d.body.split("\n");
  const sig = all.indexOf("-- ");
  const lines = sig >= 0 ? all.slice(0, sig) : all;
  const mine = (l: string): boolean => !!l.trim() && !isQuote(l) && !/wrote:\s*$/.test(l);
  const own = lines.filter(mine);
  const quoted = lines.filter(isQuote).length;
  const interleaved = `${PATCHES}#use-trimmed-interleaved-replies-in-email-discussions`;
  if (!d.subject.trim()) out.push({ level: "error", text: "Subject is empty" });
  else if (d.inReplyTo && !/^re:/i.test(d.subject)) out.push({ level: "tip", text: 'Subject no longer starts with "Re:"', why: "Tools and people use it to tell replies from new patches." });
  if (d.context) {
    const kept = new Set([...parseAddrs(d.to), ...parseAddrs(d.cc)].map((a) => a.address.toLowerCase()));
    const gone = d.context.recipients.filter((a) => !kept.has(a.toLowerCase()));
    if (gone.length) out.push({ level: "warn", text: `${gone.length === 1 ? `${gone[0]} was` : `${gone.length} people or lists were`} dropped from the thread`, why: `Always reply to all, so nobody loses the discussion.${gone.length > 1 ? ` Missing: ${gone.slice(0, 6).join(", ")}${gone.length > 6 ? "…" : ""}` : ""}`, fix: "restore" });
  }
  const moved = newsIssues(news);
  out.push(...moved);
  const age = d.context ? (now - d.context.date) / DAY : null;
  if (!moved.length && age !== null && age > 90) {
    const months = Math.floor(age / 30.44);
    out.push({ level: "tip", text: `The mail you are answering is ${months < 24 ? `${months} months` : `${Math.floor(months / 12)} years`} old`, why: "It may have been settled since. Check the current code and later threads first." });
  }
  if (!own.length) {
    out.push({ level: "error", text: "You have not written anything yet" });
    return sorted(out);
  }
  const first = lines.findIndex(mine);
  const last = lines.findLastIndex(mine);
  const quote = lines.findIndex(isQuote);
  if (quote >= 0 && last < quote) {
    out.push({ level: "warn", text: "Your reply is above the quoted text (top-posting)", why: "Kernel lists read top to bottom. Put each answer directly below the lines it answers and delete the rest.", link: interleaved });
  } else if (quote < 0 && d.inReplyTo) {
    out.push({ level: "tip", text: "Nothing is quoted", why: "People read hundreds of mails a day. Quote the few lines you are answering so yours makes sense on its own.", link: interleaved });
  }
  const tail = lines.slice(last + 1).filter(isQuote).length;
  if (first > quote && quote >= 0 && tail > 5) out.push({ level: "warn", text: `${tail} quoted lines follow your last answer`, why: "Readers scroll through them looking for another comment.", link: interleaved, fix: "trim" });
  else if (quoted > 60 && quoted > own.length * 10) out.push({ level: "warn", text: `${quoted} quoted lines for ${plural(own.length, "line")} of reply`, why: "Keep only what you are answering. Long quotes hide your comments.", link: interleaved, fix: "trim" });
  const long = own.filter((l) => l.length > 80 && !/https?:|^\s|^[+\-@]/.test(l) && !findTrailers(l).length).length;
  if (long) out.push({ level: "warn", text: `${plural(long, "line")} over 80 columns`, why: "Plain text mail is not re-wrapped for the reader. Around 72 columns leaves room for quoting.", fix: "wrap" });

  const text = own.join(" ").trim();
  if (/^((gentle|friendly|kind|polite)\s+)?(ping|bump)\b[\s.!?:)]*$/i.test(text)) {
    out.push({ level: "warn", text: "This is only a ping", why: "Mails that just say \"ping\" are considered rude on some lists. Say what you think the status is and ask a concrete question.", link: `${NETDEV}#patch-status` });
  }
  if (d.context?.mine && age !== null && age < 7 && /\b(ping|bump|any (update|feedback|comment|news)s?)\b/i.test(text)) {
    out.push({ level: "warn", text: `You sent this only ${days(age)} ago`, why: "Wait at least a week before pinging reviewers, and longer during the merge window.", link: `${PATCHES}#don-t-get-discouraged-or-impatient` });
  }
  if (/^(lgtm|looks (good|fine)( to me)?|\+1|ack(ed)?|nice)\b[\s.!,]*(thanks?|thank you)?[\s.!]*$/i.test(text)) {
    out.push({ level: "tip", text: "Approving? Use a tag", why: "Maintainers' tools collect Reviewed-by, Acked-by and Tested-by. A plain \"looks good\" is not recorded. Reviewed-by means you did a full review.", link: `${PATCHES}#using-reported-by-tested-by-reviewed-by-suggested-by-and-fixes` });
  }
  for (const l of own) {
    const m = l.match(/^\s*(reviewed|acked|tested|reported|nacked)[ -]by\b\s*:?\s*(.*)$/i);
    if (m && !/^(Reviewed|Acked|Tested|Reported|Nacked)-by: \S.*<[^<>\s]+@[^<>\s]+>( #.*)?$/.test(l.trimEnd())) {
      out.push({ level: "warn", text: `"${l.trim().slice(0, 50)}" will not be recognised`, why: "Write tags exactly as \"Reviewed-by: Your Name <you@example.org>\" at the start of a line. Insert tag does this for you." });
    }
  }
  if (CONFIDENTIAL.test(sig >= 0 ? `${own.join("\n")}\n${all.slice(sig).join("\n")}` : own.join("\n"))) out.push(confidential);
  return sorted(out);
}

const PAST = /^(added|adds|adding|fixed|fixes|fixing|removed|removes|removing|changed|changes|changing|updated|updates|updating|made|makes|making|moved|moves|moving|introduced|introduces|introducing|implemented|implements|implementing|renamed|renames|used|uses|using|replaced|replaces|replacing|converted|converts|dropped|drops|improved|improves|improving|allowed|allows|enabled|enables|enabling|supported|supports|corrected|corrects|handled|handles|refactored|refactors)$/i;

/** RFCs are welcome while net-next is closed. */
export const forNetNext = (prefix: string): boolean => /\bnet-next\b/.test(prefix) && !/\bRFC\b/i.test(prefix);

export function lintSeries(d: SeriesDraft, now = Date.now(), netNext: NetNext | null = null): Issue[] {
  const out = recipients(d.to, d.cc);
  const add = (level: Issue["level"], text: string, why?: string, link?: string) => out.push({ level, text, why, link });
  const canonical = `${PATCHES}#the-canonical-patch-format`;
  const describe = `${PATCHES}#describe-your-changes`;
  const people = [...parseAddrs(d.to), ...parseAddrs(d.cc)];
  const has = (address: string): boolean => people.some((a) => a.address.toLowerCase() === address.toLowerCase());
  if (!d.patches.length) {
    add("error", "Load at least one patch");
    return sorted(out);
  }

  if (people.length && people.every((a) => isListAddress(a.address))) add("warn", "No maintainer in To or Cc", "Maintainers easily miss patches that only go to a list. Find maintainers fills them in.", `${PATCHES}#select-the-recipients-for-your-patch`);
  if (!/\bPATCH\b/.test(d.prefix)) add("warn", 'Subject prefix has no "PATCH"', "Reviewers and patchwork filter on it, so the series may be overlooked.", `${PATCHES}#include-patch-in-the-subject`);
  if (d.patches.length > 15) add("warn", `${d.patches.length} patches in one series`, "Reviewers put off large series. Post about 15 at a time and wait for those to be reviewed.", `${PATCHES}#separate-your-changes`);

  if (d.cover.enabled) {
    if (!d.cover.title.trim() || d.cover.title.includes("***")) add("error", "Cover letter needs a subject");
    if (!d.cover.blurb.trim() || d.cover.blurb.includes("*** BLURB")) add("error", "Cover letter needs a description");
    if (d.patches.length === 1) add("tip", "A single patch does not need a cover letter", "Put the reasoning in the commit message, where it ends up in git history, and extra remarks in the patch notes.");
    if (CONFIDENTIAL.test(d.cover.blurb)) out.push(confidential);
  } else if (d.patches.length > 1) add("warn", "No cover letter for a multi-patch series", "It explains the goal of the whole series and gives reviewers one place to answer.", canonical);

  // Collect per rule, so ten patches with the same problem read as one line.
  const hits = new Map<string, { issue: Issue; at: number[] }>();
  const hit = (i: number, level: Issue["level"], text: string, why?: string, link?: string) => {
    const old = hits.get(text);
    if (old) old.at.push(i + 1);
    else hits.set(text, { issue: { level, text, why, link }, at: [i + 1] });
  };
  let stableTag = false;
  d.patches.forEach((p, i) => {
    const diffAt = p.body.search(/^(---$|diff --git )/m);
    const log = (diffAt < 0 ? p.body : p.body.slice(0, diffAt)).replace(/^From: .*\n\n/, "").trimEnd();
    const lines = log.split("\n");
    const tags = findTrailers(log);
    const values = (key: string): string[] => tags.filter((t) => t.key.toLowerCase() === key.toLowerCase()).map((t) => t.value.toLowerCase());
    const prose = lines.filter((l) => l.trim() && !findTrailers(l).length);
    const sign = `${PATCHES}#sign-your-work-the-developer-s-certificate-of-origin`;
    const signed = values("Signed-off-by");
    if (!p.title.trim()) hit(i, "error", "no subject");
    if (!signed.length) hit(i, "error", "no Signed-off-by", "It certifies that you may submit this code. Patches without it cannot be applied. Add it with git commit -s.", sign);
    else {
      if (!signed.some((s) => s.includes(p.author.address.toLowerCase()))) hit(i, "warn", `no Signed-off-by from the author, ${p.author.address}`, "The author's address and sign-off must match, or checks on the list will flag the patch.", sign);
      if (d.from && !signed.some((s) => s.includes(d.from.toLowerCase())) && d.from.toLowerCase() !== p.author.address.toLowerCase()) hit(i, "warn", `no Signed-off-by from you, ${d.from}`, "When you pass on someone else's patch, add your own sign-off below theirs.", sign);
    }
    if (NOREPLY.test(p.author.address)) hit(i, "error", `author address ${p.author.address} cannot receive mail`, "Reviewers need to reach the author. Set git config user.email and amend the commits.", sign);

    if (p.title.length > 75) hit(i, "warn", "subject is longer than 75 characters", "Short summaries stay readable in git log.", canonical);
    if (!/^\S[^:]*:\s/.test(p.title)) hit(i, "warn", "subject has no subsystem prefix", "Use the form \"subsystem: summary\". Run git log --oneline on the file to see what others use.", canonical);
    if (/\.$/.test(p.title)) hit(i, "tip", "subject ends with a full stop", "Summaries are written like a title, without one.");
    const verb = p.title.split(/:\s+/).at(-1)?.split(/\s/)[0] ?? "";
    if (PAST.test(verb)) hit(i, "warn", `subject says "${verb}"`, "Write it as an order: \"Fix the leak\", not \"Fixed\" or \"Fixes the leak\".", describe);

    if (!prose.length) hit(i, "warn", "no commit message", "Say what problem this solves and why it is right. Maintainers reject patches they have to guess about.", describe);
    if (/^\s*(this (patch|commit)|in this (patch|commit)|i |we (add|fix|change|remove)\b)/im.test(prose.join("\n"))) hit(i, "tip", "commit message talks about \"this patch\", \"I\" or \"we\"", "Describe the change as an order to the code base: \"Make foo do bar\" rather than \"This patch makes foo do bar\".", describe);
    if (prose.some((l) => l.length > 75 && !/^\s|https?:|^[>|#$]/.test(l))) hit(i, "warn", "commit message has lines over 75 columns", "Wrap the text at 75 columns. Tags, logs and links are exempt.", canonical);

    for (const f of values("Fixes")) {
      if (!/^[0-9a-f]{12,40} \(".+"\)$/.test(f)) hit(i, "warn", "malformed Fixes tag", 'Use at least 12 characters of the hash and the full subject on one line: Fixes: 54a4f0239f2e ("KVM: MMU: ...").', describe);
    }
    const stable = values("Cc").some((v) => /stable@(vger\.)?kernel\.org/.test(v));
    stableTag ||= stable;
    if (values("Fixes").length && !stable) hit(i, "tip", "fixes a bug but is not tagged for stable", "A Fixes tag alone does not guarantee a backport. If released kernels need it, add Cc: stable@vger.kernel.org above your sign-off.", `${DOCS}stable-kernel-rules.html`);
    if (values("Reported-by").length && !values("Closes").length && !values("Link").length) hit(i, "warn", "Reported-by without a Closes link", "Link the report so others can read it: Closes: https://lore.kernel.org/r/...", describe);
    tags.forEach((t, k) => {
      if (t.key !== "Co-developed-by") return;
      const next = tags[k + 1];
      if (next?.key !== "Signed-off-by" || next.value !== t.value) hit(i, "warn", "Co-developed-by without that person's Signed-off-by", "Each Co-developed-by must be followed directly by a Signed-off-by from the same person.", `${PATCHES}#when-to-use-acked-by-cc-and-co-developed-by`);
    });
    if (/^Change-Id:/m.test(log)) hit(i, "warn", "has a Gerrit Change-Id", "It means nothing outside your own Gerrit. Remove it.");
    if (CONFIDENTIAL.test(log)) out.push(confidential);

    const added = parseDiff(p.body).flatMap((f) => f.hunks.flatMap((h) => h.lines.filter((l) => l.kind === "add").map((l) => ({ text: l.text, path: f.path }))));
    if (added.some((l) => /^(<{7} |>{7} )/.test(l.text) && !/\.(rst|txt|md)$/.test(l.path))) hit(i, "error", "adds merge conflict markers", "A conflict was committed without being resolved.");
    if (added.some((l) => /[ \t]+$/.test(l.text))) hit(i, "warn", "adds trailing whitespace", "git diff --check shows where.", `${DOCS}coding-style.html`);
  });
  for (const { issue, at } of hits.values()) {
    const where = d.patches.length === 1 ? "" : at.length === d.patches.length ? "All patches: " : `Patch ${at.length > 6 ? `${at.slice(0, 6).join(", ")}…` : at.join(", ")}: `;
    out.push({ ...issue, text: where ? where + issue.text : issue.text[0].toUpperCase() + issue.text.slice(1) });
  }

  if ((has("stable@vger.kernel.org") || has("stable@kernel.org")) && !stableTag) add("warn", "stable is a recipient, but no patch is tagged for it", "Mailing the stable list does nothing by itself. Put Cc: stable@vger.kernel.org in the commit's sign-off area.", `${DOCS}stable-kernel-rules.html`);
  if (has("torvalds@linux-foundation.org")) add("tip", "Linus is a recipient", "Patches normally go through subsystem maintainers, and the docs ask you to avoid mailing Linus directly.", `${PATCHES}#select-the-recipients-for-your-patch`);
  const net = has("netdev@vger.kernel.org");
  if (net && !/\b(net|net-next|bpf|bpf-next|iproute2|iproute2-next|ethtool|ethtool-next|nf|nf-next|ipsec|ipsec-next|wireless|wireless-next|RFC)\b/.test(d.prefix)) {
    add("warn", "netdev wants a target tree in the prefix", 'Use "PATCH net" for fixes and "PATCH net-next" for new features. net-next is closed during the merge window.', `${NETDEV}#indicating-target-tree`);
  }
  if (netNext && !netNext.open && forNetNext(d.prefix)) {
    add("warn", "net-next is closed", `${netNext.note ? `${netNext.note.replace(/\.$/, "")}. ` : ""}netdev asks not to send new features until it reopens. Send this later, or as "RFC net-next" if you only want comments.`, `${NETDEV}#git-trees-and-patch-flow`);
  }
  if (/\bnet$/.test(d.prefix.trim()) && !d.patches.some((p) => /^Fixes:/m.test(p.body))) add("warn", 'A series for "net" needs Fixes tags', "netdev requires one on every fix.", NETDEV);

  if (d.version > 1) {
    const text = [d.cover.enabled ? d.cover.blurb : "", ...d.patches.map((p) => p.notes)].join("\n");
    const respond = `${PATCHES}#respond-to-review-comments`;
    if (!/change|v\d/i.test(text)) add("warn", `v${d.version} has no changelog`, "Reviewers want to know what changed since the last version, and which comments you did not act on and why.", respond);
    else if (/^Changes in v\d+:\n-\s*(\n\s*\n|$)/m.test(text)) add("warn", "The changelog is still empty", "List what changed since the last version, and which comments you did not act on and why.", respond);
    if (/RESEND/i.test(d.prefix)) add("warn", "RESEND with a new version number", "RESEND is only for posting the same patches again, unchanged.", `${PATCHES}#don-t-get-discouraged-or-impatient`);
  }
  if (d.context) {
    const age = (now - d.context.date) / DAY;
    if (age < 1) add("warn", `The last version went out ${age * 24 < 1 ? "less than an hour" : plural(Math.floor(age * 24), "hour")} ago`, "Give reviewers in every time zone a chance to answer. netdev asks for at least 24 hours between versions.", `${NETDEV}#resending-after-review`);
    const absent = d.context.reviewers.filter((r) => !has(r));
    if (absent.length) add("warn", `${absent.length === 1 ? `${absent[0]} commented` : `${absent.length} people who commented are`} ${absent.length === 1 ? "before and is " : ""}not in Cc`, `Everyone who reviewed the last version should get the next one.${absent.length > 1 ? ` Missing: ${absent.join(", ")}` : ""}`, `${PATCHES}#respond-to-review-comments`);
    for (const [i, p] of d.patches.entries()) {
      const lost = (d.context.tags.find((t) => t.title === p.title)?.tags ?? []).filter((t) => !p.body.toLowerCase().includes(t.toLowerCase()));
      if (lost.length) add("warn", `Patch ${i + 1} is missing ${plural(lost.length, "tag")} from the last version`, `Add ${lost.join("; ")} to the commit. If the patch changed a lot, leave them out and say so in the notes.`, `${PATCHES}#using-reported-by-tested-by-reviewed-by-suggested-by-and-fixes`);
    }
  }
  if (d.checkpatch?.some((c) => / ERROR: /.test(c))) add("warn", "checkpatch reports errors", "Fix them, or be ready to explain why the code is better as it is.", `${PATCHES}#style-check-your-changes`);
  else if (!d.checkpatch && d.repo) add("tip", "checkpatch has not been run", "It catches style problems reviewers would otherwise have to point out.", `${PATCHES}#style-check-your-changes`);
  return sorted(out);
}

export function lintAccount(a: Account): Issue[] {
  const out: Issue[] = [];
  const local = /^(localhost|127\.|\[?::1|192\.168\.|10\.)/;
  for (const [s, what] of [[a.smtp, "sending"], [a.imap, "receiving"]] as const) {
    if (s?.host && s.security === "none" && !local.test(s.host)) out.push({ level: "warn", text: `Your password is sent unencrypted when ${what}`, why: "Anyone on the network path can read it. Choose TLS or STARTTLS." });
  }
  if (NOREPLY.test(a.email)) out.push({ level: "warn", text: "This address cannot receive replies", why: "Reviewers answer by mail, so use an address you read." });
  if (a.name.trim() && a.name.includes("@")) out.push({ level: "warn", text: "Name looks like an email address", why: "Kernel patches need a known identity. Use the name from your Signed-off-by.", link: `${PATCHES}#sign-your-work-the-developer-s-certificate-of-origin` });
  if (a.signature.split("\n").length > 4) out.push({ level: "tip", text: "Your signature is long", why: "Four lines or fewer is the long-standing convention on lists." });
  if (CONFIDENTIAL.test(a.signature)) out.push(confidential);
  return out;
}

/** What to do next on a series you sent. */
export function threadHints(items: Item[], now = Date.now()): Issue[] {
  const patches = items.filter((i) => i.s.isPatch && !i.s.isReply);
  const version = Math.max(...patches.map((p) => p.s.version));
  const series = patches.filter((p) => p.s.version === version);
  if (!series.length || !series.every((p) => p.m.mine)) return [];
  const posted = Math.max(...series.map((p) => p.m.date));
  const replies = items.filter((i) => i.s.isReply && !i.m.mine && i.m.date >= Math.min(...series.map((p) => p.m.date)));
  if (replies.some((r) => /patchwork-bot/.test(r.m.from.address))) return [];
  const age = (now - posted) / DAY;
  const wait = `${PATCHES}#don-t-get-discouraged-or-impatient`;
  if (!replies.length) {
    if (age < 7) return [{ level: "tip", text: `No replies yet, sent ${days(age)} ago`, why: "Two to three weeks is normal. Wait at least a week before asking, and longer during the merge window.", link: wait }];
    if (age < 14) return [{ level: "tip", text: `No replies after ${days(age)}`, why: "You can now reply to your own series and politely ask about its status. A bare \"ping\" is considered rude.", link: wait }];
    return [{ level: "tip", text: `No replies after ${days(age)}`, why: "Check that the right maintainers were included, then send it again unchanged with RESEND in the prefix, or ask about its status.", link: wait }];
  }
  const answered = new Set(items.filter((i) => i.m.mine).map((i) => i.m.inReplyTo));
  const open = replies.filter((r) => {
    if (answered.has(r.m.id)) return false;
    const own = (r.m.body ?? "").split(/^-- $/m)[0].split("\n").filter((l) => l.trim() && !isQuote(l) && !/wrote:\s*$/.test(l) && !findTrailers(l).length);
    const tagged = r.m.trailers.some((t) => REVIEW_TRAILERS.includes(t.key) && t.key !== "Nacked-by");
    return own.length > (tagged ? 3 : 0);
  });
  if (!open.length) return [];
  return [{ level: "tip", text: `${plural(open.length, "review comment")} without an answer from you`, why: "Answer every comment, even if only to say you will change it. Reviewers who are ignored stop reviewing.", link: `${PATCHES}#respond-to-review-comments`, messageId: open[0].m.id }];
}

