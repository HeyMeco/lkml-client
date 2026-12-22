import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseDiff } from "../shared/diff.ts";
import { buildReview, isQuote, mapReply, quoteRange, REVIEW_TRAILERS, type InlineComment } from "../shared/quote.ts";
import { parseSubject, type SubjectInfo } from "../shared/subject.ts";
import type { Account, Message, ReplyDraft, SeriesDraft, ThreadDetail } from "../shared/types.ts";
import { DiffFile, Note, type Commenting, type PlacedComment } from "./DiffView.tsx";
import { ago, api, download, message, nextVersion, quotedReply, replyTo, useStored, who } from "./lib.ts";
import { MessageBody } from "./MessageBody.tsx";

interface Item {
  m: Message;
  s: SubjectInfo;
  depth: number;
}

function order(messages: Message[]): Item[] {
  const ids = new Set(messages.map((m) => m.id));
  const kids = new Map<string, Message[]>();
  const roots: Message[] = [];
  for (const m of messages) {
    const parent = [m.inReplyTo, ...[...m.refs].reverse()].find((r) => r && r !== m.id && ids.has(r));
    if (parent) kids.set(parent, [...(kids.get(parent) ?? []), m]);
    else roots.push(m);
  }
  const out: Item[] = [];
  const seen = new Set<string>();
  const walk = (list: Message[], depth: number) => {
    const rank = (m: Message) => parseSubject(m.subject);
    const sorted = [...list].sort((a, b) => {
      const x = rank(a);
      const y = rank(b);
      if (!x.isReply && !y.isReply && x.version === y.version && x.index !== null && y.index !== null) return x.index - y.index;
      return a.date - b.date;
    });
    for (const m of sorted) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      out.push({ m, s: rank(m), depth });
      walk(kids.get(m.id) ?? [], depth + 1);
    }
  };
  walk(roots, 0);
  walk(messages.filter((m) => !seen.has(m.id)), 0); // reference loops
  return out;
}

/** Finds the patch each reply is about and pins its comments to lines of that patch. */
function placeComments(items: Item[]): Map<string, PlacedComment[]> {
  const by = new Map(items.map((i) => [i.m.id, i]));
  const maps = new Map<string, { patch: string; lines: (number | null)[] }>();
  const out = new Map<string, PlacedComment[]>();
  for (const { m, s } of items) {
    if (!s.isReply || m.body === null) continue;
    const parent = m.inReplyTo ? by.get(m.inReplyTo) : undefined;
    if (!parent?.m.body) continue;
    const up = maps.get(parent.m.id);
    if (parent.s.isReply && !up) continue;
    const patch = up?.patch ?? parent.m.id;
    const r = mapReply(parent.m.body, m.body, up?.lines);
    maps.set(m.id, { patch, lines: r.lines });
    const list = out.get(patch) ?? [];
    for (const c of r.comments) list.push({ ...c, author: who(m.from), when: ago(m.date), messageId: m.id });
    out.set(patch, list);
  }
  return out;
}

const snippet = (m: Message): string => (m.body ?? "").split("\n").find((l) => l.trim() && !isQuote(l) && !/wrote:\s*$|^(On|Le|Am) .*\d/.test(l)) ?? "";

