import { randomUUID } from "node:crypto";
import { posix, win32 } from "node:path";
import { API_ERROR_CODES, BotCampApiError, assistantRequestStatus,
  type AssistantRequestStatus, type assistantIntent } from "@botcamp/contracts";
import { redactSensitiveDiagnostics } from "@botcamp/agent-adapter";
import { AgentTimeline } from "./agent-timeline.js";
import type { PlatformStore, RunnerBotJobView } from "./platform-store.js";
import type { ReviewScope } from "./review-consent.js";

type Intent = NonNullable<ReturnType<typeof assistantIntent>>;
interface RequestRow extends AssistantRequestStatus {
  owner_id: string;
  main_id: string;
  body: string;
  scope: Intent["scope"];
  job_id: string | null;
  reply_id: string | null;
}

interface Grant extends ReviewScope {
  message_id: string;
  connection_id: string;
  task_id: string;
  approved_at: string;
  scope: "week_commits" | "question";
}
export interface ReviewBinding {
  valid: boolean;
  deadline: string;
  messageId: string;
  assistant?: Pick<Grant, "scope" | "approved_at" | "expires_at">;
}

function denied(): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403,
    "请核对原消息、当前主 Agent 和这台电脑上的助手。");
}
function conflict(message: string): never {
  throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 409, message);
}

const pending = "请刷新原消息，再确认本次操作。";
const query = `SELECT r.*, m.body FROM im_assistant_requests r
  JOIN im_messages m ON m.message_id=r.message_id AND m.thread_id=r.thread_id
    AND m.sender_actor_id=r.owner_id AND m.edited_at IS NULL AND m.retracted_at IS NULL
  WHERE r.owner_id=? AND r.main_id=?`;

