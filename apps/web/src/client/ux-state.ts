import {
  resolveOarRuntimeCatalogEntry,
  type AiProvidersResponse,
  type ImFolderTab,
  type LocalRuntimeInspection,
  type MessageAttachment,
  type PlatformRunnerStatus,
  type RailSection,
  type SocialFeedTab,
  type ThemeMode,
  type WorkspaceTask,
} from "./types.js";

// ─── Session-Scoped Persistence Keys (window.sessionStorage ONLY) ────────────

export const THREAD_DRAFTS_STORAGE_KEY = "bc_thread_drafts_v1";
export const NAV_POSITION_STORAGE_KEY = "bc_nav_position_v1";
export const SETUP_WIZARD_STEP_STORAGE_KEY = "bc_setup_wizard_step_v1";
export const MINIMALIST_MODE_STORAGE_KEY = "bc_minimalist_mode_v1";
export const THEME_STORAGE_KEY = "botcamp_v08_theme";

export const BC15_HONESTY_DISCLAIMER_TEXT =
  "说明：角色头衔、装扮与工坊星火仅作协作记录与趣味反馈展示，不代表底层模型能力提升，也不等同于任务已获人工验收。可随时在左侧栏切换「简洁模式」关闭。";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface BrowserHostGlobals {
  readonly sessionStorage?: StorageLike;
  readonly matchMedia?: (query: string) => { readonly matches: boolean };
}

function getBrowserGlobals(): BrowserHostGlobals {
  return globalThis as unknown as BrowserHostGlobals;
}

function resolveSessionStorage(override?: StorageLike | null): StorageLike | null {
  if (override !== undefined) {
    return override;
  }
  try {
    const storage = getBrowserGlobals().sessionStorage;
    if (storage) {
      return storage;
    }
  } catch {
    // Ignore restricted storage contexts
  }
  return null;
}

// ─── Theme Persistence (sessionStorage only) ─────────────────────────────────

export function loadStoredTheme(storage?: StorageLike | null): ThemeMode {
  const store = resolveSessionStorage(storage);
  if (!store) return "night";
  try {
    return store.getItem(THEME_STORAGE_KEY) === "daylight" ? "daylight" : "night";
  } catch {
    return "night";
  }
}

export function saveStoredTheme(
  theme: ThemeMode,
  storage?: StorageLike | null,
): void {
  const store = resolveSessionStorage(storage);
  if (!store) return;
  try {
    store.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore quota / privacy mode errors
  }
}

// ─── BC03: Per-Thread Draft Persistence (`bc_thread_drafts_v1`) ──────────────

