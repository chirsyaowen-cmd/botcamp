import { startDraft, endDraft, type DraftRecord } from "./draft-activity.js";
import { createHash } from "node:crypto";
import type { PlatformStore, RunnerBotJobView, WorkspaceTaskView, PlatformMessageView } from "./platform-store.js";

export interface DeferredReview {
  message_id: string;
  task_id: string;
  revision: number;
  thread_id: string;
  owner_id: string;
  main_id: string;
  bot_id: string;
  device_id: string;
  grant_id: string;
  scope_hash: string;
  excerpt_id: string | null;
  prompt: string;
  job_id: string | null;
  draft_id: string | null;
  draft_hash: string | null;
}

export const digest = (text: string) => createHash("sha256").update(text).digest("hex");

interface Draft {
  message_id: string;
  body: string;
  streaming_state: string;
  edited_at: string | null;
  retracted_at: string | null;
}

type Dispatch = (row: DeferredReview) => RunnerBotJobView | "waiting" | "denied";
type Notice = { owner: string; handle: string; message: PlatformMessageView };

// A request owns one durable slot. Once assigned, even a missing or expired job
// is an uncertain outcome, never permission to issue a second execution.
export class ReviewRecovery {
  private readonly store: PlatformStore;
  constructor(store: PlatformStore) {
    this.store = store;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS im_review_recovery (
        message_id TEXT PRIMARY KEY REFERENCES im_messages(message_id) ON DELETE CASCADE,
        task_id TEXT NOT NULL REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
        revision INTEGER NOT NULL, thread_id TEXT NOT NULL, owner_id TEXT NOT NULL,
        main_id TEXT NOT NULL, bot_id TEXT NOT NULL, device_id TEXT NOT NULL,
        grant_id TEXT NOT NULL, scope_hash TEXT NOT NULL, excerpt_id TEXT, prompt TEXT NOT NULL,
        job_id TEXT UNIQUE, draft_id TEXT, draft_hash TEXT, settled INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS im_review_waiting ON im_review_recovery(owner_id,device_id) WHERE settled=0;
    `);
  }
  private get db() { return this.store.getDatabaseHandle(); }

  defer(task: WorkspaceTaskView, message: PlatformMessageView, input: Pick<DeferredReview,
    "bot_id" | "device_id" | "grant_id" | "scope_hash" | "excerpt_id" | "prompt" | "job_id">) {
    this.db.prepare(`INSERT INTO im_review_recovery
      (message_id,task_id,revision,thread_id,owner_id,main_id,bot_id,device_id,grant_id,scope_hash,excerpt_id,prompt,job_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(message_id) DO NOTHING`)
      .run(message.message_id, task.task_id, task.revision, message.thread_id, message.sender.actor_id,
        task.assigned_bot.actor_id, input.bot_id, input.device_id, input.grant_id, input.scope_hash,
        input.excerpt_id, input.prompt, input.job_id);
  }

  result(owner: string, message: string) {
    const row = this.db.prepare(`SELECT r.settled, r.task_id, r.job_id, r.revision,
      (SELECT review_target_json FROM im_messages WHERE message_id=r.message_id) AS target,
      (SELECT body FROM im_messages n WHERE n.reply_to_message_id=r.draft_id AND n.sender_actor_id=r.main_id
        AND n.thread_id=r.thread_id AND n.retracted_at IS NULL AND n.edited_at IS NULL ORDER BY seq LIMIT 1) AS notice
      FROM im_review_recovery r WHERE r.owner_id=? AND r.message_id=?`).get(owner, message);
    if (!row) return;
    return {recovery: {message_id:message, task_id: String(row["task_id"]), revision: row["target"] ? Number(JSON.parse(String(row["target"])).revision) : Number(row["revision"]),
      state: row["settled"] ? "settled" : row["job_id"] ? "checking" : "waiting", notice: row["notice"]}};
  }

  has(message: string) {
    return Boolean(this.db.prepare("SELECT 1 FROM im_review_recovery WHERE message_id=?").get(message));
  }

  cancel(owner: string, taskId: string, messageId?: string) {
    return this.store.runAtomicTransaction(() => {
      const row = this.db.prepare(`SELECT * FROM im_review_recovery
        WHERE task_id=? AND owner_id=? AND settled=0 ${messageId ? "AND message_id=?" : ""} ORDER BY revision DESC LIMIT 1`)
        .get(taskId, owner, ...(messageId ? [messageId] : [])) as unknown as DeferredReview | undefined;
      if (!row) return null;
      const job = row.job_id ? this.store.getRunnerBotJob(row.job_id) : null;
      if (job?.status === "completed") return null;
      this.db.prepare("UPDATE im_review_recovery SET settled=1,prompt='' WHERE message_id=?").run(row.message_id);
      const stopped = job && ["queued", "claimed", "running", "stop_requested"].includes(job.status)
        ? this.store.requestStopRunnerJob({jobId: job.job_id, runnerOnline: false}) : null;
      return { settled: stopped?.settled ?? true, task: this.store.getWorkspaceTask(taskId) };
    });
  }

  private draft(row: DeferredReview) {
    return this.db.prepare(`SELECT message_id,body,streaming_state,edited_at,retracted_at FROM im_messages
      WHERE thread_id=? AND sender_actor_id=? AND reply_to_message_id=? ORDER BY seq LIMIT 1`)
      .get(row.thread_id, row.main_id, row.message_id) as unknown as Draft | undefined;
  }

  private current(row: DeferredReview, draft: Draft) {
    if (draft.edited_at || draft.retracted_at || draft.streaming_state !== "final" ||
        (row.draft_id && (draft.message_id !== row.draft_id || digest(draft.body) !== row.draft_hash))) return false;
    return Boolean(this.db.prepare(`SELECT 1 FROM workspace_tasks t JOIN im_messages m ON m.message_id=?
      WHERE t.task_id=? AND t.requested_by_actor_id=? AND t.assigned_bot_actor_id=? AND t.revision=?
      AND t.thread_id=? AND t.status IN ('running','delivered') AND m.thread_id=t.thread_id AND m.sender_actor_id=?
      AND m.edited_at IS NULL AND m.retracted_at IS NULL`).get(row.message_id, row.task_id, row.owner_id, row.main_id, row.revision, row.thread_id, row.owner_id));
  }

  validJob(job: RunnerBotJobView) {
    const row = this.db.prepare("SELECT * FROM im_review_recovery WHERE job_id=?")
      .get(job.job_id) as unknown as DeferredReview | undefined;
    if (!row) return true;
    if (!row.prompt) return false;
    const draft = this.draft(row);
    return Boolean(draft && (draft.streaming_state === "streaming" || this.current(row, draft)) && job.task_id === row.task_id &&
      job.bot_actor_id === row.bot_id && job.target_device_id === row.device_id &&
      job.owner_actor_id === row.owner_id && job.thread_id === row.thread_id && job.prompt === row.prompt);
  }

  reconcile(dispatch: Dispatch, target?: {owner: string; device: string}): Notice[] {
    const rows = target
      ? this.db.prepare("SELECT message_id FROM im_review_recovery WHERE settled=0 AND owner_id=? AND device_id=?")
        .all(target.owner, target.device)
      : this.db.prepare("SELECT message_id FROM im_review_recovery WHERE settled=0").all();
    const notices: Notice[] = [];
    for (const item of rows) {
      const result = this.store.runAtomicTransaction(() => {
        const row = this.db.prepare("SELECT * FROM im_review_recovery WHERE settled=0 AND message_id=?")
          .get(String(item["message_id"])) as unknown as DeferredReview | undefined;
        if (!row) return;
        // Claim the row in the same transaction as enqueue and receipt publication.
        if (!this.db.prepare("UPDATE im_review_recovery SET settled=settled WHERE message_id=? AND settled=0")
            .run(row.message_id).changes) return;
        const locked = this.db.prepare("SELECT * FROM im_review_recovery WHERE message_id=?")
          .get(row.message_id) as unknown as DeferredReview;
        return this.advance(locked, dispatch);
      });
      if (result) notices.push(result);
    }
    return notices;
  }

  private advance(row: DeferredReview, dispatch: Dispatch): Notice | undefined {
    const finish = (): undefined => {
      this.db.prepare("UPDATE im_review_recovery SET settled=1,prompt='' WHERE message_id=?").run(row.message_id);
    };
    const members = this.store.getThreadMemberActorIds(row.thread_id);
    const main = this.store.getActorById(row.main_id);
    const task = this.store.getWorkspaceTaskOrNull(row.task_id);
    if (!task || !main || members.length !== 2 || !members.includes(row.owner_id) || !members.includes(row.main_id) ||
        this.store.isBlockedEitherDirection(row.owner_id, row.main_id) ||
        !["running", "delivered"].includes(task.status)) return finish();
    const draft = this.draft(row);
    if (!draft || draft.streaming_state === "streaming") return;
    if (draft.retracted_at || draft.streaming_state !== "final") return finish();

    const target = this.store.getMessageByIdForViewer(row.message_id, row.owner_id)?.review_target;
    const tell = (text: string, receipt?: DraftRecord) => {
      finish();
      const sent = this.store.createBotPlaceholderMessage({
        threadId: row.thread_id, botActorId: row.main_id, replyToMessageId: draft.message_id,
        ...(receipt ? {draft: receipt} : {}),
        body: `第 ${target?.revision ?? row.revision} 版 · ${text}`, messageKind: "text", streamingState: "final",
      });
      return { owner: row.owner_id, handle: main.handle, message: sent.message };
    };

    if (!this.current(row, draft)) {
      if (row.job_id) this.store.getRunnerBotJob(row.job_id);
      return tell("原任务或稿件已变更，已停止补查。新版尚未核实。");
    }
    if (!row.draft_id) {
      this.db.prepare("UPDATE im_review_recovery SET draft_id=?,draft_hash=? WHERE message_id=?")
        .run(draft.message_id, digest(draft.body), row.message_id);
    }
    if (!row.job_id) {
      const result = dispatch(row);
      if (result === "waiting") return;
      if (result === "denied") return tell("原只读授权或额度已不适用，未继续核对。请重新确认。");
      this.db.prepare("UPDATE im_review_recovery SET job_id=? WHERE message_id=?")
        .run(result.job_id, row.message_id);
      return;
    }
    const review = task.reviews.find(r => r.job_id === row.job_id);
    const job = this.store.getRunnerBotJobOrNull(row.job_id) && this.store.getRunnerBotJob(row.job_id);
    if (job?.status === "completed" && review?.status === "completed" && review.summary.trim()) {
      if (target && (!this.store.projectReviews.binding(job)?.valid || target.revision !== review.revision)) {
        return tell("原稿或授权已变更，未采用补查回执。");
      }
      const verified = review.verdict === "approved";
      const receipt = target && endDraft({
        ...startDraft(row.owner_id, {actor_id: row.main_id, name: main.display_name, role: "summary"}, target.revision),
        review_id: review.review_id, review: verified ? "verified" : "partial",
        issue: verified ? null : "证据不足，仍有内容未核实。",
        contributors: [{actor_id: row.bot_id, name: review.reviewer_bot.display_name, role: verified ? "review" : "feedback"}],
      }, true);
      if (!target) this.store.creditProjectReview(row.task_id, row.revision, draft.message_id, review);
      return tell(`@${review.reviewer_bot.handle} 已核对${review.verdict === "approved" ? "（仅限所列证据）" : "（仍有内容未核实）"}\n${review.summary}`, receipt);
    }
    if (job && ["queued", "running", "claimed"].includes(job.status)) return;
    if (job && ["stopped", "stop_requested"].includes(job.status)) return tell("核对已停止，内容尚未核实。");
    return tell("查过执行记录，仍没有可用回执。为避免重复扣费，未再次执行。");
  }
}
