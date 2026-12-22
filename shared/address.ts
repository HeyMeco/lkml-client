import type { Addr } from "./types.ts";

/** Splits a header-style list, respecting quotes, comments and angle brackets. */
export function parseAddrs(text: string): Addr[] {
  const parts: string[] = [];
  let cur = "";
  let quoted = false;
  let angle = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === "\\") {
      cur += c + (text[++i] ?? "");
      continue;
    }
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === "<") angle = true;
    else if (!quoted && c === ">") angle = false;
    if (!quoted && !angle && (c === "," || c === ";" || c === "\n")) {
      parts.push(cur);
      cur = "";
    } else cur += c;
  }
  parts.push(cur);
  return parts
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const m = p.match(/^(.*)<([^<>]*)>\s*(\(.*\))?$/s);
      if (!m) return { name: "", address: p.replace(/\s*\(.*\)$/, "") };
      const name = m[1].trim().replace(/^"(.*)"$/s, "$1").replace(/\\(.)/g, "$1");
      return { name, address: m[2].trim() };
    });
}

export function formatAddr(a: Addr): string {
  if (!a.name) return a.address;
  const name = /[()<>[\]:;@\\,."]/.test(a.name) ? `"${a.name.replace(/(["\\])/g, "\\$1")}"` : a.name;
  return `${name} <${a.address}>`;
}

export const formatAddrs = (list: Addr[]): string => list.map(formatAddr).join(", ");

export const validAddress = (address: string): boolean => /^[^\s@<>,;:"()\\]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(address);

export function dedupe(list: Addr[], exclude: string[] = []): Addr[] {
  const seen = new Set(exclude.map((e) => e.toLowerCase()));
  return list.filter((a) => {
    const key = a.address.toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const LIST_DOMAINS = /@(vger\.kernel\.org|lists\.linux\.dev|lists\.[a-z0-9.-]+|kvack\.org|[a-z0-9-]*lists?\.[a-z0-9.-]+|googlegroups\.com|kernelnewbies\.org)$/i;
export const isListAddress = (address: string): boolean => LIST_DOMAINS.test(address);
