import assert from "node:assert/strict";
import { test } from "node:test";
import { lintAccount, lintReply, lintSeries, threadHints, type Issue } from "../shared/lint.ts";
import { order, previousVersion } from "../shared/thread.ts";
import type { Message, ReplyDraft, SeriesDraft } from "../shared/types.ts";

const NOW = Date.UTC(2026, 11, 22);
const DAY = 86_400_000;
const has = (list: Issue[], re: RegExp) => list.some((i) => re.test(i.text));
const DIFF = "---\ndiff --git a/a.c b/a.c\n--- a/a.c\n+++ b/a.c\n@@ -1 +1 @@\n-a\n+b\n";
const LOG = "The lock is leaked on error. Release it.\n\nFixes: 54a4f0239f2e (\"foo: add bar\")\nCc: stable@vger.kernel.org\nSigned-off-by: Me <me@x.org>\n";
const patch = (title = "foo: Fix lock leak", body = LOG + DIFF) => ({ author: { name: "Me", address: "me@x.org" }, title, body, notes: "" });
const series = (p: Partial<SeriesDraft> = {}): SeriesDraft => ({
  kind: "series", id: "s", updated: 0, from: "me@x.org", to: "Maint <m@x.org>", cc: "linux-kernel@vger.kernel.org", repo: "", range: "", prefix: "PATCH", version: 1,
  cover: { enabled: false, title: "", blurb: "", stats: "" }, patches: [patch()], previous: null, sent: 0, total: 0, ...p,
});
const reply = (body: string, p: Partial<ReplyDraft> = {}): ReplyDraft => ({ kind: "reply", id: "r", updated: 0, from: "", to: "a@x.org", cc: "linux-kernel@vger.kernel.org", subject: "Re: x", body, inReplyTo: "p", refs: [], threadId: null, ...p });
const Q = "On x, A wrote:\n> why?\n\n";

test("a good patch and a good reply raise nothing", () => {
  assert.deepEqual(lintSeries(series(), NOW), []);
  assert.deepEqual(lintReply(reply(`${Q}Because it is needed.`), NOW), []);
});

test("commit rules", () => {
  const check = (title: string, body: string, re: RegExp) => assert.ok(has(lintSeries(series({ patches: [patch(title, body + DIFF)] }), NOW), re), String(re));
  check("foo: Fixed lock leak", LOG, /"Fixed"/);
  check("Fix lock leak", LOG, /subsystem prefix/);
  check("foo: Fix x", LOG.replace("54a4f0239f2e", "54a4f02"), /malformed Fixes/i);
  check("foo: Fix x", LOG.replace("Cc: stable@vger.kernel.org\n", ""), /not tagged for stable/i);
  check("foo: Fix x", `Reported-by: R <r@x.org>\n${LOG}`, /without a Closes/i);
  check("foo: Fix x", LOG.replace("Signed-off", "Co-developed-by: C <c@x.org>\nSigned-off"), /Co-developed-by/);
  check("foo: Fix x", "Signed-off-by: Me <me@x.org>\n", /no commit message/i);
  check("foo: Fix x", `This patch fixes it.\n${LOG}`, /"this patch"/i);
  const bad = lintSeries(series({ patches: [patch("foo: Fix x", LOG + DIFF.replace("+b", "+<<<<<<< HEAD"))] }), NOW);
  assert.equal(bad[0].level, "error");
});

test("the same problem in several patches is one line", () => {
  const list = lintSeries(series({ patches: [patch("foo: Added a"), patch(), patch("foo: Added b")], cover: { enabled: true, title: "t", blurb: "b", stats: "" } }), NOW);
  assert.deepEqual(list.map((i) => i.text), ['Patch 1, 3: subject says "Added"']);
});

test("recipient rules", () => {
  assert.ok(has(lintSeries(series({ to: "" }), NOW), /No maintainer/));
  assert.ok(has(lintSeries(series({ cc: "netdev@vger.kernel.org" }), NOW), /target tree/));
  assert.ok(!has(lintSeries(series({ cc: "netdev@vger.kernel.org", prefix: "PATCH net-next" }), NOW), /target tree/));
});

