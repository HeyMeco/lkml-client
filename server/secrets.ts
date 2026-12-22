import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "./paths.ts";

const file = join(dataDir, "credentials.json");
const SERVICE = "lkml-client";

interface Entry {
  setPassword(v: string): void;
  getPassword(): string | null;
}

/** OS keychain when there is one; otherwise a 0600 file. LKML_PASSWORD overrides both. */
async function keychain(account: string): Promise<Entry | null> {
  if (process.env.LKML_SECRETS === "file") return null;
  try {
    const { Entry } = await import("@napi-rs/keyring");
    const e = new Entry(SERVICE, account) as Entry;
    e.getPassword();
    return e;
  } catch {
    return null;
  }
}

const readFile = (): Record<string, string> => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, string>) : {});

export async function getPassword(account: string): Promise<string | null> {
  if (process.env.LKML_PASSWORD) return process.env.LKML_PASSWORD;
  return (await keychain(account))?.getPassword() ?? readFile()[account] ?? null;
}

export async function setPassword(account: string, password: string): Promise<void> {
  const entry = await keychain(account);
  if (entry) {
    entry.setPassword(password);
    rmSync(file, { force: true });
  } else writeFileSync(file, JSON.stringify({ ...readFile(), [account]: password }), { mode: 0o600 });
}

export async function secretStore(account: string): Promise<"keychain" | "file" | "env"> {
  if (process.env.LKML_PASSWORD) return "env";
  return (await keychain(account)) ? "keychain" : "file";
}
