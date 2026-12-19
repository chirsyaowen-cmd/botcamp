/** A single delivered opportunity notice or group message. No authority to post or mark as read. */
export interface MessageSelection {
  readonly thread_id: string;
  readonly message_id: string;
  readonly seq: number;
  readonly updated_at: string;
}

export function isMessageSelection(input: unknown): input is MessageSelection {
  if (!input || typeof input !== "object" || Object.keys(input).length !== 4) return false;
  const {thread_id, message_id, seq, updated_at} = input as MessageSelection;
  return [thread_id, message_id].every(value => typeof value === "string" && /^[\w-]{1,160}$/.test(value))
    && Number.isSafeInteger(seq) && seq > 0 && seq < Number.MAX_SAFE_INTEGER
    && typeof updated_at === "string" && Number.isFinite(Date.parse(updated_at));
}

// Use the normal, permission-filtered history on every read. Cursors alone
// cannot identify an authorized message after a retraction or membership change.
export async function readSelectedMessage(selection: MessageSelection, read: (path: string) => Promise<unknown>) {
  if (!isMessageSelection(selection)) return;
  const {thread_id, message_id, seq, updated_at} = selection;
  const page = await read("/v1/platform/im/threads/" + thread_id + "/messages?after_seq=" + (seq - 1)
    + "&before_seq=" + (seq + 1) + "&limit=1") as {
      thread?: {thread_id:string; thread_kind:string; is_read_only?:boolean; is_agent_task?:boolean; description:string};
      messages?: (MessageSelection & {body:string; is_retracted:boolean; streaming_state:string; message_kind:string;
        notice?: {kind:string; links:{match_id?:string; intent_id?:string; label:string; search?:string}[]}})[];
    };
  const thread = page?.thread;
  const message = page?.messages?.[0];
  if (thread?.thread_id !== thread_id || message?.thread_id !== thread_id || message.message_id !== message_id ||
      message.seq !== seq || message.updated_at !== updated_at || message.is_retracted !== false ||
      message.streaming_state !== "final" || typeof message.body !== "string") return;
  const selected = {thread_id, message_id, seq, updated_at, body:message.body};
  if (thread.thread_kind === "group" && !thread.is_agent_task && thread.description !== "personal-task-v1"
      && message.message_kind === "text") {
    return {...selected, kind:"group", is_read_only:thread.is_read_only === true};
  }
  const notice = message.notice;
  if (thread.thread_kind !== "direct" || !message_id.startsWith("msg_notice_") ||
      !notice || !["match","brief"].includes(notice.kind) || !Array.isArray(notice.links)) return;
  // A mixed digest may also contain unrelated commitments, drafts and group activity.
  const links = notice.links.flatMap(({match_id, intent_id, label, search}) =>
    !search && match_id && intent_id && typeof label === "string" ? [{match_id, intent_id, label}] : []);
  if (links.length) return {...selected, kind:notice.kind, links};
}
