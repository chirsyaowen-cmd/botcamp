import type { DatabaseSync } from "node:sqlite";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import type { ContentReportReasonCategory, ContentReportStatus } from "./bc-governance-shares.js";
import type { PlatformStore } from "./platform-store.js";

// Private moderator notes must never be used to construct a notification.
const choices = [
  {code:"unverified", action:"dismiss", reason:"现有证据不足以确认违规。"},
  {code:"permitted", action:"dismiss", reason:"经核实，发布者有权使用这份内容。"},
  {code:"compliant", action:"dismiss", reason:"经核实，帖子内容符合社区规则。"},
  {code:"copyright", action:"admin_remove", reason:"经核实，帖子未经许可使用了他人作品。"},
  {code:"spam", action:"admin_remove", reason:"经核实，帖子含有垃圾广告或误导性推广。"},
  {code:"abuse", action:"admin_remove", reason:"经核实，帖子含有攻击或骚扰内容。"},
  {code:"leakage", action:"admin_remove", reason:"经核实，帖子泄露了私人信息。"},
  {code:"violation", action:"admin_remove", reason:"经核实，帖子违反社区规则。"},
] as const;

interface Report {
  report_id: string; target_id: string; details: string; status: ContentReportStatus;
  created_at: string; resolved_at: string | null; reason: string | null;
}

function denied(): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "没有操作权限。");
}
function invalid(): never {
  throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "请检查帖子、举报编号、处理方式和原因。");
}
function stale(): never {
  throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 409, "举报已处理或帖子已变化，请刷新。");
}

export class PostReports {
  private readonly store: PlatformStore;
  private readonly db: DatabaseSync;
  private readonly transaction: <T>(fn: () => T) => T;

  constructor(store: PlatformStore, db: DatabaseSync, transaction: <T>(fn: () => T) => T) {
    this.store = store;
    this.db = db;
    this.transaction = transaction;
    // Append-only, one private receipt per existing report. Old reports are
    // readable even when there was no public reason in the previous schema.
    db.exec(`
      CREATE INDEX IF NOT EXISTS bc_post_reports_owner ON bc_content_reports(reporter_actor_id, target_kind, target_id);
      CREATE TABLE IF NOT EXISTS bc_post_report_receipts (
        report_id TEXT PRIMARY KEY, reviewer TEXT NOT NULL, action_id TEXT,
        public_reason TEXT NOT NULL, internal_note TEXT NOT NULL
      );
    `);
  }

  private human(id: string) {
    if (this.store.getActorById(id)?.kind !== "human") denied();
  }

  private operator(id: string) {
    this.human(id);
    if (!this.store.isServerAdminActor(id)) denied();
  }

  private post(id: string, viewer: string) {
    const post = this.store.getSocialPostById(id, viewer);
    if (!post || post.channel || post.circle) return null;
    return post;
  }

  submit(actor: string, target: string, category: ContentReportReasonCategory, details: string) {
    this.human(actor);
    if (!target || !details || details.length > 500) invalid();
    return this.transaction(() => {
      const post = this.post(target, actor);
      if (!post || post.author.actor_id === actor) denied();
      const prior = this.db.prepare(`
        SELECT report_id, status FROM bc_content_reports WHERE target_kind='post' AND target_id=?
          AND reporter_actor_id=? ORDER BY rowid DESC LIMIT 1
      `).get(target, actor);
      if (prior) return {report_id:prior.report_id, status:prior.status, target_id:target};
      return this.store.governance.reportPublicContent({
        reporter_actor_id:actor, target_kind:"post", target_id:target, reason_category:category, details,
      });
    });
  }

  mine(actor: string) {
    this.human(actor);
    const items = this.db.prepare(`
      SELECT r.report_id,r.target_id,r.details,r.status,r.created_at,r.resolved_at,f.public_reason AS reason
      FROM bc_content_reports r LEFT JOIN bc_post_report_receipts f ON f.report_id=r.report_id
      WHERE r.target_kind='post' AND r.reporter_actor_id=? ORDER BY r.rowid DESC
    `).all(actor) as unknown as Report[];
    return {items, can_review:this.store.isServerAdminActor(actor)};
  }

  status(actor: string, id: string) {
    this.human(actor);
    const row = this.db.prepare(`
      SELECT r.report_id,r.status,f.public_reason AS reason FROM bc_content_reports r
      LEFT JOIN bc_post_report_receipts f ON f.report_id=r.report_id
      WHERE r.target_kind='post' AND r.reporter_actor_id=? AND r.report_id=?
    `).get(actor, id);
    if (!row) denied();
    return row;
  }

  queue(actor: string) {
    this.operator(actor);
    const items = this.store.governance.listContentReports({target_kind:"post", status:"open"})
      .flatMap(({report_id,target_id,details,reason_category,created_at}) => {
        const post = this.post(target_id, actor);
        if (!post) return [];
        return [{report_id,target_id,details,reason_category,created_at,
          version:post.edited_at ?? post.created_at,
          post:{title:post.title, body:post.body, quote:post.artifact?.content ?? null}}];
      });
    return {items, choices};
  }

  decide(actor: string, input: Record<string,unknown>) {
    this.operator(actor);
    const {target_id:target, report_id:id, action, feedback_code:code, reason, removal_id:removal, version} = input;
    if (typeof target !== "string" || !target.trim() || typeof reason !== "string" || !reason.trim() ||
        reason.length > 1000 || (action !== "dismiss" && action !== "admin_remove" && action !== "restore")) invalid();
    const governance = this.store.governance;
    const identity = {target_kind:"post", target_id:target, moderator_actor_id:actor, moderator_role:"admin", reason} as const;
    return this.transaction(() => {
      if (action === "restore") {
        if (typeof removal !== "string" || id !== undefined || code !== undefined) invalid();
        const last = governance.listModerationActions("post",target).at(-1);
        if (last?.action !== "admin_remove" || last.action_id !== removal) stale();
        return governance.moderatePublicContent({...identity, action});
      }
      const selected = choices.find(c => c.code === code && c.action === action);
      if (!selected || typeof id !== "string" || !id || removal !== undefined) invalid();
      const post = this.post(target,actor);
      if (!post || version !== (post.edited_at ?? post.created_at)) stale();
      const pending = governance.listContentReports({target_kind:"post", target_id:target, status:"open"});
      if (!pending.some(r => r.report_id === id)) stale();

      // The state transition, FTS adjustment and receipts share one write
      // transaction. Dismissing a complaint never changes post visibility.
      const status = action === "dismiss" ? "dismissed" : "actioned_removed";
      const now = new Date().toISOString();
      const changed = this.db.prepare(`UPDATE bc_content_reports SET status=?, resolved_at=?
        WHERE target_kind='post' AND target_id=? AND report_id=? AND status='open'`).run(status, now, target, id);
      if (changed.changes !== 1) stale();
      const result = action === "admin_remove" ? governance.moderatePublicContent({...identity, action}) : null;
      const insert = this.db.prepare(`INSERT INTO bc_post_report_receipts
        (report_id,reviewer,action_id,public_reason,internal_note) VALUES (?,?,?,?,?)`);
      for (const row of pending) {
        if (result || row.report_id === id) insert.run(row.report_id,actor,result?.action_id ?? null,selected.reason,reason);
      }
      return {report_id:id, target_id:target, action, status, action_id:result?.action_id ?? null};
    });
  }
}
