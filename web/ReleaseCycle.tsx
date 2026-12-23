import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { addDays, daysBetween, nextVersion, releaseCycle, type Cycle, type Step } from "../shared/cycle.ts";
import type { KernelSupport, NetNext, ReleaseTags } from "../shared/types.ts";
import { ago, api, message } from "./lib.ts";

function today(): string {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString().slice(0, 10);
}
/** Dates are calendar days, so they are never shifted to the local time zone. */
const day = (date: string, year = date.slice(0, 4) !== today().slice(0, 4)): string =>
  new Date(date).toLocaleDateString(undefined, { timeZone: "UTC", day: "numeric", month: "short", year: year ? "numeric" : undefined });

const month = (date: string): string => new Date(`${date}-01`).toLocaleDateString(undefined, { timeZone: "UTC", month: "short", year: "numeric" });

function when(date: string): string {
  const n = daysBetween(today(), date);
  if (n < 0) return `was expected ${day(date)}`;
  return `expected ${n === 0 ? "today" : n === 1 ? "tomorrow" : `${day(date)}, in ${n} days`}`;
}

const stepName = (s: Step, version: string): string => (s.rc === 0 ? "Merge window" : s.rc === null ? version : `rc${s.rc}`);

const Announcement = ({ id, title, children }: { id: string | null; title: string; children: ReactNode }) =>
  id ? <a href={`#/following?t=${encodeURIComponent(id)}`} title={title}>{children}</a> : <>{children}</>;

function advice({ version, steps, current }: Cycle): string {
  const rc = steps[current].rc ?? 0;
  const next = nextVersion(version);
  if (rc === 0) return `Maintainers are sending Linus the work they already collected for ${version}. Many trees take no new features until rc1 is out. Fixes can be sent at any time.`;
  if (rc < 6) return `Linus takes only fixes for ${version} now. This is a good time to post new features and cleanups, which maintainers collect for ${next}.`;
  return `Linus takes only fixes for ${version} now. New features must be reviewed and collected before the ${next} merge window opens, so a large series posted now may have to wait for ${nextVersion(next)}.`;
}

export function ReleaseCycle() {
  const [data, setData] = useState<ReleaseTags | null>(null);
  /** Undefined until the first answer. */
  const [net, setNet] = useState<NetNext | null>();
  /** Undefined until the first answer. */
  const [support, setSupport] = useState<KernelSupport | null>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (force: boolean) => {
    setBusy(true);
    const status = api<NetNext | null>("net-next", { force }).then(setNet, () => setNet(null));
    const kernels = api<KernelSupport | null>("kernel-support", { force }).then(setSupport, () => setSupport(null));
    try {
      setData(await api<ReleaseTags>("cycle", { force }));
      setError("");
    } catch (e) {
      setError(message(e));
    } finally {
      await Promise.all([status, kernels]);
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    void load(false);
    const t = setInterval(() => void load(false), 30 * 60_000);
    return () => clearInterval(t);
  }, [load]);

  const cycle = data && releaseCycle(data.tags);
  return (
    <div className="page">
      <div className="row">
        <h1>Release cycle</h1>
        <span className="grow" />
        {data && <span className="muted">Checked {ago(data.checked).replace(/^now$/, "just now").replace(/^\d+[mhd]$/, "$& ago")}</span>}
        <button disabled={busy} onClick={() => void load(true)}>Refresh</button>
      </div>
      {(error || data?.warning) && <p className={error ? "banner bad" : "banner warn"} role="alert">{error || data?.warning}</p>}
      {!data && busy && <p className="muted" role="status">Loading releases from git.kernel.org…</p>}
      {cycle && <Current cycle={cycle} net={net} />}
      {support !== undefined && <Support support={support} />}
      {cycle && cycle.past.length > 0 && <Past cycle={cycle} />}
    </div>
  );
}