// Connection state belongs to the owner, but task authority belongs to exactly
// one original message. A reconnect never creates a grant or dispatches a job.
export class AssistantRequests {
  private readonly store: PlatformStore;
  private get db() { return this.store.getDatabaseHandle(); }
  constructor(store: PlatformStore) {
    this.store = store;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS im_assistant_requests (
        message_id TEXT PRIMARY KEY REFERENCES im_messages(message_id) ON DELETE CASCADE,
        thread_id TEXT NOT NULL, owner_id TEXT NOT NULL, main_id TEXT NOT NULL, family TEXT NOT NULL,
        scope TEXT NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, job_id TEXT, reply_id TEXT
      );
      CREATE INDEX IF NOT EXISTS im_assistant_owner ON im_assistant_requests(owner_id,main_id);
      CREATE TABLE IF NOT EXISTS im_assistant_grants (
        job_id TEXT PRIMARY KEY REFERENCES runner_bot_jobs(job_id) ON DELETE CASCADE,
        grant_id TEXT NOT NULL UNIQUE, connection_id TEXT NOT NULL, message_id TEXT NOT NULL,
        task_id TEXT NOT NULL UNIQUE, owner_id TEXT NOT NULL, main_id TEXT NOT NULL, family TEXT NOT NULL,
        device_id TEXT NOT NULL, bot_id TEXT NOT NULL, scope TEXT NOT NULL, directory TEXT NOT NULL,
        approved_at TEXT NOT NULL, expires_at TEXT NOT NULL
      );
    `);
  }

  private find(owner: string, message: string) {
    const main = this.store.projectReviews.main(owner);
    if (!main || this.store.getActorById(owner)?.kind !== "human") denied();
    const row = this.db.prepare(query + " AND r.message_id=?").get(owner, main.actor_id, message) as unknown as RequestRow | undefined;
    if (!row) denied();
    return row;
  }

  open(owner: string, main: string, threadId: string, clientId: string, body: string, intent: Intent,
    turn?: Record<string, unknown>) {
    return this.store.runAtomicTransaction(() => {
      const thread = this.store.getThreadSummaryForActor(threadId, owner);
      if (!clientId || thread.thread_kind !== "direct" || thread.is_agent_task ||
          thread.peer_actor?.actor_id !== main || main !== this.store.projectReviews.main(owner)?.actor_id) denied();
      if (turn) new AgentTimeline(this.store, owner, main).remember(clientId, turn, {kind:"chat", thread_id:threadId});
      const sent = this.store.sendMessage({threadId, clientMessageId:clientId, senderActorId:owner, body});
      const id = sent.message.message_id;
      if (!sent.deduplicated) {
        this.db.prepare(`INSERT INTO im_assistant_requests(message_id,thread_id,owner_id,main_id,family,scope,state)
          VALUES(?,?,?,?,?,?,'pending')`).run(id, threadId, owner, main, intent.family, intent.scope);
      }
      const request = this.find(owner, id);
      const status = assistantRequestStatus({...request, state:this.state(request)});
      return {thread_id:threadId, message_id:id, status:status?.state === "completed" ? "final" : "awaiting_approval",
        body:null, assistant_request:status};
    });
  }

  private grant(id: string) {
    return this.db.prepare("SELECT * FROM im_assistant_grants WHERE job_id=?").get(id) as unknown as Grant | undefined;
  }

  private state(row: RequestRow): AssistantRequestStatus["state"] {
    if (row.scope === "connect" && row.state === "pending" && this.store.assistantConnections.ready(row.owner_id, row.family)) return "completed";
    if (!row.job_id || row.state !== "queued") return row.state;
    const job = this.store.getRunnerBotJobOrNull(row.job_id);
    if (!job || !job.task_id) return "uncertain";
    if (job.status === "failed" || job.status === "stopped") {
      return this.store.getWorkspaceTaskOrNull(job.task_id)?.status === "verification_required" ? "uncertain" : "failed";
    }
    if (job.status === "stop_requested" || job.status === "completed") return "uncertain";
    if (!(Date.parse(this.grant(row.job_id)?.expires_at ?? "") > Date.now())) {
      return job.status === "queued" ? "expired" : "uncertain";
    }
    if (job.status !== "queued") return "running";
    // A transient outage cannot make a grant look expired and later revive it.
    // Only the same immutable connection can receive this job. The worker
    // still has to pass the live check before claim and before execution.
    const link = this.store.assistantConnections.view(row.owner_id).connections.find(c => c.family === row.family);
    return link && link.connection_id === this.grant(row.job_id)?.connection_id ? "queued" : "expired";
  }

  list(owner: string, params: URLSearchParams) {
    if (params.size) {
      const id = params.get("message_id");
      if (params.size !== 3 || !id) denied();
      const row = this.find(owner, id);
      if (row.thread_id !== params.get("thread_id") || row.family !== params.get("family")) denied();
      return {requests:[assistantRequestStatus({...row, state:this.state(row)})]};
    }
    const main = this.store.projectReviews.main(owner);
    if (!main) return {requests:[]};
    const rows = this.db.prepare(query + " ORDER BY m.seq DESC").all(owner, main.actor_id) as unknown as RequestRow[];
    return {requests:rows.map(row => {
      const grant = row.job_id && this.grant(row.job_id);
      return {...assistantRequestStatus({...row, state:this.state(row)}), scope:row.scope, body:row.body,
        reply_id:row.reply_id, ...(grant ? {directory:grant.directory, device_id:grant.device_id,
          expires_at:grant.expires_at, approved_at:grant.approved_at} : {})};
    })};
  }

  decide(owner: string, input: Record<string, unknown>) {
    const {action, message_id:id, thread_id, family, revision, confirmed, connection_id, directory} = input;
    if (typeof id !== "string" || confirmed !== true ||
        typeof action !== "string" || !["allow","decline","cancel","revoke"].includes(action) ||
        Object.keys(input).some(k => !["action","message_id","thread_id","family","revision","confirmed",
          ...(action === "allow" ? ["connection_id","directory"] : [])].includes(k))) denied();
    return this.store.runAtomicTransaction(() => {
      const row = this.find(owner, id);
      if (row.thread_id !== thread_id || row.family !== family) denied();
      const state = this.state(row);
      if (row.revision !== revision) {
        const prior = row.job_id && this.grant(row.job_id);
        if (typeof revision === "number" && row.revision === revision + 1 &&
            ((action === "allow" && prior && prior.connection_id === connection_id && prior.directory === (directory ?? "") &&
              (row.state === "queued" || row.state === "completed")) ||
             (action === "decline" && state === "declined") || (action === "cancel" && state === "cancelled") ||
             (action === "revoke" && state === "revoked"))) return assistantRequestStatus({...row, state});
        conflict(pending);
      }
      if (state === "completed" || state === "uncertain") conflict(pending);
      const active = state === "running" || state === "queued";
      if (active !== (action === "revoke")) conflict(pending);
      if (row.scope === "connect" && action !== "cancel") denied();
      const next = action === "allow" ? "queued" : action === "decline" ? "declined" :
        action === "cancel" ? "cancelled" : "revoked";
      if (!this.db.prepare(`UPDATE im_assistant_requests SET state=?,revision=revision+1
          WHERE owner_id=? AND message_id=? AND revision=?`).run(next, owner, id, revision).changes) conflict(pending);
      if (row.job_id && row.state === "queued") {
        const job = this.store.getRunnerBotJobOrNull(row.job_id);
        if (job?.task_id) this.store.projectReviews.consents.end(job.task_id);
        if (job && ["queued","running","claimed"].includes(job.status))
          this.store.requestStopRunnerJob({jobId:row.job_id, runnerOnline:false});
      }
      if (action === "allow") this.dispatch(row, connection_id, directory);
      return assistantRequestStatus({...this.find(owner, id), state:next});
    });
  }

  private dispatch(row: RequestRow, connectionId: unknown, path: unknown) {
    const {owner_id:owner, main_id:main, message_id:message, thread_id:thread, family, scope} = row;
    const selected = this.store.assistantConnections.ready(owner, family);
    if (!selected || selected.connection_id !== connectionId || scope === "connect" ||
        this.store.isBlockedEitherDirection(main, selected.bot_id)) denied();
    const directory = typeof path === "string" ? path.trim() : "";
    if (scope === "week_commits") {
      if (!directory || directory !== path || directory.length > 1024 ||
          !(/^[A-Za-z]:[\\/]/u.test(directory) || posix.isAbsolute(directory)) ||
          !win32.basename(directory) || /\p{Cc}|(?:^|[\\/])\.\.?(?:[\\/]|$)/u.test(directory))
        conflict("请填写这台电脑上的 Git 项目根目录绝对路径。");
    } else if (path !== undefined) denied();
    const bot = this.store.v55Execution.assertTarget({ownerActorId:owner, botActorId:selected.bot_id, deviceId:selected.device_id});
    const now = Date.now();
    const expires = new Date(now + 600_000).toISOString();
    const purpose = scope === "week_commits" ? "仅依据本周提交的编号、时间和标题回答原问题" : "仅根据原问题作答";
    const task = this.store.createWorkspaceTask({threadId:thread, title:purpose, goal:purpose,
      requestedByActorId:owner, assignedBotActorId:main, permissionProfile:"read_only_probe", status:"queued"});
    const {review} = this.store.createWorkspaceTaskReview({taskId:task.task_id, reviewerBotActorId:bot.actor_id,
      triggeredBy:"auto_handoff", instructions:purpose});
    const job = this.store.enqueueRunnerBotJob({taskId:task.task_id, threadId:thread, reviewId:review.review_id,
      ownerActorId:owner, botActorId:bot.actor_id, botHandle:bot.handle, targetDeviceId:selected.device_id,
      oarRuntimeFamily:family, permissionProfile:"read_only_probe", sourceProjectDir:directory || null, prompt:row.body});
    const grant = {grant_id:"single_" + randomUUID(), owner_id:owner, main_id:main, family, directory,
      device_id:selected.device_id, bot_id:bot.actor_id, expires_at:expires};
    this.db.prepare(`INSERT INTO im_assistant_grants(job_id,grant_id,connection_id,message_id,task_id,
      owner_id,main_id,family,device_id,bot_id,scope,directory,approved_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(job.job_id, grant.grant_id, selected.connection_id, message, task.task_id, owner, main, family,
        selected.device_id, bot.actor_id, scope, directory, new Date(now).toISOString(), expires);
    this.db.prepare("UPDATE im_assistant_requests SET job_id=? WHERE message_id=?").run(job.job_id, message);
    this.store.projectReviews.consents.reserveOnce(task, grant, message, purpose, job.job_id);
    if (!this.binding(job)?.valid) denied();
  }

  binding(job: RunnerBotJobView): ReviewBinding | null {
    const grant = this.grant(job.job_id);
    if (!grant) return null;
    const {owner_id:owner, main_id:main, family, message_id:id, scope, approved_at, expires_at} = grant;
    const selected = this.store.assistantConnections.ready(owner, family);
    const request = this.db.prepare(query + " AND r.message_id=? AND r.job_id=? AND r.state='queued'")
      .get(owner, main, id, job.job_id) as unknown as RequestRow | undefined;
    const valid = !!request && request.scope === scope && request.family === family && request.body === job.prompt &&
      request.thread_id === job.thread_id && this.store.projectReviews.main(owner)?.actor_id === main &&
      selected?.connection_id === grant.connection_id && selected.bot_id === grant.bot_id && selected.device_id === grant.device_id &&
      !this.store.isBlockedEitherDirection(main, grant.bot_id) && Date.parse(expires_at) > Date.now() &&
      job.owner_actor_id === owner && job.target_device_id === selected.device_id && job.bot_actor_id === selected.bot_id &&
      job.oar_runtime_family === family && job.permission_profile === "read_only_probe" && job.task_id === grant.task_id &&
      job.input_files_json === "[]" && job.source_project_dir === (grant.directory || null) &&
      this.store.projectReviews.consents.valid(grant.task_id, job.job_id, grant.grant_id, id);
    return {valid, deadline:expires_at, messageId:id, assistant:{scope, approved_at, expires_at}};
  }

  complete(job: RunnerBotJobView, summary: string) {
    const grant = this.grant(job.job_id);
    const result = redactSensitiveDiagnostics(summary).trim();
    if (!grant || !result || !job.thread_id || !this.binding(job)?.valid) denied();
    const name = grant.family === "codex" ? "Codex" : "Claude Code";
    const {message} = this.store.createBotPlaceholderMessage({threadId:job.thread_id, botActorId:grant.main_id,
      body:name + " · " + result.slice(0, 15000), replyToMessageId:grant.message_id, streamingState:"final"});
    if (!this.db.prepare(`UPDATE im_assistant_requests SET state='completed',reply_id=?
      WHERE job_id=? AND state='queued'`).run(message.message_id, job.job_id).changes) denied();
    this.store.updateWorkspaceTask(grant.task_id, {status:"delivered", summary:"已回复原私聊。"});
    this.store.projectReviews.consents.end(grant.task_id);
  }
}
