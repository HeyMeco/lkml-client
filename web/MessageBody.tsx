import { memo, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { parseDiff } from "../shared/diff.ts";
import { depth, splitLine } from "../shared/editor.ts";
import { isQuote } from "../shared/quote.ts";
import { DiffFile, type Commenting } from "./DiffView.tsx";

const URL_RE = /(https?:\/\/[^\s<>"')\]]*[^\s<>"')\].,;:!?])/;
const LORE = /^https?:\/\/(lore\.kernel\.org\/[^/]+|patch\.msgid\.link|lkml\.kernel\.org\/r)\/[^/]+@/;

function rich(text: string, onRef: (ref: string) => void): ReactNode {
  return text.split(URL_RE).map((part, i) =>
    i % 2 ? (
      <a
        key={i}
        href={part}
        target="_blank"
        rel="noreferrer"
        onClick={(e) => {
          if (!LORE.test(part) || e.metaKey || e.ctrlKey) return;
          e.preventDefault();
          onRef(part);
        }}
      >
        {part}
      </a>
    ) : (
      part
    ),
  );
}

function lineClass(line: string): string {
  if (isQuote(line)) return `q q${Math.min(3, (line.match(/^[\s>]+/)?.[0].match(/>/g) ?? []).length)}`;
  if (/^[A-Z][A-Za-z-]*-by: |^(Fixes|Closes|Link|Cc): /.test(line)) return "trailer";
  return "";
}

function Quote({ children, count, open: initial }: { children: ReactNode; count: number; open: boolean }) {
  const [open, set] = useState(initial);
  return (
    <>
      {open ? children : null}
      <button className="more" onClick={() => set(!open)}>{open ? "Hide quote" : `Show ${count} quoted lines`}</button>
    </>
  );
}

/**
 * Text with diffs lifted out. Every line keeps its index so a selection can be quoted exactly.
 * `bars` shows quotes in full, with a bar per level instead of the > marks.
 */
export const MessageBody = memo(function MessageBody({ id, body, split, bars, commenting, onRef }: { id: string; body: string; split: boolean; bars?: boolean; commenting?: Commenting; onRef: (ref: string) => void }) {
  const files = useMemo(() => parseDiff(body), [body]);
  const lines = useMemo(() => body.split("\n"), [body]);
  const out: ReactNode[] = [];
  const text = (from: number, to: number) => {
    while (from < to && !lines[from].trim()) from++;
    while (to > from && !lines[to - 1].trim()) to--;
    if (from >= to) return;
    const parts: ReactNode[] = [];
    for (let i = from; i < to; ) {
      let stop = i;
      const quoted = isQuote(lines[i]);
      while (stop < to && isQuote(lines[stop]) === quoted) stop++;
      const rows = lines.slice(i, stop).map((l, k) => bars && quoted ? (
        <div key={i + k} data-line={i + k} className={`${lineClass(l)} bar`} style={{ "--depth": depth(splitLine(l)) } as CSSProperties}>{rich(splitLine(l).text, onRef)}{"\u200b"}</div>
      ) : (
        <div key={i + k} data-line={i + k} className={lineClass(l)}>{l ? rich(l, onRef) : "\u200b"}</div>
      ));
      // Short quotes give context; long ones are usually the whole mail again.
      if (quoted && !bars && stop - i > 14) {
        parts.push(<Quote key={`q${i}`} count={stop - i - 6} open={false}>{rows.slice(0, -6)}</Quote>, ...rows.slice(-6));
      } else parts.push(...rows);
      i = stop;
    }
    out.push(<div className="text" key={`t${from}`}>{parts}</div>);
  };
  let pos = 0;
  for (const f of files) {
    text(pos, f.at);
    out.push(<DiffFile key={f.at} file={f} split={split} commenting={commenting} />);
    pos = f.end;
  }
  text(pos, lines.length);
  return <div className="body" data-msg={id}>{out}</div>;
});
