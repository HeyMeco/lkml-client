export type LineKind = "ctx" | "add" | "del" | "meta";

export interface DiffLine {
  kind: LineKind;
  text: string;
  oldNo: number | null;
  newNo: number | null;
  /** Index into the message body's lines; quoting and comments hang off this. */
  at: number;
}

export interface Hunk {
  header: string;
  context: string;
  at: number;
  lines: DiffLine[];
}

export interface FileDiff {
  path: string;
  oldPath: string;
  status: "modified" | "added" | "deleted" | "renamed";
  binary: boolean;
  added: number;
  deleted: number;
  /** Line index of the "diff --git" (or "---") header. */
  at: number;
  /** First line after this file's diff. */
  end: number;
  hunks: Hunk[];
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

function unquotePath(path: string): string {
  let p = path.replace(/\t.*$/, "");
  if (p.startsWith('"') && p.endsWith('"')) {
    const bytes: number[] = [];
    const inner = p.slice(1, -1);
    for (let i = 0; i < inner.length; i++) {
      const oct = inner.slice(i).match(/^\\([0-7]{3})/);
      if (oct) {
        bytes.push(parseInt(oct[1], 8));
        i += 3;
      } else {
        if (inner[i] === "\\") i++;
        bytes.push(...new TextEncoder().encode(inner[i] ?? ""));
      }
    }
    p = new TextDecoder().decode(new Uint8Array(bytes));
  }
  return p.replace(/^[ab]\//, "");
}

/** Finds every file diff in a mail body. Hunk lengths come from the @@ header, so signatures never leak in. */
export function parseDiff(body: string): FileDiff[] {
  const lines = body.split("\n");
  const files: FileDiff[] = [];
  let file: FileDiff | null = null;
  const open = (at: number, path: string, oldPath: string): FileDiff => {
    const f: FileDiff = { path, oldPath, status: "modified", binary: false, added: 0, deleted: 0, at, end: at + 1, hunks: [] };
    files.push(f);
    return f;
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const git = line.match(/^diff --git ("?a\/.*"?) ("?b\/.*"?)$/);
    if (git) {
      file = open(i, unquotePath(git[2]), unquotePath(git[1]));
      i++;
      while (i < lines.length) {
        const l = lines[i];
        if (l.startsWith("new file mode")) file.status = "added";
        else if (l.startsWith("deleted file mode")) file.status = "deleted";
        else if (l.startsWith("rename from ")) {
          file.status = "renamed";
          file.oldPath = unquotePath(l.slice(12));
        } else if (l.startsWith("rename to ")) file.path = unquotePath(l.slice(10));
        else if (l.startsWith("GIT binary patch") || l.startsWith("Binary files ")) file.binary = true;
        else if (!/^(index |old mode |new mode |similarity |dissimilarity |copy (from|to) )/.test(l)) break;
        i++;
      }
      file.end = i;
      continue;
    }
    if (line.startsWith("--- ") && lines[i + 1]?.startsWith("+++ ") && HUNK.test(lines[i + 2] ?? "")) {
      const from = line.slice(4);
      const to = lines[i + 1].slice(4);
      if (!file || file.hunks.length || file.end !== i) file = open(i, "", "");
      if (!to.startsWith("/dev/null")) file.path = unquotePath(to);
      if (!from.startsWith("/dev/null")) file.oldPath = unquotePath(from);
      if (to.startsWith("/dev/null")) {
        file.status = "deleted";
        file.path ||= file.oldPath;
      }
      if (from.startsWith("/dev/null")) {
        file.status = "added";
        file.oldPath ||= file.path;
      }
      i += 2;
      file.end = i;
      continue;
    }
    const h = line.match(HUNK);
    if (h && file && file.end === i) {
      let oldNo = Number(h[1]);
      let newNo = Number(h[3]);
      let oldLeft = Number(h[2] ?? 1);
      let newLeft = Number(h[4] ?? 1);
      const hunk: Hunk = { header: line, context: h[5], at: i, lines: [] };
      i++;
      while (i < lines.length && (oldLeft > 0 || newLeft > 0 || lines[i].startsWith("\\"))) {
        const l = lines[i];
        const c = l[0];
        if (c === "\\") hunk.lines.push({ kind: "meta", text: l, oldNo: null, newNo: null, at: i });
        else if (c === "+") {
          hunk.lines.push({ kind: "add", text: l.slice(1), oldNo: null, newNo: newNo++, at: i });
          newLeft--;
          file.added++;
        } else if (c === "-") {
          hunk.lines.push({ kind: "del", text: l.slice(1), oldNo: oldNo++, newNo: null, at: i });
          oldLeft--;
          file.deleted++;
        } else if (c === " " || l === "") {
          hunk.lines.push({ kind: "ctx", text: l.slice(1), oldNo: oldNo++, newNo: newNo++, at: i });
          oldLeft--;
          newLeft--;
        } else break; // mangled by a mailer: stop rather than guess
        i++;
      }
      file.hunks.push(hunk);
      file.end = i;
      continue;
    }
    i++;
  }
  return files;
}

/** Splits [before, changed, after] so only the differing middle of a -/+ pair is emphasised. */
export function intraline(a: string, b: string): { a: [number, number]; b: [number, number] } | null {
  const max = Math.min(a.length, b.length);
  let s = 0;
  while (s < max && a[s] === b[s]) s++;
  let e = 0;
  while (e < max - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const shared = a.slice(0, s).trim().length + a.slice(a.length - e).trim().length;
  if (shared < 3 || (s === a.length && s === b.length)) return null;
  return { a: [s, a.length - e], b: [s, b.length - e] };
}
