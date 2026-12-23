import { useEffect, useRef, useState, type ReactNode } from "react";
import { dedupe, formatAddrs, parseAddrs } from "../shared/address.ts";
import { forNetNext, lintSeries } from "../shared/lint.ts";
import { patchSubject } from "../shared/subject.ts";
import type { Account, Addr, NetNext, PreviewMail, SendResult, SeriesDraft, SeriesPatch } from "../shared/types.ts";
import { Advice, openWarnings } from "./Advice.tsx";
import { api, desktop, mac, message, onHide, windows } from "./lib.ts";
import { MailPreview } from "./MailPreview.tsx";
import { MessageBody } from "./MessageBody.tsx";

interface Loaded {
  patches: SeriesPatch[];
  coverStats: string;
  coverTitle: string;
  coverBlurb: string;
}

const toBase64 = async (f: File): Promise<string> => {
  let s = "";
  for (const b of new Uint8Array(await f.arrayBuffer())) s += String.fromCharCode(b);
  return btoa(s);
};

const Section = ({ title, children, side }: { title: string; children: ReactNode; side?: ReactNode }) => (
  <section className="card">
    <header className="row"><h2>{title}</h2><span className="grow" />{side}</header>
    {children}
  </section>
);

export function SeriesEditor({ draft, account, onSaved, onDone, onRef }: { draft: SeriesDraft; account: Account; onSaved: () => void; onDone: (r: SendResult | null) => void; onRef: (r: string) => void }) {
  const [d, setD] = useState(draft);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [preview, setPreview] = useState<PreviewMail[] | null>(null);
  const [confirming, setConfirming] = useState(false);
  const checks = d.checkpatch;
  const latest = useRef(d);
  latest.current = d;
  const dirty = useRef(false);
  const timer = useRef(0);
  const writing = useRef<Promise<unknown>>(Promise.resolve());
  const locked = d.sent > 0;

  const save = () => {
    clearTimeout(timer.current);
    if (!dirty.current) return;
    dirty.current = false;
    writing.current = api("drafts/put", { draft: latest.current }).then(onSaved, (e) => ((dirty.current = true), setNote({ bad: true, text: `Draft not saved: ${message(e)}` })));
  };
  useEffect(() => {
    if (!dirty.current) return;
    timer.current = window.setTimeout(save, 800);
    return () => clearTimeout(timer.current);
  }, [d]);
  useEffect(() => save, []);
  useEffect(() => onHide(save), []);

  const change = (p: Partial<SeriesDraft>) => {
    dirty.current = true;
    setConfirming(false);
    setPreview(null);
    setD((x) => ({ ...x, ...p }));
  };
  const cover = (p: Partial<SeriesDraft["cover"]>) => change({ cover: { ...latest.current.cover, ...p } });
  const run = async (label: string, fn: () => Promise<string | void>) => {
    setBusy(label);
    setNote(null);
    try {
      const text = await fn();
      if (text) setNote({ bad: false, text });
    } catch (e) {
      setNote({ bad: true, text: message(e) });
    } finally {
      setBusy("");
    }
  };
  const take = (l: Loaded) => {
    const old = latest.current;
    change({
      checkpatch: undefined,
      // Notes belong to a patch, so they follow its subject when the series is reloaded.
      patches: l.patches.map((p) => ({ ...p, notes: old.patches.find((o) => o.title === p.title)?.notes ?? "" })),
      cover: { enabled: old.previous || old.patches.length ? old.cover.enabled : l.patches.length > 1, title: old.cover.title || l.coverTitle, blurb: old.cover.blurb || l.coverBlurb, stats: l.coverStats },
    });
    return `Loaded ${l.patches.length} patch${l.patches.length > 1 ? "es" : ""}.`;
  };

  const [netNext, setNetNext] = useState<NetNext | null>(null);
  const wantsNetNext = forNetNext(d.prefix);
  // Asked again before sending, since a draft can stay open for days.
  useEffect(() => {
    if (wantsNetNext) void api<NetNext | null>("net-next").then(setNetNext, () => {});
  }, [wantsNetNext, confirming]);
  const issues = lintSeries(d, Date.now(), netNext);
  const blocked = issues.some((i) => i.level === "error");
  const total = d.patches.length + (d.cover.enabled ? 1 : 0);
  const count = parseAddrs(d.to).length + parseAddrs(d.cc).length;

  const send = () =>
    run("Sending…", async () => {
      clearTimeout(timer.current);
      dirty.current = false;
      await writing.current;
      const r = await api<SendResult>("send/real", { draft: latest.current });
      onSaved();
      if (!r.error) return void onDone(r);
      setConfirming(false);
      setD((x) => ({ ...x, sent: r.sent, total: r.total }));
      throw new Error(r.sent ? `Stopped after ${r.sent} of ${r.total}: ${r.error}. Resume to send the rest.` : `Nothing was sent: ${r.error}`);
    });

  return (
    <div className="page series">
      <header className="row">
        <h1>{d.version > 1 ? `New version (v${d.version})` : "New patch series"}</h1>
        <span className="grow" />
        <button
          className="danger"
          onClick={async () => {
            if (!confirm(locked ? "Discard this series? The messages already sent stay sent." : "Discard this series draft?")) return;
            clearTimeout(timer.current);
            dirty.current = false;
            await writing.current;
            await api("drafts/delete", { id: d.id });
            onSaved();
            onDone(null);
          }}
        >
          Discard
        </button>
      </header>
      {locked && <p className="banner warn">{d.sent} of {d.total} messages are already sent, so this series can no longer be edited. Resume to send the rest.</p>}

      <fieldset disabled={locked || !!busy}>
        <Section title="Patches">
          <form
            className="grid"
            onSubmit={(e) => {
              e.preventDefault();
              void run("Reading commits…", async () => {
                const l = await api<Loaded>("series/load", { repo: d.repo, range: d.range });
                localStorage.setItem("repo", d.repo);
                localStorage.setItem("range", d.range);
                return take(l);
              });
            }}
          >
            <label className="wide">Git repository<input className="mono" value={d.repo} placeholder={windows ? "C:\\src\\linux" : mac ? "/Users/you/src/linux" : "/home/you/src/linux"} onChange={(e) => change({ repo: e.target.value })} /></label>
            {desktop && <button type="button" onClick={() => void api<{ path: string | null }>("desktop/choose-folder").then(({ path }) => path && change({ repo: path }))}>Choose…</button>}
            <label>Commits<input className="mono" value={d.range} onChange={(e) => change({ range: e.target.value })} /></label>
            <button className="primary">{d.patches.length ? "Reload commits" : "Load commits"}</button>
          </form>
          <p className="muted">
            Or{" "}
            <label className="link">
              choose .patch files
              <input
                type="file"
                multiple
                accept=".patch,.eml,.mbox,text/*"
                hidden
                onChange={(e) => {
                  const files = [...(e.target.files ?? [])];
                  e.target.value = "";
                  if (files.length) void run("Reading files…", async () => take(await api<Loaded>("series/upload", { files: await Promise.all(files.map(async (f) => ({ name: f.name, base64: await toBase64(f) }))) })));
                }}
              />
            </label>{" "}
            made with git format-patch.
          </p>
          <div className="grid">
            <label>Subject prefix<input value={d.prefix} onChange={(e) => change({ prefix: e.target.value.replace(/[[\]]/g, "") })} placeholder="PATCH net-next" /></label>
            <label>Version<input type="number" min={1} max={99} value={d.version} onChange={(e) => change({ version: Math.max(1, Number(e.target.value) || 1) })} /></label>
            {account.aliases.length > 0 && <label>Send as<select value={d.from} onChange={(e) => change({ from: e.target.value })}>{[account.email, ...account.aliases].map((a) => <option key={a}>{a}</option>)}</select></label>}
          </div>
          {d.patches.length > 0 && (
            <ol className="loaded">
              {d.patches.map((p, i) => (
                <li key={i}>
                  <button className="fold" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>
                    <span className="chev" aria-hidden="true" />
                    <span className="path">{patchSubject(d.prefix, d.version, i + 1, d.patches.length, p.title)}</span>
                    {p.notes && <span className="pill">notes</span>}
                    {checks && <span className={`pill ${/ (ERROR|WARNING): /.test(checks[i]) ? "bad" : "good"}`}>{/ (ERROR|WARNING): /.test(checks[i]) ? "checkpatch issues" : "checkpatch ok"}</span>}
                  </button>
                  {open === i && (
                    <div className="inner">
                      {checks?.[i] && <pre className="raw small">{checks[i]}</pre>}
                      <label>Notes for reviewers<textarea className="mono" rows={3} value={p.notes} placeholder="Placed below the --- line, so it stays out of git history" onChange={(e) => change({ patches: d.patches.map((x, k) => (k === i ? { ...x, notes: e.target.value } : x)) })} /></label>
                      <MessageBody id="" body={p.body} split={false} onRef={onRef} />
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
          {d.patches.length > 0 && <button onClick={() => run("Running checkpatch…", async () => { change({ checkpatch: await api<string[]>("series/checkpatch", { repo: d.repo, patches: d.patches }) }); })}>Run checkpatch</button>}
        </Section>

        <Section title="Cover letter" side={<label className="check"><input type="checkbox" checked={d.cover.enabled} onChange={(e) => cover({ enabled: e.target.checked })} /> Include</label>}>
          {d.cover.enabled ? (
            <>
              <label>Subject<input value={d.cover.title} onChange={(e) => cover({ title: e.target.value })} placeholder="subsystem: what the series does" /></label>
              <label>Description<textarea className="mono" rows={12} value={d.cover.blurb} onChange={(e) => cover({ blurb: e.target.value })} /></label>
              {d.cover.stats && <pre className="raw small">{d.cover.stats}</pre>}
            </>
          ) : (
            <p className="muted">{d.version > 1 ? "Put the changelog in the patch notes." : "The first patch starts the thread."}</p>
          )}
        </Section>

        <Section
          title="Recipients"
          side={
            <button
              disabled={!d.patches.length}
              onClick={() =>
                run("Finding maintainers…", async () => {
                  const m = await api<{ to: Addr[]; cc: Addr[] }>("series/maintainers", { repo: d.repo, patches: d.patches });
                  const to = dedupe([...parseAddrs(d.to), ...m.to]);
                  change({ to: formatAddrs(to), cc: formatAddrs(dedupe([...parseAddrs(d.cc), ...m.cc], to.map((a) => a.address))) });
                  return `get_maintainer.pl suggested ${m.to.length + m.cc.length} addresses.`;
                })
              }
            >
              Find maintainers
            </button>
          }
        >
          <label>To<textarea rows={2} value={d.to} onChange={(e) => change({ to: e.target.value })} /></label>
          <label>Cc<textarea rows={3} value={d.cc} onChange={(e) => change({ cc: e.target.value })} /></label>
        </Section>
      </fieldset>

      {preview && <Section title="Preview"><MailPreview mails={preview} onRef={onRef} /></Section>}

      <footer className="sendbar">
        {note && <p className={note.bad ? "banner bad" : "banner"} role="alert">{note.text}</p>}
        {!locked && d.patches.length > 0 && <Advice issues={issues} />}
        <div className="row">
          {confirming ? (
            <>
              <span>{locked ? `Send the remaining ${d.total - d.sent} messages?` : `Send ${total} message${total > 1 ? "s" : ""} to ${count} addresses?`} List mail is public and cannot be recalled.{!locked && openWarnings(issues)}</span>
              <span className="grow" />
              <button onClick={() => setConfirming(false)} disabled={!!busy}>Cancel</button>
              <button className="primary" autoFocus onClick={send} disabled={!!busy}>{busy || "Send now"}</button>
            </>
          ) : (
            <>
              <button className="primary" disabled={(!locked && blocked) || !!busy} onClick={() => setConfirming(true)}>{locked ? "Resume…" : "Send…"}</button>
              {!locked && <button disabled={!d.patches.length || !!busy} onClick={() => run("Preparing…", async () => setPreview(await api<PreviewMail[]>("send/preview", { draft: d })))}>Preview</button>}
              {!locked && <button disabled={!d.patches.length || !!busy} onClick={() => run("Sending test…", async () => { await api("send/test", { draft: d }); return `Test copies sent to ${d.from || account.email} only.`; })}>Send to me</button>}
              <span className="muted" role="status">{busy}</span>
            </>
          )}
        </div>
      </footer>
    </div>
  );
}