export function loadThreadDrafts(
  storage?: StorageLike | null,
): Record<string, string> {
  const store = resolveSessionStorage(storage);
  if (!store) return {};
  try {
    const raw = store.getItem(THREAD_DRAFTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string" && v.length > 0) {
        clean[k] = v;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function saveThreadDrafts(
  drafts: Readonly<Record<string, string>>,
  storage?: StorageLike | null,
): void {
  const store = resolveSessionStorage(storage);
  if (!store) return;
  try {
    const pruned: Record<string, string> = {};
    for (const [k, v] of Object.entries(drafts)) {
      if (v.length > 0) {
        pruned[k] = v;
      }
    }
    if (Object.keys(pruned).length === 0) {
      store.removeItem(THREAD_DRAFTS_STORAGE_KEY);
    } else {
      store.setItem(THREAD_DRAFTS_STORAGE_KEY, JSON.stringify(pruned));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function updateThreadDraftMap(
  current: Readonly<Record<string, string>>,
  threadId: string,
  text: string,
  storage?: StorageLike | null,
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [k, v] of Object.entries(current)) {
    if (k !== threadId && v.length > 0) {
      next[k] = v;
    }
  }
  if (text.length > 0) {
    next[threadId] = text;
  }
  saveThreadDrafts(next, storage);
  return next;
}

export function buildAccountThreadScopeKey(
  actorHandle: string | null | undefined,
  threadId: string,
  serverBaseUrl?: string | null,
): string {
  const cleanActor = (actorHandle ?? "").trim().toLowerCase() || "__anon__";
  const cleanServer = (serverBaseUrl ?? "").trim();
  return cleanServer
    ? `${cleanServer}::${cleanActor}::${threadId}`
    : `${cleanActor}::${threadId}`;
}

export function extractScopedDraftsForActor(
  allDrafts: Readonly<Record<string, string>>,
  actorHandle: string | null | undefined,
  serverBaseUrl?: string | null,
): Record<string, string> {
  const cleanActor = (actorHandle ?? "").trim().toLowerCase();
  if (!cleanActor) return {};
  const cleanServer = (serverBaseUrl ?? "").trim();
  const prefix = cleanServer
    ? `${cleanServer}::${cleanActor}::`
    : `${cleanActor}::`;
  const scoped: Record<string, string> = {};
  for (const [key, value] of Object.entries(allDrafts)) {
    if (value.length === 0 || !key.startsWith(prefix)) continue;
    const threadId = key.slice(prefix.length);
    if (threadId.length > 0 && !threadId.includes("::")) {
      scoped[threadId] = value;
    }
  }
  return scoped;
}

// ─── BC03: Navigation Position Persistence (`bc_nav_position_v1`) ────────────

export interface StoredNavPosition {
  readonly section: RailSection;
  readonly selectedThreadId: string | null;
  readonly previousThreadId: string | null;
  readonly imFolder: ImFolderTab;
  readonly socialTab: SocialFeedTab;
  readonly plazaSavedOnly: boolean;
}

const VALID_SECTIONS: readonly RailSection[] = [
  "im",
  "plaza",
  "directory",
  "workspace",
  "camp",
];
const VALID_IM_FOLDERS: readonly ImFolderTab[] = [
  "all",
  "direct",
  "group",
  "bot",
  "channel",
];
const VALID_SOCIAL_TABS: readonly SocialFeedTab[] = [
  "for_you",
  "following",
  "channels",
  "bot_showcase",
];

export const DEFAULT_NAV_POSITION: StoredNavPosition = {
  section: "im",
  selectedThreadId: null,
  previousThreadId: null,
  imFolder: "all",
  socialTab: "for_you",
  plazaSavedOnly: false,
};

export function loadNavPosition(
  storage?: StorageLike | null,
): StoredNavPosition {
  const store = resolveSessionStorage(storage);
  if (!store) return DEFAULT_NAV_POSITION;
  try {
    const raw = store.getItem(NAV_POSITION_STORAGE_KEY);
    if (!raw) return DEFAULT_NAV_POSITION;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return DEFAULT_NAV_POSITION;

    const section = VALID_SECTIONS.includes(parsed["section"] as RailSection)
      ? (parsed["section"] as RailSection)
      : "im";
    const imFolder = VALID_IM_FOLDERS.includes(parsed["imFolder"] as ImFolderTab)
      ? (parsed["imFolder"] as ImFolderTab)
      : "all";
    const socialTab = VALID_SOCIAL_TABS.includes(
      parsed["socialTab"] as SocialFeedTab,
    )
      ? (parsed["socialTab"] as SocialFeedTab)
      : "for_you";
    const selectedThreadId =
      typeof parsed["selectedThreadId"] === "string" &&
      parsed["selectedThreadId"].length > 0
        ? parsed["selectedThreadId"]
        : null;
    const previousThreadId =
      typeof parsed["previousThreadId"] === "string" &&
      parsed["previousThreadId"].length > 0
        ? parsed["previousThreadId"]
        : null;
    const plazaSavedOnly = parsed["plazaSavedOnly"] === true;

    return {
      section,
      selectedThreadId,
      previousThreadId,
      imFolder,
      socialTab,
      plazaSavedOnly,
    };
  } catch {
    return DEFAULT_NAV_POSITION;
  }
}

export function saveNavPosition(
  pos: StoredNavPosition,
  storage?: StorageLike | null,
): void {
  const store = resolveSessionStorage(storage);
  if (!store) return;
  try {
    store.setItem(NAV_POSITION_STORAGE_KEY, JSON.stringify(pos));
  } catch {
    // Ignore storage quota errors
  }
}

// ─── BC03: Multi-Stage Message & Task Status Indicators (§5.2 & §5.4) ────────

export type LocalOutboundState = "sending" | "failed";

export interface LocalOutboundMessage {
  readonly main_agent?: boolean;
  readonly reviewed_group_draft?: boolean;
  readonly local_id: string;
  readonly thread_id: string;
  readonly sender_handle?: string | undefined;
  readonly server_key?: string | undefined;
  readonly body: string;
  readonly reply_to_message_id?: string | undefined;
  readonly attachments?: readonly MessageAttachment[] | undefined;
  readonly state: LocalOutboundState;
  readonly error_message?: string | undefined;
  readonly created_at: string;
}

export type MessageDeliveryStage =
  | "sending"
  | "failed"
  | "server_accepted"
  | "read";

export interface MessageDeliveryStatusView {
  readonly stage: MessageDeliveryStage;
  readonly label: string;
  readonly detail: string;
}

export function resolveMessageDeliveryStatus(params: {
  readonly localState?: LocalOutboundState | undefined;
  readonly readByCount?: number | undefined;
  readonly errorMessage?: string | undefined;
}): MessageDeliveryStatusView {
  if (params.localState === "sending") {
    return {
      stage: "sending",
      label: "发送中...",
      detail: "本地已点击发送，等待服务器受理回执",
    };
  }
  if (params.localState === "failed") {
    return {
      stage: "failed",
      label: "发送失败",
      detail: params.errorMessage || "网络或服务器异常，可点击重试或重新编辑",
    };
  }
  if ((params.readByCount ?? 0) > 0) {
    return {
      stage: "read",
      label: "✓✓ 已送达·对方已读",
      detail: "服务器已持久化，且会话成员已阅读",
    };
  }
  return {
    stage: "server_accepted",
    label: "✓ 已送达服务器",
    detail: "消息已持久化入库，区别于任务已开始执行",
  };
}

export type TaskVisualStage =
  | "queued"
  | "running"
  | "awaiting_decision"
  | "stop_requested"
  | "device_offline_unknown"
  | "verification_required"
  | "delivered"
  | "accepted"
  | "stopped"
  | "failed";

export interface TaskStageBadgeView {
  readonly stage: TaskVisualStage;
  readonly label: string;
  readonly toneClass: string;
  readonly detail: string;
}

export function resolveTaskStageBadge(
  task: Pick<
    WorkspaceTask,
    "status" | "assigned_bot" | "needs_user_decision" | "status_label_zh"
  >,
  options?: {
    readonly runnerOnline?: boolean | undefined;
    readonly localStopRequested?: boolean | undefined;
  },
): TaskStageBadgeView {
  const isLocalOar = task.assigned_bot.bot_engine === "local_oar";
  const runnerOffline = options?.runnerOnline === false;

  if (
    task.status === "stop_requested" ||
    (options?.localStopRequested === true &&
      (task.status === "queued" || task.status === "running"))
  ) {
    return {
      stage: "stop_requested",
      label: "⏸ 已请求停止·待设备确认",
      toneClass: "waiting_approval",
      detail:
        "已提交停止请求并吊销短期令牌；仅在收到设备进程退出确认后转为已停止，不撤销已写文件或第三方已发生费用。",
    };
  }

  if (task.status === "verification_required") {
    return {
      stage: "verification_required",
      label: "🔍 结果待核对",
      toneClass: "waiting_approval",
      detail: "确认回执丢失且无法判断外部副作用是否已发生，已阻止盲目重试，请人工核对。",
    };
  }

  if (task.status === "waiting_approval" || task.needs_user_decision) {
    return {
      stage: "awaiting_decision",
      label: "🙋 待拍板",
      toneClass: "waiting_approval",
      detail: "等待人类明确批准当前固定版本方案；参数变化后旧批准将自动失效。",
    };
  }

  if (task.status === "running") {
    if (isLocalOar && runnerOffline) {
      return {
        stage: "device_offline_unknown",
        label: "⚪ 设备离线·状态待核对",
        toneClass: "stopped",
        detail: "本地 Runner 心跳断开，无法获取最新执行确认，不自动判定成功或失败。",
      };
    }
    return {
      stage: "running",
      label: "⚙️ 执行中",
      toneClass: "running",
      detail: "执行端已领取任务正在运行，完成后才会进入交付阶段。",
    };
  }

  if (task.status === "queued") {
    return {
      stage: "queued",
      label: "🕒 已受理·排队中",
      toneClass: "queued",
      detail: "任务已持久化受理，等待执行端领取。",
    };
  }

  if (task.status === "delivered") {
    return {
      stage: "delivered",
      label: "📦 成果已交付·待验收",
      toneClass: "delivered",
      detail: "执行产出固定版本成果（task_completed），尚未由人类验收确认（outcome_confirmed）。",
    };
  }

  if (task.status === "accepted") {
    return {
      stage: "accepted",
      label: "✅ 已验收确认",
      toneClass: "accepted",
      detail: "已获人类明确验收确认（outcome_confirmed）。",
    };
  }

  if (task.status === "stopped") {
    return {
      stage: "stopped",
      label: "⏹ 已确认停止",
      toneClass: "stopped",
      detail: "执行端已确认退出；取消不代表撤销已写文件、已发消息或已发生第三方模型费用。",
    };
  }

  return {
    stage: "failed",
    label: "⚠️ 执行失败",
    toneClass: "failed",
    detail: task.status_label_zh || "任务执行遇到错误，可查看详情并决定是否重试。",
  };
}

// ─── BC07: Deterministic Skippable Resumable Setup Checklist ─────────────────

export type SetupWizardStepId =
  | "device_connectivity"
  | "tool_auth_check"
  | "data_and_fee_boundary"
  | "first_task_launch";

export type HonestFailureCode =
  | "available"
  | "not_installed"
  | "needs_login"
  | "missing_api_key"
  | "runner_offline_unknown"
  | "paused";

export type FeeAttributionMode =
  | "no_platform_charge"
  | "external_unobserved"
  | "platform_metered";

export interface StoredSetupWizardProgress {
  readonly activeStepId: SetupWizardStepId;
  readonly skipped: boolean;
  readonly selectedToolId: string;
  readonly boundaryAcknowledged: boolean;
  readonly updatedAt: string | null;
}

export const DEFAULT_SETUP_WIZARD_PROGRESS: StoredSetupWizardProgress = {
  activeStepId: "device_connectivity",
  skipped: false,
  selectedToolId: "oar-antigravity-local",
  boundaryAcknowledged: false,
  updatedAt: null,
};

const VALID_SETUP_STEPS: readonly SetupWizardStepId[] = [
  "device_connectivity",
  "tool_auth_check",
  "data_and_fee_boundary",
  "first_task_launch",
];

export function loadSetupWizardProgress(
  storage?: StorageLike | null,
): StoredSetupWizardProgress {
  const store = resolveSessionStorage(storage);
  if (!store) return DEFAULT_SETUP_WIZARD_PROGRESS;
  try {
    const raw = store.getItem(SETUP_WIZARD_STEP_STORAGE_KEY);
    if (!raw) return DEFAULT_SETUP_WIZARD_PROGRESS;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") {
      return DEFAULT_SETUP_WIZARD_PROGRESS;
    }
    const activeStepId = VALID_SETUP_STEPS.includes(
      parsed["activeStepId"] as SetupWizardStepId,
    )
      ? (parsed["activeStepId"] as SetupWizardStepId)
      : "device_connectivity";
    return {
      activeStepId,
      skipped: parsed["skipped"] === true,
      selectedToolId:
        typeof parsed["selectedToolId"] === "string" &&
        parsed["selectedToolId"].length > 0
          ? parsed["selectedToolId"]
          : "oar-antigravity-local",
      boundaryAcknowledged: parsed["boundaryAcknowledged"] === true,
      updatedAt:
        typeof parsed["updatedAt"] === "string" ? parsed["updatedAt"] : null,
    };
  } catch {
    return DEFAULT_SETUP_WIZARD_PROGRESS;
  }
}

export function saveSetupWizardProgress(
  progress: StoredSetupWizardProgress,
  storage?: StorageLike | null,
): void {
  const store = resolveSessionStorage(storage);
  if (!store) return;
  try {
    store.setItem(SETUP_WIZARD_STEP_STORAGE_KEY, JSON.stringify(progress));
  } catch {
    // Ignore storage quota errors
  }
}

export interface SetupToolDiagnostic {
  readonly toolId: string;
  readonly displayName: string;
  readonly channelKind: "authorized_cli_oar" | "official_model_api";
  readonly failureCode: HonestFailureCode;
  readonly badgeLabel: string;
  readonly honestSummary: string;
  readonly recoveryAction: string;
  readonly feeMode: FeeAttributionMode;
  readonly feeLabel: string;
  readonly runtimeVersion: string;
  readonly ready: boolean;
}

export interface SetupStepEvaluation {
  readonly stepId: SetupWizardStepId;
  readonly stepNumber: 1 | 2 | 3 | 4;
  readonly title: string;
  readonly satisfied: boolean;
  readonly autoDetected: boolean;
  readonly statusLabel: string;
  readonly summary: string;
}

export interface SetupChecklistSnapshot {
  readonly runnerOnline: boolean;
  readonly runnerPaused: boolean;
  readonly deviceId: string | null;
  readonly lastHeartbeatAt: string | null;
  readonly connectivityCode: HonestFailureCode;
  readonly connectivityLabel: string;
  readonly tools: readonly SetupToolDiagnostic[];
  readonly readyTools: readonly SetupToolDiagnostic[];
  readonly steps: readonly SetupStepEvaluation[];
  readonly recommendedStepId: SetupWizardStepId;
  readonly hasAnyVerifiedExecutionChannel: boolean;
}

export function classifyLocalRuntimeHonestFailure(
  rt: LocalRuntimeInspection,
  runnerOnline: boolean,
  runnerPaused: boolean,
): SetupToolDiagnostic {
  const catalogEntry = resolveOarRuntimeCatalogEntry(rt.connector_id);
  const meta = catalogEntry
    ? {
        name: catalogEntry.displayName,
        loginCmd: catalogEntry.loginCmd,
        installHint: catalogEntry.installHint,
      }
    : {
        name: rt.connector_id,
        loginCmd: `${rt.connector_id} login`,
        installHint: `安装对应 CLI 并完成终端登录`,
      };

  if (!runnerOnline) {
    return {
      toolId: rt.connector_id,
      displayName: meta.name,
      channelKind: "authorized_cli_oar",
      failureCode: "runner_offline_unknown",
      badgeLabel: "常驻进程未在线",
      honestSummary:
        "本机 Runner 心跳断开，无法实时确认该 CLI 安装或登录状态，不自动假定可用。",
      recoveryAction: "先在本机终端运行 pnpm start:runner 恢复心跳后再重新探测。",
      feeMode: "external_unobserved",
      feeLabel: "外部工具自费·平台不可观测 (external_unobserved)",
      runtimeVersion: rt.runtime_version || "unknown",
      ready: false,
    };
  }

  if (runnerPaused) {
    return {
      toolId: rt.connector_id,
      displayName: meta.name,
      channelKind: "authorized_cli_oar",
      failureCode: "paused",
      badgeLabel: "Runner 已暂停接单",
      honestSummary: "本机 Runner 在线但处于人工暂停状态，不会领取新任务。",
      recoveryAction: "点击「恢复接单」后再验证连接。",
      feeMode: "external_unobserved",
      feeLabel: "外部工具自费·平台不可观测 (external_unobserved)",
      runtimeVersion: rt.runtime_version || "unknown",
      ready: false,
    };
  }

  if (rt.state === "available" && rt.authenticated && rt.model_ready) {
    return {
      toolId: rt.connector_id,
      displayName: meta.name,
      channelKind: "authorized_cli_oar",
      failureCode: "available",
      badgeLabel: "已就绪",
      honestSummary: `本机受控探测通过（${rt.runtime_version || "已验证版本"}），凭据仅留在本机原厂客户端。`,
      recoveryAction: "可直接发起低影响只读验证任务；平台不收取额外模型费。",
      feeMode: "external_unobserved",
      feeLabel: "外部工具自费·平台不可观测 (external_unobserved)",
      runtimeVersion: rt.runtime_version || "unknown",
      ready: true,
    };
  }

  if (!rt.runtime_installed || rt.state === "not_found" || rt.state === "disconnected") {
    return {
      toolId: rt.connector_id,
      displayName: meta.name,
      channelKind: "authorized_cli_oar",
      failureCode: "not_installed",
      badgeLabel: "未安装",
      honestSummary: "本机未检测到可执行 CLI，BotCamp 不会将其包装为已连接。",
      recoveryAction: `${meta.installHint}，完成后点击「重新探测连接」。`,
      feeMode: "external_unobserved",
      feeLabel: "外部工具自费·平台不可观测 (external_unobserved)",
      runtimeVersion: rt.runtime_version || "not_installed",
      ready: false,
    };
  }

  return {
    toolId: rt.connector_id,
    displayName: meta.name,
    channelKind: "authorized_cli_oar",
    failureCode: "needs_login",
    badgeLabel: "待登录授权",
    honestSummary:
      "已检测到本机 CLI，但尚未完成原厂账号登录或授权已失效。请勿在聊天框粘贴密码或密钥。",
    recoveryAction: `请在本机终端执行 ${meta.loginCmd} 完成登录，再点击「重新探测连接」。`,
    feeMode: "external_unobserved",
    feeLabel: "外部工具自费·平台不可观测 (external_unobserved)",
    runtimeVersion: rt.runtime_version || "unknown",
    ready: false,
  };
}

export function evaluateSetupChecklist(params: {
  readonly runnerStatus: PlatformRunnerStatus | null;
  readonly aiProviders: AiProvidersResponse | null;
  readonly boundaryAcknowledged?: boolean | undefined;
}): SetupChecklistSnapshot {
  const runnerOnline =
    params.runnerStatus !== null
      ? params.runnerStatus.runner_online
      : (params.aiProviders?.runner_online ?? false);
  const runnerPaused =
    params.runnerStatus?.paused ?? params.aiProviders?.runner_paused ?? false;
  const rawRuntimes =
    params.runnerStatus?.local_oar_runtimes ??
    params.aiProviders?.local_oar_runtimes ??
    [];

  const localTools: SetupToolDiagnostic[] =
    rawRuntimes.length > 0
      ? [...rawRuntimes]
          .sort((a, b) => {
            const rank = (item: LocalRuntimeInspection): number => {
              if (item.state === "available" && item.authenticated) return 0;
              if (item.runtime_installed || item.state === "needs_login") return 1;
              const cat = resolveOarRuntimeCatalogEntry(item.connector_id);
              return cat?.featured ? 2 : 3;
            };
            return rank(a) - rank(b);
          })
          .map((rt) =>
            classifyLocalRuntimeHonestFailure(rt, runnerOnline, runnerPaused),
          )
      : [
          {
            toolId: "oar-antigravity-local",
            displayName: "Antigravity CLI (agy)",
            channelKind: "authorized_cli_oar",
            failureCode: runnerOnline ? "not_installed" : "runner_offline_unknown",
            badgeLabel: runnerOnline
              ? "未安装"
              : "常驻进程未在线",
            honestSummary: runnerOnline
              ? "Runner 在线但未探测到本机 OAR CLI。"
              : "尚未收到本机 Runner 心跳，设备离线时状态保持未知，不伪造已连接。",
            recoveryAction: runnerOnline
              ? "安装 Antigravity / Claude / Codex CLI 后点击「重新探测连接」。"
              : "在终端运行 pnpm start:runner 后点击「重新探测连接」，或直接跳过使用纯阅读与聊天。",
            feeMode: "external_unobserved",
            feeLabel: "外部工具自费·平台不可观测 (external_unobserved)",
            runtimeVersion: "unknown",
            ready: false,
          },
        ];

  const cloudTools: SetupToolDiagnostic[] = (
    params.aiProviders?.providers ?? []
  ).map((prov) =>
    prov.has_api_key
      ? {
          toolId: `cloud:${prov.provider_id}`,
          displayName: `${prov.display_name}（通用模型 API）`,
          channelKind: "official_model_api",
          failureCode: "available",
          badgeLabel: "已保存密钥",
          honestSummary: `已配置掩码密钥（${prov.api_key_masked ?? "已脱敏"}），仅提供通用模型推理，不等同于原生办公 Agent 接入，且不支持本机文件写回。`,
          recoveryAction: "可在模型引擎页点击「测试连通性」进行实时校验。",
          feeMode: "external_unobserved",
          feeLabel: "外部工具自费·平台不可观测 (external_unobserved)",
          runtimeVersion: prov.default_model,
          ready: true,
        }
      : {
          toolId: `cloud:${prov.provider_id}`,
          displayName: `${prov.display_name}（通用模型 API）`,
          channelKind: "official_model_api",
          failureCode: "missing_api_key",
          badgeLabel: "待配置密钥",
          honestSummary:
            "尚未填入该模型厂商的 API Key；未配置前不会假装云端模型已就绪。",
          recoveryAction:
            "前往「模型引擎」填入自有 API Key 并测试连通性，或保持纯阅读与本地 CLI 模式。",
          feeMode: "external_unobserved",
          feeLabel: "外部工具自费·平台不可观测 (external_unobserved)",
          runtimeVersion: prov.default_model,
          ready: false,
        },
  );

  const tools = [...localTools, ...cloudTools];
  const readyTools = tools.filter((t) => t.ready);
  const readyLocalTools = localTools.filter((t) => t.ready);
  const readyCloudTools = cloudTools.filter((t) => t.ready);

  const step1Satisfied = runnerOnline && !runnerPaused;
  const step2Satisfied = readyLocalTools.length > 0 || readyCloudTools.length > 0;
  const step3Satisfied = params.boundaryAcknowledged === true || step2Satisfied;

  const connectivityCode: HonestFailureCode = !runnerOnline
    ? "runner_offline_unknown"
    : runnerPaused
      ? "paused"
      : "available";
  const connectivityLabel = !runnerOnline
    ? "本机常驻进程未在线"
    : runnerPaused
      ? "本机 Runner 已暂停接单"
      : "本机 Runner 已在线";

  const steps: SetupStepEvaluation[] = [
    {
      stepId: "device_connectivity",
      stepNumber: 1,
      title: "设备连通性检查",
      satisfied: step1Satisfied,
      autoDetected: step1Satisfied,
      statusLabel: step1Satisfied
        ? "已自动满足"
        : runnerPaused
          ? "已暂停"
          : "未连接（可跳过）",
      summary: step1Satisfied
        ? `检测到本机 Runner（${params.runnerStatus?.device_id ?? "local"}）在线，已自动跳过手动安装步骤。`
        : runnerPaused
          ? "本机 Runner 当前处于暂停接单状态，恢复接单后可领取本地任务。"
          : "本机常驻进程当前离线；若仅阅读/聊天或仅用云端模型，可直接跳过。",
    },
    {
      stepId: "tool_auth_check",
      stepNumber: 2,
      title: "工具与账号核验",
      satisfied: step2Satisfied,
      autoDetected: step2Satisfied,
      statusLabel: step2Satisfied ? "已自动满足" : "待补齐前置条件",
      summary: step2Satisfied
        ? `已实测就绪：${readyTools.map((t) => t.displayName).join("、")}。点击按钮不会替代真实探针。`
        : "尚未检测到已登录本机 CLI 或已配置云端 API Key；下方明确列出未安装 / 需登录授权 / 缺少 API Key 状态。",
    },
    {
      stepId: "data_and_fee_boundary",
      stepNumber: 3,
      title: "数据路径与费用归属",
      satisfied: step3Satisfied,
      autoDetected: false,
      statusLabel: step3Satisfied ? "边界已明示" : "待查阅确认",
      summary:
        "逐项说明留在本机的数据、同步至平台的元数据与发往远端模型的输入，明确区分无平台收费、外部自费不可观测与平台计量额度。",
    },
    {
      stepId: "first_task_launch",
      stepNumber: 4,
      title: "发起首个低影响验证任务",
      satisfied: false,
      autoDetected: false,
      statusLabel: step2Satisfied ? "可执行实测" : "等待可用通道",
      summary: step2Satisfied
        ? "可使用已验证工具发起低影响只读小任务，在会话内查看固定版本成果并手动确认验收。"
        : "当前无可用执行通道；可先点击「跳过设置，直接阅读与聊天」，无 Agent 也能正常阅读、收藏与检索。",
    },
  ];

  const recommendedStepId: SetupWizardStepId = !step1Satisfied && !step2Satisfied
    ? "device_connectivity"
    : !step2Satisfied
      ? "tool_auth_check"
      : !params.boundaryAcknowledged
        ? "data_and_fee_boundary"
        : "first_task_launch";

  return {
    runnerOnline,
    runnerPaused,
    deviceId: params.runnerStatus?.device_id ?? null,
    lastHeartbeatAt: params.runnerStatus?.last_heartbeat_at ?? null,
    connectivityCode,
    connectivityLabel,
    tools,
    readyTools,
    steps,
    recommendedStepId,
    hasAnyVerifiedExecutionChannel: readyTools.length > 0,
  };
}

// ─── BC15: Minimalist Focus Mode & Reduced Motion Persistence ────────────────

export function detectPrefersReducedMotion(
  matchMediaImpl?: ((query: string) => { readonly matches: boolean }) | null,
): boolean {
  try {
    const hostGlobals = getBrowserGlobals();
    const fn =
      matchMediaImpl !== undefined
        ? matchMediaImpl
        : typeof hostGlobals.matchMedia === "function"
          ? hostGlobals.matchMedia.bind(hostGlobals)
          : null;
    if (!fn) return false;
    return fn("(prefers-reduced-motion: reduce)").matches === true;
  } catch {
    return false;
  }
}

export function loadMinimalistMode(storage?: StorageLike | null): boolean {
  const store = resolveSessionStorage(storage);
  if (!store) return false;
  try {
    return store.getItem(MINIMALIST_MODE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveMinimalistMode(
  enabled: boolean,
  storage?: StorageLike | null,
): void {
  const store = resolveSessionStorage(storage);
  if (!store) return;
  try {
    store.setItem(MINIMALIST_MODE_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // Ignore storage quota errors
  }
}

export function resolveSectionAfterMinimalistToggle(
  currentSection: RailSection,
  nextMinimalistMode: boolean,
): RailSection {
  if (nextMinimalistMode && currentSection === "camp") {
    return "im";
  }
  return currentSection;
}

// ─── Modal Focus Lifecycle (Initial Focus, Tab Trap & Restore) ───────────────

const DIALOG_FOCUSABLE_SELECTOR = [
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "button:not([disabled])",
  "[href]",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

const DIALOG_PRIMARY_INPUT_SELECTOR = [
  'input:not([disabled]):not([type="hidden"]):not([type="checkbox"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
].join(", ");

const INERT_LOCK_ATTR = "data-bc-inert-locks";
const ORIG_INERT_ATTR = "data-bc-orig-inert";

function acquireModalBackgroundInert(dialogEl: HTMLElement): () => void {
  const lockedSiblings: HTMLElement[] = [];
  let cur: HTMLElement | null = dialogEl;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const parentEl: HTMLElement | null = cur.parentElement;
    if (!parentEl) break;
    for (const child of Array.from(parentEl.children)) {
      if (
        child === cur ||
        !(child instanceof HTMLElement) ||
        child.tagName === "SCRIPT" ||
        child.tagName === "STYLE" ||
        child.tagName === "LINK" ||
        child.classList.contains("bc-toast") ||
        child.getAttribute("role") === "status"
      ) {
        continue;
      }
      const prevLocks = Number.parseInt(
        child.getAttribute(INERT_LOCK_ATTR) ?? "0",
        10,
      );
      const count = Number.isFinite(prevLocks) && prevLocks > 0 ? prevLocks : 0;
      if (count === 0) {
        const hadInert = Boolean(child.inert) || child.hasAttribute("inert");
        child.setAttribute(ORIG_INERT_ATTR, hadInert ? "1" : "0");
        child.inert = true;
      }
      child.setAttribute(INERT_LOCK_ATTR, String(count + 1));
      lockedSiblings.push(child);
    }
    cur = parentEl;
  }

  return () => {
    for (const sibling of lockedSiblings) {
      const currentLocks = Number.parseInt(
        sibling.getAttribute(INERT_LOCK_ATTR) ?? "0",
        10,
      );
      const nextCount =
        Number.isFinite(currentLocks) && currentLocks > 1 ? currentLocks - 1 : 0;
      if (nextCount > 0) {
        sibling.setAttribute(INERT_LOCK_ATTR, String(nextCount));
      } else {
        sibling.removeAttribute(INERT_LOCK_ATTR);
        const origInert = sibling.getAttribute(ORIG_INERT_ATTR) === "1";
        sibling.removeAttribute(ORIG_INERT_ATTR);
        sibling.inert = origInert;
        if (!origInert) {
          sibling.removeAttribute("inert");
        }
      }
    }
  };
}

export function attachModalFocusTrap(
  dialogEl: HTMLElement | null,
): (() => void) | undefined {
  if (!dialogEl || typeof document === "undefined" || typeof window === "undefined") {
    return undefined;
  }
  const previouslyFocused =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const releaseBackgroundInert = acquireModalBackgroundInert(dialogEl);

  const getFocusables = (): HTMLElement[] => {
    const nodes = Array.from(
      dialogEl.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE_SELECTOR),
    );
    return nodes.filter((el) => {
      if (el.hasAttribute("disabled") || el.getAttribute("aria-hidden") === "true") {
        return false;
      }
      return true;
    });
  };

  const focusTimer = window.setTimeout(() => {
    if (!dialogEl.isConnected) return;
    if (
      document.activeElement instanceof HTMLElement &&
      dialogEl.contains(document.activeElement) &&
      document.activeElement !== dialogEl
    ) {
      return;
    }
    const primaryControl = dialogEl.querySelector<HTMLElement>(
      DIALOG_PRIMARY_INPUT_SELECTOR,
    );
    if (primaryControl) {
      primaryControl.focus();
      return;
    }
    const focusables = getFocusables();
    if (focusables[0]) {
      focusables[0].focus();
    } else {
      dialogEl.focus();
    }
  }, 0);

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key !== "Tab" || !dialogEl.isConnected) return;
    const focusables = getFocusables();
    if (focusables.length === 0) {
      ev.preventDefault();
      dialogEl.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (!first || !last) return;
    const active = document.activeElement;
    if (ev.shiftKey) {
      if (!dialogEl.contains(active) || active === first || active === dialogEl) {
        ev.preventDefault();
        last.focus();
      }
    } else if (!dialogEl.contains(active) || active === last) {
      ev.preventDefault();
      first.focus();
    }
  };

  const onFocusIn = (ev: FocusEvent): void => {
    if (!dialogEl.isConnected) return;
    const target = ev.target;
    if (!(target instanceof HTMLElement)) return;
    if (dialogEl.contains(target)) return;
    if (target.closest('.bc-toast, [role="status"], [role="dialog"]')) return;
    const focusables = getFocusables();
    if (focusables[0]) {
      focusables[0].focus();
    } else {
      dialogEl.focus();
    }
  };

  window.addEventListener("keydown", onKeyDown);
  document.addEventListener("focusin", onFocusIn);
  return () => {
    window.clearTimeout(focusTimer);
    window.removeEventListener("keydown", onKeyDown);
    document.removeEventListener("focusin", onFocusIn);
    releaseBackgroundInert();
      if ( previouslyFocused && previouslyFocused.isConnected ) {
        try {
          previouslyFocused.focus();
        } catch {
          // Ignore focus restoration errors on detached hosts
        }
      }
    };
}

export type FirstRunAssistantTone = "ready" | "needs_login" | "missing";

export interface FirstRunDetectedAssistant {
  readonly connectorId: string;
  readonly displayName: string;
  readonly tone: FirstRunAssistantTone;
  readonly statusLabel: string;
  readonly actionLabel: string;
}

const KNOWN_FIRST_RUN_ASSISTANTS: readonly {
  readonly connectorId: string;
  readonly displayName: string;
}[] = [
  { connectorId: "oar-antigravity-local", displayName: "Antigravity" },
  { connectorId: "oar-claude-local", displayName: "Claude Code" },
  { connectorId: "oar-codex-local", displayName: "Codex" },
];

export function resolveFirstRunAssistantName(connectorId: string): string {
  const known = KNOWN_FIRST_RUN_ASSISTANTS.find((k) => k.connectorId === connectorId);
  if (known) return known.displayName;
  const catalog = resolveOarRuntimeCatalogEntry(connectorId);
  if (catalog) return catalog.shortName;
  return connectorId;
}

export function classifyFirstRunAssistant(
  rt: LocalRuntimeInspection | null,
  runnerOnline: boolean,
): FirstRunAssistantTone {
  if (!rt || !runnerOnline) return "missing";
  if (rt.state === "available" && rt.authenticated) return "ready";
  if (
    rt.state === "needs_login" ||
    (rt.runtime_installed && !rt.authenticated && rt.state !== "not_found")
  ) {
    return "needs_login";
  }
  return "missing";
}

export function buildFirstRunDetectedAssistants(
  runtimes: readonly LocalRuntimeInspection[],
  runnerOnline: boolean,
): readonly FirstRunDetectedAssistant[] {
  const ids = new Set<string>(KNOWN_FIRST_RUN_ASSISTANTS.map((k) => k.connectorId));
  for (const rt of runtimes) ids.add(rt.connector_id);
  return Array.from(ids).map((connectorId) => {
    const rt = runtimes.find((r) => r.connector_id === connectorId) ?? null;
    const tone = classifyFirstRunAssistant(rt, runnerOnline);
    return {
      connectorId,
      displayName: resolveFirstRunAssistantName(connectorId),
      tone,
      statusLabel:
        tone === "ready"
          ? "已就绪"
          : tone === "needs_login"
            ? "待登录"
            : "未检测到",
      actionLabel:
        tone === "ready"
          ? "已连接"
          : tone === "needs_login"
            ? "去登录 / 配对"
            : "扫码或短码配对",
    };
  });
}
