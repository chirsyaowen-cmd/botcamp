import type { DatabaseSync, StatementSync } from "node:sqlite";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import {
  buildBuiltinDeliverableForPrompt, randomIdWithPrefix,
  type BotScheduleCadenceKind, type BotSchedulePrecheckMode, type BotScheduleStatus,
} from "../bc-golden-paths.js";
import type {
  BotScheduleRunHistoryView, BotScheduleRunView, BotScheduleTestRunResultView,
  BotScheduleView, PlatformStore, PrepareBotScheduleRunResult, PreparedBotScheduleRun,
  PublicActorView, WorkspaceTaskStatus,
} from "../platform-store.js";
import { computeNextScheduleRunAt, isValidIanaTimeZone, parseAndValidateCronExpr } from "./schedule-time.js";
import { sliceByCodePoints } from "./values.js";

type ScheduleHost = Pick<PlatformStore,
  "getDatabaseHandle" | "runAtomicTransaction" | "assertCanReadWorkspaceTask" |
  "createOrGetDirectThread" | "completeWorkspaceTaskDelivery" | "createWorkspaceTask" |
  "createBotPlaceholderMessage" | "failWorkspaceTask" | "getThreadMemberActorIds" |
  "getThreadSummaryForActor" | "getWorkspaceTask"
>;

interface ScheduleAccess {
  closed(): boolean;
  prepare(sql: string): StatementSync;
  actor(id: string): PublicActorView;
  byHandle(handle: string): Pick<PublicActorView, "actor_id" | "kind" | "handle">;
  thread(id: string): { readonly title: string | null } | null;
  assertPrivate(owner: string, threadId: string, bot: string): void;
  assertChange(id: string | null, activating: boolean): void;
  resolveTarget(threadId: string, owner: string, bot: string): string;
}

interface ScheduleKey {
  readonly scheduleId: string;
  readonly ownerActorId: string;
}

interface TestRunInput extends ScheduleKey {
  readonly forceRun?: boolean;
}

interface ScheduleRow {
  readonly schedule_id: string;
  readonly owner_actor_id: string;
  readonly source_task_id: string | null;
  readonly bot_actor_id: string;
  readonly bot_handle: string;
  readonly target_thread_id: string;
  readonly title: string;
  readonly instruction: string;
  readonly cadence_kind: BotScheduleCadenceKind;
  readonly run_time_local: string;
  readonly timezone: string;
  readonly weekday: number | null;
  readonly interval_hours: number | null;
  readonly interval_minutes?: number | null;
  readonly cron_expr?: string | null;
  readonly next_run_at?: string | null;
  readonly precheck_mode: BotSchedulePrecheckMode;
  readonly quiet_when_empty: number;
  readonly status: BotScheduleStatus;
  readonly dry_run_passed: number;
  readonly last_fingerprint: string | null;
  readonly last_run_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface SuccessInput {
  readonly prepared: PreparedBotScheduleRun;
  readonly taskSummary: string;
  readonly artifacts: readonly {
    readonly filename: string;
    readonly language: string;
    readonly content: string;
    readonly summary?: string;
  }[];
  readonly botMessageBody: string;
  readonly tokensUsed: number;
  readonly runSummaryZh: string;
}

interface ScheduleTimingInput {
  readonly cadenceKind?: BotScheduleCadenceKind;
  readonly runTimeLocal?: string;
  readonly timezone?: string;
  readonly weekday?: number | null;
  readonly intervalHours?: number | null;
  readonly intervalMinutes?: number | null;
  readonly cronExpr?: string | null;
  readonly precheckMode?: BotSchedulePrecheckMode;
}

const cadences = new Set<BotScheduleCadenceKind>(["daily", "weekdays", "weekly", "interval_hours"]);

function invalidTiming(message: string): never {
  throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, message);
}

function timingInteger(
  name: "weekday" | "interval_hours" | "interval_minutes",
  value: number | null | undefined,
  previous: number | null,
  min: number,
  max: number,
): number | null {
  if (value === undefined) return previous;
  if (value === null) return null;
  if (!Number.isInteger(value) || value < min || value > max) {
    const expected = name === "interval_hours" ? "a positive integer" : "an integer";
    invalidTiming(`Invalid ${name} "${String(value)}": expected ${expected} between ${min} and ${max}.`);
  }
  return value;
}

/** Creation and edits use the same bounds. Validate the supplied fields
 * together before replacing the old mode. Omitted values are preserved on
 * edits, while an explicit null clears the corresponding field. */
