import { useEffect, useState } from "react";
import type { Account, AppState, McpAccess, Security, ServerConfig } from "../shared/types.ts";
import { lintAccount } from "../shared/lint.ts";
import { claudeCommand, clientConfig, type McpSetup } from "../shared/mcp.ts";
import { Advice } from "./Advice.tsx";
import { api, mac, message } from "./lib.ts";

interface Preset {
  smtp: [string, number, Security];
  imap: [string, number, Security];
  sent: string;
  /** The provider files its own copy of sent mail. */
  auto?: boolean;
  hint?: string;
}
const gmail: Preset = { smtp: ["smtp.gmail.com", 465, "tls"], imap: ["imap.gmail.com", 993, "tls"], sent: "[Gmail]/Sent Mail", auto: true, hint: "Google needs an app password here: turn on 2-Step Verification, then create one at myaccount.google.com/apppasswords." };
const outlook: Preset = { smtp: ["smtp-mail.outlook.com", 587, "starttls"], imap: ["outlook.office365.com", 993, "tls"], sent: "Sent", auto: true, hint: "Microsoft accounts only allow OAuth sign-in, which this client does not support yet." };
const icloud: Preset = { smtp: ["smtp.mail.me.com", 587, "starttls"], imap: ["imap.mail.me.com", 993, "tls"], sent: "Sent Messages", hint: "iCloud needs an app-specific password from account.apple.com." };
const PRESETS: Record<string, Preset> = {
  "gmail.com": gmail, "googlemail.com": gmail, "outlook.com": outlook, "hotmail.com": outlook, "live.com": outlook, "icloud.com": icloud, "me.com": icloud,
  "fastmail.com": { smtp: ["smtp.fastmail.com", 465, "tls"], imap: ["imap.fastmail.com", 993, "tls"], sent: "Sent", hint: "Fastmail needs an app password with mail access." },
  "kernel.org": { smtp: ["mail.kernel.org", 587, "starttls"], imap: ["", 993, "tls"], sent: "Sent", hint: "kernel.org forwards mail, so leave IMAP off or point it at the mailbox you forward to." },
  "yahoo.com": { smtp: ["smtp.mail.yahoo.com", 465, "tls"], imap: ["imap.mail.yahoo.com", 993, "tls"], sent: "Sent", hint: "Yahoo needs an app password." },
};

const blank: Account = { name: "", email: "", aliases: [], signature: "", smtp: { host: "", port: 587, security: "starttls", user: "" }, imap: null };
const PORTS = { smtp: { tls: 465, starttls: 587, none: 25 }, imap: { tls: 993, starttls: 143, none: 143 } };

function Server({ value, kind, onChange }: { value: ServerConfig; kind: "smtp" | "imap"; onChange: (p: Partial<ServerConfig>) => void }) {
  return (
    <div className="grid">
      <label className="wide">Server<input value={value.host} onChange={(e) => onChange({ host: e.target.value.trim() })} placeholder={`${kind}.example.org`} /></label>
      <label>Security
        <select value={value.security} onChange={(e) => onChange({ security: e.target.value as Security, port: PORTS[kind][e.target.value as Security] })}>
          <option value="tls">TLS</option><option value="starttls">STARTTLS</option><option value="none">None (local only)</option>
        </select>
      </label>
      <label>Port<input type="number" value={value.port} onChange={(e) => onChange({ port: Number(e.target.value) })} /></label>
      <label className="wide">Username<input value={value.user} autoComplete="off" onChange={(e) => onChange({ user: e.target.value })} /></label>
    </div>
  );
}

function Snippet({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <div className="row">
        <h3>{label}</h3><span className="grow" />
        <button aria-label={`Copy setup for ${label}`} onClick={() => navigator.clipboard.writeText(text).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))}>{copied ? "Copied" : "Copy"}</button>
      </div>
      <pre className="raw mono" tabIndex={0} aria-label={label}>{text}</pre>
    </>
  );
}

