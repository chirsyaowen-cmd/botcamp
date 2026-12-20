import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { API_ERROR_CODES, BotCampApiError, type RegionWorkView } from "@botcamp/contracts";
import type { PlatformStore } from "../platform-store.js";

/** The containing service resolves this from authenticated project membership.
 * A project has exactly one local owner and one remote owner. */
export interface WorkContext {
  projectId: string;
  ownerId: string;
  isHost: boolean;
}

interface Round {
  round: number;
  goal: string;
  grant?: { deviceId: string; botActorId: string; until: number };
  peerUntil?: number;
  job?: string;
  draft?: string;
  shared?: true;
  peerDraft?: string;
  approved?: true;
  peerApproved?: true;
  stopped?: string;
}

type Event =
  | { kind: "propose"; goal: string }
  | { kind: "grant"; until: number }
  | { kind: "share"; text: string; hash: string }
  | { kind: "approve"; hash: string }
  | { kind: "stop" };

const hour = 3_600_000;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const binding = (ctx: WorkContext, r: Round) => hash(JSON.stringify([ctx.projectId, r.round, r.goal]));
const bothShared = (r: Round) => Boolean(r.shared && r.peerDraft);
const delivered = (r: Round) => Boolean(r.approved && r.peerApproved);
const until = (r: Round) => Math.min(r.grant?.until ?? Infinity, r.peerUntil ?? Infinity);

function invalid(): never {
  throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "请核对本轮目标、设备和操作参数。");
}

function conflict(): never {
  throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 409, "轮次、授权或正文已变化，请刷新并重新确认。");
}

function forbidden(): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "仅限本项目获授权的本人进行该操作。");
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function field(value: unknown, max = 256): string {
  if (typeof value !== "string" || value.length > max || !value.trim() ||
      value.includes("\0") || !value.isWellFormed()) invalid();
  return value.trim();
}

export function regionDraftPrompt(goal: string, isHost: boolean): string {
  const role = isHost ? "发起方" : "受邀方";
  // A focus hint is safe only for two complete, explicitly assigned sentences.
  // Keep the original goal intact, including any shared or ambiguous wording.
  const parts = goal.trim().split(/[。！？；\n]+/u).map(text => text.trim()).filter(Boolean);
  const assigned = parts.map(text => /^(发起方|受邀方)(?:只写|写(?!作)|[：:])\s*(.+)$/u.exec(text));
  const focus = assigned.length === 2 && assigned.every(match =>
    match && !/发起方|受邀方/u.test(match[2] ?? "")
  ) && assigned[0]?.[1] !== assigned[1]?.[1]
    ? assigned.find(match => match?.[1] === role)?.[2]
    : undefined;
  return [
    `你是${role}。只交付共同目标中${role}负责的部分，不写另一方的部分。不要按句子先后猜角色。`,
    "只使用提供的目标，不使用工具、文件、私有上下文或外部服务。不代人授权或验收。",
    "目标中已写明的规则、步骤和数据，请忠实摘录。只去掉分工指令，保留小标题和完整原句，可调整标点与换行。不要扩写、重复或推导新规则。",
    "逐项保留原文中的主体、动作、数字、单位和限定条件，包括总量与各分项。不得把限定条件移到其他动作或主体。",
    "未定的事项保持未定，未约定的事项省略。不得自行指定责任人、增加流程、承诺或解释。",
    "仅在目标要求你创作新内容时，才在本方分工内起草。仅输出纯文本正文。",
    JSON.stringify({ 目标: goal }),
    ...(focus ? [JSON.stringify({ 本方分工原文: focus })] : []),
    `请直接给出${role}的正文，已列明的内容照录原词，不加任何其他文字。`,
  ].join("\n");
}

function artifact(ctx: WorkContext, r: Round) {
  if (!r.shared || !r.draft || !r.peerDraft) return null;
  // No clock, local handle, job reference or mutable profile enters the joint revision.
  // Lengths make section boundaries unambiguous even for arbitrary generated Markdown.
  const [a, b] = ctx.isHost ? [r.draft, r.peerDraft] : [r.peerDraft, r.draft];
  const section = (title: string, body: string) =>
    `## ${title}（${Array.from(body).length} 字）\n\n${body}`;
  const text = [
    `# 共同交付 · v${r.round}`, section("本轮目标", r.goal),
    section("发起方贡献", a), section("受邀方贡献", b),
  ].join("\n\n");
  return { text, hash: hash(text) };
}

function phase(r: Round): RegionWorkView["phase"] {
  if (r.stopped) return "stopped";
  if (delivered(r)) return "delivered";
  if (bothShared(r)) return "review";
  if (r.shared) return "waiting";
  if (r.draft) return "preview";
  return r.job ? "running" : "proposal";
}

/** Only the host sequences rounds. Within a round both owners independently grant,
 * release and sign once. An owner can decline until signing. Peer retries are inert.
 * Mutations and the relay outbox share the owner's local SQLite transaction. */
