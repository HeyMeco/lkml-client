import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.LKML_CLIENT_HOME = mkdtempSync(join(tmpdir(), "lkml-test-"));
delete process.env.LKML_PASSWORD;
delete process.env.LKML_SECRETS;

// A keychain whose dialog stays open until the test answers it.
const fake = { reads: 0, answer: (_: string | Error) => {}, saved: "" };
Object.assign(globalThis, { fakeKeychain: fake });
const source = `export class AsyncEntry {
  getPassword() { const k = globalThis.fakeKeychain; k.reads++; return new Promise((ok, no) => (k.answer = (v) => (v instanceof Error ? no(v) : ok(v)))); }
  async setPassword(v) { globalThis.fakeKeychain.saved = v; }
}`;
registerHooks({
  resolve: (name, context, next) => (name === "@napi-rs/keyring" ? { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true } : next(name, context)),
});
const { getPassword, peekSecret, setPassword } = await import("../server/secrets.ts");
const { routes } = await import("../server/api.ts");

test("an open keychain dialog does not hold up the app", async () => {
  const state = (await routes.state({})) as { secretStore: string; hasPassword: boolean };
  assert.deepEqual([state.secretStore, state.hasPassword], ["waiting", false]);

  const wanted = getPassword("me@x.org");
  assert.equal(await peekSecret("me@x.org"), null);
  assert.equal(await peekSecret("me@x.org"), null);
  assert.equal(fake.reads, 2, "one dialog per account"); // the probe above, and me@x.org
  fake.answer("secret");
  assert.equal(await wanted, "secret");
  assert.deepEqual(await peekSecret("me@x.org"), { store: "keychain", password: "secret" });
  assert.equal(fake.reads, 2);
});

test("a refused keychain is asked again only when the password is needed", async () => {
  const first = getPassword("no@x.org");
  await peekSecret("no@x.org");
  fake.answer(new Error("denied"));
  assert.equal(await first, null);
  const before = fake.reads;
  assert.deepEqual(await peekSecret("no@x.org"), { store: "file", password: null });
  assert.equal(fake.reads, before);
  const second = getPassword("no@x.org");
  await peekSecret("no@x.org");
  fake.answer("later");
  assert.equal(await second, "later");
});

test("a new password replaces the remembered one", async () => {
  await setPassword("me@x.org", "changed");
  assert.equal(fake.saved, "changed");
  const again = getPassword("me@x.org");
  await peekSecret("me@x.org");
  fake.answer("changed");
  assert.equal(await again, "changed");
});