function Assistants({ access, onState }: { access: McpAccess; onState: (s: AppState) => void }) {
  const [setup, setSetup] = useState<McpSetup | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => void api<McpSetup>("mcp/setup").then(setSetup, (e) => setError(message(e))), []);

  const change = async (next: McpAccess) => {
    setBusy(true);
    setError("");
    try {
      onState(await api<AppState>("mcp/access", { access: next }));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <h2>AI assistants (MCP)</h2>
      <p className="muted">An assistant you connect can search lore and read the mail stored here, including private replies in kernel threads. Its provider sees what it reads. It can never send mail.</p>
      <label>Assistants may
        <select value={access} disabled={busy} onChange={(e) => void change(e.target.value as McpAccess)}>
          <option value="off">Do nothing (off)</option>
          <option value="read">Read mail only</option>
          <option value="draft">Read mail, follow threads and save drafts</option>
        </select>
      </label>
      {error && <p className="banner bad" role="alert">{error}</p>}
      {access !== "off" && setup && (
        <>
          <p className="muted">To connect one, run the command or add the configuration. Changes to access apply right away, also to assistants already connected.</p>
          <Snippet label="Claude Code" text={claudeCommand(setup)} />
          <Snippet label="Other clients" text={clientConfig(setup)} />
        </>
      )}
    </section>
  );
}

