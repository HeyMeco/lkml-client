/** Messages between the main process and the backend process. */
export interface Call {
  id: number;
  name: string;
  body: string;
}
export interface Reply {
  title: string;
  body: string;
  hash: string;
}
export type FromBackend = { type: "result"; id: number; status: number; json: string } | { type: "synced"; replies: Reply[] } | { type: "badge"; unread: number };
