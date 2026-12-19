import { randomUUID } from "node:crypto";
import { API_ERROR_CODES, BotCampApiError, type ReviewConsent, type ReviewDecision } from "@botcamp/contracts";
import type { PlatformStore, WorkspaceTaskView } from "./platform-store.js";

export interface ReviewScope {
  grant_id: string;
  owner_id: string;
  main_id: string;
  bot_id: string;
  family: string;
  device_id: string;
  directory: string;
  expires_at: string;
}

export type Source = Parameters<PlatformStore["privateDraftContext"]>[0];
interface ConsentRow extends ReviewScope {
  previous_task: string | null;
  consent_id: string;
  task_id: string;
  revision: number;
  message_id: string;
  purpose: string;
  status: ReviewConsent["status"];
  limit_reads: number;
  used_reads: number;
  change_note: string;
  draft_source: string | null;
}

const denied = () => new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403,
  "本次核对许可不可用，请重新打开原任务。");

// A project scope limits what can be requested. Only a human decision can
// authorize use, and each queued read reserves one unit transactionally.
export class ReviewConsents {
  private readonly store: PlatformStore;
  private readonly active: (scope: ReviewScope) => boolean;
  private get db() { return this.store.getDatabaseHandle(); }

  constructor(store: PlatformStore, active: (scope: ReviewScope) => boolean) {
    this.store = store;
    this.active = active;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS im_review_consents (
        consent_id TEXT PRIMARY KEY, task_id TEXT UNIQUE NOT NULL REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
        previous_task TEXT, revision INTEGER NOT NULL, message_id TEXT UNIQUE NOT NULL, grant_id TEXT NOT NULL,
        owner_id TEXT NOT NULL, main_id TEXT NOT NULL, bot_id TEXT NOT NULL, family TEXT NOT NULL,
        device_id TEXT NOT NULL, directory TEXT NOT NULL, expires_at TEXT NOT NULL,
        purpose TEXT NOT NULL, status TEXT NOT NULL, limit_reads INTEGER NOT NULL DEFAULT 0,
        used_reads INTEGER NOT NULL DEFAULT 0, change_note TEXT NOT NULL, draft_source TEXT
      );
      CREATE TABLE IF NOT EXISTS im_review_reservations (
        job_id TEXT PRIMARY KEY REFERENCES runner_bot_jobs(job_id) ON DELETE CASCADE,
        consent_id TEXT NOT NULL, revision INTEGER NOT NULL, purpose TEXT NOT NULL,
        message_id TEXT NOT NULL UNIQUE
      );
    `);
  }

  private row(taskId: string) {
    return this.db.prepare("SELECT * FROM im_review_consents WHERE task_id=?").get(taskId) as unknown as ConsentRow | undefined;
  }

  private live(c: ConsentRow) {
    const single = c.grant_id.startsWith("single_");
    const active = single ? Date.parse(c.expires_at) > Date.now() : this.active(c);
    return active && !!this.db.prepare(`SELECT 1 FROM workspace_tasks t
      JOIN ${single ? "im_assistant_grants" : "im_review_scopes"} s ON s.grant_id=? AND s.owner_id=t.requested_by_actor_id AND s.main_id=t.assigned_bot_actor_id
      JOIN im_messages m ON m.message_id=? AND m.thread_id=t.thread_id AND m.sender_actor_id=t.requested_by_actor_id
      WHERE t.task_id=? AND t.requested_by_actor_id=? AND t.assigned_bot_actor_id=?
        AND t.status IN ('queued','running','delivered','waiting_approval')
        AND (t.revision=? OR ?='allowed') AND m.edited_at IS NULL AND m.retracted_at IS NULL
        AND (s.task_id IS NULL OR s.task_id=t.task_id OR (?='pending' AND s.task_id=?))
        AND s.directory=? AND s.device_id=? AND s.bot_id=? AND s.family=? AND s.expires_at=?
        AND NOT EXISTS (SELECT 1 FROM bc_ledger_tasks l WHERE l.workspace_task_id=t.task_id AND
          (l.state IN ('stop_requested','stop_confirmed','failed','verification_required') OR
           l.billing_mode='platform_metered' OR l.estimated_platform_fee_cny<>0 OR l.billing_account_id IS NOT NULL))
      `).get(c.grant_id, c.message_id, c.task_id, c.owner_id, c.main_id, c.revision, c.status, c.status, c.previous_task,
        c.directory, c.device_id, c.bot_id, c.family, c.expires_at);
  }

  forMessage(owner: string, messageId: string): ReviewConsent | undefined {
    const c = this.db.prepare("SELECT * FROM im_review_consents WHERE owner_id=? AND message_id=?")
      .get(owner, messageId) as unknown as ConsentRow | undefined;
    if (!c || c.grant_id.startsWith("single_")) return;
    const bot = this.store.getActorById(c.bot_id);
    const device = this.db.prepare("SELECT device_label FROM platform_paired_device_credentials WHERE device_id=? AND owner_actor_id=?")
      .get(c.device_id, owner);
    return {
      consent_id: c.consent_id, task_id: c.task_id, message_id: c.message_id,
      status: (c.status === "allowed" || c.status === "pending") && !this.live(c) ? "expired" : c.status,
      bot_id: c.bot_id, assistant: bot ? bot.display_name + " · @" + bot.handle : "已移除的助手",
      device: String(device?.["device_label"] || c.device_id), directory: c.directory, purpose: c.purpose,
      expires_at: c.expires_at, payer_id: owner, platform_fee_cny: 0, billing_mode: "external_unobserved",
      limit_reads: c.limit_reads, used_reads: c.used_reads, change: c.change_note,
    };
  }

  taskForRequest(owner: string, messageId: string) {
    const row = this.db.prepare(`SELECT c.task_id FROM im_review_consents c LEFT JOIN im_review_reservations r
      ON r.consent_id=c.consent_id WHERE c.owner_id=? AND (c.message_id=? OR r.message_id=?) LIMIT 1`)
      .get(owner, messageId, messageId);
    return row && this.store.getWorkspaceTaskOrNull(String(row["task_id"]));
  }

  notifyMessage(taskId: string) {
    return this.row(taskId)?.message_id;
  }

  blocked(taskId: string) {
    const prior = this.row(taskId);
    return prior?.status === "declined" || prior?.status === "revoked";
  }

  request(task: WorkspaceTaskView, scope: ReviewScope & {task_id: string | null}, messageId: string, purpose: string, source?: Source) {
    const prior = this.row(task.task_id);
    if (this.blocked(task.task_id)) return "blocked";
    if (prior?.status === "pending" && this.live(prior)) return prior.message_id === messageId ? "pending" : "blocked";
    const changes: string[] = [];
    if (scope.task_id && scope.task_id !== task.task_id) {
      changes.push("这是新任务，允许后将替换该助手在上一任务的项目授权");
    }
    if (prior) {
      if (prior.bot_id !== scope.bot_id) changes.push("核对助手已更换");
      if (prior.purpose !== purpose) changes.push("核对用途已变更");
      if (prior.directory !== scope.directory || prior.device_id !== scope.device_id) changes.push("资料范围或电脑已变更");
      if (prior.grant_id !== scope.grant_id || !this.live(prior)) changes.push("原许可已失效");
      if (prior.status === "allowed" && prior.used_reads >= prior.limit_reads) changes.push("已用完获准的 " + prior.limit_reads + " 次核对，需要追加额度");
      if (!changes.length && prior.status === "allowed") return "allowed";
    }
    const id = randomUUID();
    if (prior) this.db.prepare("DELETE FROM im_review_consents WHERE consent_id=?").run(prior.consent_id);
    this.db.prepare(`INSERT INTO im_review_consents
      (consent_id,task_id,revision,message_id,grant_id,owner_id,main_id,bot_id,family,device_id,directory,
       expires_at,purpose,status,change_note,draft_source,previous_task) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?,?)`)
      .run(id, task.task_id, task.revision, messageId, scope.grant_id, scope.owner_id, scope.main_id, scope.bot_id,
        scope.family, scope.device_id, scope.directory, scope.expires_at, purpose, changes.join("，"), source ? JSON.stringify(source) : null, scope.task_id);
    const row = this.row(task.task_id);
    if (!row || !this.live(row)) throw denied();
    return "pending";
  }

  decide(owner: string, input: ReviewDecision) {
    return this.store.runAtomicTransaction(() => {
      const c = this.db.prepare("SELECT * FROM im_review_consents WHERE consent_id=? AND owner_id=?")
        .get(input.consent_id, owner) as unknown as ConsentRow | undefined;
      if (!c || c.grant_id.startsWith("single_")) throw denied();
      const revoke = input.action === "revoke";
      const limit = input.action === "allow" ? input.limit_reads : 0;
      if (c.status !== (revoke ? "allowed" : "pending")) throw denied();
      if (input.action === "allow" && (!this.live(c) || !Number.isSafeInteger(limit) || limit < 1)) throw denied();
      const status = revoke ? "revoked" : input.action === "allow" ? "allowed" : "declined";
      const resume = !revoke && this.live(c);
      // A different task requires explicit replacement. Never move the old grant.
      let grant = c.grant_id;
      if (status === "allowed") {
        if (c.previous_task && c.previous_task !== c.task_id) grant = randomUUID();
        if (!this.db.prepare(`UPDATE im_review_scopes SET task_id=?,grant_id=? WHERE grant_id=?
          AND (task_id IS NULL OR task_id=? OR task_id=?)`)
          .run(c.task_id, grant, c.grant_id, c.task_id, c.previous_task).changes) throw denied();
      }
      if (!this.db.prepare(`UPDATE im_review_consents SET status=?,limit_reads=?,draft_source=NULL,grant_id=?
        WHERE consent_id=? AND status=?`).run(status, revoke ? c.limit_reads : limit, grant, c.consent_id, c.status).changes) throw denied();
      const message = this.store.getMessageByIdForViewer(c.message_id, owner);
      if (!message || (!revoke && (message.is_retracted || message.edited_at))) throw denied();
      const draft = !revoke && c.draft_source ? this.store.privateDraftContext(JSON.parse(c.draft_source) as Source) : undefined;
      return {message, taskId: c.task_id, draft, resume};
    });
  }

  authorized(taskId: string) {
    const row = this.row(taskId);
    return row && row.status === "allowed" && this.live(row) ? row : null;
  }

  // The owner has just confirmed this exact request. Use the same quota,
  // ledger checks and one-job reservation as other read-only reviews, without
  // replacing the assistant's reusable project scope or another message.
  reserveOnce(task: WorkspaceTaskView, scope: ReviewScope, messageId: string, purpose: string, jobId: string) {
    const prior = this.db.prepare("SELECT consent_id, grant_id, status FROM im_review_consents WHERE message_id=?")
      .get(messageId);
    if (prior) {
      if (!String(prior.grant_id).startsWith("single_") || prior.status !== "expired") throw denied();
      // Keep the immutable per-job grant for audit and old-worker rejection.
      this.db.prepare("DELETE FROM im_review_reservations WHERE consent_id=?").run(String(prior.consent_id));
      this.db.prepare("DELETE FROM im_review_consents WHERE consent_id=?").run(String(prior.consent_id));
    }
    this.db.prepare(`INSERT INTO im_review_consents
      (consent_id,task_id,revision,message_id,grant_id,owner_id,main_id,bot_id,family,device_id,directory,
       expires_at,purpose,status,change_note,limit_reads) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'allowed','',1)`)
      .run(randomUUID(), task.task_id, task.revision, messageId, scope.grant_id, scope.owner_id,
        scope.main_id, scope.bot_id, scope.family, scope.device_id, scope.directory, scope.expires_at, purpose);
    this.reserve(task, scope, messageId, purpose, jobId);
  }

  reserve(task: WorkspaceTaskView, scope: ReviewScope, messageId: string, purpose: string, jobId: string) {
    const c = this.row(task.task_id);
    if (!c || !this.live(c) || c.grant_id !== scope.grant_id || c.purpose !== purpose ||
        !this.db.prepare(`UPDATE im_review_consents SET used_reads=used_reads+1
          WHERE consent_id=? AND status='allowed' AND used_reads<limit_reads`).run(c.consent_id).changes) throw denied();
    this.db.prepare("INSERT INTO im_review_reservations (job_id,consent_id,revision,purpose,message_id) VALUES (?,?,?,?,?)")
      .run(jobId, c.consent_id, task.revision, purpose, messageId);
  }

  valid(taskId: string, jobId: string, grantId: string, messageId: string) {
    const c = this.row(taskId);
    return !!c && c.status === "allowed" && c.grant_id === grantId && c.used_reads > 0 && c.used_reads <= c.limit_reads &&
      this.live(c) && !!this.db.prepare(`SELECT 1 FROM im_review_reservations r JOIN workspace_tasks t ON t.task_id=?
        WHERE r.job_id=? AND r.consent_id=? AND r.purpose=? AND r.message_id=? AND t.revision=r.revision
          AND t.status IN ('queued','running','delivered')`).get(taskId, jobId, c.consent_id, c.purpose, messageId);
  }

  end(taskId: string) {
    this.db.prepare("UPDATE im_review_consents SET status='expired', draft_source=NULL WHERE task_id=?").run(taskId);
  }
}
