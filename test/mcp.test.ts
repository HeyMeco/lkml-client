import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { claudeCommand, clientConfig } from "../shared/mcp.ts";
import type { ReplyDraft, SeriesDraft } from "../shared/types.ts";

// This process plays the running app: both open the same database at once.
const home = mkdtempSync(join(tmpdir(), "lkml-test-"));
process.env.LKML_CLIENT_HOME = join(home, "data");
const db = await import("../server/db.ts");
const { parseMessage } = await import("../server/parse.ts");
const repo = join(home, "repo");
const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=Me", "-c", "user.email=me@example.org", "-c", "commit.gpgsign=false", ...a], { cwd: repo, encoding: "utf8" });
const client = new Client({ name: "test", version: "1" });

const PATCH = `Fix it.

Signed-off-by: Me <me@example.org>
---
diff --git a/k.c b/k.c
--- a/k.c
+++ b/k.c
@@ -1,3 +1,3 @@
 	a();
-	b();
+	c();
 	d();
`;
const add = async (id: string, from: string, subject: string, body: string, parent?: string) =>
  db.saveMessage((await parseMessage(Buffer.from(`From: ${from}\nTo: linux-kernel@vger.kernel.org\nCc: Me <me@example.org>\nSubject: ${subject}\nMessage-ID: <${id}>\nDate: Tue, 22 Dec 2026 10:00:00 +0000\n${parent ? `In-Reply-To: <${parent}>\n` : ""}\n${body}`)))!);
async function call(name: string, args: Record<string, unknown>): Promise<{ text: string; error: boolean }> {
  const r = await client.callTool({ name, arguments: args });
  return { text: (r.content as { text: string }[])[0].text, error: !!r.isError };
}

before(async () => {
  const server = { host: "127.0.0.1", port: 1, security: "none" as const, user: "" };
  db.setKv("account", { name: "Me", email: "me@example.org", aliases: [], signature: "", smtp: server, imap: null });
  await add("p@x", "Me <me@example.org>", "[PATCH net] net: fix it", PATCH);
  await add("r@x", "Rev <rev@example.org>", "Re: [PATCH net] net: fix it", "On x, Me wrote:\n> -\tb();\n> +\tc();\n\nWhy c()?\n\nReviewed-by: Rev <rev@example.org>\n", "p@x");
  await add("q@x", "Dev <dev@example.org>", "[PATCH] mm: other", PATCH);
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  writeFileSync(join(repo, "a"), "1\n"), git("add", "."), git("commit", "-qm", "base");
  writeFileSync(join(repo, "a"), "2\n"), git("commit", "-qasm", "net: fix it");
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dirname, "../server/mcp.ts")], env: { ...process.env, LKML_CLIENT_HOME: join(home, "data"), LKML_SECRETS: "file" } as Record<string, string> }));
});
after(async () => {
  await client.close();
  db.close();
  rmSync(home, { recursive: true, force: true });
});

test("no tool can send mail", async () => {
  const names = (await client.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["draft_reply", "draft_series", "follow_thread", "get_message", "get_review_comments", "get_thread", "list_drafts", "list_threads", "refresh", "search_lore"]);
});

