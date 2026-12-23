export interface SubjectInfo {
  isReply: boolean;
  isPatch: boolean;
  isRfc: boolean;
  version: number;
  /** 0 for a cover letter, null for a single patch. */
  index: number | null;
  total: number | null;
  /** Bracket content without version and numbering, e.g. "PATCH net-next". */
  prefix: string;
  title: string;
}

/** Backports, such as "[PATCH 6.12 3/90]" and "[PATCH 6.6.y]". */
export const isStable = (prefix: string): boolean => /(^|[\s/])\d+\.\d+(\.y)?(?=$|[\s/-])|\bAUTOSEL\b/.test(prefix);

const REPLY = /^\s*((re|aw|sv|fwd?|antw)(\[\d+\])?:\s*)+/i;

export function parseSubject(subject: string): SubjectInfo {
  const isReply = REPLY.test(subject);
  let rest = subject.replace(REPLY, "").trim();
  const tags: string[] = [];
  let match: RegExpMatchArray | null;
  while ((match = rest.match(/^\[([^\]]*)\]\s*/))) {
    tags.push(...match[1].split(/[\s,]+/).filter(Boolean));
    rest = rest.slice(match[0].length);
  }
  let version = 1;
  let index: number | null = null;
  let total: number | null = null;
  const prefix: string[] = [];
  for (const tag of tags) {
    const ver = tag.match(/^v(\d+)$/i) ?? tag.match(/^PATCHv(\d+)$/i);
    const num = tag.match(/^(\d+)\/(\d+)$/);
    if (num) {
      index = Number(num[1]);
      total = Number(num[2]);
    } else if (ver) {
      version = Number(ver[1]);
      if (/^patch/i.test(tag)) prefix.push("PATCH");
    } else prefix.push(tag);
  }
  return {
    isReply,
    isPatch: prefix.some((t) => /^patch/i.test(t)) || (prefix.some((t) => /^rfc$/i.test(t)) && index !== null),
    isRfc: prefix.some((t) => /^rfc$/i.test(t)),
    version,
    index,
    total,
    prefix: prefix.join(" "),
    title: rest,
  };
}

export function replySubject(subject: string): string {
  return `Re: ${subject.replace(REPLY, "").trim()}`;
}

export function patchSubject(prefix: string, version: number, index: number, total: number, title: string): string {
  const width = String(total).length;
  const tags = [prefix.trim() || "PATCH"];
  if (version > 1) tags.push(`v${version}`);
  if (total > 1 || index === 0) tags.push(`${String(index).padStart(width, "0")}/${total}`);
  return `[${tags.join(" ")}] ${title}`;
}
