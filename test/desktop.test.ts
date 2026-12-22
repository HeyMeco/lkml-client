import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "lkml-test-"));
process.env.LKML_CLIENT_HOME = home;
const db = await import("../server/db.ts");
const { parseMessage } = await import("../server/parse.ts");
after(() => {
  db.close();
  rmSync(home, { recursive: true, force: true });
});

const add = async (id: string, from: string, parent = "", date = new Date()) =>
  db.saveMessage((await parseMessage(Buffer.from(`From: ${from}\nTo: l@vger.kernel.org\nSubject: [PATCH] x\nMessage-ID: <${id}>\nDate: ${date.toUTCString()}\n${parent ? `In-Reply-To: <${parent}>\n` : ""}\nhi\n`)))!);

test("notifications cover new replies in your threads only", async () => {
  const server = { host: "127.0.0.1", port: 1, security: "none" as const, user: "" };
  db.setKv("account", { name: "Me", email: "me@example.org", aliases: [], signature: "", smtp: server, imap: null });
  await add("mine@x", "me@example.org");
  await add("other@x", "dev@example.org");
  await add("followed@x", "dev@example.org");
  db.setThread("followed@x", { followed: true });
  const row = db.lastRow();
  await add("r1@x", "rev@example.org", "mine@x");
  await add("r2@x", "me@example.org", "mine@x");
  await add("r3@x", "rev@example.org", "other@x");
  await add("r4@x", "rev@example.org", "followed@x");
  await add("r5@x", "rev@example.org", "mine@x", new Date(Date.now() - 30 * 86_400_000)); // imported history
  assert.deepEqual(db.newReplies(row).map((r) => r.id).sort(), ["r1@x", "r4@x"]);
  assert.deepEqual(db.newReplies(db.lastRow()), []);
});