function resolveTiming(params: ScheduleTimingInput, previous?: ScheduleRow) {
  const { cadenceKind: cadence, precheckMode } = params;
  if (cadence !== undefined && !cadences.has(cadence)) {
    invalidTiming(`Invalid cadence_kind "${String(cadence)}": expected daily, weekdays, weekly, or interval_hours.`);
  }
  const runTimeLocal = params.runTimeLocal !== undefined
    ? params.runTimeLocal.trim()
    : previous?.run_time_local ?? "09:00";
  if (params.runTimeLocal !== undefined && !/^([01]\d|2[0-3]):([0-5]\d)$/.test(runTimeLocal)) {
    invalidTiming(`Invalid run_time_local "${params.runTimeLocal}": expected 24-hour HH:MM between 00:00 and 23:59.`);
  }
  const timezone = previous
    ? (params.timezone !== undefined ? params.timezone.trim() : previous.timezone)
    : params.timezone?.trim() || "Asia/Shanghai";
  if ((!previous || params.timezone !== undefined) && !isValidIanaTimeZone(timezone)) {
    invalidTiming(`Invalid IANA timezone "${params.timezone ?? timezone}".`);
  }
  let cadenceKind: BotScheduleCadenceKind = cadence ?? previous?.cadence_kind ?? "daily";
  let weekday = timingInteger("weekday", params.weekday, previous?.weekday ?? null, 0, 6);
  let intervalHours = timingInteger("interval_hours", params.intervalHours, previous?.interval_hours ?? null, 1, 8760);
  let intervalMinutes = timingInteger("interval_minutes", params.intervalMinutes, previous?.interval_minutes ?? null, 1, 525_600);
  let cronExpr = params.cronExpr === undefined ? previous?.cron_expr ?? null : params.cronExpr?.trim() ?? null;
  const setsCron = params.cronExpr != null;
  const setsMinutes = params.intervalMinutes != null;
  const setsHours = params.intervalHours != null;
  const setsWeekday = params.weekday != null;
  const setsRunTime = params.runTimeLocal !== undefined;
  if (setsCron && cronExpr !== null) {
    if (!cronExpr) invalidTiming("Invalid cron_expr: must be a non-empty 5-field cron expression or null.");
    parseAndValidateCronExpr(cronExpr);
    if (setsMinutes || setsHours || setsWeekday || setsRunTime || cadence !== undefined) {
      invalidTiming('Conflicting schedule timing fields: "cron_expr" cannot be combined with cadence_kind, run_time_local, weekday, interval_hours, or interval_minutes.');
    }
    intervalMinutes = intervalHours = weekday = null;
  } else if (setsHours || setsMinutes) {
    if (setsHours && setsMinutes) {
      invalidTiming('Conflicting schedule timing fields: cannot specify both "interval_minutes" and "interval_hours".');
    }
    if (setsWeekday || setsRunTime || (cadence !== undefined && cadence !== "interval_hours")) {
      const detail = previous ? "" : ' ("interval_minutes" / "interval_hours")';
      invalidTiming(`Conflicting schedule timing fields: interval scheduling${detail} cannot be combined with daily/weekdays/weekly, weekday, or run_time_local.`);
    }
    cadenceKind = "interval_hours";
    weekday = cronExpr = null;
    if (setsMinutes) intervalHours = null;
    else intervalMinutes = null;
  } else if (cadence !== undefined) {
    if (setsWeekday && cadence !== "weekly") {
      invalidTiming('Conflicting schedule timing fields: "weekday" is only valid when cadence_kind is "weekly".');
    }
    cronExpr = null;
    if (cadence !== "weekly") weekday = null;
    if (cadence !== "interval_hours") intervalHours = intervalMinutes = null;
  }

  if (cronExpr !== null) {
    if (!setsCron) parseAndValidateCronExpr(cronExpr);
    if (intervalMinutes !== null || intervalHours !== null) {
      invalidTiming('Conflicting schedule timing fields: "cron_expr" cannot coexist with interval_hours or interval_minutes.');
    }
  } else {
    if (intervalMinutes !== null && intervalHours !== null) {
      invalidTiming('Conflicting schedule timing fields: cannot have both "interval_minutes" and "interval_hours".');
    }
    if (weekday !== null && cadenceKind !== "weekly") {
      invalidTiming('Conflicting schedule timing fields: "weekday" is only valid when cadence_kind is "weekly".');
    }
    if (weekday === null && cadenceKind === "weekly") {
      invalidTiming('Weekly schedule requires "weekday" (integer 0-6).');
    }
    if (cadenceKind === "interval_hours" && intervalHours === null && intervalMinutes === null) {
      invalidTiming('Interval schedule requires "interval_hours" or "interval_minutes".');
    }
  }
  if (precheckMode !== undefined && precheckMode !== "always_run" && precheckMode !== "skip_if_unchanged") {
    invalidTiming(`Invalid precheck_mode "${String(precheckMode)}": expected skip_if_unchanged or always_run.`);
  }
  return {
    cadenceKind, runTimeLocal, timezone, weekday, intervalHours, intervalMinutes, cronExpr,
    precheckMode: precheckMode ?? previous?.precheck_mode ?? "skip_if_unchanged",
  };
}

function nextRun(row: ScheduleRow, fromMs?: number): string | null {
  return computeNextScheduleRunAt({
    status: row.status,
    cadenceKind: row.cadence_kind,
    runTimeLocal: row.run_time_local,
    timezone: row.timezone,
    weekday: row.weekday,
    intervalHours: row.interval_hours,
    intervalMinutes: row.interval_minutes ?? null,
    cronExpr: row.cron_expr ?? null,
    ...(fromMs === undefined ? {} : { fromMs }),
  });
}

