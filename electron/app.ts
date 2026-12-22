import { app, BrowserWindow, dialog, Menu, nativeTheme, Notification, powerMonitor, protocol, session, shell } from "electron";
import { page } from "../server/static.ts";
import { call, onBackend, pending, startBackend } from "./calls.ts";
import { contextMenu, mcpSetup, menu } from "./menu.ts";

const ORIGIN = "app://lkml";
const LINK = "lkml-client:";
const mac = process.platform === "darwin";
app.setAppUserModelId("com.heymeco.lkml-client"); // ties Windows notifications to the installed app
/** A closed window reopens instantly for this long; after that its memory is given back. */
const KEEP_HIDDEN = 10 * 60_000;

// A private scheme instead of a local port: nothing else on the machine can reach it.
protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } }]);

let win: BrowserWindow | null = null;
let lastHash = "";
let discard: NodeJS.Timeout | undefined;
let quitting = false;

const background = (): string => (nativeTheme.shouldUseDarkColors ? "#14181a" : "#ffffff");

/** One-way messages to the page. The page itself gets no Electron API at all. */
function tell(type: string, hash?: string): void {
  if (win && !win.webContents.isLoading()) win.webContents.executeJavaScript(`dispatchEvent(new CustomEvent("desktop", { detail: ${JSON.stringify({ type, hash })} })), 0`).catch(() => {});
}

function openWindow(hash?: string): void {
  clearTimeout(discard);
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (hash) tell("go", hash);
    else tell("refresh");
    return;
  }
  const w = new BrowserWindow({
    name: "main",
    windowStatePersistence: true,
    width: 1320,
    height: 860,
    minWidth: 480,
    minHeight: 400,
    show: false,
    title: "LKML Client",
    backgroundColor: background(),
    titleBarStyle: mac ? "hiddenInset" : "default",
    autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: mac, devTools: !app.isPackaged },
  });
  win = w;
  w.once("ready-to-show", () => w.show());
  w.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    if (!mac) return app.quit();
    // Mac apps stay open without a window, so replies keep arriving.
    const hide = () => {
      w.hide();
      discard = setTimeout(() => w.destroy(), KEEP_HIDDEN);
    };
    if (!w.isFullScreen()) return hide();
    w.once("leave-full-screen", hide);
    w.setFullScreen(false);
  });
  w.on("closed", () => {
    if (win === w) win = null;
  });
  w.webContents.on("did-navigate-in-page", (_e, url) => (lastHash = new URL(url).hash));
  w.webContents.on("render-process-gone", (_e, { reason }) => {
    if (reason !== "clean-exit" && !quitting) w.webContents.reload();
  });
  contextMenu(w);
  void w.loadURL(`${ORIGIN}/${hash ?? lastHash}`);
}

/** Only web addresses leave the app; mail comes from strangers and may link to anything. */
function openExternal(url: string): void {
  if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
}
app.on("web-contents-created", (_e, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (e) => {
    if (!e.url.startsWith(`${ORIGIN}/`)) e.preventDefault();
  });
  contents.on("will-attach-webview", (e) => e.preventDefault());
});

const json = (status: number, body: string): Response => new Response(body, { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (url.host !== "lkml") return json(403, '{"error":"Unknown host"}');
  if (!url.pathname.startsWith("/api/")) {
    const { headers, data } = await page(url.pathname);
    return new Response(data, { headers });
  }
  if (req.method !== "POST" || req.headers.get("x-lkml-client") !== "1") return json(403, '{"error":"Forbidden"}');
  const name = url.pathname.slice(5);
  if (name === "desktop/choose-folder") {
    const picked = win ? await dialog.showOpenDialog(win, { properties: ["openDirectory"], message: "Choose a git repository" }) : null;
    return json(200, JSON.stringify({ path: picked?.filePaths[0] ?? null }));
  }
  if (name === "mcp/setup") return json(200, JSON.stringify(mcpSetup()));
  const { status, json: body } = await call(name, await req.text());
  return json(status, body);
}

/** lkml-client://drafts and similar, as printed by the MCP server. Any website can open these, so they only pick a view. */
function openLink(link: string): void {
  const path = link.slice(LINK.length).replace(/^\/+|\/+$/g, "");
  openWindow(/^(inbox|following|submissions|drafts|settings|series\/[\w-]+)$/.test(path) ? `#/${path}` : undefined);
}
const linkIn = (argv: string[]): string | undefined => argv.find((a) => a.startsWith(LINK));

app.on("open-url", (e, url) => {
  e.preventDefault();
  void app.whenReady().then(() => openLink(url));
});
app.on("second-instance", (_e, argv) => {
  const link = linkIn(argv);
  if (link) openLink(link);
  else openWindow();
});
app.on("activate", () => app.isReady() && openWindow());
app.on("window-all-closed", () => {
  if (!mac) app.quit();
});

/** Mail that is half sent is finished first, and hiding the window makes it save what was just typed. */
let draining = false;
app.on("before-quit", (e) => {
  if (quitting) return;
  if (!win && !pending("send/real")) {
    quitting = true;
    return;
  }
  e.preventDefault();
  if (draining) return;
  draining = true;
  win?.hide();
  void (async () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    await wait(150);
    for (let i = 0; i < 40 && pending("drafts/put"); i++) await wait(50);
    if (pending("send/real")) {
      const { response } = await dialog.showMessageBox({ type: "warning", message: "Still sending your messages", detail: "If you quit now, open the draft later to send the rest.", buttons: ["Finish Sending, Then Quit", "Quit Now"], defaultId: 0, cancelId: 0 });
      while (response === 0 && pending("send/real")) await wait(200);
    }
    quitting = true;
    app.quit();
  })();
});

const shown = new Set<Notification>(); // keeps click handlers alive
function notify(title: string, body: string, hash: string): void {
  const n = new Notification({ title, body, silent: true });
  shown.add(n);
  n.on("click", () => openWindow(hash));
  for (const end of ["click", "close", "failed"] as const) n.on(end as "close", () => shown.delete(n));
  n.show();
}

onBackend((m) => {
  if (m.type === "badge") app.setBadgeCount(m.unread);
  else {
    tell("refresh");
    if (win?.isFocused()) return;
    if (m.replies.length > 3) notify(`New replies in ${m.replies.length} threads`, m.replies.map((r) => r.body).join("\n"), "#/following");
    else for (const r of m.replies) notify(r.title, r.body, r.hash);
  }
});

// Not awaited at the top level: Electron only gets ready once this module has finished loading.
void app.whenReady().then(() => {
  protocol.handle("app", (req) => handle(req).catch((e: Error) => json(500, JSON.stringify({ error: e.message }))));
  // Copying text is the only permission the page ever needs.
  session.defaultSession.setPermissionRequestHandler((_w, permission, done) => done(permission === "clipboard-sanitized-write"));
  session.defaultSession.setPermissionCheckHandler((_w, permission) => permission === "clipboard-sanitized-write");
  if (app.isPackaged) app.setAsDefaultProtocolClient(LINK.slice(0, -1));
  // Logging out must not be held up; hiding still saves drafts.
  powerMonitor.on("shutdown", () => {
    if (pending("send/real")) return;
    win?.hide();
    quitting = true;
  });
  nativeTheme.on("updated", () => win?.setBackgroundColor(background()));
  startBackend();
  Menu.setApplicationMenu(menu({ tell, openWindow, openExternal }));
  const link = linkIn(process.argv);
  if (link) openLink(link);
  else openWindow();
});