export function Settings({ state, onState }: { state: AppState; onState: (s: AppState) => void }) {
  const [a, setA] = useState<Account>(state.account ?? blank);
  const [password, setPassword] = useState("");
  const [folders, setFolders] = useState<{ path: string; use: string | null }[]>([]);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);
  const [list, setList] = useState("");
  const [listNote, setListNote] = useState("");
  const preset = PRESETS[a.email.split("@")[1]?.toLowerCase()];

  const setEmail = (email: string) => {
    const p = PRESETS[email.split("@")[1]?.toLowerCase()];
    const next = { ...a, email: email.trim() };
    if (p && (!a.smtp.host || Object.values(PRESETS).some((x) => x.smtp[0] === a.smtp.host))) {
      next.smtp = { host: p.smtp[0], port: p.smtp[1], security: p.smtp[2], user: next.email };
      next.imap = p.imap[0] ? { host: p.imap[0], port: p.imap[1], security: p.imap[2], user: next.email, folder: "INBOX", saveSent: !p.auto, sentFolder: p.sent } : null;
    } else if (!a.smtp.user || a.smtp.user === a.email) {
      next.smtp = { ...a.smtp, user: next.email };
      if (a.imap && a.imap.user === a.email) next.imap = { ...a.imap, user: next.email };
    }
    setA(next);
  };
  const imap = (p: Partial<NonNullable<Account["imap"]>>) => a.imap && setA({ ...a, imap: { ...a.imap, ...p } });

  const submit = async (save: boolean) => {
    setBusy(save ? "Saving…" : "Connecting…");
    setNote(null);
    try {
      const r = await api<{ smtp: string | null; imap: string | null; folders: { path: string; use: string | null }[] }>("account/test", { account: a, password });
      setFolders(r.folders);
      const failed = [r.smtp && `Sending (SMTP): ${r.smtp}`, r.imap && `Receiving (IMAP): ${r.imap}`].filter(Boolean).join("\n");
      if (save) {
        onState(await api<AppState>("account/save", { account: a, password }));
        setPassword("");
      }
      setNote(failed ? { bad: true, text: `${save ? "Saved, but the connection failed.\n" : ""}${failed}` } : { bad: false, text: save ? "Saved. Sending and receiving both work." : "Connection works." });
    } catch (e) {
      setNote({ bad: true, text: message(e) });
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="page">
      <h1>Settings</h1>
      <form className="card" onSubmit={(e) => (e.preventDefault(), void submit(true))}>
        <h2>Email account</h2>
        <div className="grid">
          <label className="wide">Name<input required value={a.name} onChange={(e) => setA({ ...a, name: e.target.value })} placeholder="As in your Signed-off-by" /></label>
          <label className="wide">Email<input required type="email" value={a.email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label className="wide">Password<input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={state.hasPassword ? "Saved. Type to replace" : ""} /></label>
        </div>
        {preset?.hint && <p className="banner">{preset.hint}</p>}
        <p className="muted">{state.secretStore === "keychain" || state.secretStore === "waiting" ? "Your password is kept in the system keychain." : state.secretStore === "env" ? "Your password comes from LKML_PASSWORD." : "No system keychain was found, so your password is kept in a file only you can read."}</p>
        <h3>Sending</h3>
        <Server kind="smtp" value={a.smtp} onChange={(p) => setA({ ...a, smtp: { ...a.smtp, ...p } })} />
        <h3>Receiving</h3>
        <label className="check"><input type="checkbox" checked={!!a.imap} onChange={(e) => setA({ ...a, imap: e.target.checked ? { host: "", port: 993, security: "tls", user: a.email, folder: "INBOX", saveSent: true, sentFolder: "Sent" } : null })} /> Read kernel list mail from my mailbox</label>
        {a.imap ? (
          <>
            <Server kind="imap" value={a.imap} onChange={imap} />
            <datalist id="folders">{folders.map((f) => <option key={f.path} value={f.path} />)}</datalist>
            <div className="grid">
              <label className="wide">Folder to read<input list="folders" value={a.imap.folder} onChange={(e) => imap({ folder: e.target.value })} /></label>
              <label className="wide">Sent folder<input list="folders" value={a.imap.sentFolder} disabled={!a.imap.saveSent} onChange={(e) => imap({ sentFolder: e.target.value })} /></label>
            </div>
            <label className="check"><input type="checkbox" checked={a.imap.saveSent} onChange={(e) => imap({ saveSent: e.target.checked })} /> Copy what I send to the sent folder (Gmail and Outlook do this themselves)</label>
            <p className="muted">Only mail to kernel mailing lists, and replies in those threads, is downloaded. All other email is ignored. Your mailbox is opened read-only.</p>
          </>
        ) : (
          <p className="muted">Without this, replies still arrive from lore.kernel.org for threads you follow or sent.</p>
        )}
        <h3>Writing</h3>
        <label>Other addresses you send from<input value={a.aliases.join(", ")} onChange={(e) => setA({ ...a, aliases: e.target.value.split(/,\s*/) })} onBlur={() => setA({ ...a, aliases: a.aliases.map((x) => x.trim()).filter(Boolean) })} placeholder="you@kernel.org, you@work.example" /></label>
        <label>Signature<textarea rows={2} value={a.signature} onChange={(e) => setA({ ...a, signature: e.target.value })} /></label>
        <Advice issues={lintAccount(a)} />
        {note && <p className={note.bad ? "banner bad pre" : "banner"} role="alert">{note.text}</p>}
        <div className="row">
          <button className="primary" disabled={!!busy}>Save</button>
          <button type="button" disabled={!!busy} onClick={() => submit(false)}>Test connection</button>
          <span className="muted" role="status">{busy}</span>
        </div>
      </form>

      <section className="card">
        <h2>Mailing lists</h2>
        <p className="muted">Lists are read from the public archive at lore.kernel.org. No subscription is needed.</p>
        <ul className="lists">
          {state.lists.map((l) => (
            <li key={l.name} className="row"><b>{l.name}</b> <span className="muted">{l.address}</span><span className="grow" /><button onClick={async () => onState(await api<AppState>("lists/remove", { name: l.name }))}>Remove</button></li>
          ))}
        </ul>
        <form
          className="row"
          onSubmit={async (e) => {
            e.preventDefault();
            setListNote("Adding…");
            try {
              onState(await api<AppState>("lists/add", { name: list }));
              setList("");
              setListNote("");
            } catch (err) {
              setListNote(message(err));
            }
          }}
        >
          <input aria-label="List name" value={list} onChange={(e) => setList(e.target.value)} placeholder="lkml, netdev, linux-mm, rust-for-linux" />
          <button disabled={!list.trim()}>Add list</button>
        </form>
        {listNote && <p className="muted" role="status">{listNote}</p>}
      </section>
      <Assistants access={state.mcp} onState={onState} />
      <p className="muted">Shortcuts: <kbd>j</kbd> <kbd>k</kbd> move between threads, <kbd>r</kbd> reply, <kbd>f</kbd> follow, <kbd>e</kbd> archive, <kbd>[</kbd> <kbd>]</kbd> previous and next patch, <kbd>/</kbd> search, <kbd>{mac ? "⌘" : "Ctrl"} Enter</kbd> send.</p>
    </div>
  );
}