/** Shared by the synchronous built-in runner and the asynchronous gateway. */
export class ScheduleService {
  private readonly db: DatabaseSync;
  private readonly host: ScheduleHost;
  private readonly access: ScheduleAccess;

  constructor(host: ScheduleHost, access: ScheduleAccess) {
    this.db = host.getDatabaseHandle();
    this.host = host;
    this.access = access;
  }

  private hydrateBotScheduleRunRow(row: BotScheduleRunView): BotScheduleRunView {
    return Object.freeze({
      run_id: row.run_id,
      schedule_id: row.schedule_id,
      owner_actor_id: row.owner_actor_id,
      trigger_kind: row.trigger_kind,
      outcome: row.outcome,
      fingerprint_before: row.fingerprint_before,
      fingerprint_after: row.fingerprint_after,
      tokens_used: row.tokens_used,
      created_task_id: row.created_task_id,
      created_message_id: row.created_message_id,
      summary_zh: row.summary_zh,
      created_at: row.created_at,
    });
  }

  private hydrateBotScheduleRow(row: ScheduleRow): BotScheduleView {
    const bot = this.access.actor(row.bot_actor_id);
    const threadRow = this.access.thread(row.target_thread_id);
    const latestRunRow = this.db
      .prepare(
        `SELECT * FROM platform_bot_schedule_runs
         WHERE schedule_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(row.schedule_id) as
      | BotScheduleRunView
      | undefined;

    const intervalMinutes =
      typeof row.interval_minutes === "number" && Number.isFinite(row.interval_minutes)
        ? row.interval_minutes
        : null;
    const cronExpr =
      typeof row.cron_expr === "string" && row.cron_expr.trim().length > 0
        ? row.cron_expr.trim()
        : null;
    const computedNextRunAt =
      row.status === "active"
        ? (row.next_run_at ??
          computeNextScheduleRunAt({
            status: row.status,
            cadenceKind: row.cadence_kind,
            runTimeLocal: row.run_time_local,
            timezone: row.timezone,
            weekday: row.weekday,
            intervalHours: row.interval_hours,
            intervalMinutes,
            cronExpr,
          }))
        : null;

    return Object.freeze({
      schedule_id: row.schedule_id,
      owner_actor_id: row.owner_actor_id,
      source_task_id: row.source_task_id,
      bot,
      bot_handle: bot.handle,
      target_thread_id: row.target_thread_id,
      target_thread_title:
        threadRow?.title && threadRow.title.trim().length > 0
          ? threadRow.title
          : `与 @${bot.handle} 的会话`,
      title: row.title,
      instruction: row.instruction,
      prompt: row.instruction,
      cadence_kind: row.cadence_kind,
      run_time_local: row.run_time_local,
      timezone: row.timezone,
      weekday: row.weekday,
      interval_hours: row.interval_hours,
      interval_minutes: intervalMinutes,
      cron_expr: cronExpr,
      precheck_mode: row.precheck_mode,
      quiet_when_empty: row.quiet_when_empty === 1,
      status: row.status,
      enabled: row.status === "active",
      next_run_at: computedNextRunAt,
      dry_run_passed: row.dry_run_passed === 1,
      last_fingerprint: row.last_fingerprint,
      last_run_at: row.last_run_at,
      latest_run: latestRunRow
        ? this.hydrateBotScheduleRunRow(latestRunRow)
        : null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  getBotScheduleOrNull(
    scheduleId: string,
    ownerActorId: string,
  ): BotScheduleView | null {
    const row = this.db
      .prepare(
        "SELECT * FROM platform_bot_schedules WHERE schedule_id = ? AND owner_actor_id = ?",
      )
      .get(scheduleId.trim(), ownerActorId) as
      | ScheduleRow
      | undefined;
    return row ? this.hydrateBotScheduleRow(row) : null;
  }

  listBotSchedulesForActor(ownerActorId: string): readonly BotScheduleView[] {
    this.access.actor(ownerActorId);
    const rows = this.db
      .prepare(
        `SELECT * FROM platform_bot_schedules
         WHERE owner_actor_id = ?
         ORDER BY updated_at DESC`,
      )
      .all(ownerActorId) as unknown as ScheduleRow[];
    return Object.freeze(rows.map((r) => this.hydrateBotScheduleRow(r)));
  }

  createBotSchedule(params: ScheduleTimingInput & {
    readonly ownerActorId: string;
    readonly sourceTaskId?: string | null;
    readonly botHandle?: string | null;
    readonly targetThreadId?: string | null;
    readonly title?: string;
    readonly instruction?: string;
    readonly prompt?: string;
    readonly quietWhenEmpty?: boolean;
    readonly activateImmediately?: boolean;
    readonly enabled?: boolean;
  }): BotScheduleView {
    this.access.assertChange(null, params.activateImmediately === true || params.enabled === true);
    const owner = this.access.actor(params.ownerActorId);
    const sourceTask =
      params.sourceTaskId && params.sourceTaskId.trim().length > 0
        ? this.host.assertCanReadWorkspaceTask(
            params.sourceTaskId.trim(),
            owner.actor_id,
          )
        : null;

    const effectiveBotHandle =
      params.botHandle?.trim().replace(/^@+/, "") ||
      sourceTask?.assigned_bot.handle ||
      "";
    if (effectiveBotHandle.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Schedule creation requires "bot_handle" (or "source_task_id").',
      );
    }
    const botRow = this.access.byHandle(effectiveBotHandle);
    if (botRow.kind !== "bot") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `"@${botRow.handle}" is not a Bot account.`,
      );
    }

    let resolvedThreadId =
      params.targetThreadId?.trim() || sourceTask?.thread_id || "";
    if (resolvedThreadId.length > 0) {
      resolvedThreadId = this.access.resolveTarget(resolvedThreadId, owner.actor_id, botRow.actor_id);
    } else {
      const dm = this.host.createOrGetDirectThread(owner.actor_id, botRow.handle);
      resolvedThreadId = dm.thread.thread_id;
    }

    const title = (params.title?.trim() || sourceTask?.title || "").slice(0, 120);
    const instruction = (
      params.instruction?.trim() ||
      params.prompt?.trim() ||
      sourceTask?.goal ||
      title
    ).slice(0, 2000);
    if (title.length === 0 || instruction.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Schedule creation requires non-empty "title" and "instruction".',
      );
    }

    const {
      cadenceKind, runTimeLocal, timezone, weekday, intervalHours, intervalMinutes, cronExpr, precheckMode,
    } = resolveTiming(params);
    const quietWhenEmpty = params.quietWhenEmpty !== false ? 1 : 0;
    const status: BotScheduleStatus =
      params.activateImmediately === true || params.enabled === true
        ? "active"
        : "paused";
    if (status === "active") this.access.assertPrivate(owner.actor_id, resolvedThreadId, botRow.actor_id);
    const nextRunAt = computeNextScheduleRunAt({
      status,
      cadenceKind,
      runTimeLocal,
      timezone,
      weekday,
      intervalHours,
      intervalMinutes,
      cronExpr,
    });

    const scheduleId = randomIdWithPrefix("sched", 14);
    const nowIso = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO platform_bot_schedules (
           schedule_id, owner_actor_id, source_task_id, bot_actor_id, bot_handle,
           target_thread_id, title, instruction, cadence_kind, run_time_local,
           timezone, weekday, interval_hours, interval_minutes, cron_expr, next_run_at,
           precheck_mode, quiet_when_empty,
           status, dry_run_passed, last_fingerprint, last_run_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?)`,
      )
      .run(
        scheduleId,
        owner.actor_id,
        sourceTask?.task_id ?? null,
        botRow.actor_id,
        botRow.handle,
        resolvedThreadId,
        title,
        instruction,
        cadenceKind,
        runTimeLocal,
        timezone,
        weekday,
        intervalHours,
        intervalMinutes,
        cronExpr,
        nextRunAt,
        precheckMode,
        quietWhenEmpty,
        status,
        nowIso,
        nowIso,
      );
    return this.hydrateBotScheduleRow(this.requireSchedule(scheduleId));
  }

