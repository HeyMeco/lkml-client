import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "./paths.ts";

const file = join(dataDir, "credentials.json");
const SERVICE = "lkml-client";

interface Entry {
  setPassword(v: string): Promise<void>;
  getPassword(): Promise<string | null>;
}
export interface Secret {
  store: "keychain" | "file" | "env";
  password: string | null;
}

/** The OS keychain. Its calls may wait for the user to answer a system dialog, so they must never block this process. */
async function keychain(account: string): Promise<Entry> {
  if (process.env.LKML_SECRETS === "file") throw new Error("Keychain turned off");
  const { AsyncEntry } = await import("@napi-rs/keyring");
  return new AsyncEntry(SERVICE, account);
}

const readFile = (): Record<string, string> => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, string>) : {});

/** OS keychain when there is one; otherwise a 0600 file. LKML_PASSWORD overrides both. */
async function read(account: string): Promise<Secret> {
  if (process.env.LKML_PASSWORD) return { store: "env", password: process.env.LKML_PASSWORD };
  const saved = (): string | null => readFile()[account] ?? null;
  try {
    return { store: "keychain", password: (await (await keychain(account)).getPassword()) ?? saved() };
  } catch {
    return { store: "file", password: saved() };
  }
}

/** One read per account, shared by everyone who asks: each keychain read can open another dialog. */
const reads = new Map<string, { done: Promise<Secret>; secret: Secret | null }>();
function lookup(account: string): { done: Promise<Secret>; secret: Secret | null } {
  let r = reads.get(account);
  if (!r) {
    const entry = { done: read(account), secret: null as Secret | null };
    void entry.done.then((s) => (entry.secret = s));
    reads.set(account, (r = entry));
  }
  return r;
}

/** What is known without waiting for the user. Null while a keychain dialog is open. */
export async function peekSecret(account: string): Promise<Secret | null> {
  const { done } = lookup(account);
  return Promise.race([done, new Promise<null>((r) => setTimeout(r, 300, null).unref())]);
}

export async function getPassword(account: string): Promise<string | null> {
  // The keychain may have been locked or refused last time, so ask again when it is really needed.
  const last = reads.get(account)?.secret;
  if (last && last.store === "file" && !last.password) reads.delete(account);
  return (await lookup(account).done).password;
}

export async function setPassword(account: string, password: string): Promise<void> {
  try {
    await (await keychain(account)).setPassword(password);
    rmSync(file, { force: true });
  } catch {
    writeFileSync(file, JSON.stringify({ ...readFile(), [account]: password }), { mode: 0o600 });
  }
  reads.delete(account);
}
