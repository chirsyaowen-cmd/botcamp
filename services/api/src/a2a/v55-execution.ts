import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { redactSensitiveDiagnostics } from "@botcamp/agent-adapter";
import { API_ERROR_CODES, BotCampApiError, type V55Provider } from "@botcamp/contracts";
import type { PlatformStore, RunnerBotJobView } from "../platform-store.js";
import { PrivateTurnRelay, type TurnRequest, type TurnReply } from "../storage/private-turn-relay.js";
import { isPostgres, pgNative, prepareHotRead } from "../storage/postgres.js";

interface Target {
  readonly ownerActorId: string;
  readonly botActorId: string;
  readonly deviceId: string;
}

interface ProjectBot {
  readonly actor_id: string;
  readonly handle: string;
  readonly display_name: string;
  readonly oar_runtime_family: "codex" | "claude";
}

interface DeviceRow {
  device_id: string;
  device_label: string;
  last_seen_at: string | null;
  active_job: number | boolean;
}
const devicesSql = `
  SELECT d.device_id, d.device_label, d.last_seen_at, EXISTS (
    SELECT 1 FROM runner_bot_jobs j
    WHERE j.job_kind = 'v55_text' AND j.target_device_id = d.device_id
      AND j.claimed_by_device_id = d.device_id AND j.owner_actor_id = d.owner_actor_id
      AND j.status IN ('claimed', 'running') AND j.lease_expires_at > ?
  ) AS active_job
  FROM platform_paired_device_credentials d
  WHERE d.owner_actor_id = ? AND d.revoked_at IS NULL ORDER BY d.created_at, d.device_id`;
const botsSql = `
  SELECT actor_id, handle, display_name, oar_runtime_family FROM platform_actors
  WHERE kind = 'bot' AND bot_engine = 'local_oar' AND owner_actor_id = ?
    AND oar_runtime_family IN ('codex', 'claude') ORDER BY created_at, actor_id`;

interface Execution extends Target {
  readonly peer?: Target;
  /** A mobile peer has a project grant but no Runner identity. Bind the owner for block checks. */
  readonly mobilePeerOwnerId?: string;
  readonly provider?: V55Provider;
  readonly executionKey: string;
  readonly prompt: string;
  readonly expiresAt: string;
}

interface Binding {
  readonly job_id: string;
  readonly execution_key: string;
  readonly fingerprint: string;
  readonly expires_at: string;
  readonly output_text: string | null;
  readonly canceled_at: string | null;
  readonly provider: V55Provider;
  readonly peer_owner_id: string | null;
  readonly peer_bot_id: string | null;
  readonly peer_device_id: string | null;
}

export interface V55ExecutionResult {
  readonly status: "pending" | "running" | "completed" | "failed" | "canceled";
  readonly text: string | null;
  readonly error: string | null;
  readonly device_id: string;
  readonly completed_at: string | null;
}

function fingerprint(input: Execution, family: string) {
  return createHash("sha256")
    .update(JSON.stringify([
      input.executionKey, input.ownerActorId, input.botActorId, input.deviceId,
      family, input.provider ?? family, input.expiresAt, input.prompt,
      input.peer?.ownerActorId ?? input.mobilePeerOwnerId, input.peer?.botActorId, input.peer?.deviceId,
    ]))
    .digest("hex");
}

/** The project service grants each step. Only its immutable text snapshot crosses the device boundary. */
export class V55Execution {
  private readonly db: DatabaseSync;
  private readonly store: PlatformStore;
  private readonly lastPoll = new Map<string, number>();

  private readonly relay?: PrivateTurnRelay;
  readonly privatePrefix: string;

