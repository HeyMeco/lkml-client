import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { dedupe, formatAddrs, parseAddrs } from "../shared/address.ts";
import { lintReply, type Issue } from "../shared/lint.ts";
import { insertBlock, joinBody, selectsQuote, splitBody, trimToSelection, visible } from "../shared/editor.ts";
import { trimQuotes, wrapText } from "../shared/quote.ts";
import { History } from "../shared/undo.ts";
import type { Account, PatchNews, PreviewMail, ReplyDraft, SendResult } from "../shared/types.ts";
import { Advice, openWarnings } from "./Advice.tsx";
import { api, mac, message, onHide } from "./lib.ts";
import { MailPreview } from "./MailPreview.tsx";
import { QuoteEditor, type Selection } from "./QuoteEditor.tsx";

export interface ComposerHandle {
  threadId: string | null;
  insert: (text: string) => void;
}

const TRAILERS = ["Reviewed-by", "Acked-by", "Tested-by", "Reported-by", "Nacked-by"];

export const Composer = forwardRef<ComposerHandle, { draft: ReplyDraft; keep: boolean; account: Account; onRef: (ref: string) => void; onClose: () => void; onSent: (r: SendResult) => void; onSaved: () => void }>(function Composer(
  { draft, keep, account, onRef, onClose, onSent, onSaved },
  ref,
) {
  const [d, setD] = useState(draft);
  const [stage, setStage] = useState<"edit" | "confirm" | "preview">("edit");
  const [mails, setMails] = useState<PreviewMail[]>([]);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);
  const [saved, setSaved] = useState(draft.updated > 0);
  const lines = useMemo(() => splitBody(d.body), [d.body]);
  const root = useRef<HTMLElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const history = useRef(new History<{ d: ReplyDraft; sel: Selection }>()).current;
  const sel = useRef<Selection>([0, 0]);
  const [select, setSelect] = useState<Selection | null>(null);
  const [picked, setPicked] = useState(false);
  const dirty = useRef(keep);
  const timer = useRef(0);
  const latest = useRef(d);
  latest.current = d;
  const writing = useRef<Promise<unknown>>(Promise.resolve());

  const save = () => {
    clearTimeout(timer.current);
    if (!dirty.current) return;
    dirty.current = false;
    writing.current = api("drafts/put", { draft: latest.current }).then(
      () => (setSaved(true), onSaved()),
      (e) => ((dirty.current = true), setNote({ bad: true, text: `Draft not saved: ${message(e)}` })),
    );
  };
  useEffect(() => {
    if (!dirty.current) return;
    timer.current = window.setTimeout(save, 600);
    return () => clearTimeout(timer.current);
  }, [d]);
  useEffect(() => save, []);
  useEffect(() => onHide(save), []);
  useEffect(() => {
    // Start where you write: below the quote and above the signature.
    const sig = lines.findLastIndex((l) => !l.mark && l.text === "-- ");
    const at = visible(sig > 0 ? lines.slice(0, sig) : lines).length;
    sel.current = [at, at];
    const el = area.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(at, at);
    const box = el.closest(".editor")!;
    const row = box.querySelectorAll<HTMLElement>(".lines > div")[(sig > 0 ? sig : lines.length) - 1];
    // Mostly the end of the quote, with some room below to write in.
    box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight * 0.7;
  }, []);

  const put = (next: ReplyDraft) => {
    dirty.current = true;
    setSaved(false);
    setNote(null);
    // Kept current here too, so two edits before the next render do not lose one.
    latest.current = next;
    setD(next);
  };
  const place = (at: number) => setSelect((sel.current = [at, at]));
  /** Edits with the same `kind` in quick succession are undone together. */
  const change = (p: Partial<ReplyDraft>, kind: string | null = null) => {
    const now = latest.current;
    if ((Object.keys(p) as (keyof ReplyDraft)[]).every((k) => p[k] === now[k])) return;
    history.record({ d: now, sel: sel.current }, kind);
    put({ ...now, ...p });
  };
  const travel = (way: "undo" | "redo") => {
    if (stage === "preview" || busy) return;
    const now = latest.current;
    const step = history[way]({ d: now, sel: sel.current });
    if (!step) return;
    put(step.d);
    sel.current = step.sel;
    if (step.d.body !== now.body) setSelect([...step.sel]);
  };
  useEffect(() => {
    const on = (e: Event) => {
      const { type } = (e as CustomEvent<{ type: string }>).detail;
      if ((type === "undo" || type === "redo") && root.current?.contains(document.activeElement)) travel(type);
    };
    addEventListener("desktop", on);
    return () => removeEventListener("desktop", on);
  });
  const insert = (text: string) => {
    const r = insertBlock(latest.current.body, sel.current[1], text);
    change({ body: r.body });
    setStage("edit");
    place(r.caret);
  };
  useImperativeHandle(ref, () => ({ threadId: d.threadId, insert: (quoted) => insert(`${quoted}\n\n`) }));

  const [news, setNews] = useState<PatchNews | null>(null);
  useEffect(() => {
    if (d.threadId) void api<{ news: PatchNews | null }>("thread/news", { id: d.threadId, message: d.inReplyTo ?? undefined }).then((n) => setNews(n.news), () => {});
  }, [d.threadId]);
  const issues = lintReply(d, undefined, news);
  const trimmed = useMemo(() => trimQuotes(d.body), [d.body]);
  const trim = () => {
    if (!picked) return change({ body: trimmed });
    const r = trimToSelection(lines, ...sel.current);
    change({ body: joinBody(r.lines) });
    setPicked(false);
    place(r.caret);
  };
  const show = (id: string) => {
    const el = document.getElementById(`m-${id}`);
    if (el) el.scrollIntoView({ block: "start" });
    else onRef(id);
  };
  const fix = (what: NonNullable<Issue["fix"]>) => {
    if (what === "trim") change({ body: trimmed });
    else if (what === "wrap") change({ body: wrapText(d.body) });
    else {
      const to = parseAddrs(d.to).map((a) => a.address);
      change({ cc: formatAddrs(dedupe([...parseAddrs(d.cc), ...(d.context?.recipients ?? []).map((address) => ({ name: "", address }))], to)) });
    }
  };
  const blocked = issues.some((i) => i.level === "error");
  const count = parseAddrs(d.to).length + parseAddrs(d.cc).length;

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setNote(null);
    try {
      await fn();
    } catch (e) {
      setNote({ bad: true, text: message(e) });
    } finally {
      setBusy("");
    }
  };
  const send = () =>
    run("Sending…", async () => {
      // A late autosave would bring the draft back after it was sent.
      clearTimeout(timer.current);
      dirty.current = false;
      await writing.current;
      const r = await api<SendResult>("send/real", { draft: d });
      if (r.error) {
        setStage("edit");
        throw new Error(`Not sent: ${r.error}. Your draft is saved.`);
      }
      onSent(r);
    });
  const edit = () => {
    if (stage === "preview") setSelect([...sel.current]);
    setStage("edit");
  };
  const preview = () =>
    run("Preparing…", async () => {
      setMails(await api<PreviewMail[]>("send/preview", { draft: d }));
      setStage("preview");
    });

  return (
    <section
      ref={root}
      className="composer"
      aria-label="Reply"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !blocked && !busy) setStage("confirm");
        if (e.key === "Escape" && stage !== "edit") edit();
        const key = e.key.toLowerCase();
        if ((mac ? e.metaKey : e.ctrlKey) && !e.altKey && (key === "z" || (key === "y" && !mac))) {
          e.preventDefault();
          if (!e.nativeEvent.isComposing) travel(key === "y" || e.shiftKey ? "redo" : "undo");
        }
      }}
    >
      <header>
        <b>{d.subject}</b>
        <span className="muted" role="status">{saved ? "Draft saved" : ""}</span>
        <button onClick={onClose} title="Close and keep the draft">Close</button>
      </header>
      {stage === "preview" ? (
        <MailPreview mails={mails} onRef={onRef} />
      ) : (
        <>
          <div className="fields">
            {account.aliases.length > 0 && (
              <label><span>From</span>
                <select value={d.from} onChange={(e) => change({ from: e.target.value })}>
                  {[account.email, ...account.aliases].map((a) => <option key={a}>{a}</option>)}
                </select>
              </label>
            )}
            <label><span>To</span><input value={d.to} onChange={(e) => change({ to: e.target.value }, "to")} /></label>
            <label><span>Cc</span><input value={d.cc} onChange={(e) => change({ cc: e.target.value }, "cc")} /></label>
            <label><span>Subject</span><input value={d.subject} onChange={(e) => change({ subject: e.target.value }, "subject")} /></label>
          </div>
          <div className="row tools">
            <button disabled={!history.canUndo} onClick={() => travel("undo")} title={`Undo (${mac ? "⌘Z" : "Ctrl+Z"})`}>Undo</button>
            <button disabled={!history.canRedo} onClick={() => travel("redo")} title={`Redo (${mac ? "⇧⌘Z" : "Ctrl+Y"})`}>Redo</button>
            <button
              disabled={!picked && trimmed === d.body}
              onClick={trim}
              title={picked ? "Keep only the selected lines of this quote. Your own text stays." : "Remove quotes below your last answer and shorten long ones above it. Select quoted lines to keep only those."}
            >
              {picked ? "Trim to selection" : "Trim quotes"}
            </button>
            <button onClick={() => change({ body: wrapText(d.body) })} title="Wrap your own text at 72 columns">Wrap</button>
            <select aria-label="Insert tag" value="" onChange={(e) => insert(`${e.target.value}: ${account.name} <${d.from || account.email}>\n`)}>
              <option value="" disabled>Insert tag</option>
              {TRAILERS.map((t) => <option key={t}>{t}</option>)}
            </select>
          </div>
          <QuoteEditor
            area={area}
            lines={lines}
            select={select}
            onSelect={(s) => (setPicked(selectsQuote(lines, ...s)), (sel.current = s))}
            onEdit={(next, caret, kind) => {
              change({ body: joinBody(next) }, kind);
              sel.current = [caret, caret];
              setPicked(false);
            }}
          />
        </>
      )}
      {note && <p className={note.bad ? "banner bad" : "banner"} role="alert">{note.text}</p>}
      {stage !== "preview" && <Advice issues={issues} onFix={fix} onShow={show} />}
      <footer className="row">
        {stage === "confirm" ? (
          <>
            <span>Send to {count} {count === 1 ? "address" : "addresses"}? List mail is public and cannot be recalled.{openWarnings(issues)}</span>
            <span className="grow" />
            <button onClick={() => setStage("edit")} disabled={!!busy}>Cancel</button>
            <button className="primary" autoFocus onClick={send} disabled={!!busy}>{busy || "Send now"}</button>
          </>
        ) : (
          <>
            <button className="primary" disabled={blocked || !!busy} onClick={() => setStage("confirm")}>Send…</button>
            {stage === "preview" ? <button onClick={edit}>Back to editing</button> : <button onClick={preview} disabled={!!busy}>Preview</button>}
            <button disabled={!!busy} onClick={() => run("Sending test…", async () => { await api("send/test", { draft: d }); setNote({ bad: false, text: `Test copy sent to ${d.from || account.email} only.` }); })}>Send to me</button>
            <span className="muted">{busy}</span>
            <span className="grow" />
            <button
              className="danger"
              onClick={async () => {
                if (!confirm("Discard this draft?")) return;
                clearTimeout(timer.current);
                dirty.current = false;
                await writing.current;
                await api("drafts/delete", { id: d.id });
                onSaved();
                onClose();
              }}
            >
              Discard
            </button>
          </>
        )}
      </footer>
    </section>
  );
});
