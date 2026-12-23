import assert from "node:assert/strict";
import { test } from "node:test";
import { formatAddrs, parseAddrs } from "../shared/address.ts";
import { intraline, parseDiff } from "../shared/diff.ts";
import { lintReply } from "../shared/lint.ts";
import { buildReview, findTrailers, mapReply, quoteAll, trimQuotes, wrapText } from "../shared/quote.ts";
import { parseSubject, patchSubject, replySubject } from "../shared/subject.ts";

const PATCH = `Fix the thing.

Signed-off-by: A Dev <a@x.org>
---
 kernel/a.c | 5 +++--
 1 file changed, 3 insertions(+), 2 deletions(-)

diff --git a/kernel/a.c b/kernel/a.c
index 111..222 100644
--- a/kernel/a.c
+++ b/kernel/a.c
@@ -10,6 +10,7 @@ static int foo(void)
 	int ret;
 
 	ret = bar();
-	if (ret)
+	if (ret < 0)
+		pr_err("bar failed\\n");
 		return ret;
 	return 0;
@@ -40,3 +41,3 @@ static int baz(void)
 	a();
-	b();
+	c();
 	d();
-- 
2.43.0`;
const msg = { from: { name: "A Dev", address: "a@x.org" }, date: Date.UTC(2026, 11, 22, 9, 5), body: PATCH };
const at = (needle: string) => PATCH.split("\n").findIndex((l) => l.includes(needle));

test("subjects", () => {
  const s = parseSubject("Re: [PATCH net-next v3 02/10] net: fix it");
  assert.deepEqual([s.isReply, s.isPatch, s.version, s.index, s.total, s.prefix, s.title], [true, true, 3, 2, 10, "PATCH net-next", "net: fix it"]);
  assert.equal(parseSubject("[PATCH 00/20 v4] x").version, 4);
  assert.equal(parseSubject("[RFC PATCH] x").isRfc, true);
  assert.equal(parseSubject("[GIT PULL] x").isPatch, false);
  assert.equal(replySubject("RE: Re: hi"), "Re: hi");
  assert.equal(patchSubject("PATCH net", 2, 3, 12, "a: b"), "[PATCH net v2 03/12] a: b");
  assert.equal(patchSubject("PATCH", 1, 1, 1, "a: b"), "[PATCH] a: b");
});

test("diff parsing keeps line numbers and ignores the signature", () => {
  const [f, ...rest] = parseDiff(PATCH);
  assert.equal(rest.length, 0);
  assert.deepEqual([f.path, f.added, f.deleted, f.hunks.length], ["kernel/a.c", 3, 2, 2]);
  assert.equal(f.hunks[0].lines.find((l) => l.text.includes("ret < 0"))?.newNo, 13);
  assert.equal(f.hunks[1].lines.length, 4);
  for (const h of f.hunks) for (const l of h.lines) assert.equal(PATCH.split("\n")[l.at].slice(1), l.text);
});

test("new, deleted, renamed and binary files", () => {
  const files = parseDiff(`diff --git a/n b/n
new file mode 100644
index 0..1
--- /dev/null
+++ b/n
@@ -0,0 +1 @@
+x
diff --git a/o b/o
deleted file mode 100644
--- a/o
+++ /dev/null
@@ -1 +0,0 @@
-x
diff --git a/p b/q
similarity index 100%
rename from p
rename to q
diff --git a/i.png b/i.png
index 1..2 100644
Binary files a/i.png and b/i.png differ`);
  assert.deepEqual(files.map((f) => [f.path, f.status, f.binary]), [["n", "added", false], ["o", "deleted", false], ["q", "renamed", false], ["i.png", "modified", true]]);
});

test("a review quotes only what it needs, and maps back to the same lines", () => {
  const a = at("pr_err");
  const b = at("c();");
  const reply = buildReview(msg, [{ start: b, end: b, text: "Why c()?" }, { start: a, end: a, text: "Too noisy." }]);
  assert.match(reply, /^On Tue, Dec 22, 2026 at 09:05 UTC, A Dev wrote:\n/);
  assert.match(reply, /> diff --git a\/kernel\/a.c/);
  assert.ok(reply.indexOf("Too noisy.") < reply.indexOf("Why c()?"));
  assert.ok(!reply.includes("Signed-off-by"));
  const mapped = mapReply(PATCH, reply);
  assert.deepEqual(mapped.comments, [{ line: a, text: "Too noisy." }, { line: b, text: "Why c()?" }]);
});

test("nested replies stay attached to the patch line", () => {
  const line = at("pr_err");
  const first = buildReview(msg, [{ start: line, end: line, text: "Too noisy, please use the debug variant." }]);
  const m1 = mapReply(PATCH, first);
  const second = `On Wed, B wrote:\n${first.trimEnd().split("\n").map((l) => (l ? (l.startsWith(">") ? `>${l}` : `> ${l}`) : ">")).join("\n")}\n\nWill do.\n`;
  assert.deepEqual(mapReply(first, second, m1.lines).comments, [{ line, text: "Will do." }]);
});

test("quoting, trimming and wrapping", () => {
  const q = quoteAll(msg);
  assert.ok(!q.includes("2.43.0"));
  assert.ok(q.includes("\n>\n"));
  const long = Array.from({ length: 40 }, (_, i) => `> l${i}`).join("\n");
  assert.equal(trimQuotes(`${long}\n\nok\n\n> tail\n> tail2\n`, 2), "> [...]\n> l38\n> l39\n\nok\n");
  const fresh = `On x, A wrote:\n${long}\n\n\n-- \nMe\n`;
  assert.equal(trimQuotes(fresh), fresh);
  assert.equal(trimQuotes("On x, A wrote:\n> a\n\nok\n\n> b\n\n-- \nMe\n"), "On x, A wrote:\n> a\n\nok\n\n-- \nMe\n");
  const text = "word ".repeat(30).trim();
  const wrapped = wrapText(`> ${text}\n\n${text}\n\n\tcode ${text}`);
  assert.ok(wrapped.startsWith(`> ${text}\n`));
  assert.ok(wrapped.endsWith(`\tcode ${text}`));
  assert.ok(wrapped.split("\n").slice(2, -2).every((l) => l.length <= 72));
});

test("trailers skip quoted text and diffs", () => {
  assert.deepEqual(findTrailers("> Acked-by: X <x@x>\nReviewed-by: Y <y@y>\n---\nTested-by: Z <z@z>"), [{ key: "Reviewed-by", value: "Y <y@y>" }]);
});

test("addresses", () => {
  const text = `"Doe, Jane" <j@x.org>, Bob <b@x.org>, plain@x.org`;
  assert.deepEqual(parseAddrs(text).map((a) => a.name), ["Doe, Jane", "Bob", ""]);
  assert.equal(formatAddrs(parseAddrs(text)), text);
});

test("lint flags top posting", () => {
  const base = { kind: "reply" as const, id: "", updated: 0, from: "", to: "linux-kernel@vger.kernel.org", cc: "", subject: "Re: x", inReplyTo: null, refs: [], threadId: null };
  assert.ok(lintReply({ ...base, body: "Sounds good\n\nOn x, y wrote:\n> hi" }).some((i) => /top-posting/.test(i.text)));
  assert.deepEqual(lintReply({ ...base, body: "On x, y wrote:\n> hi\n\nSounds good" }), []);
});

test("intraline", () => {
  assert.deepEqual(intraline("if (ret)", "if (ret < 0)"), { a: [7, 7], b: [7, 11] });
  assert.equal(intraline("abc", "xyz"), null);
});
