import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import { canonicalizeLedgerJson, computeIntentFingerprint } from "./bc-task-ledger.js";
import { visibleThread } from "./contact-visibility.js";
import { visibleSender } from "./group-interactions.js";
import type { PlatformMessageView, PlatformStore, PlatformThreadSummary, WorkspaceTaskView } from "./platform-store.js";

export interface TimelineRoom {
  thread: PlatformThreadSummary;
  messages: PlatformMessageView[];
  task?: WorkspaceTaskView;
  draft?: WorkspaceTaskView;
  has_delivery?: boolean;
}

function denied(): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "无法访问该私人记录，请检查主 Agent 和任务权限。");
}

function conflict(): never {
  throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 409, "请求编号已用于另一条消息，请核对发送记录。");
}

function fingerprint(input: unknown) {
  return computeIntentFingerprint({method: "POST", path: "/im/main-agent/turn", businessParams: input});
}

// Persist only the dispatch decision, never the private text, excerpt or model output.
function receipt(route: Record<string, unknown>) {
  const {thread_id, reply_to_message_id, draft_source, expected_draft_task_id, kind} = route;
  const source = draft_source as Record<string, unknown> | undefined;
  if (![thread_id, reply_to_message_id, expected_draft_task_id, source?.task_id, source?.artifact_id]
    .every(id => id === undefined || (typeof id === "string" && /^[\w.:-]{1,160}$/u.test(id))) ||
      typeof kind !== "string" || !["chat", "discussion", "materials", "draft", "continue", "legacy"].includes(kind) ||
      (source && (!Number.isSafeInteger(source.revision) || !Number.isSafeInteger(source.expected_revision)))) denied();
  return canonicalizeLedgerJson({thread_id, reply_to_message_id, expected_draft_task_id, kind,
    ...(source ? {draft_source: {task_id: source.task_id, artifact_id: source.artifact_id,
      revision: source.revision, expected_revision: source.expected_revision}} : {})});
}

const initialized = new WeakSet<PlatformStore>();

/** Owner-side projection only. Never use merged or reclassified messages as model inputs. */
export class AgentTimeline {
  private readonly store: PlatformStore;
  private readonly owner: string;
  private readonly main: string;

