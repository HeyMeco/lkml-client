import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.LKML_CLIENT_HOME = mkdtempSync(join(tmpdir(), "lkml-test-"));
const { kernelTest } = await import("../server/kernel.ts");
const { dropImapThreads, saveMessage, threadMessages } = await import("../server/db.ts");
const to = (...a: string[]) => a.map((address) => ({ name: "", address }));
const groups = ["org.kernel.vger.linux-kernel", "org.kernel.vger.git", "org.osuosl.intel-wired-lan", "org.nongnu.qemu-devel", "org.infradead.lists.linux-nvme"];

test("only kernel lists count", () => {
  const k = kernelTest(groups, ["mine@lists.example.org"]);
  for (const a of ["Linux-Kernel@vger.kernel.org", "intel-wired-lan@lists.osuosl.org", "linux-nvme@lists.infradead.org", "mine@lists.example.org"]) assert.ok(k(to(a)), a);
  for (const a of ["git@vger.kernel.org", "qemu-devel@nongnu.org", "news@lists.shop.com", "x@googlegroups.com", "friend@gmail.com"]) assert.ok(!k(to(a)), a);
  assert.ok(k([], " LKML <linux-kernel.vger.kernel.org>"));
  assert.ok(!k(to("me@x.org"), "<promo.lists.shop.com>"));
});

test("works before the list of lists is downloaded", () => {
  const k = kernelTest([], []);
  assert.ok(k(to("netdev@vger.kernel.org")) && !k(to("news@lists.shop.com")));
});

test("other mail stored by the old filter is dropped, whole kernel threads stay", () => {
  const msg = (id: string, addr: string, refs: string[] = []) => ({ id, subject: id, from: to("o@x.org")[0], to: to(addr), cc: [], replyTo: [], date: 1, inReplyTo: refs[0] ?? null, refs, body: "b", trailers: [], attachments: [], raw: null });
  saveMessage(msg("k", "linux-kernel@vger.kernel.org"), { imap: true });
  saveMessage(msg("k2", "me@x.org", ["k"]), { imap: true });
  saveMessage(msg("shop", "news@lists.shop.com"), { imap: true });
  const k = kernelTest(groups, []);
  dropImapThreads((to) => k(to));
  assert.deepEqual([threadMessages("k").length, threadMessages("shop").length], [2, 0]);
});