test("reads submissions, threads and located review comments", async () => {
  const subs = await call("list_threads", { view: "submissions" });
  assert.match(subs.text, /net: fix it[\s\S]*1 reviewed-by \| reviewed[\s\S]*id: p@x/);
  assert.match((await call("get_thread", { id: "https://lore.kernel.org/all/r@x/" })).text, /2 messages[\s\S]*the user[\s\S]* {2}- Re: .*\n.*Rev \| Reviewed-by \| id: r@x/);
  assert.match((await call("get_message", { id: "p@x" })).text, /\+\tc\(\);/);
  const c = await call("get_review_comments", { id: "p@x" });
  assert.match(c.text, /### k\.c:2 \| Rev[\s\S]*> \+\tc\(\);\nWhy c\(\)\?/);
  assert.match((await call("get_review_comments", { id: "p@x", patch: 0 })).text, /No review comments/);
  await add("long@x", "Dev <dev@example.org>", "long", "0123456789\n".repeat(5000));
  const first = (await call("get_message", { id: "long@x" })).text;
  assert.match(first, /Continue with offset 40000 of/);
  assert.ok(!(await call("get_message", { id: "long@x", offset: 40000 })).text.includes("[Cut."));
  assert.ok(db.threadMessages("p@x").some((m) => !m.read), "an agent reading mail must not mark it read for the user");
});

test("drafts an interleaved reply from quoted lines", async () => {
  const r = await call("draft_reply", { id: "q@x", comments: [{ quote: "c();", text: "Is this safe?" }] });
  assert.ok(!r.error, r.text);
  const d = db.listDrafts()[0] as ReplyDraft;
  assert.match(d.body, /> \+\tc\(\);\n\nIs this safe\?/);
  assert.deepEqual([d.to, d.cc, d.inReplyTo], ["Dev <dev@example.org>", "linux-kernel@vger.kernel.org", "q@x"]);
  assert.match((await call("draft_reply", { id: "q@x", comments: [{ quote: "nope", text: "x" }] })).text, /no line matching/);
  assert.ok((await call("draft_reply", { id: "q@x" })).error);
  assert.equal(db.listDrafts().length, 1);
});

test("drafts v2 of a series", async () => {
  const r = await call("draft_series", { repo, range: "HEAD~1..HEAD", previous: "p@x", notes: ["v2: explain c()"] });
  assert.ok(!r.error, r.text);
  assert.match(r.text, /\[PATCH net v2\] net: fix it/);
  const d = db.listDrafts().find((x): x is SeriesDraft => x.kind === "series")!;
  assert.deepEqual([d.version, d.previous, d.patches[0].notes, d.cover.enabled, d.to], [2, "p@x", "v2: explain c()", false, "linux-kernel@vger.kernel.org"]);
  assert.match((await call("list_drafts", { id: d.id })).text, /---\nv2: explain c\(\)/);
});

test("access set in the app applies to a connected assistant", async () => {
  const drafts = db.listDrafts().length;
  const reply = { id: "q@x", body: "> x\n\nHi" };
  db.setKv("mcp", "read");
  assert.ok(!(await call("get_message", { id: "p@x" })).error);
  assert.ok(!(await call("refresh", { view: "following" })).text.includes("read only"));
  for (const [name, args] of [["draft_reply", reply], ["draft_series", { repo, range: "HEAD~1..HEAD" }], ["follow_thread", { id: "q@x" }]] as const) {
    const r = await call(name, args);
    assert.ok(r.error && /read only/.test(r.text), name);
  }
  db.setKv("mcp", "off");
  for (const [name, args] of [["get_message", { id: "p@x" }], ["list_drafts", {}], ["refresh", { view: "following" }]] as const) {
    const r = await call(name, args);
    assert.ok(r.error && /turned off/.test(r.text), name);
  }
  assert.equal(db.listDrafts().length, drafts);
  assert.equal(db.threadMeta("q@x").followed, false);
  db.setKv("mcp", "draft");
  assert.ok(!(await call("draft_reply", reply)).error);
});

test("setup text quotes paths and names a moved mail store", () => {
  const setup = { command: "/Applications/LKML Client.app/x", args: ["--mcp"], env: { LKML_CLIENT_HOME: "/my mail" } };
  assert.equal(claudeCommand(setup), 'claude mcp add --scope user lkml -e "LKML_CLIENT_HOME=/my mail" -- "/Applications/LKML Client.app/x" --mcp');
  assert.equal(claudeCommand({ command: "node", args: ["/a/mcp.ts"], env: {} }), "claude mcp add --scope user lkml -- node /a/mcp.ts");
  assert.deepEqual(JSON.parse(clientConfig(setup)).mcpServers.lkml, setup);
});
