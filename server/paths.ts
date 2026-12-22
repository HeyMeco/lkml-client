import { homedir } from "node:os";
import { join, resolve } from "node:path";

function base(): string {
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support");
  if (process.platform === "win32") return process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
  return process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
}
/** Programs started elsewhere, such as the MCP server, need this to find a moved mail store. */
export const homeEnv = (): Record<string, string> => (process.env.LKML_CLIENT_HOME ? { LKML_CLIENT_HOME: resolve(process.env.LKML_CLIENT_HOME) } : {});
export const dataDir = process.env.LKML_CLIENT_HOME ?? join(base(), "lkml-client");