  updateBotSchedule(params: ScheduleTimingInput & {
    readonly scheduleId: string;
    readonly ownerActorId: string;
    readonly status?: BotScheduleStatus;
    readonly enabled?: boolean;
    readonly quietWhenEmpty?: boolean;
    readonly title?: string;
    readonly instruction?: string;
    readonly prompt?: string;
  }): BotScheduleView {
    // BC10 Invariant: Pausing/stopping a schedule is ALWAYS allowed even when quota is exhausted!
    const existing = this.ownedSchedule(params, "无权修改他人的定时任务设置。");

    if (
      params.status !== undefined &&
      params.status !== "active" &&
      params.status !== "paused"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid status "${String(params.status)}": expected active or paused.`,
      );
    }
    const nextStatus: BotScheduleStatus =
      params.status === "active" || params.status === "paused"
        ? params.status
        : params.enabled !== undefined
          ? params.enabled
            ? "active"
            : "paused"
          : existing.status;
    this.access.assertChange(existing.schedule_id, nextStatus === "active");
    if (nextStatus === "active") {
      this.access.assertPrivate(existing.owner_actor_id, existing.target_thread_id, existing.bot_actor_id);
    }
    const {
      cadenceKind: nextCadence, runTimeLocal: nextRunTime, timezone: nextTimezone, weekday: nextWeekday,
      intervalHours: nextInterval, intervalMinutes: nextIntervalMinutes, cronExpr: nextCronExpr, precheckMode: nextPrecheck,
    } = resolveTiming(params, existing);
    const nextQuiet =
      params.quietWhenEmpty !== undefined
        ? params.quietWhenEmpty
          ? 1
          : 0
        : existing.quiet_when_empty;
    const nextTitle =
      params.title !== undefined
        ? sliceByCodePoints(params.title.trim(), 120)
        : existing.title;
    if (nextTitle.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Schedule "title" cannot be empty.',
      );
    }
    const rawNextInstruction = params.instruction ?? params.prompt;
    const nextInstruction =
      rawNextInstruction !== undefined
        ? sliceByCodePoints(rawNextInstruction.trim(), 2000)
        : existing.instruction;
    if (nextInstruction.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Schedule "instruction" cannot be empty.',
      );
    }

    // Preserve existing `next_run_at` when only editing non-timing metadata on an already-active schedule (`r05_c` #6)
    const timingChanged =
      nextCadence !== existing.cadence_kind ||
      nextRunTime !== existing.run_time_local ||
      nextTimezone !== existing.timezone ||
      nextWeekday !== existing.weekday ||
      nextInterval !== existing.interval_hours ||
      nextIntervalMinutes !== (existing.interval_minutes ?? null) ||
      nextCronExpr !== (existing.cron_expr ?? null);
    const resumedFromPaused =
      existing.status !== "active" && nextStatus === "active";

    const nextRunAt =
      nextStatus !== "active"
        ? null
        : !timingChanged && !resumedFromPaused && existing.next_run_at
          ? existing.next_run_at
          : computeNextScheduleRunAt({
              status: nextStatus,
              cadenceKind: nextCadence,
              runTimeLocal: nextRunTime,
              timezone: nextTimezone,
              weekday: nextWeekday,
              intervalHours: nextInterval,
              intervalMinutes: nextIntervalMinutes,
              cronExpr: nextCronExpr,
            });

    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE platform_bot_schedules
         SET status = ?, cadence_kind = ?, run_time_local = ?, timezone = ?,
             weekday = ?, interval_hours = ?, interval_minutes = ?, cron_expr = ?,
             next_run_at = ?, precheck_mode = ?, quiet_when_empty = ?,
             title = ?, instruction = ?, updated_at = ?
         WHERE schedule_id = ?`,
      )
      .run(
        nextStatus,
        nextCadence,
        nextRunTime,
        nextTimezone,
        nextWeekday,
        nextInterval,
        nextIntervalMinutes,
        nextCronExpr,
        nextRunAt,
        nextPrecheck,
        nextQuiet,
        nextTitle,
        nextInstruction,
        nowIso,
        existing.schedule_id,
      );

    return this.hydrateBotScheduleRow(this.requireSchedule(existing.schedule_id));
  }

