// Replaces the installed Mac app with the one just built. Run by: npm run app-update
import { execFileSync } from "node:child_process";
import { existsSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const APP = "/Applications/LKML Client.app";
const EXE = `${APP}/Contents/MacOS/LKML Client`;
const built = join(import.meta.dirname, "../release", process.arch === "arm64" ? "mac-arm64" : "mac", "LKML Client.app");

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** Processes of the installed app, without its helpers. MCP servers are started and stopped by the assistants that use them. */
function running(): { app: number[]; mcp: number[] } {
  const found = { app: [] as number[], mcp: [] as number[] };
  for (const line of execFileSync("/bin/ps", ["-axww", "-o", "pid=,args="], { encoding: "utf8", maxBuffer: 1 << 26 }).split("\n")) {
    const [, pid, args] = /^\s*(\d+) (.*)$/.exec(line) ?? [];
    if (args === EXE || args?.startsWith(`${EXE} `)) found[args.includes(" --mcp") ? "mcp" : "app"].push(Number(pid));
  }
  return found;
}

if (process.platform !== "darwin") fail("app-update only works on macOS. Elsewhere, run npm run dist and install the package from release/");
if (!existsSync(built)) fail(`No build at ${built}`);

// Copied next to the old app first, so the swap itself is instant and a failed copy changes nothing.
const fresh = `${APP}.new`;
rmSync(fresh, { recursive: true, force: true });
execFileSync("/usr/bin/ditto", [built, fresh]);

const { app } = running();
if (app.length) {
  console.log("Quitting LKML Client…");
  for (const pid of app) process.kill(pid, "SIGTERM"); // a normal quit: drafts are saved and mail that is half sent is finished
  for (let i = 0; running().app.length; i++) {
    if (i === 300) {
      rmSync(fresh, { recursive: true, force: true });
      fail("LKML Client is still open, so nothing was replaced. Quit it and run npm run app-update again");
    }
    await sleep(200);
  }
}

rmSync(APP, { recursive: true, force: true });
renameSync(fresh, APP);
console.log(`Updated ${APP}`);
if (running().mcp.length) console.log("Restart your AI assistants to give them the new version too.");
if (app.length) execFileSync("/usr/bin/open", ["-n", APP]);
