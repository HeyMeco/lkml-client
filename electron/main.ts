import { app } from "electron";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "../server/paths.ts";

/** Chromium keeps its own files here, next to the mail. */
function profile(name: string): void {
  const dir = join(dataDir, name);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  app.setPath("userData", dir);
}

if (process.argv.includes("--mcp")) {
  // The MCP server for AI assistants: no window, no Dock icon, and stdout carries only the protocol.
  profile("desktop-mcp");
  app.setActivationPolicy?.("prohibited");
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("in-process-gpu"); // one helper process less
  (await import("../server/mcp.ts")).serve();
} else {
  profile("desktop");
  // A second start hands over to the running app.
  if (app.requestSingleInstanceLock()) await import("./app.ts");
  else app.quit();
}
