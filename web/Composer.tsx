import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { dedupe, formatAddrs, parseAddrs } from "../shared/address.ts";
import { lintReply, type Issue } from "../shared/lint.ts";
import { trimQuotes, wrapText } from "../shared/quote.ts";
import type { Account, ReplyDraft, SendResult } from "../shared/types.ts";
import { Advice, openWarnings } from "./Advice.tsx";
import { api, message, onHide } from "./lib.ts";

export interface ComposerHandle {
  threadId: string | null;
  insert: (text: string) => void;
}

const TRAILERS = ["Reviewed-by", "Acked-by", "Tested-by", "Reported-by", "Nacked-by"];

export const Composer = forwardRef<ComposerHandle, { draft: ReplyDraft; keep: boolean; account: Account; onClose: () => void; onSent: (r: SendResult) => void; onSaved: () => void }>(function Composer(
  { draft, keep, account, onClose, onSent, onSaved },
  ref,
) {
  const [d, setD] = useState(draft);
  const [stage, setStage] = useState<"edit" | "confirm" | "preview">("edit");
  const [raw, setRaw] = useState("");
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);
  const [saved, setSaved] = useState(draft.updated > 0);
  const area = useRef<HTMLTextAreaElement>(null);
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
    const el = area.current;
    if (!el) return;
    const sig = d.body.lastIndexOf("\n-- \n");
    const at = sig > 0 ? sig : d.body.length;
    el.focus();
    el.setSelectionRange(at, at);
    el.scrollTop = sig > 0 ? 0 : el.scrollHeight;
  }, []);

  const change = (p: Partial<ReplyDraft>) => {
    dirty.current = true;
    setSaved(false);
    setNote(null);
    setD((x) => ({ ...x, ...p }));
  };
  const insert = (text: string) => {
    const el = area.current;
    const at = el?.selectionStart ?? d.body.length;
    const before = d.body.slice(0, at);
    const lead = !before || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
    const next = `${before}${lead}${text}`;
    change({ body: next + d.body.slice(el?.selectionEnd ?? at) });
    setStage("edit");
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(next.length, next.length);
    });
  };
  useImperativeHandle(ref, () => ({ threadId: d.threadId, insert: (quoted) => insert(`${quoted}\n\n`) }));

  const issues = lintReply(d);
  const fix = (what: NonNullable<Issue["fix"]>) => {
    if (what === "trim") change({ body: trimQuotes(d.body) });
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
  const preview = () =>
    run("Preparing…", async () => {
      setRaw((await api<string[]>("send/preview", { draft: d }))[0]);
      setStage("preview");
    });

  return (
    <section
      className="composer"
      aria-label="Reply"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !blocked && !busy) setStage("confirm");
        if (e.key === "Escape" && stage !== "edit") setStage("edit");
      }}
    >
      <header>
        <b>{d.subject}</b>
        <span className="muted" role="status">{saved ? "Draft saved" : ""}</span>
        <button onClick={onClose} title="Close and keep the draft">Close</button>
      </header>
      {stage === "preview" ? (
        <pre className="raw">{raw}</pre>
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
            <label><span>To</span><input value={d.to} onChange={(e) => change({ to: e.target.value })} /></label>
            <label><span>Cc</span><input value={d.cc} onChange={(e) => change({ cc: e.target.value })} /></label>
            <label><span>Subject</span><input value={d.subject} onChange={(e) => change({ subject: e.target.value })} /></label>
          </div>
          <div className="row tools">
            <button onClick={() => change({ body: trimQuotes(d.body) })} title="Remove quoted text you are not answering">Trim quotes</button>
            <button onClick={() => change({ body: wrapText(d.body) })} title="Wrap your own text at 72 columns">Wrap</button>
            <select aria-label="Insert tag" value="" onChange={(e) => insert(`${e.target.value}: ${account.name} <${d.from || account.email}>\n`)}>
              <option value="" disabled>Insert tag</option>
              {TRAILERS.map((t) => <option key={t}>{t}</option>)}
            </select>
          </div>
          <textarea ref={area} className="mono" aria-label="Message" spellCheck value={d.body} onChange={(e) => change({ body: e.target.value })} />
        </>
      )}
      {note && <p className={note.bad ? "banner bad" : "banner"} role="alert">{note.text}</p>}
      {stage !== "preview" && <Advice issues={issues} onFix={fix} />}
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
            {stage === "preview" ? <button onClick={() => setStage("edit")}>Back to editing</button> : <button onClick={preview} disabled={!!busy}>Preview</button>}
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
