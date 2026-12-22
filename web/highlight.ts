export interface Token {
  text: string;
  cls: string;
}

const C = "auto break case const continue default do else enum extern for goto if inline register restrict return sizeof static struct switch typedef typeof union volatile while __always_inline __init __exit __user __iomem __rcu __percpu noinline";
const TYPES = "void char short int long float double signed unsigned bool size_t ssize_t loff_t gfp_t pid_t dma_addr_t phys_addr_t resource_size_t u8 u16 u32 u64 s8 s16 s32 s64 __u8 __u16 __u32 __u64 __be16 __be32 __be64 __le16 __le32 __le64 atomic_t spinlock_t irqreturn_t";
const RUST = "as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while";
const SCRIPT = "and break case class continue def do done elif else esac except export fi for from function if import in local lambda my not or pass print raise return shift sub then try use while with yield";
const KCONFIG = "bool choice config default depends endchoice endif endmenu help if imply menu menuconfig on prompt range select source string tristate obj-y obj-m ifdef ifeq endif else include";

interface Lang {
  words: Set<string>;
  types: Set<string>;
  hash: boolean;
}
const make = (words: string, types: string, hash: boolean): Lang => ({ words: new Set(words.split(" ")), types: new Set(types.split(" ")), hash });
const LANGS: [RegExp, Lang][] = [
  [/\.(c|h|S|dts|dtsi|dtso|cc|cpp|l|y|lds)$/, make(C, TYPES, false)],
  [/\.rs$/, make(RUST, "bool char str u8 u16 u32 u64 usize i8 i16 i32 i64 isize", false)],
  [/\.(py|sh|pl|awk|bash)$/, make(SCRIPT, "", true)],
  [/(Kconfig[^/]*|Makefile[^/]*|Kbuild|\.mk)$/, make(KCONFIG, "", true)],
  [/\.(ya?ml|toml|cfg|conf)$/, make("true false null", "", true)],
];

export const langFor = (path: string): Lang | null => LANGS.find(([re]) => re.test(path))?.[1] ?? null;

const CODE = /(\/\*[\s\S]*?(?:\*\/|$))|(\/\/.*)|("(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*')|\b(0x[\da-f]+[ul]*|\d[\d_]*(?:\.\d+)?[ul]*)\b|(#\s*(?:include|define|undef|ifn?def|if|elif|else|endif|pragma|error|warning)\b)|([A-Za-z_][\w-]*)/gi;

/** Highlights one line. `inComment` carries an open block comment to the next line of the hunk. */
export function highlight(text: string, lang: Lang | null, inComment: boolean): { tokens: Token[]; inComment: boolean } {
  if (!lang || text.length > 600) return { tokens: [{ text, cls: "" }], inComment: false };
  const tokens: Token[] = [];
  const push = (t: string, cls: string) => t && tokens.push({ text: t, cls });
  let rest = text;
  if (!lang.hash && (inComment || /^\s*\*(\s|\/|$)/.test(text))) {
    const end = text.indexOf("*/");
    if (end < 0) return { tokens: [{ text, cls: "t-com" }], inComment: true };
    push(text.slice(0, end + 2), "t-com");
    rest = text.slice(end + 2);
  }
  if (lang.hash) {
    const at = rest.search(/(^|\s)#(?!\s*(include|define))/);
    if (at >= 0) {
      const head = highlight(rest.slice(0, at), { ...lang, hash: false }, false).tokens;
      return { tokens: [...tokens, ...head, { text: rest.slice(at), cls: "t-com" }], inComment: false };
    }
  }
  let last = 0;
  let open = false;
  for (const m of rest.matchAll(CODE)) {
    push(rest.slice(last, m.index), "");
    last = m.index + m[0].length;
    if (m[1] !== undefined) {
      push(m[0], "t-com");
      open = !m[0].endsWith("*/");
    } else if (m[2] !== undefined) push(m[0], "t-com");
    else if (m[3] !== undefined) push(m[0], "t-str");
    else if (m[4] !== undefined) push(m[0], "t-num");
    else if (m[5] !== undefined) push(m[0], "t-key");
    else push(m[0], lang.words.has(m[0]) ? "t-key" : lang.types.has(m[0]) ? "t-type" : rest[last] === "(" ? "t-fn" : "");
  }
  push(rest.slice(last), "");
  return { tokens, inComment: open };
}

/** Wraps [from, to) in an emphasis class without losing syntax colours. */
export function emphasise(tokens: Token[], from: number, to: number): Token[] {
  if (from >= to) return tokens;
  const out: Token[] = [];
  let pos = 0;
  for (const t of tokens) {
    const a = Math.min(Math.max(from - pos, 0), t.text.length);
    const b = Math.min(Math.max(to - pos, 0), t.text.length);
    if (a) out.push({ text: t.text.slice(0, a), cls: t.cls });
    if (b > a) out.push({ text: t.text.slice(a, b), cls: `${t.cls} em` });
    if (b < t.text.length) out.push({ text: t.text.slice(Math.max(a, b)), cls: t.cls });
    pos += t.text.length;
  }
  return out;
}
