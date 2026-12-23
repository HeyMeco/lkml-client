import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { SMTPServer } from "smtp-server";
import type { Account, SeriesDraft } from "../shared/types.ts";

const home = mkdtempSync(join(tmpdir(), "lkml-test-"));
process.env.LKML_CLIENT_HOME = join(home, "data");
process.env.LKML_PASSWORD = "secret";
const db = await import("../server/db.ts");
const { buildMessage } = await import("../server/build.ts");
const { parseMessage, splitMbox } = await import("../server/parse.ts");
const { loadRange } = await import("../server/git.ts");
const { sendDraft, sendTest } = await import("../server/send.ts");
const { routes } = await import("../server/api.ts");

const got: { rcpt: string[]; raw: Buffer }[] = [];
let failAt = -1;
const start = (hide: boolean) =>
  new SMTPServer({
    disabledCommands: ["STARTTLS"], hide8BITMIME: hide, authOptional: false,
    onAuth: (a, _s, cb) => (a.password === "secret" ? cb(null, { user: "me" }) : cb(new Error("bad password"))),
    onData(stream, session, cb) {
      const parts: Buffer[] = [];
      stream.on("data", (d: Buffer) => parts.push(d));
      stream.on("end", () => {
        if (got.length === failAt) return cb(new Error("try later"));
        got.push({ rcpt: session.envelope.rcptTo.map((r) => r.address), raw: Buffer.concat(parts) });
        cb();
      });
    },
  });
let server = start(false);
const repo = join(home, "repo");
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Zoë Dev", "-c", "user.email=me@example.org", "-c", "commit.gpgsign=false", ...args], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const account = (port: number): Account => ({
  name: "Zoë Dev", email: "me@example.org", aliases: [], signature: "", imap: null,
  smtp: { host: "127.0.0.1", port, security: "none", user: "me" },
});
const listen = () => new Promise<number>((r) => server.listen(0, "127.0.0.1", function (this: any) { r((server.server.address() as { port: number }).port); }));

before(async () => {
  db.setKv("account", account(await listen()));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  writeFileSync(join(repo, "a.c"), "one\n\ttwo   \n\nthree\n");
  git("add", "."), git("commit", "-qm", "base");
  writeFileSync(join(repo, "a.c"), `one\n\ttwo   \n\nthree é ${"x".repeat(200)} = y\nFrom here\n.\n..\n`);
  git("add", "."), git("commit", "-qsm", "sub: first änderung of a title that is quite long so it has to fold somewhere");
  writeFileSync(join(repo, "b.c"), "carriage\r\nreturn  \r\n");
  git("add", "."), git("commit", "-qsm", "sub: second", "--author=Other <other@example.org>");
});
after(() => {
  server.close();
  db.close();
  rmSync(home, { recursive: true, force: true });
});

async function series(id: string): Promise<SeriesDraft> {
  const s = await loadRange(repo, "HEAD~2..HEAD");
  s.patches[0].notes = "v2: reworded";
  return {
    kind: "series", id, updated: 0, from: "me@example.org", to: "Müller, X <m@example.com>".replace("Müller, X", '"Müller, X"'), cc: "linux-kernel@vger.kernel.org",
    repo, range: "HEAD~2..HEAD", prefix: "PATCH net", version: 2, previous: null, sent: 0, total: 0,
    cover: { enabled: true, title: "sub: do things", blurb: "Changes in v2: none", stats: s.coverStats }, patches: s.patches,
  };
}

