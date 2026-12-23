import { useCallback, useEffect, useRef, useState } from "react";
import { statusLabel } from "../shared/news.ts";
import { parseSubject } from "../shared/subject.ts";
import type { AppState, Draft, ReplyDraft, SendResult, SeriesDraft, ThreadSummary } from "../shared/types.ts";
import { Composer, type ComposerHandle } from "./Composer.tsx";
import { newSeries } from "../shared/draft.ts";
import { Find } from "./Find.tsx";
import { ago, api, desktop, go, lastSource, message, STATUS, statusClass, useRoute, who } from "./lib.ts";
import { ReleaseCycle } from "./ReleaseCycle.tsx";
import { SeriesEditor } from "./SeriesEditor.tsx";
import { Settings } from "./Settings.tsx";
import { ThreadView } from "./ThreadView.tsx";

const TITLES: Record<string, string> = { inbox: "Inbox", following: "Following", submissions: "My submissions", drafts: "Drafts", search: "Search" };
const EMPTY: Record<string, [string, string]> = {
  inbox: ["No list mail yet", "Kernel list mail from your mailbox shows up here. Other email is left alone."],
  following: ["Not following anything", "Press f in a thread to follow it. New replies are fetched from lore.kernel.org."],
  submissions: ["No submissions yet", "Send a series from here. Ones you posted before are fetched from lore.kernel.org."],
  list: ["No threads loaded", "Refresh to read the latest messages from lore.kernel.org."],
  search: ["No matches", "Search uses lore.kernel.org syntax, such as s:sched f:peterz or dfn:mm/slub.c."],
};