test("net-next is closed during the merge window", () => {
  const check = (prefix: string, open: boolean) => has(lintSeries(series({ cc: "netdev@vger.kernel.org", prefix }), NOW, { open, note: "", checked: NOW }), /net-next is closed/);
  assert.deepEqual([check("PATCH net-next", false), check("PATCH net-next", true), check("PATCH net", false), check("PATCH RFC net-next", false), check("PATCH bpf-next", false)], [true, false, false, false, false]);
});

const msg = (id: string, p: Partial<Message>): Message => ({ id, threadId: "p", subject: "[PATCH] foo: Fix lock leak", from: { name: "", address: "me@x.org" }, to: [], cc: [], replyTo: [], date: NOW - 3 * DAY, inReplyTo: null, refs: [], body: "", trailers: [], attachments: [], read: true, mine: true, ...p });
const review = msg("r", { subject: "Re: [PATCH] foo: Fix lock leak", from: { name: "R", address: "rev@x.org" }, mine: false, date: NOW - 2 * DAY, inReplyTo: "p", body: "On x, Me wrote:\n> a\n\nWhy?\n\nReviewed-by: R <rev@x.org>", trailers: [{ key: "Reviewed-by", value: "R <rev@x.org>" }] });

test("next version keeps tags, reviewers and pace", () => {
  const context = previousVersion(order([msg("p", {}), review]), 1);
  assert.deepEqual(context, { date: NOW - 3 * DAY, reviewers: ["rev@x.org"], tags: [{ title: "foo: Fix lock leak", tags: ["Reviewed-by: R <rev@x.org>"] }] });
  const list = lintSeries(series({ version: 2, context: { ...context, date: NOW - 3_600_000 } }), NOW);
  for (const re of [/no changelog/, /1 hour ago/, /rev@x.org commented/, /missing 1 tag/]) assert.ok(has(list, re), String(re));
});

test("reply etiquette", () => {
  const ctx = { date: NOW - 2 * DAY, mine: true, recipients: ["a@x.org", "gone@x.org", "linux-kernel@vger.kernel.org"] };
  const list = lintReply(reply(`${Q}Gentle ping`, { context: ctx }), NOW);
  for (const re of [/only a ping/, /2 days ago/, /gone@x.org was dropped/]) assert.ok(has(list, re), String(re));
  assert.ok(has(lintReply(reply(`${Q}LGTM, thanks!`), NOW), /Use a tag/));
  assert.ok(has(lintReply(reply(`${Q}Reviewed-By: me`), NOW), /not be recognised/));
  assert.ok(!has(lintReply(reply(`${Q}Reviewed-by: Me <me@x.org>`), NOW), /recognised/));
  assert.equal(lintReply(reply(`${Q}ok then\n\n${"> tail\n".repeat(8)}`), NOW)[0].fix, "trim");
});

test("hints on series you sent", () => {
  const one = (d: number) => threadHints(order([msg("p", { date: NOW - d * DAY })]), NOW)[0]?.text;
  assert.match(one(2), /sent 2 days ago/);
  assert.match(one(20), /No replies after 20 days/);
  assert.match(threadHints(order([msg("p", {}), review]), NOW).map((h) => h.text).join() || "none", /none|1 review comment/);
  const question = { ...review, trailers: [], body: "> a\n\nWhy?" };
  assert.equal(threadHints(order([msg("p", {}), question]), NOW)[0].messageId, "r");
  const answer = msg("a", { subject: review.subject, inReplyTo: "r", date: NOW });
  assert.deepEqual(threadHints(order([msg("p", {}), question, answer]), NOW), []);
  assert.deepEqual(threadHints(order([msg("p", { mine: false })]), NOW), []);
});

test("account warnings", () => {
  const smtp = { host: "mail.x.org", port: 25, security: "none" as const, user: "" };
  assert.ok(has(lintAccount({ name: "Me", email: "me@x.org", aliases: [], signature: "", smtp, imap: null }), /unencrypted/));
});