/** The point of the whole client: what arrives must apply and reproduce the same tree. */
function applies(name: string): void {
  const dir = join(home, name);
  execFileSync("git", ["clone", "-q", repo, dir]);
  const am = (...a: string[]) => execFileSync("git", ["-c", "user.name=M", "-c", "user.email=m@m", "-c", "commit.gpgsign=false", ...a], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  am("reset", "-q", "--hard", "HEAD~2");
  const files = got.slice(1).map((g, i) => {
    const f = join(home, `${name}-${i}.eml`);
    writeFileSync(f, g.raw.toString("latin1").replace(/\r\n/g, "\n"), "latin1");
    return f;
  });
  am("am", "-q", "--keep-cr", ...files);
  assert.equal(am("rev-parse", "HEAD^{tree}"), git("rev-parse", "HEAD^{tree}"));
  assert.match(am("log", "-1", "--format=%an <%ae>"), /Other <other@example.org>/);
  assert.match(am("log", "-1", "--format=%an|%s", "HEAD~1"), /^Zoë Dev\|sub: first änderung of a title/);
}

test("series survives SMTP and git am byte for byte", async () => {
  got.length = 0;
  const r = await sendDraft(await series("s1"));
  assert.deepEqual([r.error, r.sent, r.total], [null, 3, 3]);
  assert.deepEqual(got[0].rcpt, ["m@example.com", "linux-kernel@vger.kernel.org"]);
  applies("am8");
  const [cover, first, second] = await Promise.all(got.map((g) => parseMessage(g.raw)));
  assert.equal(cover!.subject, "[PATCH net v2 0/2] sub: do things");
  assert.equal(cover!.to[0].name, "Müller, X");
  assert.equal(first!.inReplyTo, cover!.id);
  assert.equal(second!.inReplyTo, cover!.id);
  assert.ok(got.every((g) => !/format=flowed/i.test(g.raw.toString("latin1"))));
  const mine = db.listThreads("submissions", { limit: 10 });
  assert.deepEqual([mine.length, mine[0].patches, mine[0].version, mine[0].status, mine[0].followed], [1, 2, 2, "waiting", true]);
  const mbox = Buffer.from(((await routes["thread/mbox"]({ ids: [first!.id] })) as { base64: string }).base64, "base64");
  assert.equal(splitMbox(mbox).length, 1);
});

test("server without 8BITMIME gets quoted-printable that still applies", async () => {
  got.length = 0;
  server.close();
  server = start(true);
  db.setKv("account", account(await listen()));
  const r = await sendDraft(await series("s2"));
  assert.equal(r.error, null);
  assert.ok(got.every((g) => g.raw.every((b) => b < 128)));
  applies("amqp");
});

test("a failed series resumes without sending anything twice", async () => {
  got.length = 0;
  failAt = 1;
  const d = await series("s3");
  const r1 = await sendDraft(d);
  assert.equal(r1.sent, 1);
  assert.match(r1.error!, /try later/);
  await assert.rejects(async () => routes["drafts/put"]({ draft: d }), /no longer be edited/);
  failAt = -1;
  const r2 = await sendDraft(d);
  assert.deepEqual([r2.error, r2.sent, got.length], [null, 3, 3]);
  const parsed = await Promise.all(got.map((g) => parseMessage(g.raw)));
  assert.equal(new Set(parsed.map((p) => p!.id)).size, 3);
  assert.ok(parsed.slice(1).every((p) => p!.inReplyTo === parsed[0]!.id));
  assert.equal(db.getDraft("s3"), null);
});

test("a test send only reaches you and is not recorded", async () => {
  got.length = 0;
  const before = db.listThreads("submissions", { limit: 50 }).length;
  await sendTest(await series("s4"));
  assert.ok(got.every((g) => g.rcpt.join() === "me@example.org" && !g.raw.includes("vger")));
  assert.equal(db.listThreads("submissions", { limit: 50 }).length, before);
});

test("rejects unknown senders, header injection and option injection", async () => {
  await assert.rejects(sendDraft({ ...(await series("s5")), from: "ceo@example.org" }), /not one of your addresses/);
  const raw = buildMessage({ id: "a@b", from: { name: "x\r\nBcc: evil@x", address: "a@b" }, to: [], cc: [], subject: "hi\nBcc: evil@x", date: new Date(), inReplyTo: null, refs: [], body: "b" }).toString();
  assert.ok(!/^Bcc:/m.test(raw));
  await assert.rejects(loadRange(repo, "--output=/tmp/x"), /revision range/);
});

test("replies arriving before their parents end up in one thread", async () => {
  const mail = (id: string, refs: string[], from = "o@x.org", body = "hi") =>
    parseMessage(Buffer.from(`From: O <${from}>\r\nSubject: [PATCH] q: z\r\nMessage-ID: <${id}>\r\nDate: Tue, 22 Dec 2026 10:00:00 +0000\r\n${refs.length ? `References: ${refs.map((r) => `<${r}>`).join(" ")}\r\n` : ""}\r\n${body}\r\n`));
  for (const [id, refs] of [["c@t", ["b@t"]], ["d@t", ["a@t"]], ["b@t", ["a@t"]], ["a@t", []]] as const) db.saveMessage((await mail(id, [...refs]))!);
  assert.equal(db.threadMessages("a@t").length, 4);
});

test("a thread whose first mail is missing still opens, with its status and newest version", async () => {
  const save = async (id: string, subject: string, refs: string[], day: number) =>
    db.saveMessage((await parseMessage(Buffer.from(`From: O <o@x.org>\r\nSubject: ${subject}\r\nMessage-ID: <${id}>\r\nDate: ${day} Dec 2026 10:00:00 +0000\r\nReferences: ${refs.map((r) => `<${r}>`).join(" ")}\r\n\r\nhi\r\n`)))!);
  await save("v1@n", "[PATCH] n: z", ["gone@n"], 1);
  await save("r1@n", "Re: [PATCH] n: z", ["gone@n", "v1@n"], 2);
  await save("v2@n", "[PATCH v2] n: z", ["gone@n", "v1@n"], 3);
  const news = { checked: Date.now(), version: 2, applied: false, newer: null, merged: null };
  db.setNews("gone@n", news);
  assert.equal(db.threadOf("gone@n"), "gone@n");
  const ask = async (message?: string) => (await routes["thread/news"]({ id: "gone@n", message } as never)) as { news: { newer: { id: string } | null }; status: string };
  assert.equal((await ask("r1@n")).news.newer?.id, "v2@n");
  assert.equal((await ask("v2@n")).news.newer, null);
  assert.equal((await ask()).news.newer, null);
  assert.equal(db.threadStatus("gone@n").status, "in review");
  db.setNews("gone@n", { ...news, merged: { id: "s@n", date: 5, title: null, release: "6.18", backports: [] } });
  assert.equal(db.threadStatus("gone@n").status, "merged");
  assert.equal(db.threadStatus("gone@n").release, "6.18");
  db.setNews("gone@n", { ...news, newer: { id: "v3@n", version: 3, date: 5 } });
  assert.equal(db.threadStatus("gone@n").status, "superseded");
  db.setNews("gone@n", { ...news, version: 1, newer: { id: "v2@n", version: 2, date: 5 } });
  assert.equal(db.threadStatus("gone@n").status, "in review");
});

test("wrong password is reported", async () => {
  const a = account((server.server.address() as { port: number }).port);
  const r = (await routes["account/test"]({ account: a, password: "nope" })) as { smtp: string };
  assert.match(r.smtp, /bad password|Invalid login/);
});