  constructor(store: PlatformStore) {
    this.store = store;
    this.db = store.getDatabaseHandle();
    if (isPostgres(this.db)) this.relay = new PrivateTurnRelay(this.db,
      work => store.runAtomicTransaction(work), request => this.runControl(request));
    this.privatePrefix = "private-turn:" + (this.relay?.address ?? randomUUID()) + ":";
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS v55_execution_jobs (
        job_id TEXT PRIMARY KEY REFERENCES runner_bot_jobs(job_id) ON DELETE CASCADE,
        execution_key TEXT NOT NULL UNIQUE,
        fingerprint TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        canceled_at TEXT,
        provider TEXT NOT NULL CHECK (provider IN ('local','codex','claude')),
        peer_owner_id TEXT,
        peer_bot_id TEXT,
        peer_device_id TEXT,
        output_text TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_v55_execution_active
        ON runner_bot_jobs(target_device_id, status) WHERE job_kind = 'v55_text';
    `);
  }

  notePoll(deviceId: string) {
    this.lastPoll.set(deviceId, Date.now());
  }

  listDevices(ownerActorId: string) {
    const now = Date.now();
    const rows = prepareHotRead(this.db, devicesSql).all(new Date(now).toISOString(), ownerActorId);
    return this.deviceViews(rows as unknown as DeviceRow[], now);
  }

  private deviceViews(rows: DeviceRow[], now: number) {
    const cutoff = now - 45_000;
    return rows.map(({ device_id, device_label, last_seen_at, active_job }) => ({
      device_id,
      device_label,
      online: (this.lastPoll.get(device_id) ?? 0) > cutoff ||
        active_job === 1 || active_job === true || Date.parse(last_seen_at ?? "") > cutoff,
    }));
  }

  listBots(ownerActorId: string): readonly ProjectBot[] {
    return prepareHotRead(this.db, botsSql).all(ownerActorId) as unknown as ProjectBot[];
  }

  listTargets(owner: string) {
    if (!isPostgres(this.db)) return {devices:this.listDevices(owner), bots:this.listBots(owner)};
    // One PG snapshot, two ordered lists. Avoid joining devices to bots:
    // either list can be empty and neither should multiply the other.
    const now = Date.now();
    const result = prepareHotRead(this.db, `SELECT
      (SELECT json_agg(d) FROM (${devicesSql}) d) AS devices,
      (SELECT json_agg(b) FROM (${botsSql}) b) AS bots`)
      .get(new Date(now).toISOString(),owner,owner) as unknown as {devices:DeviceRow[] | null;bots:ProjectBot[] | null};
    return {devices:this.deviceViews(result.devices ?? [],now), bots:result.bots ?? []};
  }

  private findTarget(target: Target) {
    return this.db.prepare(`
      SELECT b.actor_id, b.handle, b.display_name, b.oar_runtime_family
      FROM platform_actors b
      JOIN platform_paired_device_credentials d ON d.owner_actor_id = b.owner_actor_id
      WHERE b.actor_id = ? AND b.owner_actor_id = ? AND b.kind = 'bot'
        AND b.bot_engine = 'local_oar' AND b.oar_runtime_family IN ('codex', 'claude')
        AND d.device_id = ? AND d.revoked_at IS NULL
    `).get(target.botActorId, target.ownerActorId, target.deviceId) as unknown as ProjectBot | undefined;
  }

  assertTarget(target: Target): ProjectBot {
    const bot = this.findTarget(target);
    if (!bot) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403,
        "请使用自己的纯文本助手和已配对的设备。");
    }
    return bot;
  }

  private validPeer(owner: string, peer: Target) {
    return peer.ownerActorId !== owner && !this.store.isBlockedEitherDirection(owner, peer.ownerActorId)
      && this.findTarget(peer) !== undefined;
  }

  enqueue(input: Execution): string {
    if (!input.executionKey.trim() || input.executionKey.length > 512 ||
        !input.prompt.trim() || input.prompt.length > 64_000 ||
        !(Date.parse(input.expiresAt) > Date.now())) {
      throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400,
        "项目任务需要有效标识、未过期授权和不超过 64000 字的资料。");
    }
    return this.store.runAtomicTransaction(() => {
      const bot = this.assertTarget(input);
      const provider = input.provider ?? bot.oar_runtime_family;
      if ((provider !== "local" && provider !== bot.oar_runtime_family) ||
          (input.peer && !this.validPeer(input.ownerActorId, input.peer)) ||
          (input.mobilePeerOwnerId && (input.peer || input.ownerActorId === input.mobilePeerOwnerId ||
            this.store.isBlockedEitherDirection(input.ownerActorId, input.mobilePeerOwnerId)))) {
        throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403,
          "本次模型或对方的执行授权无效。");
      }
      const digest = fingerprint(input, bot.oar_runtime_family);
      const previous = this.db.prepare(
        "SELECT job_id, fingerprint FROM v55_execution_jobs WHERE execution_key = ?",
      ).get(input.executionKey);
      if (previous) {
        if (previous["fingerprint"] !== digest) {
          throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 409,
            "本次执行已绑定其他资料或授权，请重新确认。");
        }
        return String(previous["job_id"]);
      }
      const job = this.store.enqueueRunnerBotJob({
        jobKind: "v55_text",
        ownerActorId: input.ownerActorId,
        targetDeviceId: input.deviceId,
        botActorId: bot.actor_id,
        botHandle: bot.handle,
        oarRuntimeFamily: bot.oar_runtime_family,
        permissionProfile: "read_only_probe",
        // The live caller is the only source of private instructions.
        prompt: input.executionKey.startsWith("private-turn:") ? "" : input.prompt,
      });
      this.db.prepare(`INSERT INTO v55_execution_jobs
        (job_id, execution_key, fingerprint, expires_at, provider, peer_owner_id, peer_bot_id, peer_device_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
        job.job_id, input.executionKey, digest, input.expiresAt, provider,
        input.peer?.ownerActorId ?? input.mobilePeerOwnerId ?? null, input.peer?.botActorId ?? null, input.peer?.deviceId ?? null,
      );
      return job.job_id;
    });
  }

  // A private turn is valid only while the caller still holds the live
  // authorization. A process restart therefore invalidates even queued work.
  private readonly privateTurns = new Map<string, {allowed: () => boolean; prompt: string; output: string | null}>();

  enqueuePrivateTurn(input: Target & {prompt: string; expiresAt: string}, allowed: () => boolean) {
    if (!allowed()) throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "授权已失效。");
    const jobId = this.enqueue({...input, executionKey: this.privatePrefix + randomUUID()});
    this.privateTurns.set(jobId, {allowed, prompt:input.prompt, output:null});
    this.relay?.listen(true);
    return {jobId, close: () => {
      if (!this.privateTurns.delete(jobId)) return;
      if (!this.privateTurns.size) this.relay?.listen(false);
      this.cancel(jobId);
    }};
  }

  close() {
    this.relay?.close();
    for (const id of this.privateTurns.keys()) this.cancel(id);
    this.privateTurns.clear();
  }

  // A missing local callback does not revoke another gateway's live grant.
  foreignTurn(jobId: string) {
    if (this.privateTurns.has(jobId)) return false;
    const bound = this.binding(jobId);
    return !!bound?.execution_key.startsWith("private-turn:") && Date.parse(bound.expires_at) > Date.now();
  }

  private readonly unavailableUntil = new Map<string, number>();

  async claimRemote(owner: string, deviceId: string) {
    if (!this.relay) return null;
    const now = Date.now();
    for (const [address,until] of this.unavailableUntil) if (until <= now) this.unavailableUntil.delete(address);
    // Skip every job belonging to an unavailable gateway, even if a large
    // backlog from that process is ahead of the first live turn.
    const target = pgNative(this.db, `
      SELECT j.job_id, split_part(v.execution_key,':',2) AS destination
      FROM runner_bot_jobs j JOIN v55_execution_jobs v ON j.job_id=v.job_id
      WHERE j.job_kind='v55_text' AND j.status='queued' AND j.owner_actor_id=$1 AND j.target_device_id=$2
        AND v.canceled_at IS NULL AND v.expires_at>$3 AND v.execution_key LIKE 'private-turn:%'
        AND split_part(v.execution_key,':',2) ~ '^[0-9a-f]{66}$'
        AND split_part(v.execution_key,':',2) <> ALL(string_to_array($4,','))
      ORDER BY j.created_at LIMIT 1`,
      [owner,deviceId,new Date(now).toISOString(),[this.relay.address,...this.unavailableUntil.keys()].join(",")],
      {reusePlan:true}).rows[0];
    if (!target) return null;
    const jobId = String(target.job_id), destination = String(target.destination);
    try {
      const {job} = await this.relay.invoke(destination,{jobId,owner,deviceId,action:"claim",epoch:0});
      if (!job) return null;
      // Withdrawal or cancellation may have raced the return trip.
      const current = this.store.getRunnerBotJobOrNull(jobId);
      return current?.status === "claimed" && current.claimed_by_device_id === deviceId &&
        current.owner_actor_id === owner && current.lease_epoch === job.lease_epoch &&
        Date.parse(current.lease_expires_at ?? "") > Date.now() && job.job_id === jobId &&
        Date.parse(job.v55_expires_at ?? "") > Date.now() ? job : null;
    } catch (error) {
      if (error instanceof BotCampApiError && error.retryable) {
        // A dead authorizer must not monopolize later polls for this device.
        this.unavailableUntil.set(destination,Date.now()+5000);
        return null;
      }
      throw error;
    }
  }

  async privateControl(request: TurnRequest, payload?: Record<string,unknown>) {
    const bound = this.binding(request.jobId);
    if (!bound?.execution_key.startsWith("private-turn:")) return;
    if (request.action === "complete" && payload) {
      if (Object.keys(payload).some(k => !["lease_epoch","assistant_text"].includes(k))) {
        throw new BotCampApiError(API_ERROR_CODES.POLICY_VIOLATION,422,"私有任务只接受文本正文。");
      }
      const text = payload["assistant_text"];
      if (typeof text !== "string" || !text.trim() || text.length > 32_000) {
        throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED,422,"请提交 1 到 32000 字的正文。");
      }
      request = {...request,text};
    }
    const job = this.store.getRunnerBotJobOrNull(request.jobId);
    if (!job || job.owner_actor_id !== request.owner || job.claimed_by_device_id !== request.deviceId ||
        job.target_device_id !== request.deviceId) throw new BotCampApiError(
      API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"设备未领取本次任务。");
    // Terminal receipts can only replay an existing digest, never restart work.
    if (!["claimed","running"].includes(job.status) || this.privateTurns.has(request.jobId) ||
        Date.parse(bound.expires_at) <= Date.now()) {
      return this.store.runAtomicTransaction(() => this.runControl(request));
    }
    const destination = bound.execution_key.split(":")[1] ?? "";
    if (!this.relay || !/^[0-9a-f]{66}$/.test(destination)) {
      throw new BotCampApiError(API_ERROR_CODES.RUNNER_OFFLINE,503,"原授权实例暂时不可用。",true);
    }
    return this.relay.invoke(destination,request);
  }

  private runControl(request: TurnRequest): TurnReply {
    const {jobId, owner, deviceId, action, epoch} = request;
    const job = this.store.getRunnerBotJobOrNull(jobId);
    if (!job || job.job_kind !== "v55_text" || job.owner_actor_id !== owner || job.target_device_id !== deviceId ||
        (action !== "claim" && job.claimed_by_device_id !== deviceId)) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"私有任务不属于此设备。");
    }
    if (action === "claim") {
      if (job.status !== "queued" || job.lease_epoch !== 0 || !this.privateTurns.has(jobId)) return {job:null};
      const {job: claimed} = this.store.claimNextRunnerBotJob(deviceId,owner,false,true,undefined,false,false,jobId);
      return {job:claimed};
    }
    if (!this.binding(jobId)?.execution_key.startsWith("private-turn:") || job.lease_epoch !== epoch) {
      throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION,409,"私有任务租约已变化。");
    }
    if ((job.status === "claimed" || job.status === "running") && this.foreignTurn(jobId)) {
      throw new BotCampApiError(API_ERROR_CODES.RUNNER_OFFLINE,503,"原授权实例暂时不可用。",true);
    }
    const current = this.store.getRunnerBotJob(jobId);
    if (action === "status") return {job_id:jobId, status:current.status, lease_epoch:current.lease_epoch,
      stop_requested:["stop_requested","stopped"].includes(current.status)};
    const lease = {jobId,leaseEpoch:epoch};
    if (action === "stopped") return {ok:true,replayed:this.store.markRunnerJobStopped(lease).replayed};
    if (action === "progress") {
      const result = this.store.reportRunnerJobProgress({...lease,summary:"正在执行私有任务。"});
      return {ok:true,accepted:result.accepted,stop_requested:result.stopRequested};
    }
    if (action === "complete") {
      const result = this.store.completeRunnerJob({...lease,assistantText:request.text ?? ""});
      return {ok:true,replayed:result.replayed};
    }
    if (action === "fail") {
      const result = this.store.failRunnerJob({...lease,errorMessage:"私有任务未完成。"});
      return {ok:true,replayed:result.replayed};
    }
    throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED,400,"不支持的私有任务操作。");
  }

  private binding(jobId: string) {
    return this.db.prepare("SELECT * FROM v55_execution_jobs WHERE job_id = ?")
      .get(jobId) as unknown as Binding | undefined;
  }

  /** Check again on claim and receipt. A changed runtime, revoked device or stale snapshot invalidates the step. */
  activeGrant(job: RunnerBotJobView) {
    const bound = this.binding(job.job_id);
    const turn = this.privateTurns.get(job.job_id);
    if (bound?.execution_key.startsWith("private-turn:") && (!turn?.allowed() || job.prompt !== "")) return null;
    if (!bound || bound.canceled_at || !(Date.parse(bound.expires_at) > Date.now()) ||
        job.job_kind !== "v55_text" || !job.owner_actor_id || !job.target_device_id ||
        (job.claimed_by_device_id && job.claimed_by_device_id !== job.target_device_id) ||
        job.permission_profile !== "read_only_probe" || job.task_id || job.thread_id ||
        job.source_project_dir || job.review_id || job.input_files_json !== "[]") return null;
    const target = {
      ownerActorId: job.owner_actor_id, botActorId: job.bot_actor_id, deviceId: job.target_device_id,
    };
    if (this.findTarget(target)?.oar_runtime_family !== job.oar_runtime_family) return null;
    const peer = bound.peer_owner_id && bound.peer_bot_id && bound.peer_device_id
      ? { ownerActorId: bound.peer_owner_id, botActorId: bound.peer_bot_id, deviceId: bound.peer_device_id }
      : null;
    if (peer && !this.validPeer(target.ownerActorId, peer)) return null;
    const mobilePeerOwnerId = !peer && bound.peer_owner_id;
    if (mobilePeerOwnerId && (bound.peer_bot_id || bound.peer_device_id ||
        this.store.isBlockedEitherDirection(target.ownerActorId, mobilePeerOwnerId))) return null;
    const digest = fingerprint({
      ...target, executionKey: bound.execution_key, prompt: turn?.prompt ?? job.prompt, expiresAt: bound.expires_at,
      provider: bound.provider, ...(peer ? { peer } : {}), ...(mobilePeerOwnerId ? { mobilePeerOwnerId } : {}),
    }, job.oar_runtime_family);
    return digest === bound.fingerprint ? { expiresAt: bound.expires_at, provider: bound.provider, prompt: turn?.prompt } : null;
  }

  recordText(job: RunnerBotJobView, text: string) {
    const deadline = this.activeGrant(job)?.expiresAt;
    if (!deadline || !job.claimed_by_device_id ||
        !(Date.parse(job.lease_expires_at ?? "") > Date.now())) {
      throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 409, "设备或项目授权已失效。");
    }
    if (!text.trim() || text.length > 32_000) {
      throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 422, "请提交 1 到 32000 字的项目正文。");
    }
    const safeText = redactSensitiveDiagnostics(text);
    const turn = this.privateTurns.get(job.job_id);
    if (turn) turn.output = safeText;
    else this.db.prepare("UPDATE v55_execution_jobs SET output_text = ? WHERE job_id = ?")
      .run(safeText, job.job_id);
    return { deadline, safeText };
  }

  cancel(jobId: string): void {
    this.store.runAtomicTransaction(() => {
      const now = new Date().toISOString();
      const update = this.db.prepare(`
        UPDATE runner_bot_jobs SET status = CASE WHEN status = 'queued' THEN 'stopped' ELSE 'stop_requested' END,
          prompt = '', updated_at = ?
        WHERE job_id = ? AND job_kind = 'v55_text' AND status IN ('queued','claimed','running')
      `).run(now, jobId);
      if (update.changes) {
        this.db.prepare("UPDATE v55_execution_jobs SET canceled_at = ? WHERE job_id = ?")
          .run(now, jobId);
        this.db.prepare(`UPDATE platform_task_scoped_grants SET revoked_at = ?
          WHERE job_id = ? AND revoked_at IS NULL`).run(now, jobId);
      }
    });
  }

  read(jobId: string): V55ExecutionResult {
    const bound = this.binding(jobId);
    if (!bound) {
      throw new BotCampApiError(API_ERROR_CODES.NOT_FOUND, 404, "找不到项目执行记录。");
    }
    const job = this.store.getRunnerBotJob(jobId);
    let text = bound.output_text;
    if (bound.execution_key.startsWith("private-turn:")) {
      text = job.status === "completed" && this.activeGrant(job) ? this.privateTurns.get(jobId)?.output ?? null : null;
    }
    let status: V55ExecutionResult["status"];
    if (bound.canceled_at || job.status === "stopped" || job.status === "stop_requested" ||
        (job.status === "failed" && Date.parse(job.updated_at) >= Date.parse(bound.expires_at))) {
      status = "canceled";
    } else if (job.status === "completed" && text !== null) status = "completed";
    else if (job.status === "failed" || job.status === "completed") status = "failed";
    else status = job.status === "queued" ? "pending" : "running";
    return {
      status,
      text: status === "completed" ? text : null,
      error: status === "failed" ? "设备未能完成任务，请检查纯文本协作配置和连接。" : null,
      device_id: job.claimed_by_device_id ?? job.target_device_id ?? "",
      completed_at: status === "completed" ? job.updated_at : null,
    };
  }
}