function Current({ cycle, net }: { cycle: Cycle; net: NetNext | null | undefined }) {
  const { version, steps, current } = cycle;
  const now = steps[current];
  const next = steps[current + 1];
  const release = steps.at(-1)!;
  const done = Math.min(1, Math.max(0, daysBetween(now.start, today()) / daysBetween(now.start, next.start)));
  return (
    <section className="card">
      <h2>{now.rc === 0 ? `The merge window for Linux ${version} is open` : `Linux ${version}-rc${now.rc} is out`}</h2>
      <p>
        {now.rc === 0 ? `${version}-rc1 closes it, ` : next.rc === null ? `${version} is next, ` : `${version}-rc${next.rc} is next, `}{when(next.start)}.
        {next !== release && ` The final ${version} is ${when(release.start)}.`}
      </p>
      <ol className="cycle">
        {steps.map((s, i) => (
          <li key={s.rc ?? "final"} className={s.rc === 0 ? "window" : undefined} aria-current={i === current ? "step" : undefined} style={{ "--done": i < current ? 1 : i === current ? done : 0 } as CSSProperties}>
            <b>{s.rc === 0 ? stepName(s, version) : <Announcement id={s.announcement} title="Read the announcement">{stepName(s, version)}</Announcement>}</b>
            <time dateTime={s.start} title={s.estimated ? "Estimate" : undefined}>{s.estimated && "~"}{day(s.start, false)}</time>
            {i === current && <span className="today" style={{ left: `${done * 100}%` }}>Today</span>}
          </li>
        ))}
      </ol>
      {net !== undefined && (
        <p className="row">
          <a href="https://netdev.bots.linux.dev/net-next.html" target="_blank" rel="noreferrer">net-next</a>
          {net ? <><span className={`pill ${net.open ? "good" : "bad"}`}>{net.open ? "open" : "closed"}</span> {net.note}</> : <span className="muted">status could not be loaded</span>}
        </p>
      )}
      <p>{advice(cycle)} <a href="https://docs.kernel.org/process/2.Process.html" target="_blank" rel="noreferrer">How the process works</a></p>
      <p className="muted">Dates marked ~ are estimates: two weeks of merge window, then a candidate every Sunday up to rc7.{(now.rc ?? 0) < 8 && ` If Linus adds an rc8, the release moves to ${day(addDays(release.start, 7))}.`}</p>
    </section>
  );
}

function Support({ support }: { support: KernelSupport | null }) {
  return (
    <section className="card">
      <h2>Supported kernels</h2>
      {support ? (
        <div className="scroll-x">
          <table className="releases">
            <thead><tr><th>Version</th><th>Type</th><th>Latest release</th><th>Released</th><th>End of life</th></tr></thead>
            <tbody>
              {support.kernels.map((k) => (
                <tr key={k.version}>
                  <td>{k.version}</td>
                  <td>{k.longterm ? "Longterm" : "Stable"}</td>
                  <td>{k.latest}</td>
                  <td>{day(k.updated)}</td>
                  <td>{k.ended ? <span className="pill bad">Ended</span> : k.eol ? <time dateTime={k.eol}>{month(k.eol)}</time> : <span className="muted">Soon after the next release</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="muted">Could not be loaded from kernel.org.</p>}
      <p className="muted">End of life dates are projections by <a href="https://www.kernel.org/category/releases.html" target="_blank" rel="noreferrer">kernel.org</a> and are often extended.{support && Date.now() - support.checked > 86_400_000 && ` This is a copy saved on ${day(new Date(support.checked).toISOString().slice(0, 10))}, because kernel.org could not be reached.`}</p>
    </section>
  );
}

function Past({ cycle }: { cycle: Cycle }) {
  return (
    <section className="card">
      <h2>Past releases</h2>
      <div className="scroll-x">
        <table className="releases">
          <thead><tr><th>Version</th><th>Merge window opened</th><th>Released</th><th className="num">Candidates</th><th className="num">Days</th></tr></thead>
          <tbody>
            {cycle.past.map((p) => (
              <tr key={p.version}>
                <td><Announcement id={p.announcement} title="Read the announcement">{p.version}</Announcement></td>
                <td>{day(p.opened)}</td>
                <td>{day(p.released)}</td>
                <td className="num">{p.rcs}</td>
                <td className="num">{daysBetween(p.opened, p.released)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