  constructor(store: PlatformStore, owner: string, main: string) {
    this.store = store;
    this.owner = owner;
    this.main = main;
    this.authorize();
    if (initialized.has(store)) return;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS im_agent_categories (
        owner_id TEXT NOT NULL, message_id TEXT NOT NULL REFERENCES im_messages(message_id) ON DELETE CASCADE,
        target_id TEXT REFERENCES im_threads(thread_id) ON DELETE CASCADE, PRIMARY KEY(owner_id,message_id)
      );
      CREATE TABLE IF NOT EXISTS im_agent_routes (
        owner_id TEXT NOT NULL, main_id TEXT NOT NULL, client_id TEXT NOT NULL,
        fingerprint TEXT NOT NULL, route TEXT NOT NULL, PRIMARY KEY(owner_id,main_id,client_id)
      );
    `);
    // A lazy initialization inside an outer transaction may still roll back.
    if (!this.db.isTransaction) initialized.add(store);
  }

  private get db() { return this.store.getDatabaseHandle(); }

  private authorize() {
    if (this.store.getActorById(this.owner)?.kind !== "human" ||
        this.store.projectReviews.main(this.owner)?.actor_id !== this.main) denied();
  }

  private roomKind(thread: PlatformThreadSummary, executing = false) {
    if (thread.is_public || thread.is_saved_messages || thread.is_screening_thread || thread.members.length !== 2) return;
    const user = thread.members.find(m => m.actor_id === this.owner);
    const bot = thread.members.find(m => m.kind === "bot");
    if (!user || !bot || this.store.isBlockedEitherDirection(this.owner, bot.actor_id)) return;
    // The owner can still read earlier tasks, but a replacement assistant cannot execute them.
    if (bot.actor_id !== this.main && (executing || (this.store.getBotOwnerActorId(bot.actor_id) !== this.owner &&
        !(bot.actor_id === "act_bot_doc_writer" && bot.bot_engine === "builtin")))) return;
    if (thread.thread_kind === "direct" && thread.peer_actor?.actor_id === bot.actor_id) {
      if (thread.is_agent_task) return "task";
      if (bot.actor_id === this.main) return "chat";
    }
    if (thread.thread_kind === "group" && user.role === "owner" && thread.description === "personal-task-v1") return "task";
  }

  private requireRoom(id: unknown, executing = false) {
    if (typeof id !== "string" || !id) denied();
    try {
      const thread = this.store.getThreadSummaryForActor(id, this.owner);
      return this.roomKind(thread, executing) ?? denied();
    } catch (error) {
      if (error instanceof BotCampApiError) denied();
      throw error;
    }
  }

  // Select and order eligible room IDs before reading messages, attachments
  // or revision bodies. Activity on an older message or task can put a room
  // back at the top without changing im_threads.last_message_at.
  private directory() {
    const rows = this.db.prepare(`SELECT t.thread_id, t.thread_kind, t.direct_pair_key,
      t.last_message_at, a.actor_id AS bot, a.owner_actor_id AS bot_owner, a.bot_engine,
      (SELECT MAX(msg.updated_at) FROM im_messages msg WHERE msg.thread_id=t.thread_id
        AND msg.message_kind<>'system' AND ${visibleSender("msg")}) AS message_time,
      (SELECT MAX(w.updated_at) FROM workspace_tasks w WHERE w.thread_id=t.thread_id
        AND w.requested_by_actor_id=m.actor_id) AS task_time
      FROM im_members m JOIN im_threads t ON m.thread_id=t.thread_id
      JOIN im_members p ON p.thread_id=t.thread_id AND p.actor_id<>m.actor_id
      JOIN platform_actors a ON a.actor_id=p.actor_id AND a.kind='bot'
      WHERE m.actor_id=? AND t.is_public=0 AND t.is_saved_messages=0 AND t.is_screening_thread=0
        AND (t.thread_kind='direct' OR
          (t.thread_kind='group' AND m.role='owner' AND t.description='personal-task-v1'))
        AND NOT EXISTS (SELECT 1 FROM im_members other WHERE other.thread_id=t.thread_id
          AND other.actor_id<>p.actor_id AND other.actor_id<>m.actor_id)
        AND ${visibleThread}`).all(this.owner, this.owner, this.owner);
    const sources = new Set<string>();
    const tasks: {id: string; last: string}[] = [];
    const blocked = new Map<string, boolean>();
    for (const row of rows) {
      const bot = String(row.bot);
      if (bot !== this.main && row.bot_owner !== this.owner &&
          !(bot === "act_bot_doc_writer" && row.bot_engine === "builtin")) continue;
      if (!blocked.has(bot)) blocked.set(bot, this.store.isBlockedEitherDirection(this.owner, bot));
      if (blocked.get(bot)) continue;
      const id = String(row.thread_id);
      if (row.thread_kind === "direct" && !String(row.direct_pair_key).startsWith("agent-task:")) {
        if (bot === this.main) sources.add(id);
        continue;
      }
      sources.add(id);
      if (row.message_time === null && row.task_time === null) continue;
      const last = [row.last_message_at, row.message_time, row.task_time].map(t => String(t ?? "")).sort();
      tasks.push({id, last: last[2] ?? ""});
    }
    tasks.sort((a,b) => b.last.localeCompare(a.last) || a.id.localeCompare(b.id));
    return {sources, tasks};
  }

  private loadRoom(id: string): TimelineRoom | undefined {
    const page = this.store.listAgentRoomMessages({threadId: id, viewerActorId: this.owner});
    const {thread, tasks} = page;
    if (this.roomKind(thread) !== "task") denied();
    const task = tasks[0];
    const draft = tasks.find(t => t.artifacts.length || t.revision_history?.length);
    const messages = page.messages.filter(m => m.message_kind !== "system");
    if (!messages.length && !task) return;
    const last = messages.reduce((time, m) => m.updated_at > time ? m.updated_at : time,
      task && task.updated_at > thread.last_message_at ? task.updated_at : thread.last_message_at);
    const has_delivery = tasks.some(t => t.status === "delivered" || t.status === "accepted" ||
      t.revision_history?.some(v => v.revision < t.revision && v.artifacts.length));
    return {thread: {...thread, last_message_at: last}, messages, has_delivery, ...(task && {task}), ...(draft && {draft})};
  }

  readTask(id: unknown): TimelineRoom {
    this.authorize();
    if (typeof id !== "string" || this.requireRoom(id) !== "task") denied();
    const room = this.loadRoom(id);
    this.authorize();
    return room ?? denied();
  }

  page(limit?: number) {
    this.authorize();
    const {sources, tasks} = this.directory();
    const rooms: TimelineRoom[] = [];
    for (const {id} of tasks) {
      if (limit !== undefined && rooms.length >= limit) break;
      const room = this.loadRoom(id);
      if (room) rooms.push(room);
    }
    const destinations = new Set(tasks.map(t => t.id));
    const moves: Record<string, string | null> = {};
    const indices = this.db.prepare(`SELECT c.message_id, m.thread_id, c.target_id FROM im_agent_categories c
      JOIN im_messages m ON m.message_id=c.message_id WHERE c.owner_id=? AND m.retracted_at IS NULL
      ORDER BY c.message_id`).all(this.owner);
    for (const row of indices) {
      const target = row.target_id === null ? null : String(row.target_id);
      if (sources.has(String(row.thread_id)) && (target === null || destinations.has(target))) {
        moves[String(row.message_id)] = target;
      }
    }
    this.authorize();
    return {rooms, moves, has_more: tasks.length > rooms.length};
  }

  read() {
    const {rooms, moves} = this.page();
    return {rooms, moves};
  }

  move(messageId: string, threadId: string | null) {
    this.authorize();
    this.store.runAtomicTransaction(() => {
      const message = this.store.getMessageByIdForViewer(messageId, this.owner);
      if (!message || message.is_retracted || message.message_kind === "system") denied();
      this.requireRoom(message.thread_id);
      if (threadId !== null && this.requireRoom(threadId) !== "task") denied();
      this.db.prepare(`INSERT INTO im_agent_categories(owner_id,message_id,target_id) VALUES(?,?,?)
        ON CONFLICT(owner_id,message_id) DO UPDATE SET target_id=excluded.target_id`).run(this.owner, messageId, threadId);
    });
  }

  checkUploads(attachments: unknown, threadId: string) {
    this.authorize();
    this.requireRoom(threadId, true);
    if (attachments === undefined) return;
    if (!Array.isArray(attachments) || attachments.length > 6) denied();
    for (const file of attachments) {
      if (!file || typeof file.upload_id !== "string" || file.content != null || file.unified_diff != null) denied();
      // The general IM API permits forwarding readable files. Private tasks only accept the
      // owner's uploads. sendMessage binds unassigned uploads in the message transaction.
      if (!this.db.prepare("SELECT 1 FROM platform_uploads WHERE upload_id=? AND uploader_actor_id=?")
        .get(file.upload_id, this.owner)) denied();
      const upload = this.store.getUploadMetadataForActor(file.upload_id, this.owner);
      if ((upload.thread_id !== null && upload.thread_id !== threadId) ||
          (file.url !== undefined && file.url !== upload.url)) denied();
    }
  }

  recall(clientId: string, input: unknown): Record<string, unknown> | null {
    this.authorize();
    const row = this.db.prepare("SELECT fingerprint,route FROM im_agent_routes WHERE owner_id=? AND main_id=? AND client_id=?")
      .get(this.owner, this.main, clientId);
    if (!row) return null;
    if (row.fingerprint !== fingerprint(input)) conflict();
    const route = JSON.parse(String(row.route)) as Record<string, unknown>;
    this.requireRoom(route.thread_id, true);
    return route;
  }

  remember(clientId: string, input: unknown, route: Record<string, unknown>): void {
    this.authorize();
    this.requireRoom(route.thread_id, true);
    const decision = receipt(route);
    const result = this.db.prepare(`INSERT INTO im_agent_routes(owner_id,main_id,client_id,fingerprint,route)
      VALUES(?,?,?,?,?) ON CONFLICT(owner_id,main_id,client_id) DO NOTHING`)
      .run(this.owner, this.main, clientId, fingerprint(input), decision);
    if (!result.changes && canonicalizeLedgerJson(this.recall(clientId, input)) !== decision) conflict();
  }
}