export function ThreadView(props: {
  id: string;
  tab: string;
  account: Account | null;
  onTab: (tab: string) => void;
  onLoaded: (id: string) => void;
  onChanged: () => void;
  onRef: (ref: string) => void;
  onReply: (draft: ReplyDraft, keep: boolean) => void;
  /** Returns true when the text went into an already open reply. */
  onInsert: (threadId: string, quoted: string) => boolean;
  onSeries: (draft: SeriesDraft) => void;
  onNeedAccount: () => void;
  refresh: number;
}) {
  const { id, account } = props;
  const [data, setData] = useState<ThreadDetail | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [split, setSplit] = useStored("split", false);
  const [version, setVersion] = useState(0);
  const [patch, setPatch] = useState("");
  const [pending, setPending] = useStored<Record<string, InlineComment[]>>(`pending:${data?.id ?? id}`, {});
  const [pick, setPick] = useState<{ x: number; y: number; msg: string; from: number; to: number } | null>(null);
  const current = useRef(id);
  current.current = id;

  const load = useCallback(
    async (force: boolean) => {
      setLoading(true);
      setError("");
      try {
        const d = await api<ThreadDetail>("thread", { id, force });
        if (current.current !== id) return;
        setData(d);
        if (d.messages.some((m) => !m.read)) await api("thread/set", { id: d.id, read: true });
        props.onChanged();
        if (d.id !== id) props.onLoaded(d.id);
        else if (d.stale && !force) void load(true);
      } catch (e) {
        if (current.current === id) setError(message(e));
      } finally {
        if (current.current === id) setLoading(false);
      }
    },
    // The callbacks are recreated on every parent render; only the thread identity matters here.
    [id],
  );
  useEffect(() => {
    setData((d) => (d && (d.id === id || d.messages.some((m) => m.id === id)) ? d : null));
    setPatch("");
    setVersion(0);
    void load(false);
  }, [load, props.refresh]);

  const items = useMemo(() => order(data?.messages ?? []), [data]);
  const placed = useMemo(() => placeComments(items), [items]);
  const patches = useMemo(() => items.filter((i) => i.s.isPatch && !i.s.isReply), [items]);
  const versions = useMemo(() => [...new Set(patches.map((p) => p.s.version))].sort((a, b) => b - a), [patches]);
  const shown = versions.includes(version) ? version : (versions[0] ?? 1);
  const series = useMemo(() => patches.filter((p) => p.s.version === shown).sort((a, b) => (a.s.index ?? 1) - (b.s.index ?? 1)), [patches, shown]);
  const head = series[0] ?? items[0];
  const active = series.find((p) => p.m.id === patch) ?? series.find((p) => p.s.index !== 0) ?? series[0];
  const tab = props.tab === "changes" && patches.length ? "changes" : "talk";

  // Decide what starts open once per thread, not on every background refresh.
  const opened = useRef("");
  useEffect(() => {
    if (!data || opened.current === data.id) return;
    opened.current = data.id;
    const replies = items.filter((i) => i.s.isReply);
    const someRead = data.messages.some((m) => m.read);
    const start = new Set<string>();
    if (items[0]) start.add(items[0].m.id);
    if (patches.length === 1) start.add(patches[0].m.id);
    for (const r of replies) if (replies.length <= 15 || (someRead && !r.m.read)) start.add(r.m.id);
    setOpen(start);
  }, [data, items, patches]);

  useEffect(() => {
    const on = () => {
      const sel = getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return setPick(null);
      const lineOf = (n: Node | null): HTMLElement | null => (n instanceof Element ? n : (n?.parentElement ?? null))?.closest<HTMLElement>("[data-line]") ?? null;
      const a = lineOf(sel.anchorNode);
      const b = lineOf(sel.focusNode);
      const msg = a?.closest<HTMLElement>("[data-msg]")?.dataset.msg;
      if (!a || !b || !msg || b.closest<HTMLElement>("[data-msg]")?.dataset.msg !== msg) return setPick(null);
      const box = sel.getRangeAt(0).getBoundingClientRect();
      const [from, to] = [Number(a.dataset.line), Number(b.dataset.line)].sort((x, y) => x - y);
      setPick({ x: Math.min(Math.max(box.left + box.width / 2, 90), innerWidth - 90), y: Math.max(box.top - 8, 44), msg, from, to });
    };
    const clear = () => setPick(null);
    document.addEventListener("selectionchange", on);
    addEventListener("scroll", clear, true);
    return () => {
      document.removeEventListener("selectionchange", on);
      removeEventListener("scroll", clear, true);
    };
  }, []);

  const reply = (m: Message, body?: string, keep = false) => {
    if (!account) return props.onNeedAccount();
    props.onReply(replyTo(m, account, body), keep);
  };
  const quotePick = () => {
    const m = data?.messages.find((x) => x.id === pick?.msg);
    if (!pick || !m) return;
    const quoted = quoteRange(m, pick.from, pick.to);
    getSelection()?.removeAllRanges();
    setPick(null);
    if (!props.onInsert(m.threadId, quoted)) reply(m, quotedReply(m, quoted));
  };
  const set = async (p: { followed?: boolean; archived?: boolean }) => {
    if (!data) return;
    setData({ ...data, ...p });
    await api("thread/set", { id: data.id, ...p }).catch((e) => setError(message(e)));
    props.onChanged();
  };

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("input,textarea,select")) return;
      if (e.key === "r") {
        const m = tab === "changes" ? active?.m : items.filter((i) => open.has(i.m.id)).at(-1)?.m;
        if (m) reply(m);
      } else if (e.key === "f") void set({ followed: !data?.followed });
      else if (e.key === "e") void set({ archived: !data?.archived });
      else if ((e.key === "[" || e.key === "]") && tab === "changes" && active) {
        const next = series[series.indexOf(active) + (e.key === "]" ? 1 : -1)];
        if (next) setPatch(next.m.id);
      } else return;
      e.preventDefault();
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  });

  const jump = useCallback(
    (messageId: string) => {
      setOpen((o) => new Set(o).add(messageId));
      props.onTab("talk");
      setTimeout(() => document.getElementById(`m-${messageId}`)?.scrollIntoView({ block: "start" }), 60);
    },
    [props.onTab],
  );
  const commentingFor = (m: Message): Commenting => ({
    placed: placed.get(m.id) ?? [],
    pending: pending[m.id] ?? [],
    onChange: (next) => setPending({ ...pending, [m.id]: next }),
    onJump: jump,
  });

  if (!data) return <div className="empty">{error ? <><h2>Could not open this thread</h2><p>{error}</p><button onClick={() => load(true)}>Try again</button></> : <p role="status">Loading thread from lore.kernel.org…</p>}</div>;

  const waiting = series.filter((p) => pending[p.m.id]?.length);
  const finish = (m: Message) => {
    if (!account) return props.onNeedAccount();
    reply(m, buildReview(m, pending[m.id]), true);
    const rest = { ...pending };
    delete rest[m.id];
    setPending(rest);
  };
  const tagsFor = (p: Item) => {
    const cover = series.find((x) => x.s.index === 0);
    return data.messages
      .filter((m) => m.inReplyTo === p.m.id || (cover && m.inReplyTo === cover.m.id))
      .filter((m) => parseSubject(m.subject).isReply)
      .flatMap((m) => m.trailers.filter((t) => REVIEW_TRAILERS.includes(t.key)));
  };
  const exportMbox = async () => {
    const real = series.filter((p) => p.s.index !== 0);
    const { base64 } = await api<{ base64: string }>("thread/mbox", { ids: (real.length ? real : items).map((p) => p.m.id) });
    download(`${head.s.title.replace(/\W+/g, "-").slice(0, 60)}-v${shown}.mbox`, base64);
  };

  return (
    <article className="thread">
      <header className="thread-head">
        <h1>{head.s.title || head.m.subject}</h1>
        <div className="meta">
          {head.s.prefix && <span>{head.s.prefix}</span>}
          {versions.length > 1 ? (
            <select aria-label="Version" value={shown} onChange={(e) => (setVersion(Number(e.target.value)), setPatch(""))}>
              {versions.map((v) => <option key={v} value={v}>v{v}</option>)}
            </select>
          ) : patches.length > 0 && <span>v{shown}</span>}
          <span>{who(head.m.from)}</span>
          <span>{new Date(head.m.date).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</span>
          <a href={`https://lore.kernel.org/all/${encodeURIComponent(head.m.id)}/`} target="_blank" rel="noreferrer">lore</a>
        </div>
        <div className="row tools">
          <div className="tabs" role="tablist">
            <button role="tab" aria-selected={tab === "talk"} onClick={() => props.onTab("talk")}>Conversation <i>{items.length}</i></button>
            {patches.length > 0 && <button role="tab" aria-selected={tab === "changes"} onClick={() => props.onTab("changes")}>Changes <i>{series.filter((p) => p.s.index !== 0).length || 1}</i></button>}
          </div>
          <span className="grow" />
          {patches.length > 0 && <button aria-pressed={split} onClick={() => setSplit(!split)}>Side by side</button>}
          {tab === "talk" && items.length > 1 && <button onClick={() => setOpen(open.size >= items.length ? new Set() : new Set(items.map((i) => i.m.id)))}>{open.size >= items.length ? "Collapse all" : "Expand all"}</button>}
          <button aria-pressed={data.followed} title="Shortcut: f" onClick={() => set({ followed: !data.followed })}>{data.followed ? "Following" : "Follow"}</button>
          <button title="Shortcut: e" onClick={() => set({ archived: !data.archived })}>{data.archived ? "Unarchive" : "Archive"}</button>
          {patches.length > 0 && <button onClick={exportMbox} title="Download for git am">Save mbox</button>}
          <button disabled={loading} onClick={() => load(true)}>{loading ? "Checking…" : "Refresh"}</button>
          {head.m.mine && patches.length > 0 && account && <button className="primary" onClick={() => props.onSeries(nextVersion(account, head.m))}>Prepare v{(versions[0] ?? 1) + 1}</button>}
        </div>
        {(data.warning || error) && <p className="banner warn">{data.warning || error}</p>}
      </header>

      {tab === "talk" ? (
        <div className="messages">
          {items.map(({ m, s, depth }) => {
            const isOpen = open.has(m.id);
            const tags = s.isReply ? m.trailers.filter((t) => REVIEW_TRAILERS.includes(t.key)) : [];
            return (
              <section key={m.id} id={`m-${m.id}`} className={`msg${isOpen ? " open" : ""}${m.mine ? " mine" : ""}`} style={{ marginLeft: Math.min(depth, 7) * 14 }}>
                <header>
                  <button
                    className="fold"
                    aria-expanded={isOpen}
                    onClick={() => {
                      const next = new Set(open);
                      if (!next.delete(m.id)) next.add(m.id);
                      setOpen(next);
                    }}
                  >
                    <span className="chev" aria-hidden="true" />
                    <b>{who(m.from)}</b>
                    {!s.isReply && s.index !== null && <span className="pill">{s.index}/{s.total}</span>}
                    <span className="snip">{isOpen ? "" : s.isReply ? snippet(m) : s.title}</span>
                    {tags.map((t, i) => <span key={i} className={`pill ${t.key === "Nacked-by" ? "bad" : "good"}`}>{t.key}</span>)}
                    {!m.read && <span className="dot" aria-label="New" />}
                    <time title={new Date(m.date).toLocaleString()}>{ago(m.date)}</time>
                  </button>
                  {isOpen && <button onClick={() => reply(m)} title="Reply to all. Shortcut: r">Reply</button>}
                </header>
                {isOpen && (
                  <>
                    <details className="rcpt">
                      <summary>To {m.to.slice(0, 3).map(who).join(", ") || "unknown"}{m.to.length + m.cc.length > 3 ? ` and ${Math.max(0, m.to.length - 3) + m.cc.length} more` : ""}</summary>
                      <p>From: {m.from.address}<br />To: {m.to.map((a) => a.address).join(", ")}<br />{m.cc.length > 0 && <>Cc: {m.cc.map((a) => a.address).join(", ")}<br /></>}Message-ID: {m.id}</p>
                    </details>
                    {!s.isReply && s.title !== head.s.title && <h2>{s.title}</h2>}
                    <MessageBody id={m.id} body={m.body ?? "(not downloaded)"} split={split} onRef={props.onRef} commenting={!s.isReply && s.isPatch ? commentingFor(m) : undefined} />
                  </>
                )}
              </section>
            );
          })}
        </div>
      ) : (
        active && <Changes series={series} active={active} split={split} onPick={setPatch} commenting={commentingFor(active.m)} tags={tagsFor(active)} counts={(m) => (placed.get(m.id)?.length ?? 0) + (pending[m.id]?.length ?? 0)} onReply={() => reply(active.m)} onRef={props.onRef} />
      )}

      {waiting.length > 0 && (
        <div className="unsent">
          {waiting.map((p) => (
            <p className="banner" key={p.m.id}>
              <span>{pending[p.m.id].length} unsent comment{pending[p.m.id].length > 1 ? "s" : ""} on {p.s.index ? `patch ${p.s.index}` : "this patch"}</span>
              <button className="primary" onClick={() => finish(p.m)}>Write reply</button>
            </p>
          ))}
        </div>
      )}

      {pick && (
        <button className="quote-pop primary" style={{ left: pick.x, top: pick.y }} onPointerDown={(e) => e.preventDefault()} onClick={quotePick}>
          Quote in reply
        </button>
      )}
    </article>
  );
}

