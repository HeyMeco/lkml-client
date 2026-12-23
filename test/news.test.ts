import assert from "node:assert/strict";
import { test } from "node:test";
import { lintReply, newsIssues } from "../shared/lint.ts";
import { firstRelease, newerVersion, patchMerged, searchFor, statusLabel, upstreamCommit } from "../shared/news.ts";
import { isStable, parseSubject } from "../shared/subject.ts";

const mail = (subject: string, day: number, name = "A Dev", body: string | null = null) => ({ id: `${day}@x`, subject, from: { name, address: `${name[0].toLowerCase()}@x.org` }, date: day * 86_400_000, body });
const series = (...mails: ReturnType<typeof mail>[]) => mails.map((m) => ({ m, s: parseSubject(m.subject) }));
const TITLE = "media: venus: vdec: restrict EOS addr quirk";

test("stable prefixes", () => {
  for (const p of ["PATCH 6.18", "PATCH 6.6.y", "PATCH 5.10/5.15", "PATCH AUTOSEL 6.18-6.12"]) assert.ok(isStable(p), p);
  for (const p of ["PATCH", "PATCH net-next", "PATCH RFC", "PATCH bpf"]) assert.ok(!isStable(p), p);
});

test("finds the latest version of the same patch", () => {
  const v2 = series(mail(`[PATCH v2] ${TITLE}`, 10));
  const found = [mail(`[PATCH] ${TITLE}`, 5), mail(`[PATCH v2] ${TITLE}`, 10), mail(`[PATCH v3] ${TITLE}`, 12), mail(`[PATCH v4 2/3] ${TITLE}`, 20), mail(`Re: [PATCH v5] ${TITLE}`, 21), mail(`[PATCH 6.6.y v9] ${TITLE}`, 22), mail(`[PATCH v7] ${TITLE} on SM8250`, 23)];
  assert.deepEqual(newerVersion(v2, found), { id: "20@x", version: 4, date: 20 * 86_400_000 });
  assert.equal(newerVersion(v2, found.slice(0, 2)), null);
  assert.equal(newerVersion(series(mail("[PATCH] Fix typo", 1)), [mail("[PATCH v2] Fix typo", 3, "Someone")]), null);
  assert.equal(newerVersion(series(mail(`[PATCH] ${TITLE}`, 1)), [mail(`[PATCH v2] ${TITLE}`, 3, "Someone")])?.version, 2);
});

test("a change-id follows a renamed series", () => {
  const v1 = series(mail("[PATCH 0/2] Old name", 1, "A Dev", "Hi\n---\nchange-id: 20251121-venus-vp9-fix-1ff602724c02\n"), mail("[PATCH 1/2] first", 1));
  assert.equal(searchFor(v1), '(s:"Old name" OR s:"first" OR b:"20251121-venus-vp9-fix-1ff602724c02") NOT s:Re');
  assert.equal(newerVersion(v1, [mail("[PATCH v2 0/2] New name", 4, "A Dev via B4 Relay")])?.version, 2);
  assert.equal(newerVersion(series(mail("[PATCH] Old name", 1)), [mail("[PATCH v2] New name", 4)]), null);
});

test("stable mails show that a patch was merged", () => {
  const p = series(mail(`[PATCH v2] ${TITLE}`, 10));
  assert.equal(patchMerged(p, [mail(`[PATCH 6.18 565/752] ${TITLE}`, 90, "Sasha"), mail(`FAILED: Patch "${TITLE}" failed to apply to 6.6-stable tree`, 91, "Sasha")])?.id, "90@x");
  assert.equal(patchMerged(p, [mail(`FAILED: patch "[PATCH] other" failed to apply to 6.6-stable tree`, 91), mail(`[PATCH v3] ${TITLE}`, 92)]), null);
  assert.equal(patchMerged(p, [mail(`FAILED: patch "[PATCH] ${TITLE}" failed to apply to 6.6-stable tree`, 93)])?.id, "93@x");
  assert.equal(patchMerged(series(mail("[PATCH 1/2] one", 1), mail("[PATCH 2/2] two", 1)), [mail("[PATCH 6.6 1/9] one", 9)])?.title, "one");
});

test("replies mention news, or else the age of the mail", () => {
  const draft = { kind: "reply", id: "1", updated: 0, from: "", to: "l@vger.kernel.org", cc: "", subject: "Re: x", body: "> a\n\nok then", inReplyTo: "a", refs: [], threadId: "a", context: { date: 0, mine: false, recipients: [] } } as const;
  const texts = (day: number, news = null as Parameters<typeof newsIssues>[0]) => lintReply({ ...draft, refs: [], context: { ...draft.context, recipients: [] } }, day * 86_400_000, news).map((i) => i.text);
  assert.deepEqual(texts(30), []);
  assert.deepEqual(texts(400), ["The mail you are answering is 13 months old"]);
  assert.deepEqual(texts(400, { checked: 0, version: 1, applied: false, newer: { id: "b", version: 3, date: Date.UTC(2026, 11, 9, 12) }, merged: null }), ["v3 of this patch was posted on 9 December 2026"]);
});

test("a merged patch names its mainline release, not the kernels it was backported to", async () => {
  const p = series(mail(`[PATCH] ${TITLE}`, 10));
  const m = patchMerged(p, [mail(`[PATCH 6.18 1/9] ${TITLE}`, 91), mail(`[PATCH 6.6.y] ${TITLE}`, 92), mail(`[PATCH AUTOSEL 6.19-5.10] ${TITLE}`, 90)]);
  assert.deepEqual(m?.backports, ["6.6", "6.18"]);
  const sha = "63c072e2937e6c9995df1b6a28523ed2ae68d364";
  for (const body of [`x\n\n[ Upstream commit ${sha} ]\n`, `commit ${sha} upstream.`, `hi\nFrom ${sha} Mon Sep 17 00:00:00 2001`]) assert.equal(upstreamCommit(body), sha);
  assert.equal(upstreamCommit(`Fixes: ${sha}`), null);
  const tag = (version: string, date: string, rc: number | null = null) => ({ version, rc, date, announcement: null });
  const tags = [tag("6.18", "2025-11-30"), tag("6.19", "2026-02-08"), tag("7.0", "2026-04-12"), tag("7.1", "2026-05-01", 1)];
  const posted = Date.parse("2026-01-05");
  assert.equal(await firstRelease(posted, tags, async (t) => t === "v7.0"), "7.0");
  assert.equal(await firstRelease(posted, tags, async () => false), "7.1");
  assert.equal(await firstRelease(Date.parse("2025-01-01"), tags, async () => true), null);
  assert.equal(statusLabel({ status: "merged", release: "7.0" }), "merged in 7.0");
  assert.equal(statusLabel({ status: "merged", release: null }), "merged");
});
