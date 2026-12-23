export interface Addr {
  name: string;
  address: string;
}

export interface Trailer {
  key: string;
  value: string;
}

export interface Message {
  id: string;
  threadId: string;
  subject: string;
  from: Addr;
  to: Addr[];
  cc: Addr[];
  replyTo: Addr[];
  date: number;
  inReplyTo: string | null;
  refs: string[];
  /** null while only the list overview (headers) is known. */
  body: string | null;
  trailers: Trailer[];
  attachments: string[];
  read: boolean;
  mine: boolean;
}

export type SubmissionStatus = "waiting" | "in review" | "reviewed" | "applied" | "merged" | "superseded";

/** What became of a patch after this thread, as far as the lists show. */
export interface PatchNews {
  checked: number;
  /** The version this was looked up for. */
  version: number;
  /** A maintainer wrote in the thread that they took it. */
  applied: boolean;
  newer: { id: string; version: number; date: number } | null;
  /** The first mail about a stable backport. `title` is set when it is one patch of a series. */
  merged: {
    id: string;
    date: number;
    title: string | null;
    /** The first mainline release with the patch, such as "6.18". Null when it could not be found out. */
    release: string | null;
    /** Stable kernels a backport was posted for. */
    backports: string[];
  } | null;
}

export interface ThreadSummary {
  id: string;
  subject: string;
  from: Addr;
  date: number;
  lastDate: number;
  count: number;
  unread: number;
  patches: number;
  version: number;
  isPatch: boolean;
  followed: boolean;
  archived: boolean;
  tags: { reviewed: number; acked: number; tested: number };
  status: SubmissionStatus | null;
  release: string | null;
}

export interface ThreadDetail {
  id: string;
  followed: boolean;
  archived: boolean;
  messages: Message[];
  /** Null when this is not a patch. */
  status: SubmissionStatus | null;
  /** The release a merged patch is in, if known. */
  release: string | null;
  /** The local copy is old enough to be worth refreshing in the background. */
  stale: boolean;
  /** Set when lore could not be reached and only local copies are shown. */
  warning: string | null;
}

export type Security = "tls" | "starttls" | "none";

export interface ServerConfig {
  host: string;
  port: number;
  security: Security;
  user: string;
}

export interface Account {
  name: string;
  email: string;
  aliases: string[];
  signature: string;
  smtp: ServerConfig;
  imap: (ServerConfig & { folder: string; saveSent: boolean; sentFolder: string }) | null;
}

export interface ListInfo {
  name: string;
  address: string;
  lastSync: number;
}

/** What AI assistants may do through the MCP server: nothing, read, or also follow threads and save drafts. */
export type McpAccess = "off" | "read" | "draft";

export interface AppState {
  account: Account | null;
  hasPassword: boolean;
  /** "waiting" while the system asks the user for access to the saved password. */
  secretStore: "keychain" | "file" | "env" | "waiting";
  lists: ListInfo[];
  unread: { inbox: number; following: number; submissions: number };
  drafts: number;
  mcp: McpAccess;
  import: ImportState;
}

/** Progress of fetching your past submissions from lore. */
export interface ImportState {
  running: boolean;
  done: number;
  total: number;
  error: string | null;
}

export interface ReplyDraft {
  kind: "reply";
  id: string;
  updated: number;
  from: string;
  to: string;
  cc: string;
  subject: string;
  body: string;
  inReplyTo: string | null;
  refs: string[];
  threadId: string | null;
  /** The message being answered, for advice on the reply. */
  context?: { date: number; mine: boolean; recipients: string[] };
}

export interface SeriesPatch {
  author: Addr;
  /** Subject without the [PATCH ...] prefix. */
  title: string;
  body: string;
  /** Reviewer notes placed below the `---` line, not kept in git history. */
  notes: string;
}

export interface SeriesDraft {
  kind: "series";
  id: string;
  updated: number;
  from: string;
  to: string;
  cc: string;
  repo: string;
  range: string;
  prefix: string;
  version: number;
  cover: { enabled: boolean; title: string; blurb: string; stats: string };
  patches: SeriesPatch[];
  /** Message-ID of the previous version, linked from the changelog. */
  previous: string | null;
  sent: number;
  total: number;
  /** Output per patch, once checkpatch has run on what is loaded now. */
  checkpatch?: string[];
  /** What happened to the previous version, for advice on this one. */
  context?: PreviousVersion;
}

export interface PreviousVersion {
  date: number;
  reviewers: string[];
  tags: { title: string; tags: string[] }[];
}

export type Draft = ReplyDraft | SeriesDraft;

/** One mail of a draft, readable and as the exact text on the wire. */
export interface PreviewMail {
  from: string;
  to: string;
  cc: string;
  subject: string;
  body: string;
  raw: string;
}

export interface SendResult {
  sent: number;
  total: number;
  threadId: string | null;
  error: string | null;
  warnings: string[];
}

/** A tag in Linus Torvalds' tree: a release candidate, or a final release when rc is null. */
export interface ReleaseTag {
  version: string;
  rc: number | null;
  /** Calendar day in the tagger's time zone, YYYY-MM-DD. */
  date: string;
  /** Message-ID of the announcement on lore. */
  announcement: string | null;
}
export interface ReleaseTags {
  /** Oldest first. */
  tags: ReleaseTag[];
  checked: number;
  warning: string | null;
}

/** A stable or longterm kernel, as kernel.org lists it. */
export interface SupportedKernel {
  version: string;
  longterm: boolean;
  /** The newest point release and its day, YYYY-MM-DD. */
  latest: string;
  updated: string;
  /** Projected month of the last release, YYYY-MM. Null when kernel.org gives none. */
  eol: string | null;
  /** No more releases will follow. */
  ended: boolean;
}
export interface KernelSupport {
  /** Newest first. */
  kernels: SupportedKernel[];
  checked: number;
}

/** Whether netdev takes new features right now, as its maintainers publish it. */
export interface NetNext {
  open: boolean;
  /** Their own words, such as "Closed until January 4th". */
  note: string;
  checked: number;
}
