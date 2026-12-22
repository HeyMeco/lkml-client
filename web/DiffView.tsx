import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { intraline, type DiffLine, type FileDiff, type Hunk } from "../shared/diff.ts";
import type { InlineComment } from "../shared/quote.ts";
import { emphasise, highlight, langFor, type Token } from "./highlight.ts";

export interface PlacedComment {
  line: number;
  text: string;
  author: string;
  when: string;
  messageId: string;
}

export interface Commenting {
  placed: PlacedComment[];
  pending: InlineComment[];
  onChange: (next: InlineComment[]) => void;
  onJump: (messageId: string) => void;
}

function tokenise(hunk: Hunk, path: string): Map<number, Token[]> {
  const lang = langFor(path);
  const out = new Map<number, Token[]>();
  // Old and new sides are separate texts, so an open comment on one must not leak into the other.
  const open = { del: false, add: false };
  for (const l of hunk.lines) {
    if (l.kind === "meta") continue;
    const h = highlight(l.text, lang, l.kind === "del" ? open.del : open.add);
    if (l.kind !== "add") open.del = h.inComment;
    if (l.kind !== "del") open.add = h.inComment;
    out.set(l.at, h.tokens);
  }
  for (let i = 0; i < hunk.lines.length; ) {
    let d = i;
    while (hunk.lines[d]?.kind === "del") d++;
    let a = d;
    while (hunk.lines[a]?.kind === "add") a++;
    if (d - i > 0 && d - i === a - d) {
      for (let k = 0; k < d - i; k++) {
        const x = hunk.lines[i + k];
        const y = hunk.lines[d + k];
        const r = intraline(x.text, y.text);
        if (!r) continue;
        out.set(x.at, emphasise(out.get(x.at)!, ...r.a));
        out.set(y.at, emphasise(out.get(y.at)!, ...r.b));
      }
    }
    i = Math.max(a, i + 1);
  }
  return out;
}

const Code = ({ tokens, text }: { tokens?: Token[]; text: string }) => <>{tokens ? tokens.map((t, i) => (t.cls ? <span key={i} className={t.cls}>{t.text}</span> : t.text)) : text}</>;

function pairs(lines: DiffLine[]): [DiffLine | null, DiffLine | null][] {
  const rows: [DiffLine | null, DiffLine | null][] = [];
  for (let i = 0; i < lines.length; ) {
    if (lines[i].kind === "ctx") {
      rows.push([lines[i], lines[i]]);
      i++;
      continue;
    }
    if (lines[i].kind === "meta") {
      i++;
      continue;
    }
    const del: DiffLine[] = [];
    const add: DiffLine[] = [];
    while (i < lines.length && lines[i].kind !== "ctx") {
      if (lines[i].kind === "del") {
        if (add.length) break;
        del.push(lines[i]);
      } else if (lines[i].kind === "add") add.push(lines[i]);
      i++;
    }
    for (let k = 0; k < Math.max(del.length, add.length); k++) rows.push([del[k] ?? null, add[k] ?? null]);
  }
  return rows;
}

export const Note = ({ c, onJump }: { c: PlacedComment; onJump: (id: string) => void }) => (
  <div className="note">
    <header>
      <b>{c.author}</b> <time>{c.when}</time>
      <button className="link" onClick={() => onJump(c.messageId)}>Open message</button>
    </header>
    <pre>{c.text}</pre>
  </div>
);

function Editor({ initial, onSave, onCancel }: { initial: string; onSave: (t: string) => void; onCancel: () => void }) {
  const [text, set] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <form
      className="note edit"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) onSave(text);
      }}
    >
      <textarea
        ref={ref}
        aria-label="Comment"
        rows={4}
        value={text}
        placeholder="Comment on these lines"
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim()) onSave(text);
          e.stopPropagation();
        }}
      />
      <div className="row">
        <button className="primary" disabled={!text.trim()}>Add comment</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