function Changes(props: { series: Item[]; active: Item; split: boolean; onPick: (id: string) => void; commenting: Commenting; tags: { key: string; value: string }[]; counts: (m: Message) => number; onReply: () => void; onRef: (r: string) => void }) {
  const { series, active, commenting } = props;
  const body = active.m.body ?? "";
  const files = useMemo(() => parseDiff(body), [body]);
  const intro = files.length ? body.split("\n").slice(0, files[0].at).join("\n") : body;
  const inDiff = (line: number) => files.some((f) => line >= f.at && line < f.end);
  const general = commenting.placed.filter((c) => !inDiff(c.line));
  const unique = [...new Set(props.tags.map((t) => `${t.key}: ${t.value}`))];
  const [copied, setCopied] = useState(false);
  return (
    <div className="changes">
      <nav aria-label="Patches and files">
        {series.length > 1 && (
          <ol className="patches">
            {series.map((p) => {
              const n = props.counts(p.m);
              return (
                <li key={p.m.id}>
                  <button aria-current={p === active} onClick={() => props.onPick(p.m.id)}>
                    <i>{p.s.index === 0 ? "Cover" : p.s.index}</i>
                    <span>{p.s.title}</span>
                    {n > 0 && <em aria-label={`${n} comments`}>{n}</em>}
                  </button>
                </li>
              );
            })}
          </ol>
        )}
        {files.length > 0 && (
          <ul className="files">
            {files.map((f) => (
              <li key={f.at}>
                <button title={f.path} onClick={() => document.getElementById(`file-${f.at}`)?.scrollIntoView({ block: "start" })}>
                  <span>{f.path.split("/").pop()}</span>
                  <small>{f.path.split("/").slice(0, -1).join("/")}</small>
                  <span className="stat"><b className="plus-n">+{f.added}</b> <b className="minus-n">−{f.deleted}</b></span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </nav>
      <div className="patch" key={active.m.id}>
        <header className="patch-head">
          <h2>{active.s.title}</h2>
          <button onClick={props.onReply} title="Shortcut: r">Reply to this patch</button>
        </header>
        {unique.length > 0 && (
          <div className="tagbox">
            <pre>{unique.join("\n")}</pre>
            <button onClick={() => navigator.clipboard.writeText(`${unique.join("\n")}\n`).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))}>{copied ? "Copied" : "Copy tags"}</button>
          </div>
        )}
        <MessageBody id={active.m.id} body={intro} split={props.split} onRef={props.onRef} />
        {general.length > 0 && <div className="general">{general.map((c, i) => <Note key={i} c={c} onJump={commenting.onJump} />)}</div>}
        <div data-msg={active.m.id}>
          {files.map((f) => <DiffFile key={f.at} file={f} split={props.split} commenting={commenting} />)}
        </div>
      </div>
    </div>
  );
}