export function App() {
  const route = useRoute();
  const [state, setState] = useState<AppState | null>(null);
  const [fatal, setFatal] = useState("");
  const [threads, setThreads] = useState<ThreadSummary[] | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(200);
  const [archived, setArchived] = useState(false);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);
  const [composing, setComposing] = useState<{ draft: ReplyDraft; keep: boolean } | null>(null);
  const [series, setSeries] = useState<SeriesDraft | null>(null);
  const [refresh, setRefresh] = useState(0);
  const composer = useRef<ComposerHandle>(null);
  const search = useRef<HTMLInputElement>(null);
  const { view, arg } = route;
  const listing = ["inbox", "following", "submissions", "list", "search", "drafts"].includes(view);

  const loadState = useCallback(() => api<AppState>("state").then((s) => (setState(s), setFatal(""), s), (e) => (setFatal(message(e)), null)), []);
  const loadDrafts = useCallback(() => api<Draft[]>("drafts").then(setDrafts, () => {}), []);
  const seq = useRef(0);
  const loadThreads = useCallback(async () => {
    if (!["inbox", "following", "submissions", "list"].includes(view)) return;
    const mine = ++seq.current;
    const t = await api<ThreadSummary[]>("threads", { view, list: arg, text: filter, limit, archived }).catch((e) => (setNote({ bad: true, text: message(e) }), []));
    if (mine === seq.current) setThreads(t);
  }, [view, arg, filter, limit, archived]);
  const reload = useCallback(() => void Promise.all([loadThreads(), loadState(), loadDrafts()]), [loadThreads, loadState, loadDrafts]);

  useEffect(() => {
    void loadDrafts();
    void loadState().then((s) => {
      if (s && !location.hash) go(s.account ? { view: s.account.imap ? "inbox" : "submissions" } : { view: "settings" }, true);
    });
  }, []);
  useEffect(() => {
    setThreads(null);
    setFilter("");
    setLimit(200);
    setArchived(false);
    setNote(null);
  }, [view, arg]);
  useEffect(() => {
    const t = setTimeout(loadThreads, filter ? 150 : 0);
    return () => clearTimeout(t);
  }, [loadThreads]);
  useEffect(() => {
    const t = setInterval(reload, 45_000);
    return () => clearInterval(t);
  }, [reload]);

  const importing = !!state?.import.running;
  const imported = useRef(false);
  useEffect(() => {
    // Refresh once more after it stops, so the last threads show up.
    if (!importing && !imported.current) return;
    imported.current = importing;
    if (!importing) return reload();
    const t = setInterval(reload, 3000);
    return () => clearInterval(t);
  }, [importing, reload]);

  const waiting = state?.secretStore === "waiting";
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(loadState, 2000);
    return () => clearInterval(t);
  }, [waiting, loadState]);

  const work = async (label: string, fn: () => Promise<string | void>) => {
    setBusy(label);
    setNote(null);
    try {
      const text = await fn();
      if (text) setNote({ bad: false, text });
    } catch (e) {
      setNote({ bad: true, text: message(e) });
    } finally {
      setBusy("");
      reload();
    }
  };
  const sync = () =>
    work("Checking…", async () => {
      if (view === "list") await api("lists/sync", { name: arg });
      else if (view === "inbox") await api("sync/mail");
      else {
        if (view === "submissions" && state?.account) setState(await api<AppState>("sync/mine"));
        await api("sync/followed");
      }
    });
  // A list opened after a break is stale; fetch without being asked.
  useEffect(() => {
    if (view !== "list" || !state) return;
    const l = state.lists.find((x) => x.name === arg);
    if (l && Date.now() - l.lastSync > 5 * 60_000 && !busy) void sync();
  }, [view, arg, !!state]);

  const runSearch = (list: string, query: string) =>
    work("Searching lore.kernel.org…", async () => {
      go({ view: "search", arg: query });
      const found = await api<ThreadSummary[]>("search", { list, query });
      seq.current++;
      setThreads(found);
    });
  useEffect(() => {
    if (view === "search" && arg && threads === null && !busy) void runSearch("all", arg);
  }, [view, arg, threads === null]);

  const openRef = useCallback((ref: string) => go({ ...route, view: listing ? view : "following", thread: ref, tab: "talk" }), [route, listing, view]);
  const startSeries = (d: SeriesDraft) => {
    setSeries(d);
    go({ view: "series", arg: d.id });
  };
  const openSeries = view === "series" ? (series?.id === arg ? series : (drafts.find((d): d is SeriesDraft => d.id === arg && d.kind === "series") ?? null)) : null;
  useEffect(() => {
    if (view !== "series") setSeries(null);
    // Drafts can also be written by the MCP server, so look again before showing them.
    if (view === "series" || view === "drafts") void loadDrafts();
  }, [view, arg]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("input,textarea,select")) return;
      if (e.key === "/") search.current?.focus();
      else if ((e.key === "j" || e.key === "k") && threads?.length) {
        const at = threads.findIndex((t) => t.id === route.thread);
        const next = threads[Math.min(threads.length - 1, Math.max(0, at + (e.key === "j" ? 1 : -1)))];
        go({ ...route, thread: next.id, tab: "talk" });
        document.getElementById(`t-${next.id}`)?.scrollIntoView({ block: "nearest" });
      } else return;
      e.preventDefault();
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, [threads, route]);

  const createSeries = () => (state?.account ? startSeries(newSeries(state.account, lastSource())) : go({ view: "settings" }));
  // Menu commands and new mail, sent by the desktop app.
  useEffect(() => {
    const on = (e: Event) => {
      const { type, hash } = (e as CustomEvent<{ type: string; hash?: string }>).detail;
      if (type === "refresh") reload();
      else if (type === "series") createSeries();
      else if (type === "go" && hash) location.hash = hash;
      else if ((type === "undo" || type === "redo") && !document.activeElement?.closest(".composer")) document.execCommand(type);
    };
    addEventListener("desktop", on);
    return () => removeEventListener("desktop", on);
  });

  if (!state) return <div className="empty">{fatal ? <><h2>Cannot reach the client</h2><p>{fatal}</p><button onClick={() => void loadState()}>Try again</button></> : null}</div>;

  const nav = (v: string, label: string, n = 0, a = "") => (
    <a href={`#/${v}${a ? `/${encodeURIComponent(a)}` : ""}`} aria-current={view === v && arg === a ? "page" : undefined}>
      <span>{label}</span>
      {n > 0 && <em>{n}</em>}
    </a>
  );
  const sentNote = (r: SendResult) => setNote({ bad: r.warnings.length > 0, text: [`Sent ${r.sent} message${r.sent > 1 ? "s" : ""}.`, ...r.warnings].join(" ") });

  return (
    <div className={`app${route.thread ? " reading" : ""}`}>
      <nav className="side" aria-label="Main">
        <div className="brand"><img src="/icon.svg" alt="" width="24" height="24" /> LKML Client</div>
        <button className="primary" onClick={createSeries}>New series</button>
        {nav("inbox", "Inbox", state.unread.inbox)}
        {nav("following", "Following", state.unread.following)}
        {nav("submissions", "My submissions", state.unread.submissions)}
        {nav("drafts", "Drafts", state.drafts)}
        <h2>Lists</h2>
        {state.lists.map((l) => <span key={l.name} className="contents">{nav("list", l.name, 0, l.name)}</span>)}
        {!state.lists.length && <a href="#/settings">Add a list</a>}
        <span className="grow" />
        {nav("cycle", "Release cycle")}
        {nav("settings", "Settings")}
      </nav>

      {listing && (
        <section className="threads" aria-label="Threads">
          <header>
            <div className="row">
              <h1>{view === "list" ? arg : TITLES[view]}</h1>
              <span className="grow" />
              {["inbox", "following", "submissions"].includes(view) && <button aria-pressed={archived} onClick={() => setArchived(!archived)}>Archived</button>}
              {!["search", "drafts"].includes(view) && <button disabled={!!busy || (view === "inbox" && !state.account?.imap)} onClick={sync}>Refresh</button>}
            </div>
            {view !== "drafts" && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const text = filter.trim();
                  if (!text) return;
                  if (/^https?:\/\/|^<?[^\s@]+@[^\s@]+>?$/.test(text)) openRef(text);
                  else void runSearch(view === "list" ? arg : "all", text);
                }}
              >
                <input ref={search} type="search" aria-label="Filter threads or search lore" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter, or press Enter to search lore" />
              </form>
            )}
            {view === "submissions" && importing && <p className="muted" role="status">{state.import.total ? `Fetching your past submissions: ${state.import.done} of ${state.import.total} patches` : "Looking for your past submissions on lore.kernel.org…"}</p>}
            {view === "submissions" && state.import.error && <p className="banner warn">Past submissions are incomplete: {state.import.error}</p>}
            {busy && <p className="muted" role="status">{busy}</p>}
            {note && <p className={note.bad ? "banner bad" : "banner"} role="alert">{note.text}</p>}
          </header>
          {view === "drafts" ? (
            <ul>
              {drafts.map((d) => (
                <li key={d.id}>
                  <button
                    className="item"
                    onClick={() => {
                      if (d.kind === "series") return startSeries(d);
                      setComposing({ draft: d, keep: false });
                      if (d.threadId) go({ view: "drafts", thread: d.threadId });
                    }}
                  >
                    <span className="subj">{d.kind === "series" ? d.cover.title || d.patches[0]?.title || "Untitled series" : d.subject}</span>
                    <span className="sub"><span>{d.kind === "series" ? `Series v${d.version}${d.sent ? `, ${d.sent} of ${d.total} sent` : ""}` : `Reply to ${d.to}`}</span><time>{ago(d.updated)}</time></span>
                  </button>
                </li>
              ))}
              {!drafts.length && <li className="none"><b>No drafts</b><p>Replies and series are saved here as you write.</p></li>}
            </ul>
          ) : (
            <ul>
              {threads?.map((t) => <Row key={t.id} t={t} status={view === "submissions"} active={t.id === route.thread} onClick={() => go({ ...route, thread: t.id, tab: "talk" })} />)}
              {threads?.length === 0 && !busy && (
                <li className="none">
                  <b>{filter ? "Nothing matches here" : archived ? "Nothing archived" : EMPTY[view]?.[0]}</b>
                  <p>{filter ? "Press Enter to search lore.kernel.org." : archived ? "" : EMPTY[view]?.[1]}</p>
                </li>
              )}
              {view === "list" && !filter && threads && threads.length > 0 && (
                <li className="none"><button disabled={!!busy} onClick={() => work("Loading older messages…", async () => { await api("lists/sync", { name: arg, older: true }); setLimit((l) => l + 200); })}>Load older</button></li>
              )}
            </ul>
          )}
        </section>
      )}

      <main>
        {waiting && <p className="banner warn keychain" role="status">Waiting for access to your saved password. Answer the system's keychain dialog, which may be behind this window. Until then, mail is not checked or sent.</p>}
        {view === "cycle" && <ReleaseCycle />}
        {view === "settings" && <Settings state={state} onState={setState} />}
        {view === "series" && (state.account && openSeries ? (
          <SeriesEditor
            key={openSeries.id}
            draft={openSeries}
            account={state.account}
            onRef={openRef}
            onSaved={() => (void loadDrafts(), void loadState())}
            onDone={(r) => {
              go({ view: r ? "submissions" : "drafts", thread: r?.threadId ?? null });
              reload();
              if (r) setTimeout(() => sentNote(r), 50); // after the view switch clears old notes
            }}
          />
        ) : <div className="empty"><h2>This draft is gone</h2><p>It was sent or discarded.</p></div>)}
        {listing && route.thread && (
          <button className="back" onClick={() => go({ ...route, thread: null })}>Back to list</button>
        )}
        {listing && (route.thread ? (
          <ThreadView
            id={route.thread}
            tab={route.tab}
            account={state.account}
            refresh={refresh}
            onTab={(tab) => go({ ...route, tab }, true)}
            onLoaded={(id) => go({ ...route, thread: id }, true)}
            onChanged={reload}
            onRef={openRef}
            onReply={(draft, keep) => setComposing({ draft, keep })}
            onInsert={(threadId, quoted) => {
              if (!composer.current || composer.current.threadId !== threadId) return false;
              composer.current.insert(quoted);
              return true;
            }}
            onSeries={startSeries}
            onNeedAccount={() => (setNote({ bad: true, text: "Add your email account in Settings to reply." }))}
          />
        ) : !composing && <div className="empty"><p>{state.account ? "Pick a thread to read it." : <>Browse lists right away, or <a href="#/settings">add your email account</a> to reply and send patches.</>}</p></div>)}
        {composing && state.account && listing && (
          <Composer
            key={composing.draft.id}
            ref={composer}
            draft={composing.draft}
            keep={composing.keep}
            onRef={openRef}
            account={state.account}
            onClose={() => setComposing(null)}
            onSaved={() => (void loadDrafts(), void loadState())}
            onSent={(r) => {
              setComposing(null);
              sentNote(r);
              setRefresh((n) => n + 1);
              reload();
            }}
          />
        )}
      </main>
      {desktop && <Find />}
    </div>
  );
}