export class RegionWork {
  private readonly store: PlatformStore;
  private readonly db: DatabaseSync;
  private readonly send: (projectId: string, event: unknown) => void;

  constructor(store: PlatformStore, send: (projectId: string, event: unknown) => void) {
    this.store = store;
    this.send = send;
    this.db = store.getDatabaseHandle();
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS region_work_rounds (
        project_id TEXT NOT NULL, round INTEGER NOT NULL, owner_id TEXT NOT NULL,
        host INTEGER NOT NULL, state TEXT NOT NULL, due INTEGER,
        PRIMARY KEY(project_id, round)
      );
      CREATE INDEX IF NOT EXISTS region_work_due ON region_work_rounds(due) WHERE due IS NOT NULL;
    `);
  }

  private latest(ctx: WorkContext): Round | null {
    const row = this.db.prepare(
      "SELECT owner_id,host,state FROM region_work_rounds WHERE project_id=? ORDER BY round DESC LIMIT 1",
    ).get(ctx.projectId);
    if (!row) return null;
    if (row.owner_id !== ctx.ownerId || row.host !== Number(ctx.isHost)) forbidden();
    return JSON.parse(String(row.state)) as Round;
  }

  private save(ctx: WorkContext, r: Round) {
    const due = r.stopped || bothShared(r) || !Number.isFinite(until(r))
      ? null : Math.min(until(r), Date.now() + 2_000);
    this.db.prepare(`INSERT INTO region_work_rounds(project_id,round,owner_id,host,state,due)
      VALUES (?,?,?,?,?,?) ON CONFLICT(project_id,round) DO UPDATE SET
      state=excluded.state, due=excluded.due`).run(
      ctx.projectId, r.round, ctx.ownerId, Number(ctx.isHost), JSON.stringify(r), due,
    );
  }

  private emit(ctx: WorkContext, r: Round, event: Event) {
    this.send(ctx.projectId, { ...event, round: r.round, proposalHash: binding(ctx, r) });
  }

  private stop(ctx: WorkContext, r: Round, reason: string, notify: boolean) {
    if (r.stopped || delivered(r)) return;
    if (r.job) this.store.v55Execution.cancel(r.job);
    // A stop is terminal. Keep a tombstone to fence late messages and receipts.
    const closed = { round: r.round, goal: r.goal, stopped: reason };
    this.save(ctx, closed);
    if (notify) this.emit(ctx, closed, { kind: "stop" });
  }

  private reconcile(ctx: WorkContext, r: Round, advance = true): Round {
    if (r.stopped || bothShared(r)) return r;
    let reason: string | undefined;
    if (until(r) <= Date.now()) {
      reason = "执行授权已过期，请重新提案。";
    } else if (r.grant && !r.shared) {
      const target = {
        ownerActorId: ctx.ownerId, deviceId: r.grant.deviceId, botActorId: r.grant.botActorId,
      };
      const execution = this.store.v55Execution;
      try {
        execution.assertTarget(target);
        if (!advance) return r;
        if (r.peerUntil && !r.job) {
          r.job = execution.enqueue({
            ...target, provider: "local", executionKey: "region:" + binding(ctx, r),
            expiresAt: new Date(until(r)).toISOString(),
            prompt: regionDraftPrompt(r.goal, ctx.isHost),
          });
        }
        if (r.job && !r.draft) {
          const result = execution.read(r.job);
          if (result.device_id !== r.grant.deviceId || result.status === "canceled" || result.status === "failed") {
            reason = "配对设备没有完成本轮执行，请检查配置后重新提案。";
          } else if (result.status === "completed") {
            r.draft = field(result.text, 32_000);
          }
        }
      } catch (err) {
        if (!(err instanceof BotCampApiError)) throw err;
        reason = "授权、设备或正文无效，请重新提案。";
      }
    }
    if (reason) {
      if (advance) this.stop(ctx, r, reason, true);
      return { goal: r.goal, round: r.round, stopped: reason };
    }
    return r;
  }

  act(ctx: WorkContext, action: unknown): void {
    const input = record(action);
    const kind = input.kind;
    if (input.projectId !== ctx.projectId) forbidden();
    const current = this.latest(ctx);
    if (input.round !== (current?.round ?? 0)) conflict();
    if (kind === "propose") {
      if (!ctx.isHost) forbidden();
      if (current && !current.stopped && !delivered(current)) conflict();
      const next = { round: (current?.round ?? 0) + 1, goal: field(input.goal, 4000) };
      this.save(ctx, next);
      this.emit(ctx, next, { kind, goal: next.goal });
      return;
    }
    if (!current || current.stopped) conflict();
    if (kind === "stop") {
      if (current.approved) conflict();
      this.stop(ctx, current, "本轮已停止。已发送的内容可能已由对方保存。", true);
      return;
    }
    const r = this.reconcile(ctx, current);
    if (r.stopped) return;
    if (kind === "grant") {
      if (r.grant || (input.provider !== undefined && input.provider !== "local")) conflict();
      const botActorId = field(input.botId);
      const deviceId = field(input.deviceId);
      this.store.v55Execution.assertTarget({ ownerActorId: ctx.ownerId, botActorId, deviceId });
      r.grant = { botActorId, deviceId, until: Date.now() + hour };
      this.emit(ctx, r, { kind, until: r.grant.until });
    } else if (kind === "share") {
      if (!r.draft || input.hash !== hash(r.draft)) conflict();
      if (r.shared) return;
      r.shared = true;
      this.emit(ctx, r, { kind, text: r.draft, hash: hash(r.draft) });
    } else if (kind === "approve") {
      const doc = artifact(ctx, r);
      if (!doc || doc.hash !== input.hash) conflict();
      if (r.approved) return;
      r.approved = true;
      this.emit(ctx, r, { kind, hash: doc.hash });
    } else invalid();
    this.save(ctx, this.reconcile(ctx, r));
  }

  receive(ctx: WorkContext, event: unknown): void {
    const wire = record(event);
    const current = this.latest(ctx);
    const round = wire.round;
    if (typeof round !== "number" || !Number.isSafeInteger(round) || round < 1) invalid();
    if (round < (current?.round ?? 0)) return;
    if (wire.kind === "propose") {
      if (ctx.isHost) forbidden();
      const next = { round, goal: field(wire.goal, 4000) };
      if (binding(ctx, next) !== wire.proposalHash) conflict();
      if (current?.round === round && current.goal === next.goal) return;
      if ((current?.round ?? 0) + 1 !== round || (current && !current.stopped && !delivered(current))) conflict();
      this.save(ctx, next);
      return;
    }
    if (!current || current.round !== round || binding(ctx, current) !== wire.proposalHash) conflict();
    if (current.stopped || delivered(current)) return;
    if (wire.kind === "stop") {
      this.stop(ctx, current, "对方已停止本轮，或本轮授权失效。", false);
      return;
    }
    const r = this.reconcile(ctx, current);
    if (r.stopped) return;
    if (wire.kind === "grant") {
      if (typeof wire.until !== "number" || !Number.isSafeInteger(wire.until) ||
          wire.until > Date.now() + hour + 60_000) invalid();
      if (r.peerUntil && r.peerUntil !== wire.until) conflict();
      r.peerUntil = wire.until;
    } else if (wire.kind === "share") {
      const text = field(wire.text, 32_000);
      if (!r.peerUntil || !r.grant || wire.hash !== hash(text) || (r.peerDraft && r.peerDraft !== text)) conflict();
      r.peerDraft = text;
    } else if (wire.kind === "approve") {
      const doc = artifact(ctx, r);
      if (!doc || wire.hash !== doc.hash) conflict();
      r.peerApproved = true;
    } else invalid();
    this.save(ctx, this.reconcile(ctx, r));
  }

  revoke(ctx: WorkContext) {
    const r = this.latest(ctx);
    if (r) this.stop(ctx, r, "项目已撤权。", false);
  }

  // Sync still checks expiry and revocation, but cannot start a job, save its
  // output or enqueue a stop. The scheduler and explicit actions advance work.
  view(ctx: WorkContext, advance = true): RegionWorkView | null {
    const current = this.latest(ctx);
    if (!current) return null;
    const before = advance ? JSON.stringify(current) : undefined;
    const r = this.reconcile(ctx, current, advance);
    if (advance && !r.stopped && before !== JSON.stringify(r)) this.save(ctx, r);
    return {
      round: r.round, goal: r.goal, phase: phase(r),
      myGranted: !!r.grant, peerGranted: !!r.peerUntil,
      myShared: !!r.shared, peerShared: !!r.peerDraft,
      myApproved: !!r.approved, peerApproved: !!r.peerApproved,
      expiresAt: Number.isFinite(until(r)) && !bothShared(r) ? new Date(until(r)).toISOString() : null,
      draft: r.draft ? { text: r.draft, hash: hash(r.draft) } : null,
      artifact: artifact(ctx, r), reason: r.stopped ?? null,
    };
  }

  tick(): void {
    // Idle replicas need no writer lock. Re-read after taking it so only the
    // still-due rounds advance, including after another scheduler ran first.
    if (!this.db.prepare("SELECT 1 FROM region_work_rounds WHERE due<=? LIMIT 1").get(Date.now())) return;
    this.store.runAtomicTransaction(() => {
      const due = this.db.prepare(
        "SELECT project_id,owner_id,host,round FROM region_work_rounds WHERE due<=? ORDER BY due LIMIT 100",
      ).all(Date.now());
      for (const row of due) {
        const ctx = { projectId: String(row.project_id), ownerId: String(row.owner_id), isHost: !!row.host };
        const current = this.latest(ctx);
        if (current && current.round === row.round) this.save(ctx, this.reconcile(ctx, current));
      }
    });
  }
}
