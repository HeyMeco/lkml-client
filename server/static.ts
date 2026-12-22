import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";

const dist = join(import.meta.dirname, "../dist");
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

/** The built interface, for the local server and the desktop app. Unknown paths get the start page. */
export async function page(path: string): Promise<{ headers: Record<string, string>; data: Buffer<ArrayBuffer> }> {
  const wanted = join(dist, normalize(decodeURIComponent(path)));
  const file = wanted.startsWith(dist + sep) && extname(wanted) && existsSync(wanted) ? wanted : join(dist, "index.html");
  return {
    data: await readFile(file),
    headers: {
      "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
      "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  };
}