function Row({ t, status, active, onClick }: { t: ThreadSummary; status: boolean; active: boolean; onClick: () => void }) {
  const s = parseSubject(t.subject);
  return (
    <li id={`t-${t.id}`}>
      <button className={`item${t.unread ? " unread" : ""}`} aria-current={active} onClick={onClick}>
        <span className="subj">{s.title || t.subject}</span>
        <span className="sub"><span className="who">{who(t.from)}</span><time>{ago(t.lastDate)}</time></span>
        <span className="sub facts">
          {t.isPatch && <span>{s.prefix.replace(/^PATCH ?/, "") || "patch"}{t.version > 1 ? ` v${t.version}` : ""}{t.patches > 1 ? `, ${t.patches} patches` : ""}</span>}
          <span>{t.count} message{t.count > 1 ? "s" : ""}{t.unread && t.unread < t.count ? `, ${t.unread} new` : ""}</span>
          {t.tags.reviewed > 0 && <span className="pill good" title="Reviewed-by">{t.tags.reviewed} reviewed</span>}
          {t.tags.acked > 0 && <span className="pill good" title="Acked-by">{t.tags.acked} acked</span>}
          {t.tags.tested > 0 && <span className="pill good" title="Tested-by">{t.tags.tested} tested</span>}
          {t.status && (status || t.status !== "waiting") && <span className={statusClass(t.status)} title={STATUS[t.status]}>{statusLabel(t)}</span>}
        </span>
      </button>
    </li>
  );
}
