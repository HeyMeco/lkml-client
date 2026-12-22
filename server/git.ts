import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { decodeWords } from "postal-mime";
import { dedupe, parseAddrs } from "../shared/address.ts";
import { parseSubject } from "../shared/subject.ts";
import type { Addr, SeriesPatch } from "../shared/types.ts";

function run(cmd: string, args: string[], cwd: string, okCodes = [0]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, maxBuffer: 256_000_000, timeout: 90_000, windowsHide: true, env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" } }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : -1) : 0;
      if (okCodes.includes(code)) resolve(stdout);
      else reject(new Error((stderr || err?.message || `${cmd} failed`).trim().split("\n").slice(0, 4).join("\n")));
    });
  });
}

/** Git for Windows brings its own Perl but does not put it on the PATH. */
async function perl(repo: string): Promise<string> {
  if (process.platform !== "win32") return "perl";
  const core = (await run("git", ["--exec-path"], repo)).trim(); // <Git>/mingw64/libexec/git-core
  const bundled = join(core, "../../../usr/bin/perl.exe");
  return existsSync(bundled) ? bundled : "perl";
}

async function checkRepo(repo: string): Promise<void> {
  if (!isAbsolute(repo) || !(await stat(repo).catch(() => null))?.isDirectory()) throw new Error("Enter the full path of a git repository");
  await run("git", ["rev-parse", "--git-dir"], repo).catch(() => {
    throw new Error(`${repo} is not a git repository`);
  });
}

function decodeBody(data: Buffer, encoding: string, name: string): string {
  let bytes = data;
  if (/base64/i.test(encoding)) bytes = Buffer.from(data.toString("latin1"), "base64");
  else if (/quoted-printable/i.test(encoding)) {
    bytes = Buffer.from(data.toString("latin1").replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`${name} contains bytes that are not UTF-8. Sending it as text would corrupt the patch.`);
  }
}

/** Parses `git format-patch` output without touching the diff's whitespace. */
export function parsePatchFile(data: Buffer, name: string): { subject: string; author: Addr; body: string } {
  const text = data.toString("latin1");
  const m = text.match(/^(?:From [^\n]*\n)?((?:[!-9;-~]+:[^\n]*\n(?:[ \t][^\n]*\n)*)+)\r?\n/);
  if (!m) throw new Error(`${name} is not a git format-patch file`);
  const head = new Map<string, string>();
  for (const h of Buffer.from(m[1], "latin1").toString("utf8").replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const at = h.indexOf(":");
    if (at > 0) head.set(h.slice(0, at).toLowerCase(), h.slice(at + 1).trim());
  }
  const from = parseAddrs(head.get("from") ?? "")[0];
  if (!from || !head.get("subject")) throw new Error(`${name} has no From or Subject header`);
  return {
    subject: decodeWords(head.get("subject")!),
    author: { name: decodeWords(from.name), address: from.address },
    body: decodeBody(data.subarray(m[0].length), head.get("content-transfer-encoding") ?? "", name),
  };
}

export interface LoadedSeries {
  patches: SeriesPatch[];
  coverStats: string;
  coverTitle: string;
  coverBlurb: string;
}

export function assemble(files: { name: string; data: Buffer }[]): LoadedSeries {
  const out: LoadedSeries = { patches: [], coverStats: "", coverTitle: "", coverBlurb: "" };
  const parsed = files.map((f) => {
    const p = parsePatchFile(f.data, f.name);
    return { ...p, info: parseSubject(p.subject), name: f.name };
  });
  parsed.sort((a, b) => (a.info.index ?? 1) - (b.info.index ?? 1) || a.name.localeCompare(b.name));
  for (const p of parsed) {
    if (p.info.index === 0) {
      const at = p.body.search(/^\S.* \(\d+\):$/m);
      const blurb = (at >= 0 ? p.body.slice(0, at) : p.body).trim();
      out.coverStats = at >= 0 ? p.body.slice(at) : "";
      out.coverTitle = p.info.title.includes("*** SUBJECT") ? "" : p.info.title;
      out.coverBlurb = blurb.includes("*** BLURB") ? "" : blurb;
    } else out.patches.push({ author: p.author, title: p.info.title, body: p.body, notes: "" });
  }
  return out;
}

export async function loadRange(repo: string, range: string): Promise<LoadedSeries> {
  await checkRepo(repo);
  const spec = range.trim();
  if (!spec || spec.startsWith("-") || /\s/.test(spec)) throw new Error("Enter a revision range such as origin/master..HEAD");
  const count = Number((await run("git", ["rev-list", "--count", "--no-merges", "--end-of-options", spec.includes("..") ? spec : `${spec}..HEAD`], repo)).trim());
  if (!count) throw new Error(`${spec} contains no commits`);
  if (count > 200) throw new Error(`${spec} contains ${count} commits. Is that the right base?`);
  const dir = await mkdtemp(join(tmpdir(), "lkml-client-"));
  try {
    await run("git", ["format-patch", "-q", "-o", dir, "--no-thread", "--numbered", "--cover-letter", "--no-attach", "--subject-prefix=PATCH", "--suffix=.patch", "--end-of-options", spec], repo);
    const names = (await readdir(dir)).sort();
    return assemble(await Promise.all(names.map(async (name) => ({ name, data: await readFile(join(dir, name)) }))));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function withPatchFiles<T>(patches: SeriesPatch[], fn: (files: string[]) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "lkml-client-"));
  try {
    const files = await Promise.all(
      patches.map(async (p, i) => {
        const f = join(dir, `${String(i + 1).padStart(4, "0")}.patch`);
        await writeFile(f, `From: ${p.author.name} <${p.author.address}>\nSubject: [PATCH] ${p.title}\n\n${p.body}`);
        return f;
      }),
    );
    return await fn(files);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function maintainers(repo: string, patches: SeriesPatch[]): Promise<{ to: Addr[]; cc: Addr[] }> {
  await checkRepo(repo);
  const script = join(repo, "scripts/get_maintainer.pl");
  if (!existsSync(script)) throw new Error("This repository has no scripts/get_maintainer.pl");
  const bin = await perl(repo);
  const text = await withPatchFiles(patches, (files) => run(bin, [script, "--no-git-fallback", "--rolestats", ...files], repo));
  const to: Addr[] = [];
  const cc: Addr[] = [];
  for (const line of text.split("\n").filter((l) => l.includes("@"))) {
    const m = line.match(/^(.*?@[^\s>)]+>?)\s*\((.*)\)\s*$/);
    const addr = parseAddrs(m ? m[1] : line)[0];
    if (!addr) continue;
    (/^(maintainer|supporter)/.test(m?.[2] ?? "") ? to : cc).push(addr);
  }
  const main = dedupe(to);
  return { to: main, cc: dedupe(cc, main.map((a) => a.address)) };
}

export async function checkpatch(repo: string, patches: SeriesPatch[]): Promise<string[]> {
  await checkRepo(repo);
  const script = join(repo, "scripts/checkpatch.pl");
  if (!existsSync(script)) throw new Error("This repository has no scripts/checkpatch.pl");
  const bin = await perl(repo);
  return withPatchFiles(patches, (files) => Promise.all(files.map(async (f) => (await run(bin, [script, "--no-color", "--terse", "--strict", f], repo, [0, 1])).replaceAll(f, "patch").trim())));
}