export const DiffFile = memo(function DiffFile({ file, split, commenting, defaultOpen = true }: { file: FileDiff; split: boolean; commenting?: Commenting; defaultOpen?: boolean }) {
  const size = file.added + file.deleted;
  const [open, setOpen] = useState(defaultOpen && size < 1500);
  const [range, setRange] = useState<[number, number] | null>(null);
  const [editing, setEditing] = useState<InlineComment | null>(null);
  const dragging = useRef(false);
  const tokens = useMemo(() => (open ? file.hunks.map((h) => tokenise(h, file.path)) : []), [file, open]);

  useEffect(() => {
    if (!range) return;
    const up = () => {
      if (!dragging.current) return;
      dragging.current = false;
      setEditing({ start: Math.min(...range), end: Math.max(...range), text: "" });
      setRange(null);
    };
    addEventListener("pointerup", up);
    return () => removeEventListener("pointerup", up);
  }, [range]);

  const selected = (at: number): boolean => {
    const r = range ?? (editing ? [editing.start, editing.end] : null);
    return !!r && at >= Math.min(...r) && at <= Math.max(...r);
  };
  const enter = (at: number) => dragging.current && range && setRange([range[0], at]);
  const add = (l: DiffLine): ReactNode =>
    commenting && (
      <button
        className="plus"
        aria-label={`Comment on line ${l.newNo ?? l.oldNo}`}
        title="Comment. Drag to cover several lines"
        onPointerDown={(e) => {
          if (e.button) return;
          e.preventDefault();
          dragging.current = true;
          setRange([l.at, l.at]);
        }}
        onClick={(e) => e.detail === 0 && setEditing({ start: l.at, end: l.at, text: "" })}
      >
        +
      </button>
    );

  const notes = (at: number[], cols: number): ReactNode => {
    if (!commenting) return null;
    const placed = commenting.placed.filter((c) => at.includes(c.line));
    const pending = commenting.pending.filter((c) => at.includes(c.end) && !(editing && editing.start === c.start && editing.end === c.end));
    const edit = editing && at.includes(editing.end) ? editing : null;
    if (!placed.length && !pending.length && !edit) return null;
    return (
      <tr className="notes">
        <td colSpan={cols}>
          {placed.map((c, i) => <Note key={i} c={c} onJump={commenting.onJump} />)}
          {pending.map((c, i) => (
            <div className="note pending" key={`p${i}`}>
              <header>
                <b>Your comment</b> <span className="muted">not sent</span>
                <button className="link" onClick={() => setEditing(c)}>Edit</button>
                <button className="link" onClick={() => commenting.onChange(commenting.pending.filter((x) => x !== c))}>Delete</button>
              </header>
              <pre>{c.text}</pre>
            </div>
          ))}
          {edit && (
            <Editor
              key={`${edit.start}-${edit.end}`}
              initial={edit.text}
              onCancel={() => setEditing(null)}
              onSave={(text) => {
                commenting.onChange([...commenting.pending.filter((c) => !(c.start === edit.start && c.end === edit.end)), { start: edit.start, end: edit.end, text }]);
                setEditing(null);
              }}
            />
          )}
        </td>
      </tr>
    );
  };

  const unified = (h: Hunk, tok: Map<number, Token[]>) =>
    h.lines.map((l) => (
      <Fragment key={l.at}>
        <tr className={`${l.kind}${selected(l.at) ? " sel" : ""}`} onPointerEnter={() => enter(l.at)}>
          <td className="no" data-n={l.oldNo ?? ""} />
          <td className="no" data-n={l.newNo ?? ""}>{l.kind !== "meta" && add(l)}</td>
          <td className="code" data-line={l.at} data-sign={l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}><Code tokens={tok.get(l.at)} text={l.text} /></td>
        </tr>
        {notes([l.at], 3)}
      </Fragment>
    ));

  const sideBySide = (h: Hunk, tok: Map<number, Token[]>) =>
    pairs(h.lines).map(([a, b], i) => (
      <Fragment key={i}>
        <tr>
          <td className={`no ${a?.kind ?? "void"}`} data-n={a?.oldNo ?? ""}>{a && a.kind === "del" && add(a)}</td>
          <td className={`code ${a?.kind ?? "void"}${a && selected(a.at) ? " sel" : ""}`} data-line={a?.at} onPointerEnter={() => a && enter(a.at)}>{a && <Code tokens={tok.get(a.at)} text={a.text} />}</td>
          <td className={`no ${b?.kind ?? "void"}`} data-n={b?.newNo ?? ""}>{b && add(b)}</td>
          <td className={`code ${b?.kind ?? "void"}${b && selected(b.at) ? " sel" : ""}`} data-line={b?.at} onPointerEnter={() => b && enter(b.at)}>{b && <Code tokens={tok.get(b.at)} text={b.text} />}</td>
        </tr>
        {notes([...new Set([a?.at, b?.at])].filter((x) => x !== undefined), 4)}
      </Fragment>
    ));

  const cols = split ? 4 : 3;
  // Reviewers often quote just the file header; those comments go above the first hunk.
  const header = Array.from({ length: (file.hunks[0]?.at ?? file.end) - file.at }, (_, i) => file.at + i);
  const count = commenting ? [...commenting.placed.map((c) => c.line), ...commenting.pending.map((c) => c.end)].filter((l) => l >= file.at && l < file.end).length : 0;
  return (
    <section className="file" id={`file-${file.at}`}>
      <header>
        <button className="fold" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="chev" aria-hidden="true" />
          <span className="path">{file.status === "renamed" ? `${file.oldPath} → ${file.path}` : file.path}</span>
        </button>
        {file.status !== "modified" && <span className="pill">{file.status}</span>}
        {count > 0 && <span className="pill accent">{count} comment{count > 1 ? "s" : ""}</span>}
        <span className="stat"><b className="plus-n">+{file.added}</b> <b className="minus-n">−{file.deleted}</b></span>
      </header>
      {open &&
        (file.binary ? (
          <p className="muted pad">Binary file</p>
        ) : (
          <div className="scroll">
            <table className={split ? "diff split" : "diff"}>
              {split && <colgroup><col className="c-no" /><col /><col className="c-no" /><col /></colgroup>}
              <tbody>
                {notes(header, cols)}
                {file.hunks.map((h, i) => (
                  <Fragment key={h.at}>
                    <tr className="hunk">
                      <td colSpan={cols} data-line={h.at}>{h.header}</td>
                    </tr>
                    {notes([h.at], cols)}
                    {split ? sideBySide(h, tokens[i]) : unified(h, tokens[i])}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        ))}
    </section>
  );
});