  deleteBotSchedule(params: {
    readonly scheduleId: string;
    readonly ownerActorId: string;
  }): {
    readonly deleted: true;
    readonly schedule_id: string;
  } {
    const existing = this.ownedSchedule(params, "无权删除他人的定时任务。");
    this.access.assertChange(existing.schedule_id, false);
    this.db
      .prepare("DELETE FROM platform_bot_schedules WHERE schedule_id = ?")
      .run(existing.schedule_id);
    return Object.freeze({
      deleted: true as const,
      schedule_id: existing.schedule_id,
    });
  }

  private computeThreadPrecheckFingerprint(threadId: string): string {
    const seqRow = this.db
      .prepare(
        "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM im_messages WHERE thread_id = ?",
      )
      .get(threadId) as { readonly max_seq: number } | undefined;
    return `seq:${String(seqRow?.max_seq ?? 0)}`;
  }

  listBotScheduleRuns(params: {
    readonly scheduleId: string;
    readonly ownerActorId: string;
    readonly limit?: number;
    readonly offset?: number;
  }): BotScheduleRunHistoryView {
    const existing = this.ownedSchedule(params, "无权查看他人的定时任务运行历史。");
    const limit =
      params.limit !== undefined
        ? Math.min(100, Math.max(1, Math.trunc(params.limit)))
        : 20;
    const offset =
      params.offset !== undefined ? Math.max(0, Math.trunc(params.offset)) : 0;

    const total = (
      this.db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM platform_bot_schedule_runs WHERE schedule_id = ?",
        )
        .get(existing.schedule_id) as { readonly cnt: number }
    ).cnt;

    const rows = this.db
      .prepare(
        `SELECT * FROM platform_bot_schedule_runs
         WHERE schedule_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ? OFFSET ?`,
      )
      .all(existing.schedule_id, limit, offset) as unknown as BotScheduleRunView[];

