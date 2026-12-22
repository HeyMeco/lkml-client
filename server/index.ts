import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";
import { routes, startBackgroundSync } from "./api.ts";
import { dataDir } from "./db.ts";

const port = Number(process.env.PORT ?? 4680);
const dev = process.argv.includes("--dev");
const dist = join(import.meta.dirname, "../dist");
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
const HOSTS = new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]);

const vite = dev
  ? await (await import("vite")).createServer({ configFile: join(import.meta.dirname, "../vite.config.ts"), server: { middlewareMode: true, ws: { port: port + 1 } }, appType: "spa" } as never)
  : null;

function reply(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body ?? null));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > 64_000_000) throw new Error("Request is too large");
    chunks.push(c);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

const server = createServer(async (req, res) => {
  // This server can send mail as you. The Host check stops DNS rebinding, and the custom header
  // forces a CORS preflight that is never granted, so other websites cannot reach the API.
  if (!HOSTS.has(req.headers.host ?? "")) return reply(res, 403, { error: "Unknown host" });
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  if (path.startsWith("/api/")) {
    const origin = req.headers.origin;
    if (req.method !== "POST" || req.headers["x-lkml-client"] !== "1" || (origin && !HOSTS.has(origin.replace(/^http:\/\//, "")))) return reply(res, 403, { error: "Forbidden" });
    const name = path.slice(5);
    if (!Object.hasOwn(routes, name)) return reply(res, 404, { error: "Not found" });
    try {
      reply(res, 200, await routes[name](await readBody(req)));
    } catch (e) {
      reply(res, 400, { error: e instanceof Error ? e.message : String(e) });
    }
    return;
  }
  if (vite) return vite.middlewares(req, res);
  try {
    const wanted = join(dist, normalize(decodeURIComponent(path)));
    const file = wanted.startsWith(dist) && extname(wanted) && existsSync(wanted) ? wanted : join(dist, "index.html");
    const data = await readFile(file);
    res.writeHead(200, {
      "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
      "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    res.end(data);
  } catch {
    reply(res, 404, { error: "Not built yet: run npm run build" });
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`lkml-client: http://localhost:${port}\nmail store:  ${dataDir}`);
  startBackgroundSync();
});
