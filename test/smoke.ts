// Starts a packaged app with an empty mail store and checks the window, the API and the MCP server.
// Usage: npm run smoke -- "path/to/LKML Client" [extra app arguments]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const [exe, ...extra] = process.argv.slice(2);
assert(exe, "Name the app to test");
const app = resolve(exe);
const home = mkdtempSync(join(tmpdir(), "lkml-smoke-"));
const env = { ...process.env, LKML_CLIENT_HOME: home } as Record<string, string>;
setTimeout(() => (console.error("Timed out"), process.exit(1)), 90_000).unref();

const mcp = new Client({ name: "smoke", version: "1" });
await mcp.connect(new StdioClientTransport({ command: app, args: ["--mcp", ...(process.platform === "linux" ? ["--ozone-platform=headless"] : []), ...extra], env }));
assert.equal((await mcp.listTools()).tools.length, 10);
const drafts = await mcp.callTool({ name: "list_drafts", arguments: {} });
assert.equal((drafts.content as { text: string }[])[0].text, "No drafts.");
await mcp.close();
console.log("MCP server: ok");

const PORT = 9777;
const child = spawn(app, [`--remote-debugging-port=${PORT}`, ...extra], { env, stdio: "inherit" });
process.on("exit", () => child.kill());
const exited = once(child, "exit");
let page: { type: string; webSocketDebuggerUrl: string } | undefined;
for (let i = 0; i < 300 && !page; i++) {
  await sleep(100);
  const targets = (await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json(), () => [])) as { type: string; webSocketDebuggerUrl: string }[];
  page = targets.find((t) => t.type === "page");
}
assert(page, "No window opened");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await once(ws, "open");
let id = 0;
async function send(method: string, params = {}): Promise<any> {
  const mine = ++id;
  ws.send(JSON.stringify({ id: mine, method, params }));
  for (;;) {
    const [e] = (await once(ws, "message")) as [MessageEvent];
    const m = JSON.parse(e.data as string);
    if (m.id === mine) return m.result;
  }
}
const run = async (expression: string): Promise<any> => (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value;
await sleep(1500);
const state = await run(`fetch("/api/state",{method:"POST",headers:{"X-Lkml-Client":"1"},body:"{}"}).then(r=>r.json())`);
assert.equal(state.account, null, JSON.stringify(state));
assert.equal(await run("location.origin"), "app://lkml");
assert.match(await run("document.body.innerText"), /New series/);
assert.equal(await run("typeof process + typeof require"), "undefinedundefined");
console.log(`Window and API: ok (passwords go to: ${state.secretStore})`);
if (process.platform !== "linux") assert.equal(state.secretStore, "keychain");

ws.send(JSON.stringify({ id: ++id, method: "Browser.close" }));
const [code] = (await Promise.race([exited, sleep(10_000, ["did not quit"], { ref: false })])) as [unknown];
assert.equal(code, 0);
console.log("Quit: ok");
rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(0);
