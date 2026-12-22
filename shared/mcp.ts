import type { McpAccess } from "./types.ts";

/** How another program starts the MCP server. */
export interface McpSetup {
  command: string;
  args: string[];
  env: Record<string, string>;
}

const quote = (s: string): string => (/^[\w./:=@-]+$/.test(s) ? s : `"${s}"`);

export const claudeCommand = ({ command, args, env }: McpSetup): string =>
  ["claude mcp add --scope user lkml", ...Object.entries(env).map(([k, v]) => `-e ${quote(`${k}=${v}`)}`), "--", ...[command, ...args].map(quote)].join(" ");

export const clientConfig = ({ command, args, env }: McpSetup): string =>
  JSON.stringify({ mcpServers: { lkml: { command, args, ...(Object.keys(env).length ? { env } : {}) } } }, null, 2);

/** Why a tool may not run, or null if it may. Fetching mail counts as reading. */
export function refusal(access: McpAccess, tool: string, readOnly: boolean): string | null {
  if (access === "off") return "The user has turned off assistant access. They can turn it on in the LKML Client app, under Settings";
  if (access === "read" && !readOnly && tool !== "refresh") return "The user lets assistants read only. They can allow drafts in the LKML Client app, under Settings";
  return null;
}
