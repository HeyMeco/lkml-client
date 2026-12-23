import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { nextVersion, releaseCycle } from "../shared/cycle.ts";

process.env.LKML_CLIENT_HOME = mkdtempSync(join(tmpdir(), "lkml-test-"));
const { announced, parseEol, parseNetNext, parseTags, supportedKernels } = await import("../server/cycle.ts");

const row = (tag: string, date: string) =>
  `<tr><td><a href='/pub/scm/linux/kernel/git/torvalds/linux.git/tag/?h=${tag}'>${tag}</a></td><td>Linus Torvalds</td><td colspan='2'><span class='age-days' data-ut='1' title='${date} 16:22:20 -0800'>2 days</span></td></tr>\n`;
const rcs = (n: number) => Array.from({ length: n }, (_, i) => row(`v7.4-rc${i + 1}`, new Date(Date.UTC(2026, 10, 1 + i * 7)).toISOString().slice(0, 10))).join("");
const v73 = row("v7.3", "2026-10-18");
const at = (html: string) => {
  const c = releaseCycle(parseTags(html))!;
  return { ...c, now: c.steps[c.current], next: c.steps[c.current + 1], end: c.steps.at(-1)! };
};

test("a final release opens the next merge window", () => {
  const c = at(row("v7.4", "2026-12-20") + rcs(7) + v73 + row("v2.6.39-rc1", "2011-03-29"));
  assert.deepEqual([c.version, c.now.rc, c.now.start], ["7.5", 0, "2026-12-20"]);
  assert.deepEqual([c.next.rc, c.next.start, c.end.start, c.steps.length], [1, "2027-01-03", "2027-02-21", 9]);
  assert.deepEqual(c.past.map((p) => [p.version, p.opened, p.released, p.rcs]), [["7.4", "2026-10-18", "2026-12-20", 7]]);
});

test("candidates move the estimate along", () => {
  const c = at(rcs(2) + v73);
  assert.deepEqual([c.version, c.now.rc, c.next.rc, c.next.start, c.end.start], ["7.4", 2, 3, "2026-11-15", "2026-12-20"]);
  assert.deepEqual([at(rcs(7) + v73).next.rc, at(rcs(8) + v73).next.start], [null, "2026-12-27"]);
  // A candidate tagged on a Monday does not move the next one off Sunday.
  assert.equal(at(row("v7.4-rc1", "2026-11-02") + v73).next.start, "2026-11-08");
});

test("versions roll over after 19", () => {
  assert.deepEqual([nextVersion("7.4"), nextVersion("6.19")], ["7.5", "7.0"]);
  assert.equal(releaseCycle(parseTags("<html>changed</html>")), null);
});

test("only announcements count", () => {
  assert.deepEqual(["Linux v7.4", "Linux 7.4-rc7", "Re: Linux 7.4", "Linux 7.3.10", "[GIT PULL] Linux 7.4"].map(announced), ["7.4", "7.4-rc7", null, null, null]);
});

test("end of life dates", () => {
  const line = (version: string, eol: string) => `<tr><td>${version}</td>\n<td>Greg Kroah-Hartman &amp; Sasha Levin</td>\n<td>2025-11-30</td>\n<td>${eol}</td>\n</tr>`;
  const eol = parseEol(`<table><tr><th class="head">Version</th></tr>${line("7.3", "Oct, 2028")}${line("6.18", "Dec, 2028")}${line("6.12", "TBD")}</table>`);
  assert.deepEqual([...eol], [["7.3", "2028-10"], ["6.18", "2028-12"]]);
  const release = (moniker: string, version: string, iseol = false) => ({ moniker, version, iseol, released: { isodate: "2026-12-19" } });
  const kernels = supportedKernels([release("mainline", "7.5-rc1"), release("stable", "7.4.1"), release("stable", "7.3.10"), release("longterm", "6.18.70"), release("longterm", "5.15.227", true), release("linux-next", "next-20261221")], eol);
  assert.deepEqual(kernels.map((k) => [k.version, k.longterm, k.latest, k.eol, k.ended]), [
    ["7.4", false, "7.4.1", null, false],
    ["7.3", true, "7.3.10", "2028-10", false],
    ["6.18", true, "6.18.70", "2028-12", false],
    ["5.15", true, "5.15.227", null, true],
  ]);
});

test("net-next status", () => {
  const html = (title: string) => `<html><head><title>${title}</title></head><body><div><img alt="x"></div>\n<p>Closed until <b>January</b> 4th</p></body></html>`;
  assert.deepEqual(parseNetNext(html("net-next is CLOSED")), { open: false, note: "Closed until January 4th" });
  assert.equal(parseNetNext(html("net-next is OPEN"))?.open, true);
  assert.equal(parseNetNext(html("502 Bad Gateway")), null);
});
