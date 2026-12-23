import { memo, useEffect, useLayoutEffect, useRef, type ClipboardEvent, type CSSProperties, type RefObject } from "react";
import { copyRange, depth, editLines, locate, visible, wrapTyped, type Line } from "../shared/editor.ts";

export type Selection = [start: number, end: number];

const Row = memo(function Row({ mark, text }: Line) {
  const n = depth({ mark, text });
  return (
    <div className={n ? `q q${Math.min(3, n)}` : undefined}>
      <span className="marks">{">".repeat(n)}</span>
      <span>{text || "\u200b"}</span>
    </div>
  );
});

/**
 * A text box with the quote marks in a gutter. The textarea takes the typing with invisible text;
 * the lines drawn behind it wrap the same way, so the gutter stays aligned.
 */
export function QuoteEditor({ area, lines, select, onSelect, onEdit }: {
  area: RefObject<HTMLTextAreaElement | null>;
  lines: Line[];
  /** A selection to apply once. A new array applies it again. */
  select: Selection | null;
  onSelect: (s: Selection) => void;
  onEdit: (lines: Line[], caret: number, kind: string | null) => void;
}) {
  const rows = useRef<HTMLDivElement>(null);
  const text = visible(lines);

  useLayoutEffect(() => {
    if (!select || !area.current) return;
    area.current.focus({ preventScroll: true });
    area.current.setSelectionRange(...select);
    rows.current?.children[locate(lines, select[1]).line]?.scrollIntoView({ block: "nearest" });
  }, [select]);

  // React's onSelect misses selections made from a menu or by code.
  useEffect(() => {
    const on = () => {
      const el = area.current;
      if (el && document.activeElement === el) onSelect([el.selectionStart, el.selectionEnd]);
    };
    document.addEventListener("selectionchange", on);
    return () => document.removeEventListener("selectionchange", on);
  });

  // Setting a different value than the browser has moves the caret to the end. Put it back before the next key.
  const moved = useRef<number | null>(null);
  const settle = () => {
    const at = moved.current;
    moved.current = null;
    if (at === null || !area.current) return;
    area.current.setSelectionRange(at, at);
    rows.current?.children[locate(lines, at).line]?.scrollIntoView({ block: "nearest" });
  };
  useLayoutEffect(settle);
  const edit = (next: string, caret: number, kind: string | null, wrap = false) => {
    let r = editLines(lines, next, caret);
    if (wrap) r = wrapTyped(lines, r.lines, r.caret);
    if (visible(r.lines) !== area.current?.value) {
      moved.current = r.caret;
      requestAnimationFrame(settle); // When the text ends up as it was, nothing renders.
    }
    onEdit(r.lines, r.caret, kind);
  };
  const copy = (e: ClipboardEvent<HTMLTextAreaElement>, cut: boolean) => {
    const { selectionStart: start, selectionEnd: end } = e.currentTarget;
    const raw = copyRange(lines, start, end);
    if (raw === null) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", raw);
    if (cut) edit(text.slice(0, start) + text.slice(end), start, null);
  };

  return (
    <div className="editor mono" style={{ "--marks": Math.min(6, Math.max(2, ...lines.map(depth))) } as CSSProperties}>
      <div className="sheet">
        <div className="lines" ref={rows} aria-hidden="true">{lines.map((l, i) => <Row key={i} mark={l.mark} text={l.text} />)}</div>
        <textarea
          ref={area}
          aria-label="Message"
          spellCheck
          value={text}
          onCopy={(e) => copy(e, false)}
          onCut={(e) => copy(e, true)}
          onChange={(e) => {
            const { inputType: type = "", isComposing } = e.nativeEvent as InputEvent;
            const kind = /^insert(Text|CompositionText)$/.test(type) ? "type" : /^deleteContent/.test(type) ? "delete" : null;
            edit(e.target.value, e.target.selectionEnd, kind, type === "insertText" && !isComposing);
          }}
        />
      </div>
    </div>
  );
}
