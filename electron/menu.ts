import { app, clipboard, Menu, type BrowserWindow, type MenuItemConstructorOptions } from "electron";
import { homeEnv } from "../server/paths.ts";
import { claudeCommand, type McpSetup } from "../shared/mcp.ts";

interface Actions {
  tell(type: string, hash?: string): void;
  openWindow(hash?: string): void;
  openExternal(url: string): void;
}

export const mcpSetup = (): McpSetup => ({
  command: process.env.APPIMAGE ?? app.getPath("exe"), // AppImages run from a temporary mount, so name the file itself
  args: [...(app.isPackaged ? [] : [app.getAppPath()]), "--mcp", ...(process.platform === "linux" ? ["--ozone-platform=headless"] : [])], // headless: works without a display
  env: homeEnv(),
});

export function menu({ tell, openWindow, openExternal }: Actions): Menu {
  const mac = process.platform === "darwin";
  const line: MenuItemConstructorOptions = { type: "separator" };
  const view = (label: string, hash: string, accelerator: string): MenuItemConstructorOptions => ({ label, accelerator, click: () => openWindow(hash) });
  const settings = view("Settings…", "#/settings", "CmdOrCtrl+,");
  return Menu.buildFromTemplate([
    ...(mac
      ? [{ label: app.name, submenu: [{ role: "about" }, line, settings, line, { role: "services" }, line, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, line, { role: "quit" }] } satisfies MenuItemConstructorOptions]
      : []),
    {
      label: "File",
      submenu: [
        { label: "New Series", accelerator: "CmdOrCtrl+N", click: () => (openWindow(), tell("series")) },
        line,
        ...(mac ? [] : [settings, line]),
        { role: mac ? "close" : "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        // The page decides: replies keep their own history, other fields use the built-in one.
        { label: "Undo", accelerator: "CmdOrCtrl+Z", click: () => tell("undo") },
        { label: "Redo", accelerator: mac ? "Cmd+Shift+Z" : "Ctrl+Y", click: () => tell("redo") }, line, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }, line,
        { label: "Find…", accelerator: "CmdOrCtrl+F", click: () => tell("find") },
        { label: "Find Next", accelerator: "CmdOrCtrl+G", click: () => tell("find-next") },
        { label: "Find Previous", accelerator: "CmdOrCtrl+Shift+G", click: () => tell("find-previous") },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, line, { role: "togglefullscreen" },
        ...(app.isPackaged ? [] : [line, { role: "reload" } as const, { role: "toggleDevTools" } as const]),
      ],
    },
    {
      label: "Go",
      submenu: [
        view("Inbox", "#/inbox", "CmdOrCtrl+1"), view("Following", "#/following", "CmdOrCtrl+2"), view("My Submissions", "#/submissions", "CmdOrCtrl+3"), view("Drafts", "#/drafts", "CmdOrCtrl+4"), view("Release Cycle", "#/cycle", "CmdOrCtrl+5"), line,
        { label: "Back", accelerator: "CmdOrCtrl+[", click: (_i, w) => (w as BrowserWindow | undefined)?.webContents.navigationHistory.goBack() },
        { label: "Forward", accelerator: "CmdOrCtrl+]", click: (_i, w) => (w as BrowserWindow | undefined)?.webContents.navigationHistory.goForward() },
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        { label: "LKML Client on GitHub", click: () => openExternal("https://github.com/HeyMeco/lkml-client") },
        { label: "Copy MCP Setup Command", click: () => clipboard.writeText(claudeCommand(mcpSetup())) },
      ],
    },
  ]);
}

/** Electron shows nothing on right-click by default. */
export function contextMenu(win: BrowserWindow): void {
  win.webContents.on("context-menu", (_e, p) => {
    const items: MenuItemConstructorOptions[] = [];
    if (p.misspelledWord) {
      items.push(...p.dictionarySuggestions.map((s) => ({ label: s, click: () => win.webContents.replaceMisspelling(s) })));
      items.push({ label: "Learn Spelling", click: () => win.webContents.session.addWordToSpellCheckerDictionary(p.misspelledWord) }, { type: "separator" });
    }
    if (/^https?:/i.test(p.linkURL)) items.push({ label: "Copy Link", click: () => clipboard.writeText(p.linkURL) });
    if (p.isEditable) items.push({ role: "cut", enabled: p.editFlags.canCut }, { role: "copy", enabled: p.editFlags.canCopy }, { role: "paste", enabled: p.editFlags.canPaste }, { role: "selectAll" });
    else if (p.selectionText.trim()) items.push({ role: "copy" });
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
}
