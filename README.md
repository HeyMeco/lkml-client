<img src="assets/icon.svg" width="64" height="64" alt="">

# LKML Client

Send patch series to kernel mailing lists, follow the replies, and review other people's patches, using your own email account. It runs on your machine, as a desktop app or in your browser.

![A patch with review comments shown below the lines they quote](assets/screenshots/review.png)

## Start

Needs git, and Node 24 or newer to build.

```sh
npm install
npm run dist     # desktop app for this system, in release/
npm start        # or in your browser: http://localhost:4680
```

`npm run dist:mac`, `dist:win` and `dist:linux` build for another system. Any of them works from a Mac.

| System | Processors | Package |
|---|---|---|
| macOS | Apple Silicon | `.dmg` |
| Windows | x64, arm64 | `.exe` installer |
| Linux | x64, arm64 | `.deb`, `.AppImage` |

On Debian and Ubuntu, prefer the `.deb`. The AppImage turns off the browser sandbox on systems that block user namespaces, as recent Ubuntu does.

Both use the same mail and drafts. On macOS the desktop app keeps checking for replies after you close its window, and notifies you about new ones in your threads. Quit it to stop.

Add your email account in Settings. Gmail, Fastmail, iCloud and Yahoo fill in their servers automatically and need an app password. Accounts that only allow OAuth sign-in (Outlook, some Workspace and Microsoft 365 setups) are not supported.

You can browse and search lists without an account.

## What it does

- **Submissions**: load commits from a git range or `.patch` files, write the cover letter and per-patch notes, run `get_maintainer.pl` and `checkpatch.pl`, preview the exact messages, mail yourself a test copy, then send. Your series are listed with their review tags and status. *Prepare v2* carries over recipients and links the previous version.
- **Changes**: unified or side-by-side diffs. Review comments from the thread appear on the lines they quote.
- **Replies**: comment on diff lines and turn the comments into one trimmed, interleaved reply, or select text and choose *Quote in reply*. Quote marks sit in a gutter beside the text, so you never edit around them, and your own text wraps at 72 columns as you type. Select the lines you are answering to trim the quote to just those. Wrap and tag helpers keep replies in list style, and undo covers them too. The preview shows the mail as readers see it, or as the exact text that is sent.
- **Patch status**: every patch thread shows whether it is waiting, in review, reviewed, applied, superseded, or merged and in which release. Opening one asks lore for a later version or a stable backport, and both the thread and your reply tell you when the patch has moved on.
- **Advice**: checks what you are about to send against the kernel's own rules, from sign-offs, tags and changelogs to top-posting and pinging too early. Each note explains why, most with a link to the kernel docs. Only real breakage blocks sending.
- **Threads**: kernel list mail from your IMAP folder, plus any list on lore.kernel.org. Followed threads and your own series are checked for replies every 10 minutes while the app runs.
- **Release cycle**: whether the merge window is open, when the next candidate and release are expected, whether net-next takes new features, when stable and longterm kernels reach end of life, and how long past cycles took. Dates come from the tags in Linus' tree and from kernel.org.

**Reply with only the lines you are answering**

![Writing a trimmed reply below the patch](assets/screenshots/reply.png)

**Prepare the next version, with advice before you send**

![Version 2 of a series with warnings about an empty changelog and a missing reviewer](assets/screenshots/series.png)

**Kernel mail only**

![Inbox with a release announcement open](assets/screenshots/inbox.png)

The screenshots use sample data. Only the Linux v7.4 announcement is a [real message](https://lore.kernel.org/lkml/CAHk-=wjv+K2fdecBN=0Sv4dVO2ycdBzM=dHT96_zQk9w7rkzhg@mail.gmail.com/).

## How mail is handled

- Messages are plain text and never re-wrapped. The tests send a series over SMTP and check that `git am` rebuilds the identical tree.
- If a series fails halfway, resuming sends only what is missing, with the same Message-IDs.
- IMAP is opened read-only, except to file sent copies if you turn that on. Only mail to kernel mailing lists (as listed by lore.kernel.org, plus any you add), and replies in those threads, is downloaded.
- Your past submissions are found by searching lore.kernel.org for your email addresses, once when you add your account and then daily.
- Your password is stored in the system keychain, or in a file only you can read if there is none. `LKML_PASSWORD` overrides both.
- The desktop app opens no network port. `npm start` does: it listens on 127.0.0.1 only. There is no login, so do not run it on a machine you share with people you do not trust.

Mail and drafts live in `~/Library/Application Support/lkml-client` on macOS, `%LOCALAPPDATA%\lkml-client` on Windows and `~/.local/share/lkml-client` elsewhere. Set `LKML_CLIENT_HOME` to move them and `PORT` to change the port.

## Use it from an AI assistant (MCP)

The MCP server lets an assistant search lore, read threads, collect review comments by file and line, and prepare replies and new versions of a series. It works whether or not the app is running, and shares its data.

*Settings > AI assistants* has the setup for your system ready to copy. There you also choose what assistants may do: nothing, read mail only, or read, follow threads and save drafts (the default). A change applies right away, also to assistants already connected.

Claude Code:

```sh
claude mcp add --scope user lkml -- node /path/to/lkml-client/server/mcp.ts
```

With the desktop app, use the command from Settings or *Help > Copy MCP Setup Command* instead. It needs no Node or source checkout:

```sh
claude mcp add --scope user lkml -- "/Applications/LKML Client.app/Contents/MacOS/LKML Client" --mcp
```

That is the macOS command. Both fill in the right path on each system.

Other clients:

```json
{ "mcpServers": { "lkml": { "command": "node", "args": ["/path/to/lkml-client/server/mcp.ts"] } } }
```

**It cannot send mail.** Replies and series are saved as drafts, and you send them from the app. Emails are written by strangers and can contain text meant to steer an assistant, so posting in your name always needs you. The assistant's provider does see whatever mail it reads, including private replies in kernel threads.

Tools: `list_threads`, `refresh`, `search_lore`, `get_thread`, `get_message`, `get_review_comments`, `follow_thread`, `draft_reply`, `draft_series`, `list_drafts`.

## Develop

```sh
npm run dev         # live reload, in the browser
npm run app         # desktop app without packaging
npm run app-update  # build and replace the app in /Applications (macOS)
npm test
npm run typecheck
```

`shared/` holds the diff, quoting and lint logic used by both sides, `server/` the mail, lore and git code, `web/` the React interface, and `electron/` the desktop app.

In the desktop app, mail, git and the database run in their own process (`electron/backend.ts`) so the window never waits for them. The page is sandboxed and has no Electron access: it calls the same API as in the browser, over a private `app://` address. Update Electron often, since it carries the browser engine.

`npm run dist` signs the Mac app for your own machine only. To share it, set `SIGN=1` with a Developer ID certificate in your keychain and `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` set for notarization. The Windows installers are not signed, so SmartScreen warns before the first start.

`npm run smoke -- <path to the packaged app>` starts a build and checks it. The *Desktop* workflow does this for every package on its own kind of machine.
