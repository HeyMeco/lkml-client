import { homedir } from "node:os";
import { join } from "node:path";

function base(): string {
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support");
  if (process.platform === "win32") return process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
  return process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
}
export const dataDir = process.env.LKML_CLIENT_HOME ?? join(base(), "lkml-client");