    const hasMore = offset + rows.length < total;
    return Object.freeze({
      schedule_id: existing.schedule_id,
      items: Object.freeze(rows.map((r) => this.hydrateBotScheduleRunRow(r))),
      total,
      limit,
      offset,
      has_more: hasMore,
      next_offset: hasMore ? offset + rows.length : null,
    });
  }

  private scheduleRow(id: string): ScheduleRow | undefined {
    return this.db.prepare("SELECT * FROM platform_bot_schedules WHERE schedule_id = ?")
      .get(id) as ScheduleRow | undefined;
  }

  private requireSchedule(scheduleId: string): ScheduleRow {
    const row = this.scheduleRow(scheduleId.trim());
    if (!row) {
      throw new BotCampApiError(API_ERROR_CODES.NOT_FOUND, 404, `Schedule "${scheduleId}" not found.`);
    }
    return row;
  }

  private ownedSchedule({scheduleId, ownerActorId}: ScheduleKey, denied: string): ScheduleRow {
    const row = this.requireSchedule(scheduleId);
    if (row.owner_actor_id !== ownerActorId) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, denied);
    }
    return row;
  }

  private result(
    scheduleId: string,
    runId: string,
    task: BotScheduleTestRunResultView["task"],
    message: BotScheduleTestRunResultView["bot_message"],
    members: BotScheduleTestRunResultView["member_actor_ids"],
  ): BotScheduleTestRunResultView {
    const schedule = this.requireSchedule(scheduleId);
    const run = this.db.prepare("SELECT * FROM platform_bot_schedule_runs WHERE run_id = ?")
      .get(runId) as BotScheduleRunView | undefined;
    if (!run) throw new BotCampApiError(API_ERROR_CODES.NOT_FOUND, 404, "Schedule run not found.");
    return Object.freeze({
      schedule: this.hydrateBotScheduleRow(schedule),
      run: this.hydrateBotScheduleRunRow(run),
      task, bot_message: message, member_actor_ids: members,
    });
  }

  // The manual and scheduled paths use the same snapshot and no-token test.
  // A scheduled claim advances the clock before an external executor can see it.
  private prepare(
    row: ScheduleRow,
    nowIso: string,
    trigger: { kind: "test_run"; force: boolean } | { kind: "scheduled"; next: string | null },
  ): PrepareBotScheduleRunResult {
    const { schedule_id: id, owner_actor_id: owner, target_thread_id: threadId } = row;
    this.access.assertChange(id, false);
    this.access.assertPrivate(owner, threadId, row.bot_actor_id);
    const fingerprintBefore = this.computeThreadPrecheckFingerprint(threadId);
    const runId = randomIdWithPrefix("srun", 14);
    const manual = trigger.kind === "test_run";
    if (
      !(manual && trigger.force) && row.precheck_mode === "skip_if_unchanged" &&
      row.last_fingerprint === fingerprintBefore
    ) {
      this.db.prepare(
        `INSERT INTO platform_bot_schedule_runs (
           run_id, schedule_id, owner_actor_id, trigger_kind, outcome,
           fingerprint_before, fingerprint_after, tokens_used,
           created_task_id, created_message_id, summary_zh, created_at
         ) VALUES (?, ?, ?, ?, 'skipped_zero_token_precheck', ?, ?, 0, NULL, NULL, ?, ?)`,
      ).run(
        runId, id, owner, trigger.kind, fingerprintBefore, fingerprintBefore,
        manual
          ? "零 Token 预检命中：目标会话自上次执行以来无新消息变动，已静默跳过模型调用（消耗 0 Token）。"
          : "零 Token 预检命中：目标会话自上次定时执行以来无新消息变动，已静默跳过本次调用（消耗 0 Token）。",
        nowIso,
      );
      if (manual) {
        this.db.prepare(
          `UPDATE platform_bot_schedules SET dry_run_passed = 1, last_run_at = ?, updated_at = ?
           WHERE schedule_id = ?`,
        ).run(nowIso, nowIso, id);
      } else {
        this.advanceAfterRun(id, nowIso, trigger.next);
      }
      return Object.freeze({
        kind: "skipped",
        result: this.result(id, runId, null, null, null),
      });
    }

    if (!manual) {
      this.db.prepare(
        `UPDATE platform_bot_schedules SET next_run_at = ?, updated_at = ? WHERE schedule_id = ?`,
      ).run(trigger.next, nowIso, id);
    }
    const bot = this.access.actor(row.bot_actor_id);
    const task = this.host.createWorkspaceTask({
      threadId,
      title: sliceByCodePoints(`⏰ ${manual ? "定时试跑" : "定时执行"} · ${row.title}`, 120),
      goal: row.instruction,
      requestedByActorId: owner,
      assignedBotActorId: bot.actor_id,
      permissionProfile: "read_only_probe",
      status: "running",
    });
    const thread = this.host.getThreadSummaryForActor(threadId, owner);
    return Object.freeze({
      kind: "execute",
      runId, triggerKind: trigger.kind,
      schedule: this.hydrateBotScheduleRow(manual ? row : this.requireSchedule(id)),
      bot, thread, task, fingerprintBefore, nowIso,
    });
  }

  prepareBotScheduleTestRun(params: TestRunInput): PrepareBotScheduleRunResult {
    return this.host.runAtomicTransaction(() => {
      const row = this.ownedSchedule(params, "无权试跑他人的定时任务。");
      return this.prepare(row, new Date().toISOString(), { kind: "test_run", force: params.forceRun === true });
    });
  }

  private advanceAfterRun(id: string, nowIso: string, next: string | null): void {
    this.db.prepare(
      `UPDATE platform_bot_schedules SET last_run_at = ?, next_run_at = ?, updated_at = ? WHERE schedule_id = ?`,
    ).run(nowIso, next, nowIso, id);
  }

  private dueRow(id: string, now: string): ScheduleRow | null {
    const row = this.scheduleRow(id);
    return row && row.status === "active" && row.next_run_at && row.next_run_at <= now ? row : null;
  }

  private processDue<T>(nowMs: number, handle: (prepared: PrepareBotScheduleRunResult) => T): readonly T[] {
    if (this.access.closed()) return Object.freeze([]);
    const nowIso = new Date(nowMs).toISOString();
    const due = this.access.prepare(
      `SELECT s.schedule_id FROM platform_bot_schedules s
       JOIN im_threads t ON t.thread_id = s.target_thread_id
       WHERE s.status = 'active' AND s.next_run_at <= ? AND t.thread_kind = 'direct'
         AND NOT EXISTS (SELECT 1 FROM managed_schedules m WHERE m.schedule_id = s.schedule_id)
       ORDER BY s.next_run_at ASC LIMIT 25`,
    ).all(nowIso) as { readonly schedule_id: string }[];
    const results: T[] = [];
    for (const { schedule_id: id } of due) {
      try {
        const result = this.host.runAtomicTransaction(() => {
          const row = this.dueRow(id, nowIso);
          if (!row) return null;
          return handle(this.prepare(row, nowIso, { kind: "scheduled", next: nextRun(row, nowMs) }));
        });
        if (result !== null) results.push(result);
      } catch (error) {
        try {
          // The claim rolled back. A second replica could have succeeded or
          // paused the schedule since then. Never overwrite its next run.
          this.host.runAtomicTransaction(() => {
            const row = this.dueRow(id, nowIso);
            if (!row) return;
            const reason = error instanceof Error ? error.message : String(error);
            this.db.prepare(
              `INSERT INTO platform_bot_schedule_runs (
                 run_id, schedule_id, owner_actor_id, trigger_kind, outcome,
                 fingerprint_before, fingerprint_after, tokens_used,
                 created_task_id, created_message_id, summary_zh, created_at
               ) VALUES (?, ?, ?, 'scheduled', 'failed', NULL, NULL, 0, NULL, NULL, ?, ?)`,
            ).run(
              randomIdWithPrefix("srun", 14), id, row.owner_actor_id,
              sliceByCodePoints(`定时执行失败：${reason}`, 300), nowIso,
            );
            this.advanceAfterRun(id, nowIso, nextRun(row, nowMs));
          });
        } catch {
          // Best-effort bookkeeping. Continue to the other owners' schedules.
        }
      }
    }
    return Object.freeze(results);
  }

  claimDueBotSchedules(nowMs = Date.now()): readonly PrepareBotScheduleRunResult[] {
    return this.processDue(nowMs, prepared => prepared);
  }


  finalizeBotScheduleRunSuccess(params: SuccessInput): BotScheduleTestRunResultView {
    return this.host.runAtomicTransaction(() => this.deliver(params, new Date().toISOString()));
  }

  private deliver(params: SuccessInput, doneIso: string): BotScheduleTestRunResultView {
    const { prepared } = params;
    const latestTaskRow = this.db
      .prepare("SELECT status FROM workspace_tasks WHERE task_id = ?")
      .get(prepared.task.task_id) as
      | { readonly status: WorkspaceTaskStatus }
      | undefined;
    if (
      latestTaskRow &&
      (latestTaskRow.status === "stopped" ||
        latestTaskRow.status === "failed" ||
        latestTaskRow.status === "accepted")
    ) {
      return this.finalizeBotScheduleRunFailure({
        prepared,
        errorMessage:
          latestTaskRow.status === "stopped"
            ? "定时任务已被手动停止，已丢弃迟到的执行结果。"
            : `定时任务已处于终态（${latestTaskRow.status}），未覆写交付结果。`,
        tokensUsed: 0,
        preserveStoppedTask: true,
      });
    }

    const delivery = this.host.completeWorkspaceTaskDelivery({
      taskId: prepared.task.task_id,
      summary: params.taskSummary,
      artifacts: params.artifacts,
    });

    const botMsg = this.host.createBotPlaceholderMessage({
      threadId: prepared.schedule.target_thread_id,
      botActorId: prepared.bot.actor_id,
      body: params.botMessageBody,
      taskId: delivery.task.task_id,
      attachments: delivery.attachments,
      streamingState: "final",
      messageKind: "text",
    });

    const fingerprintAfter = this.computeThreadPrecheckFingerprint(
      prepared.schedule.target_thread_id,
    );
    const safeTokens = Math.max(1, Math.round(params.tokensUsed));

    this.db
      .prepare(
        `INSERT INTO platform_bot_schedule_runs (
           run_id, schedule_id, owner_actor_id, trigger_kind, outcome,
           fingerprint_before, fingerprint_after, tokens_used,
           created_task_id, created_message_id, summary_zh, created_at
         ) VALUES (?, ?, ?, ?, 'executed_succeeded', ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        prepared.runId,
        prepared.schedule.schedule_id,
        prepared.schedule.owner_actor_id,
        prepared.triggerKind,
        prepared.fingerprintBefore,
        fingerprintAfter,
        safeTokens,
        delivery.task.task_id,
        botMsg.message.message_id,
        sliceByCodePoints(params.runSummaryZh, 400),
        doneIso,
      );

    if (prepared.triggerKind === "test_run") {
      this.db
        .prepare(
          `UPDATE platform_bot_schedules
           SET dry_run_passed = 1,
               last_fingerprint = ?,
               last_run_at = ?,
               updated_at = ?
           WHERE schedule_id = ?`,
        )
        .run(
          fingerprintAfter,
          doneIso,
          doneIso,
          prepared.schedule.schedule_id,
        );
    } else {
      this.db
        .prepare(
          `UPDATE platform_bot_schedules
           SET last_fingerprint = ?,
               last_run_at = ?,
               updated_at = ?
           WHERE schedule_id = ?`,
        )
        .run(
          fingerprintAfter,
          doneIso,
          doneIso,
          prepared.schedule.schedule_id,
        );
    }

    return this.result(
      prepared.schedule.schedule_id, prepared.runId, this.host.getWorkspaceTask(delivery.task.task_id),
      botMsg.message, botMsg.memberActorIds,
    );
  }

  finalizeBotScheduleRunFailure(params: {
    readonly prepared: PreparedBotScheduleRun;
    readonly errorMessage: string;
    readonly tokensUsed?: number;
    readonly preserveStoppedTask?: boolean;
  }): BotScheduleTestRunResultView {
    const { prepared } = params;
    return this.host.runAtomicTransaction(() => {
      const doneIso = new Date().toISOString();
      const safeError = sliceByCodePoints(params.errorMessage.trim(), 350);
      const currentTaskRow = this.db
        .prepare("SELECT status FROM workspace_tasks WHERE task_id = ?")
        .get(prepared.task.task_id) as
        | { readonly status: WorkspaceTaskStatus }
        | undefined;
      const keepTerminal =
        params.preserveStoppedTask === true ||
        currentTaskRow?.status === "stopped" ||
        currentTaskRow?.status === "accepted";
      const finalTask = keepTerminal
        ? this.host.getWorkspaceTask(prepared.task.task_id)
        : this.host.failWorkspaceTask(prepared.task.task_id, safeError);
      const safeTokens = Math.max(0, Math.round(params.tokensUsed ?? 0));

      this.db
        .prepare(
          `INSERT INTO platform_bot_schedule_runs (
             run_id, schedule_id, owner_actor_id, trigger_kind, outcome,
             fingerprint_before, fingerprint_after, tokens_used,
             created_task_id, created_message_id, summary_zh, created_at
           ) VALUES (?, ?, ?, ?, 'failed', ?, ?, ?, ?, NULL, ?, ?)`,
        )
        .run(
          prepared.runId,
          prepared.schedule.schedule_id,
          prepared.schedule.owner_actor_id,
          prepared.triggerKind,
          prepared.fingerprintBefore,
          prepared.fingerprintBefore,
          safeTokens,
          finalTask.task_id,
          sliceByCodePoints(
            keepTerminal && currentTaskRow?.status === "stopped"
              ? `已停止：${safeError}`
              : `执行失败：${safeError}`,
            400,
          ),
          doneIso,
        );

      this.db
        .prepare(
          `UPDATE platform_bot_schedules
           SET last_run_at = ?, updated_at = ?
           WHERE schedule_id = ?`,
        )
        .run(doneIso, doneIso, prepared.schedule.schedule_id);

      return this.result(
        prepared.schedule.schedule_id, prepared.runId, finalTask, null,
        this.host.getThreadMemberActorIds(prepared.schedule.target_thread_id),
      );
    });
  }

  // The built-in implementation finishes in the same transaction as its
  // claim. The external runner retains its prepare -> finalize lifecycle.
  private executeBuiltin(prepared: PrepareBotScheduleRunResult): BotScheduleTestRunResultView {
    if (prepared.kind === "skipped") return prepared.result;
    const { title, instruction, precheck_mode } = prepared.schedule;
    const manual = prepared.triggerKind === "test_run";
    const artifact = buildBuiltinDeliverableForPrompt({
      title, goal: instruction, botDisplayName: prepared.bot.display_name,
    });
    const runSummaryZh = manual
      ? precheck_mode === "skip_if_unchanged"
        ? `试跑执行成功：已在目标会话产出《${artifact.filename}》，下次若无新消息将自动触发零 Token 预检跳过。`
        : `试跑执行成功：已在目标会话产出《${artifact.filename}》（当前配置为每次按时执行）。`
      : `定时自动执行成功：已在目标会话产出《${artifact.filename}》。`;
    return this.deliver({
      prepared,
      taskSummary: manual
        ? `定时任务「${title}」试跑成功并产出简报交付物。`
        : `定时任务「${title}」已按计划自动执行并产出简报交付物。`,
      artifacts: [artifact],
      botMessageBody: manual
        ? `⏰ 定时任务「${title}」试跑完成！已为你生成本期结果卡片，确认满意后即可正式开启定时运行。`
        : `⏰ 定时任务「${title}」已自动执行完成，最新交付卡片已送达。`,
      tokensUsed: 128,
      runSummaryZh,
    }, prepared.nowIso);
  }

  runBotScheduleTestRun(params: TestRunInput): BotScheduleTestRunResultView {
    return this.host.runAtomicTransaction(() => this.executeBuiltin(this.prepareBotScheduleTestRun(params)));
  }

  runDueBotSchedules(nowMs = Date.now()): readonly BotScheduleTestRunResultView[] {
    return this.processDue(nowMs, prepared => this.executeBuiltin(prepared));
  }
}
