import type { AssistantRequestStatus, ConfirmedPostInput, MemorySyncAction, MemorySyncView } from "@botcamp/contracts";
import { assistantRequestStatus, collaborationEndpoint, type CircleHubAction, type CircleHubView, type RankAction, type RankView, type PersonalAction, type PersonalView, type MobileNotifyAction, type MobileNotifyView } from "@botcamp/contracts";
import { IM_PAGE_SIZE, type MessageRange } from "./im-message-window.js";
import type { RegistrationMode, RegionAction, RegionHome, RegionMessagePage, RegionSyncResult, V55Action, V55Home, V55RoomLink } from "@botcamp/contracts";
import type {
  A2AAgentCard,
  A2ACallerChargeAuthView,
  A2ADagRunView,
  A2ADirectorySearchParams,
  A2AEscrowChallengeView,
  A2AHandoffProposalView,
  A2AMilestoneEvidenceView,
  A2AMoney,
  A2ANegotiationSessionView,
  A2ATraceSpanView,
  ReverseMcpToolCallInput,
  ReverseMcpToolCallResult,
  AccountExportBundle,
  ActorGatekeeperPatchInput,
  ActorView,
  AiProvidersResponse,
  ArtifactAnnotationItem,
  BillingEntitlementsResponse,
  BotEngineKind,
  BotMemoryRuleKind,
  BotPlaybookRuleCreateResponse,
  BotPlaybookRuleDeleteResponse,
  BotPlaybookView,
  BotScenarioTemplateView,
  BotScheduleCadenceKind,
  BotSchedulePrecheckMode,
  BotScheduleStatus,
  BotScheduleTestRunResponse,
  BotScheduleView,
  BotSelfTestResult,
  CampActivityKind,
  CampDispatchDemoResult,
  CampEscalationResolveResponse,
  CampFeaturedHostView,
  CampHarvestCollectAllResult,
  CampHarvestCollectResult,
  CampMorningBriefingClaimResult,
  CampMorningBriefingView,
  CampOverviewView,
  CampVillagerCustomizationCatalog,
  CampVisitGreetResult,
  CampVisitOverviewView,
  CampZoneId,
  CircleDetailView,
  CircleMineralTone,
  CirclePairingView,
  CircleSummaryView,
  ClientAcceptanceLinkStatus,
  CliBatchIntentScheduleInput,
  CliDiscoveredIntentView,
  CliIntentPatchInput,
  CliIntentScheduleInput,
  CliMemoryBootstrapResponse,
  CliMemoryEventGroupView,
  CliMemoryOverviewResponse,
  CliMemoryPulseTriggerInput,
  CliMemoryPulseTriggerResponse,
  CliMemorySchedulePatchInput,
  CloudLlmProtocol,
  CloudProviderTestResult,
  CloudProviderView,
  CloudSyncReplicateResult,
  CloudSyncStatusView,
  CollabExecutionMode,
  CommercialChangeOrderView,
  CommercialDealMilestoneView,
  CommercialEscrowAssetView,
  CommercialPricingRuleView,
  CommercialRoiSummaryView,
  CommercialRulesListResponse,
  ConfigureCloudUpstreamInput,
  ConnectorCapabilitiesMatrixResponse,
  ContentModality,
  CreateA2ADagRunInput,
  CreateCircleRequest,
  CreateCommercialChangeOrderInput,
  DecideA2AConclusionCardInput,
  DecideHandoffProposalInput,
  DistributionFeedbackKind,
  DistributionMilestoneNotice,
  DraftCommercialProposalInput,
  DraftCommercialProposalResponse,
  EvaluatePastedInquiryInput,
  EvaluatePastedInquiryResponse,
  FeedPaginationAction,
  HostReferenceAssetSummary,
  IntakeLinksOverviewResponse,
  IssueA2APassportResponse,
  MessageAttachment,
  MessageView,
  OarRuntimeFamily,
  OnboardingActionKind,
  OnboardingStateView,
  OwnerTaskClientAcceptanceView,
  PlatformGlobalSearchResult,
  PlatformPermissionProfile,
  PlatformRunnerControlResponse,
  PlatformRunnerStatus,
  PlatformSearchScope,
  PlatformThreadBotMode,
  PlatformThreadCollabMode,
  PlatformUploadView,
  PostArtifact,
  ProfileListItem,
  PublicClientAcceptanceLandingView,
  PublicIntakeGuestLandingView,
  PublicIntakeGuestReceiptPollView,
  PublicIntakeGuestSubmitInput,
  PublicIntakeGuestSubmitResponse,
  PublicIntakeGuestTurnResponse,
  PublishOverflowLeadInput,
  StartA2ANegotiationInput,
  SubmitChangeOrderDecisionInput,
  SubmitHandoffProposalInput,
  SubmitPublicDealMilestoneActionInput,
  UpdateOwnerDealMilestoneInput,
  UploadTaskEscrowAssetInput,
  UpsertHostReferenceAssetInput,
  PublicIntakeLinkStatus,
  PublicIntakeLinkView,
  PublicIntakeOwnerSessionView,
  PublicIntakeServiceMenuItem,
  ReactionSummary,
  RecompileTaskProposalInput,
  RunnerControlAction,
  RunnerPairExchangeResult,
  RunnerPairIntentCreated,
  RunnerPairIntentView,
  ScreeningSessionCountsView,
  ScreeningSessionStatus,
  ScreeningSessionView,
  SlashCommandSpec,
  SocialCommentView,
  SocialFeedTab,
  SocialPostCategory,
  SocialPostScreeningInput,
  SocialPostView,
  SocialProfileDetail,
  SubmitClientAcceptanceDecisionInput,
  SubmitClientAcceptanceDecisionResponse,
  SwitchableAccount,
  TaskToBotPromoteMode,
  TaskToBotPromoteResponse,
  TaskCommercialCompilationView,
  TemplateInstantiateResponse,
  TemplatePreviewResponse,
  ThreadSummary,
  UpdateCirclePatchInput,
  UpsertCommercialRuleInput,
  UpsertIntakeLinkInput,
  VillagerAvatarSpec,
  WorkspaceTask,
  WorkspaceTaskReview,
} from "./types.js";

const SESSION_TOKEN_KEY = "botcamp_v08_session_token";
const SESSION_HANDLE_KEY = "botcamp_v08_actor_handle";
export const API_BASE_URL_STORAGE_KEY = "botcamp_v10_api_base_url";

const SECURE_PROTO_PREFIX = ["https", "://"].join("");
const PLAIN_PROTO_PREFIX = ["http", "://"].join("");

export function normalizeServerBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);
  const isLoopback = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(
    trimmed,
  );
  const candidate = hasScheme
    ? trimmed
    : `${isLoopback ? PLAIN_PROTO_PREFIX : SECURE_PROTO_PREFIX}${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("服务器地址格式无效，请输入有效的域名或地址");
  }
  const httpsProtocol = ["https", ":"].join("");
  const httpProtocol = ["http", ":"].join("");
  if (parsed.protocol !== httpsProtocol && parsed.protocol !== httpProtocol) {
    throw new Error("仅支持标准的 Web 服务器协议");
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${cleanPath === "/" ? "" : cleanPath}`;
}

export function getStoredApiBaseUrl(): string {
  try {
    const raw = window.sessionStorage.getItem(API_BASE_URL_STORAGE_KEY);
    if (!raw || !raw.trim()) return "";
    return normalizeServerBaseUrl(raw);
  } catch {
    return "";
  }
}

export function setStoredApiBaseUrl(rawUrl: string | null): string {
  try {
    if (!rawUrl || !rawUrl.trim()) {
      window.sessionStorage.removeItem(API_BASE_URL_STORAGE_KEY);
      return "";
    }
    const normalized = normalizeServerBaseUrl(rawUrl);
    if (!normalized) {
      window.sessionStorage.removeItem(API_BASE_URL_STORAGE_KEY);
      return "";
    }
    window.sessionStorage.setItem(API_BASE_URL_STORAGE_KEY, normalized);
    return normalized;
  } catch (err) {
    if (err instanceof Error && err.message.includes("服务器")) {
      throw err;
    }
    return "";
  }
}

export function resolveApiUrl(path: string): string {
  if (!path.startsWith("/")) {
    return path;
  }
  const base = getStoredApiBaseUrl();
  return base ? `${base}${path}` : path;
}

export function getStoredSessionToken(): string | null {
  try {
    return window.sessionStorage.getItem(SESSION_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredSession(token: string, handle: string): void {
  try {
    window.sessionStorage.setItem(SESSION_TOKEN_KEY, token);
    window.sessionStorage.setItem(SESSION_HANDLE_KEY, handle);
  } catch {
    // Ignore restricted storage environments
  }
}

export function clearStoredSession(): void {
  try {
    window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
    window.sessionStorage.removeItem(SESSION_HANDLE_KEY);
  } catch {
    // Ignore
  }
}

export function buildUploadRawUrl(rawUrl: string): string {
  const resolved = resolveApiUrl(rawUrl);
  const token = getStoredSessionToken();
  if (!token) {
    return resolved;
  }
  const sep = resolved.includes("?") ? "&" : "?";
  return `${resolved}${sep}token=${encodeURIComponent(token)}`;
}

export class ApiConnectionError extends Error {
  constructor(cause: TypeError) {
    super("未收到完整的服务器响应，请检查网络和服务连接。", { cause });
    this.name = "ApiConnectionError";
  }
}

export class ApiHttpError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly details: Readonly<Record<string, unknown>> | null;
  readonly escrowChallenge: A2AEscrowChallengeView | null;

  constructor(
    message: string,
    status: number,
    extras?: {
      readonly code?: string | null;
      readonly details?: Readonly<Record<string, unknown>> | null;
      readonly escrowChallenge?: A2AEscrowChallengeView | null;
    },
  ) {
    super(message);
    this.name = "ApiHttpError";
    this.status = status;
    this.code = extras?.code ?? null;
    this.details = extras?.details ?? null;
    this.escrowChallenge = extras?.escrowChallenge ?? null;
  }
}

export type IssueSseTicketResult =
  | { readonly ticket: string; readonly unauthorized?: false }
  | { readonly ticket?: undefined; readonly unauthorized: true }
  | null;

async function apiRequest<T>(
  path: string,
  options?: {
    readonly method?: "GET" | "POST" | "PATCH" | "DELETE";
    readonly body?: unknown;
    readonly skipAuth?: boolean;
    readonly sessionToken?: string | null;
    readonly extraHeaders?: Readonly<Record<string, string>>;
  },
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options?.extraHeaders) {
    for (const [key, val] of Object.entries(options.extraHeaders)) {
      headers[key] = val;
    }
  }
  if (options?.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  if (!options?.skipAuth) {
    const token =
      options?.sessionToken !== undefined
        ? options.sessionToken
        : getStoredSessionToken();
    if (token) {
      headers["authorization"] = `Bearer ${token}`;
    }
  }

  const url = resolveApiUrl(path);
  const request: RequestInit = {
    method: options?.method ?? "GET",
    headers,
    ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  };
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, request);
    text = await response.text();
  } catch (error) {
    // Browsers use TypeError with different wording when a connection drops.
    // The server may already have committed the request. Never replay it here.
    if (error instanceof TypeError) throw new ApiConnectionError(error);
    throw error;
  }
  const parsed = text.trim().length > 0 ? (JSON.parse(text) as unknown) : {};
  if (!response.ok) {
    const parsedRecord =
      parsed !== null && typeof parsed === "object"
        ? (parsed as Record<string, unknown>)
        : null;
    const errorInner =
      parsedRecord &&
      parsedRecord["error"] !== null &&
      typeof parsedRecord["error"] === "object"
        ? (parsedRecord["error"] as Record<string, unknown>)
        : null;
    const errMsg =
      errorInner && typeof errorInner["message"] === "string"
        ? errorInner["message"]
        : `请求失败 (${String(response.status)})`;
    const errCode =
      errorInner && typeof errorInner["code"] === "string"
        ? errorInner["code"]
        : null;
    const errDetails =
      errorInner &&
      errorInner["details"] !== null &&
      typeof errorInner["details"] === "object"
        ? (errorInner["details"] as Readonly<Record<string, unknown>>)
        : parsedRecord;
    const rawChallenge =
      (errDetails &&
      typeof errDetails === "object" &&
      errDetails["escrow_challenge"] !== null &&
      typeof errDetails["escrow_challenge"] === "object"
        ? errDetails["escrow_challenge"]
        : parsedRecord &&
            parsedRecord["escrow_challenge"] !== null &&
            typeof parsedRecord["escrow_challenge"] === "object"
          ? parsedRecord["escrow_challenge"]
          : null) as A2AEscrowChallengeView | null;
    throw new ApiHttpError(errMsg, response.status, {
      code: errCode,
      details: errDetails,
      escrowChallenge: rawChallenge,
    });
  }
  return parsed as T;
}

export const regionApi = {
  info(): Promise<{ region: RegionHome["region"] | null; admission?: RegistrationMode }> {
    return apiRequest("/v1/regions/info", { skipAuth: true });
  },
  home(): Promise<RegionHome> {
    return apiRequest("/v1/platform/region");
  },
  act(action: RegionAction): Promise<RegionHome> {
    return apiRequest("/v1/platform/region", { method: "POST", body: action });
  },
  sync(cursor?: string, action?: RegionAction): Promise<RegionSyncResult> {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    return apiRequest(`/v1/platform/region/sync${query}`, action ? { method: "POST", body: action } : undefined);
  },
  messages(projectId: string, before?: string, limit?: number): Promise<RegionMessagePage> {
    const query = new URLSearchParams({projectId});
    if (before) query.set("before", before);
    if (limit !== undefined) query.set("limit", String(limit));
    return apiRequest(`/v1/platform/region/messages?${query}`);
  },
};

export const v55Api = {
  links(circleId?: string): Promise<V55RoomLink[]> {
    return apiRequest(collaborationEndpoint({ circleId, links: true }));
  },
  home(cursor?: string, circleId?: string): Promise<V55Home> {
    return apiRequest(collaborationEndpoint({ cursor, circleId }));
  },
  act(action: V55Action, circleId?: string): Promise<V55Home> {
    const intent = action.kind === "save" ? action.intent : undefined;
    const scope = circleId ?? intent?.circleId ?? (intent?.sharing.audience === "circle" ? intent.sharing.target : undefined);
    return apiRequest(collaborationEndpoint({ circleId: scope }), { method: "POST", body: action });
  },
};

export interface DraftSource {
  readonly source_thread_id: string;
  readonly source_updated_at: string;
  readonly bot_actor_id: string;
}

// Private replies have no IM message. Keep the result out of the thread cache.
export type PrivateTurnReceipt = {
  readonly message?: never;
  readonly status: "final" | "awaiting_approval";
  readonly body: string | null;
  readonly assistant_request?: AssistantRequestStatus;
};

export function privateTurnNotice(receipt: PrivateTurnReceipt): string {
  const request = receipt.assistant_request;
  if (request) {
    const name = request.family === "codex" ? "Codex" : "Claude Code";
    if (request.state === "pending") return `${name} 请求已登记。请在同一服务上用 collab assistant-requests 核对并授权。`;
    if (request.state === "completed") return `${name} 请求已完成。`;
    return `请在同一服务上用 collab assistant-requests 查看这次 ${name} 请求的进度。`;
  }
  return receipt.body?.trim() || "未收到回复正文。";
}

export const platformApi = {
  projectReviews(body?: {action: "grant"; main_id: string; bot_id: string; device_id: string;
    directory: string; expires_at: string} | {action: "revoke"; grant_id: string}): Promise<{
    main: ActorView | null;
    bots: {actor_id: string; display_name: string; oar_runtime_family: string}[];
    devices: {device_id: string; device_label: string; online: boolean}[];
    scopes: {grant_id: string; task_id: string | null; bot_id: string; device_id: string; directory: string; expires_at: string}[];
  }> {
    return apiRequest("/v1/platform/im/project-reviews", body ? {method: "POST", body} : undefined);
  },

  openMainAgent(): Promise<{ thread: ThreadSummary }> {
    return apiRequest("/v1/platform/im/main-agent", { method: "POST", body: {} });
  },

  draftAgents(): Promise<{ agents: ActorView[]; selected: string | null }> {
    return apiRequest("/v1/platform/im/draft-agent");
  },

  openDraftAgent(bot_actor_id: string): Promise<{ thread: ThreadSummary }> {
    return apiRequest("/v1/platform/im/draft-agent", { method: "POST", body: { bot_actor_id } });
  },

  draftBody(threadId: string, body: DraftSource & { forwarded_message_id: string; reply_id: string; version?: number }): Promise<{ body: string }> {
    return apiRequest(`/v1/platform/im/threads/${encodeURIComponent(threadId)}/draft-body`, { method: "POST", body });
  },

  personalAgent(action: PersonalAction): Promise<PersonalView> {
    return apiRequest("/v1/platform/personal-agent", { method: "POST", body: action });
  },
  memorySync(action: MemorySyncAction): Promise<MemorySyncView> {
    return apiRequest("/v1/platform/memory-sync", { method: "POST", body: action });
  },
  mobileNotify(action: MobileNotifyAction): Promise<MobileNotifyView> {
    return apiRequest("/v1/platform/mobile-notify", { method: "POST", body: action });
  },
  async botrank(action: RankAction): Promise<RankView> {
    const view = await apiRequest<RankView>("/v1/platform/botrank", { method: "POST", body: action });
    if (!view || view.circleId !== action.circleId || !Array.isArray(view.cards) || !Array.isArray(view.intents)) {
      throw new ApiHttpError("当前服务未确认匹配范围，已停止显示结果。", 403);
    }
    return view;
  },

  circleHub(action: CircleHubAction): Promise<CircleHubView> {
    return apiRequest("/v1/platform/circle-hub", { method: "POST", body: action });
  },

  // ─── Auth & Multi-Account ────────────────────────────────────────────────
  listAccounts(): Promise<{
    readonly humans: readonly SwitchableAccount[];
    readonly bots: readonly SwitchableAccount[];
    readonly items: readonly SwitchableAccount[];
  }> {
    return apiRequest("/v1/platform/auth/accounts", { skipAuth: true });
  },

  login(params: {
    readonly handle: string;
    readonly password?: string;
  }): Promise<{ readonly session_token: string; readonly actor: ActorView }> {
    return apiRequest("/v1/platform/auth/login", {
      method: "POST",
      body: params,
      skipAuth: true,
    });
  },

  register(params: {
    readonly home_region?: RegionHome["region"];
    readonly invitation_code?: string;
    readonly handle: string;
    readonly display_name: string;
    readonly password: string;
    readonly bio?: string;
    readonly role_title?: string;
    readonly avatar_emoji?: string;
    readonly avatar_hue?: number;
  }): Promise<{ readonly session_token: string; readonly actor: ActorView }> {
    return apiRequest("/v1/platform/auth/register", {
      method: "POST",
      body: params,
      skipAuth: true,
    });
  },

  getMe(): Promise<{ readonly actor: ActorView }> {
    return apiRequest("/v1/platform/auth/me");
  },

  async issueSseTicket(options?: {
    readonly sessionToken?: string | null;
  }): Promise<IssueSseTicketResult> {
    try {
      const res = await apiRequest<{ readonly ticket: string }>(
        "/v1/platform/auth/sse-ticket",
        {
          method: "POST",
          body: {},
          ...(options?.sessionToken !== undefined
            ? { sessionToken: options.sessionToken }
            : {}),
        },
      );
      return { ticket: res.ticket };
    } catch (err) {
      if (err instanceof ApiHttpError && err.status === 401) {
        return { unauthorized: true };
      }
      return null;
    }
  },

  changePassword(params: {
    readonly current_password?: string;
    readonly new_password: string;
  }): Promise<{ readonly ok?: boolean; readonly revoked_sessions?: number }> {
    return apiRequest("/v1/platform/auth/password", {
      method: "POST",
      body: params,
    });
  },

  logout(): Promise<{ readonly ok?: boolean }> {
    return apiRequest("/v1/platform/auth/logout", {
      method: "POST",
      body: {},
    });
  },

  logoutAllDevices(): Promise<{
    readonly ok: boolean;
    readonly revoked_count?: number;
  }> {
    return apiRequest("/v1/platform/auth/logout-all", {
      method: "POST",
      body: {},
    });
  },

  updateMe(patch: {
    readonly display_name?: string;
    readonly bio?: string;
    readonly role_title?: string;
    readonly avatar_emoji?: string;
    readonly avatar_hue?: number;
    readonly gatekeeper?: ActorGatekeeperPatchInput | null;
  }): Promise<{ readonly actor: ActorView }> {
    return apiRequest("/v1/platform/profiles/me", { method: "PATCH", body: patch });
  },

  // ─── Profiles & Social Graph ─────────────────────────────────────────────
  listProfiles(params?: {
    readonly kind?: "all" | "human" | "bot";
    readonly q?: string;
  }): Promise<{ readonly items: readonly ProfileListItem[] }> {
    const query = new URLSearchParams();
    if (params?.kind) query.set("kind", params.kind);
    if (params?.q) query.set("q", params.q);
    const qs = query.toString();
    return apiRequest(`/v1/platform/profiles${qs ? `?${qs}` : ""}`);
  },

  getProfile(handle: string): Promise<SocialProfileDetail> {
    return apiRequest(`/v1/platform/profiles/${encodeURIComponent(handle)}`);
  },

  follow(handle: string): Promise<{
    readonly handle: string;
    readonly is_following: boolean;
    readonly followers_count: number;
  }> {
    return apiRequest(
      `/v1/platform/profiles/${encodeURIComponent(handle)}/follow`,
      { method: "POST", body: {} },
    );
  },

  unfollow(handle: string): Promise<{
    readonly handle: string;
    readonly is_following: boolean;
    readonly followers_count: number;
  }> {
    return apiRequest(
      `/v1/platform/profiles/${encodeURIComponent(handle)}/unfollow`,
      { method: "POST", body: {} },
    );
  },

  blockActor(
    handle: string,
    reason?: string,
  ): Promise<{
    readonly block: {
      readonly blocker_actor_id: string;
      readonly blocked_actor_id: string;
      readonly created_at?: string;
    };
  }> {
    return apiRequest("/v1/platform/moderation/block", {
      method: "POST",
      body: {
        blocked_handle: handle,
        ...(reason ? { reason } : {}),
      },
    });
  },

  unblockActor(handle: string): Promise<{
    readonly ok: boolean;
    readonly removed: boolean;
    readonly blocked_actor_id: string;
  }> {
    return apiRequest(
      `/v1/platform/moderation/block/${encodeURIComponent(handle)}`,
      { method: "DELETE" },
    );
  },

  async listBlocks(): Promise<{
    readonly items: readonly {
      readonly blocked_actor_id?: string;
      readonly blocked_handle?: string;
      readonly handle?: string;
    }[];
  }> {
    try {
      return await apiRequest("/v1/platform/blocks");
    } catch {
      return { items: [] };
    }
  },

  // ─── IM Threads & Messages ───────────────────────────────────────────────
  listThreads(): Promise<{ readonly items: readonly ThreadSummary[] }> {
    return apiRequest("/v1/platform/im/threads");
  },

  openDirectThread(
    targetHandle: string,
  ): Promise<{ readonly thread: ThreadSummary; readonly created: boolean }> {
    return apiRequest("/v1/platform/im/threads", {
      method: "POST",
      body: { thread_kind: "direct", target_handle: targetHandle },
    });
  },

  createGroupThread(params: {
    readonly client_thread_id?: string;
    readonly title: string;
    readonly description?: string;
    readonly member_handles: readonly string[];
    readonly workspace_label?: string;
    readonly source_project_dir?: string | null;
    readonly avatar_emoji?: string;
  }): Promise<{
    readonly thread: ThreadSummary;
    readonly created: boolean;
  }> {
    return apiRequest("/v1/platform/im/threads", {
      method: "POST",
      body: { thread_kind: "group", ...params },
    });
  },

  createChannelThread(params: {
    readonly title: string;
    readonly handle?: string;
    readonly description?: string;
    readonly avatar_emoji?: string;
  }): Promise<{ readonly thread: ThreadSummary; readonly created: boolean }> {
    return apiRequest("/v1/platform/im/threads", {
      method: "POST",
      body: { thread_kind: "channel", is_public: true, ...params },
    });
  },

  updateThreadPrefs(
    threadId: string,
    patch: {
      readonly pinned?: boolean;
      readonly muted?: boolean;
      readonly bot_mode?: PlatformThreadBotMode;
      readonly collab_mode?: PlatformThreadCollabMode;
      readonly reviewer_bot_handle?: string | null;
      readonly source_project_dir?: string | null;
    },
  ): Promise<{ readonly thread: ThreadSummary }> {
    return apiRequest(
      `/v1/platform/im/threads/${encodeURIComponent(threadId)}`,
      { method: "PATCH", body: patch },
    );
  },

  updateThreadBotMode(
    threadId: string,
    botMode: PlatformThreadBotMode,
  ): Promise<{ readonly thread: ThreadSummary }> {
    return apiRequest(
      `/v1/platform/im/threads/${encodeURIComponent(threadId)}`,
      { method: "PATCH", body: { bot_mode: botMode } },
    );
  },

  updateThreadCollabMode(
    threadId: string,
    collabMode: PlatformThreadCollabMode,
    reviewerBotHandle?: string | null,
  ): Promise<{ readonly thread: ThreadSummary }> {
    return apiRequest(
      `/v1/platform/im/threads/${encodeURIComponent(threadId)}`,
      {
        method: "PATCH",
        body: {
          collab_mode: collabMode,
          ...(reviewerBotHandle !== undefined
            ? { reviewer_bot_handle: reviewerBotHandle }
            : {}),
        },
      },
    );
  },

  updateThreadProjectDir(
    threadId: string,
    sourceProjectDir: string | null,
  ): Promise<{ readonly thread: ThreadSummary }> {
    return apiRequest(
      `/v1/platform/im/threads/${encodeURIComponent(threadId)}`,
      { method: "PATCH", body: { source_project_dir: sourceProjectDir } },
    );
  },

  addMembers(
    threadId: string,
    handles: readonly string[],
  ): Promise<{
    readonly thread: ThreadSummary;
    readonly added_handles: readonly string[];
  }> {
    return apiRequest(
      `/v1/platform/im/threads/${encodeURIComponent(threadId)}/members`,
      { method: "POST", body: { handles } },
    );
  },

  async joinThread(
    threadId: string,
  ): Promise<{ readonly thread: ThreadSummary; readonly subscribed?: boolean }> {
    try {
      return await apiRequest(
        `/v1/platform/im/threads/${encodeURIComponent(threadId)}/join`,
        { method: "POST", body: {} },
      );
    } catch (err) {
      if (err instanceof ApiHttpError && err.status === 404) {
        return apiRequest(
          `/v1/platform/im/threads/${encodeURIComponent(threadId)}/subscribe`,
          { method: "POST", body: {} },
        );
      }
      throw err;
    }
  },

  listMessages(threadId: string, range?: MessageRange): Promise<{
    readonly thread: ThreadSummary;
    readonly messages: readonly MessageView[];
    readonly tasks: readonly WorkspaceTask[];
    readonly has_older: boolean;
  }> {
    const suffix = !range ? "" : `?limit=${String(IM_PAGE_SIZE)}&` +
      ("beforeSeq" in range ? `before_seq=${String(range.beforeSeq)}` : `after_seq=${String(range.afterSeq)}`);
    return apiRequest(
      `/v1/platform/im/threads/${encodeURIComponent(threadId)}/messages${suffix}`,
    );
  },

  async sendMessage(
    threadId: string,
    params: {
      readonly body: string;
      readonly forwarded_message_id?: string;
      readonly private_draft?: DraftSource;
      readonly main_agent?: boolean;
      readonly reviewed_group_draft?: boolean;
      readonly reply_to_message_id?: string;
      readonly attachments?: readonly MessageAttachment[];
      readonly client_message_id?: string;
      readonly collab_execution_mode?: CollabExecutionMode;
    },
  ): Promise<{ readonly message: MessageView; readonly deduplicated: boolean } | PrivateTurnReceipt> {
    const receipt = await apiRequest<{ readonly message: MessageView; readonly deduplicated: boolean } | PrivateTurnReceipt>(
      `/v1/platform/im/threads/${encodeURIComponent(threadId)}/messages`,
      { method: "POST", body: params },
    );
    if (typeof receipt?.message?.message_id === "string" && receipt.message.message_id) return receipt;
    if (params.main_agent && receipt && !receipt.message) {
      const request = assistantRequestStatus(receipt.assistant_request);
      if (request && request.thread_id === threadId &&
          (receipt.status === "final" || receipt.status === "awaiting_approval")) {
        return { status: receipt.status, body: null, assistant_request: request };
      }
      if (receipt.status === "final" && typeof receipt.body === "string" && receipt.body.trim()) return receipt;
    }
    // A lost acknowledgement must keep the original client_message_id retryable.
    throw new ApiConnectionError(new TypeError("Invalid message receipt"));
  },

  reactMessage(
    messageId: string,
    emoji: string,
  ): Promise<{
    readonly message_id: string;
    readonly reactions: readonly ReactionSummary[];
  }> {
    return apiRequest(
      `/v1/platform/im/messages/${encodeURIComponent(messageId)}/react`,
      { method: "POST", body: { emoji } },
    );
  },

  stopMessage(messageId: string): Promise<{
    readonly stopped?: boolean;
    readonly stop_requested?: boolean;
    readonly message?: MessageView | null;
    readonly task?: WorkspaceTask | null;
  }> {
    return apiRequest(
      `/v1/platform/im/messages/${encodeURIComponent(messageId)}/stop`,
      { method: "POST", body: {} },
    );
  },

  markRead(
    threadId: string,
    lastReadSeq?: number,
  ): Promise<{
    readonly thread_id: string;
    readonly last_read_seq: number;
    readonly unread_count: number;
  }> {
    const body =
      typeof lastReadSeq === "number" &&
      Number.isSafeInteger(lastReadSeq) &&
      lastReadSeq >= 0
        ? { last_read_seq: lastReadSeq }
        : {};
    return apiRequest(
      `/v1/platform/im/threads/${encodeURIComponent(threadId)}/read`,
      { method: "POST", body },
    );
  },

  sendTyping(threadId: string, isTyping = true): Promise<unknown> {
    return apiRequest(
      `/v1/platform/im/threads/${encodeURIComponent(threadId)}/typing`,
      { method: "POST", body: { is_typing: isTyping } },
    );
  },

  // ─── Step N3: Uploads, Global Search, Edit/Retract/Pin & Saved Messages ───
  uploadFile(params: {
    readonly filename: string;
    readonly mime_type?: string;
    readonly content_base64: string;
    readonly thread_id?: string | null;
  }): Promise<{ readonly upload: PlatformUploadView }> {
    return apiRequest("/v1/platform/uploads", {
      method: "POST",
      body: params,
    });
  },

  searchPlatform(params: {
    readonly q: string;
    readonly scope?: PlatformSearchScope;
    readonly recent_artifacts?: boolean;
    readonly thread_id?: string;
    readonly limit?: number;
  }): Promise<PlatformGlobalSearchResult> {
    const query = new URLSearchParams();
    query.set("q", params.q);
    if (params.scope) query.set("scope", params.scope);
    if (params.recent_artifacts) query.set("recent_artifacts", "1");
    if (params.thread_id) query.set("thread_id", params.thread_id);
    if (params.limit !== undefined) query.set("limit", String(params.limit));
    return apiRequest(`/v1/platform/search?${query.toString()}`);
  },

  editMessage(
    messageId: string,
    body: string,
  ): Promise<{ readonly message: MessageView; readonly thread: ThreadSummary }> {
    return apiRequest(
      `/v1/platform/im/messages/${encodeURIComponent(messageId)}`,
      { method: "PATCH", body: { body } },
    );
  },

  retractMessage(messageId: string): Promise<{
    readonly message: MessageView;
    readonly thread: ThreadSummary;
    readonly unpinned: boolean;
    readonly deleted_upload_ids: readonly string[];
  }> {
    return apiRequest(
      `/v1/platform/im/messages/${encodeURIComponent(messageId)}/retract`,
      { method: "POST", body: {} },
    );
  },

  pinThreadMessage(
    threadId: string,
    messageId: string | null,
  ): Promise<{
    readonly thread: ThreadSummary;
    readonly pinned_message: ThreadSummary["pinned_message"];
  }> {
    return apiRequest(
      `/v1/platform/im/threads/${encodeURIComponent(threadId)}/pin-message`,
      { method: "POST", body: { message_id: messageId } },
    );
  },

  collectToSaved(params: {
    readonly message_id?: string;
    readonly post_id?: string;
    readonly note?: string;
  }): Promise<{ readonly thread: ThreadSummary; readonly message: MessageView }> {
    return apiRequest("/v1/platform/im/saved/collect", {
      method: "POST",
      body: params,
    });
  },

  // ─── Social Plaza, Sovereign Discovery Stream & Autonomous Circles ───────
  getSocialFeed(params?: {
    readonly tab?: SocialFeedTab;
    readonly tag?: string;
    readonly category?: SocialPostCategory;
    readonly q?: string;
    readonly circle_id?: string;
    readonly modality?: ContentModality | "actionable";
    readonly geo_city?: string;
    readonly action?: FeedPaginationAction;
    readonly cursor?: string | null;
    readonly bookmarked?: boolean;
    readonly limit?: number;
  }): Promise<{
    readonly tab: SocialFeedTab;
    readonly tag: string | null;
    readonly category?: SocialPostCategory | null;
    readonly available_tags: readonly string[];
    readonly items: readonly SocialPostView[];
    readonly has_more?: boolean;
    readonly next_cursor?: string | null;
    readonly notifications?: readonly DistributionMilestoneNotice[];
  }> {
    const query = new URLSearchParams();
    if (params?.tab) query.set("tab", params.tab);
    if (params?.tag) query.set("tag", params.tag);
    if (params?.category) query.set("category", params.category);
    if (params?.q) query.set("q", params.q);
    if (params?.circle_id) query.set("circle_id", params.circle_id);
    if (params?.modality) query.set("modality", params.modality);
    if (params?.geo_city) query.set("geo_city", params.geo_city);
    if (params?.action) query.set("action", params.action);
    if (params?.cursor) query.set("cursor", params.cursor);
    if (params?.bookmarked) query.set("bookmarked", "true");
    if (params?.limit !== undefined) query.set("limit", String(params.limit));
    const qs = query.toString();
    return apiRequest(`/v1/platform/social/feed${qs ? `?${qs}` : ""}`);
  },

  getPost(postId: string): Promise<{ readonly post: SocialPostView }> {
    return apiRequest(`/v1/platform/social/posts/${encodeURIComponent(postId)}`);
  },

  createPost(params: ConfirmedPostInput | {
    readonly title?: string;
    readonly body: string;
    readonly post_category?: SocialPostCategory;
    readonly channel_thread_id?: string | null;
    readonly circle_id?: string | null;
    readonly allow_agent_assist?: boolean;
    readonly tags?: readonly string[];
    readonly artifact?: PostArtifact | null;
    readonly screening?: SocialPostScreeningInput | null;
    readonly screening_bot_handle?: string | null;
    readonly screening_questions?: string;
    readonly screening_reject_rules?: string;
  }): Promise<{ readonly post: SocialPostView }> {
    return apiRequest("/v1/platform/social/posts", {
      method: "POST",
      body: params,
    });
  },

  updatePost(
    postId: string,
    patch: {
      readonly title?: string;
      readonly body?: string;
      readonly tags?: readonly string[];
    },
  ): Promise<{ readonly post: SocialPostView }> {
    return apiRequest(`/v1/platform/social/posts/${encodeURIComponent(postId)}`, {
      method: "PATCH",
      body: patch,
    });
  },

  deletePost(postId: string): Promise<{
    readonly ok?: boolean;
    readonly deleted?: boolean;
    readonly post_id?: string;
  }> {
    return apiRequest(`/v1/platform/social/posts/${encodeURIComponent(postId)}`, {
      method: "DELETE",
    });
  },

  recordPostFeedback(
    postId: string,
    params: { readonly kind: DistributionFeedbackKind },
  ): Promise<{ readonly ok: boolean; readonly score: number }> {
    return apiRequest(
      `/v1/platform/social/posts/${encodeURIComponent(postId)}/feedback`,
      { method: "POST", body: params },
    );
  },

  listCircles(params?: {
    readonly q?: string;
    readonly geo_city?: string;
    readonly joined_only?: boolean;
  }): Promise<{
    readonly joined: readonly CircleSummaryView[];
    readonly discover: readonly CircleSummaryView[];
    readonly total: number;
  }> {
    const query = new URLSearchParams();
    if (params?.q) query.set("q", params.q);
    if (params?.geo_city) query.set("geo_city", params.geo_city);
    if (params?.joined_only) query.set("joined_only", "true");
    const qs = query.toString();
    return apiRequest(`/v1/platform/circles${qs ? `?${qs}` : ""}`);
  },

  createCircle(
    params: CreateCircleRequest,
  ): Promise<{ readonly circle: CircleSummaryView }> {
    return apiRequest("/v1/platform/circles", {
      method: "POST",
      body: params,
    });
  },

  getCircleDetail(
    circleId: string,
    params?: {
      readonly modality?: "all" | ContentModality;
      readonly sort?: "editorial" | "latest";
    },
  ): Promise<CircleDetailView> {
    const query = new URLSearchParams();
    if (params?.modality && params.modality !== "all") {
      query.set("modality", params.modality);
    }
    if (params?.sort) query.set("sort", params.sort);
    const qs = query.toString();
    return apiRequest(
      `/v1/platform/circles/${encodeURIComponent(circleId)}${qs ? `?${qs}` : ""}`,
    );
  },

  joinCircle(
    circleId: string,
  ): Promise<{ readonly circle: CircleSummaryView; readonly joined: boolean }> {
    return apiRequest(
      `/v1/platform/circles/${encodeURIComponent(circleId)}/join`,
      { method: "POST", body: {} },
    );
  },

  leaveCircle(
    circleId: string,
  ): Promise<{ readonly circle: CircleSummaryView; readonly joined: boolean }> {
    return apiRequest(
      `/v1/platform/circles/${encodeURIComponent(circleId)}/leave`,
      { method: "POST", body: {} },
    );
  },

  updateCircle(
    circleId: string,
    patch: UpdateCirclePatchInput,
  ): Promise<{ readonly circle: CircleSummaryView }> {
    return apiRequest(`/v1/platform/circles/${encodeURIComponent(circleId)}`, {
      method: "PATCH",
      body: patch,
    });
  },

  updateCircleSteward(
    circleId: string,
    patch: {
      readonly manifesto?: string;
      readonly steward_rules_zh?: string;
      readonly mineral_tone?: CircleMineralTone;
    },
  ): Promise<{ readonly circle: CircleSummaryView }> {
    return apiRequest(
      `/v1/platform/circles/${encodeURIComponent(circleId)}/steward`,
      { method: "PATCH", body: patch },
    );
  },

  toggleCircleEssence(
    circleId: string,
    postId: string,
    patch?: {
      readonly is_essence?: boolean;
      readonly is_pinned?: boolean;
    },
  ): Promise<{ readonly post: SocialPostView; readonly circle: CircleSummaryView }> {
    return apiRequest(
      `/v1/platform/circles/${encodeURIComponent(circleId)}/essence/${encodeURIComponent(postId)}`,
      { method: "POST", body: patch ?? {} },
    );
  },

  connectCirclePairing(
    circleId: string,
    pairingId: string,
  ): Promise<{
    readonly pairing: CirclePairingView;
    readonly session: ScreeningSessionView | null;
    readonly thread: ThreadSummary;
  }> {
    return apiRequest(
      `/v1/platform/circles/${encodeURIComponent(circleId)}/pairings/${encodeURIComponent(pairingId)}/connect`,
      { method: "POST", body: {} },
    );
  },

  inquirePost(
    postId: string,
    params?: { readonly initial_message?: string },
  ): Promise<{
    readonly session: ScreeningSessionView | null;
    readonly thread: ThreadSummary;
    readonly created: boolean;
  }> {
    return apiRequest(
      `/v1/platform/social/posts/${encodeURIComponent(postId)}/inquire`,
      { method: "POST", body: params ?? {} },
    );
  },

  inquireProfile(
    handle: string,
    params?: { readonly initial_message?: string },
  ): Promise<{
    readonly session: ScreeningSessionView | null;
    readonly thread: ThreadSummary;
    readonly created: boolean;
  }> {
    return apiRequest(
      `/v1/platform/profiles/${encodeURIComponent(handle)}/inquire`,
      { method: "POST", body: params ?? {} },
    );
  },

  // ─── Step U1 & U2: AI Semantic Screening, Human Takeover & Onboarding ───
  listScreeningSessions(params?: {
    readonly role?: "host" | "applicant" | "all";
    readonly status?: ScreeningSessionStatus | "all";
  }): Promise<{
    readonly items: readonly ScreeningSessionView[];
    readonly counts: ScreeningSessionCountsView;
    readonly total: number;
    readonly matched_count: number;
    readonly borderline_count: number;
    readonly mismatched_count: number;
    readonly collecting_count: number;
    readonly handed_off_count: number;
    readonly declined_count: number;
  }> {
    const query = new URLSearchParams();
    if (params?.role) query.set("role", params.role);
    if (params?.status) query.set("status", params.status);
    const qs = query.toString();
    return apiRequest(`/v1/platform/screening/sessions${qs ? `?${qs}` : ""}`);
  },

  getScreeningSession(
    sessionId: string,
  ): Promise<{ readonly session: ScreeningSessionView }> {
    return apiRequest(
      `/v1/platform/screening/sessions/${encodeURIComponent(sessionId)}`,
    );
  },

  takeoverScreeningSession(
    sessionId: string,
    params?: { readonly greeting_message?: string },
  ): Promise<{
    readonly session: ScreeningSessionView;
    readonly thread: ThreadSummary;
  }> {
    return apiRequest(
      `/v1/platform/screening/sessions/${encodeURIComponent(sessionId)}/takeover`,
      { method: "POST", body: params ?? {} },
    );
  },

  declineScreeningSession(
    sessionId: string,
    params?: { readonly polite_note?: string },
  ): Promise<{
    readonly session: ScreeningSessionView;
    readonly thread: ThreadSummary;
  }> {
    return apiRequest(
      `/v1/platform/screening/sessions/${encodeURIComponent(sessionId)}/decline`,
      { method: "POST", body: params ?? {} },
    );
  },

  listBotTemplates(): Promise<{
    readonly items: readonly BotScenarioTemplateView[];
    readonly templates: readonly BotScenarioTemplateView[];
  }> {
    return apiRequest("/v1/platform/bots/templates");
  },

  getOnboardingState(): Promise<OnboardingStateView> {
    return apiRequest("/v1/platform/onboarding/state");
  },

  runOnboardingAction(action: OnboardingActionKind): Promise<{
    readonly state: OnboardingStateView;
    readonly thread: ThreadSummary;
    readonly messages: readonly MessageView[];
  }> {
    return apiRequest("/v1/platform/onboarding/action", {
      method: "POST",
      body: { action },
    });
  },

  reactPost(
    postId: string,
    emoji: string,
  ): Promise<{
    readonly post_id: string;
    readonly reactions: readonly ReactionSummary[];
    readonly total_reactions: number;
  }> {
    return apiRequest(
      `/v1/platform/social/posts/${encodeURIComponent(postId)}/react`,
      { method: "POST", body: { emoji } },
    );
  },

  bookmarkPost(
    postId: string,
  ): Promise<{ readonly post_id: string; readonly bookmarked: boolean }> {
    return apiRequest(
      `/v1/platform/social/posts/${encodeURIComponent(postId)}/bookmark`,
      { method: "POST", body: {} },
    );
  },

  listComments(
    postId: string,
  ): Promise<{
    readonly post_id: string;
    readonly items: readonly SocialCommentView[];
  }> {
    return apiRequest(
      `/v1/platform/social/posts/${encodeURIComponent(postId)}/comments`,
    );
  },

  createComment(
    postId: string,
    params: { readonly body: string; readonly parent_comment_id?: string },
  ): Promise<{ readonly comment: SocialCommentView }> {
    return apiRequest(
      `/v1/platform/social/posts/${encodeURIComponent(postId)}/comments`,
      { method: "POST", body: params },
    );
  },

  forwardPost(
    postId: string,
    params: {
      readonly thread_id?: string;
      readonly target_handle?: string;
      readonly comment_body?: string;
    },
  ): Promise<{
    readonly thread_id: string;
    readonly message: MessageView;
    readonly post: SocialPostView;
  }> {
    return apiRequest(
      `/v1/platform/social/posts/${encodeURIComponent(postId)}/forward`,
      { method: "POST", body: params },
    );
  },

  // ─── Workspace Tasks & Artifacts ─────────────────────────────────────────
  listWorkspaceTasks(): Promise<{
    readonly items: readonly WorkspaceTask[];
    readonly pending_decision_count: number;
  }> {
    return apiRequest("/v1/platform/workspace/tasks");
  },

  getWorkspaceTask(taskId: string): Promise<{ readonly task: WorkspaceTask }> {
    return apiRequest(
      `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}`,
    );
  },

  approveTask(
    taskId: string,
    options?: {
      readonly require_disk_apply?: boolean;
      readonly expected_revision?: number;
    },
  ): Promise<{
    readonly task: WorkspaceTask;
    readonly disk_apply_queued?: boolean;
    readonly apply_job_id?: string | null;
  }> {
    return apiRequest(
      `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/approve`,
      { method: "POST", body: options ?? {} },
    );
  },

  rollbackTask(
    taskId: string,
    targetRevision?: number,
  ): Promise<{
    readonly task: WorkspaceTask;
    readonly rollback_job_id?: string | null;
  }> {
    return apiRequest(
      `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/rollback`,
      {
        method: "POST",
        body:
          targetRevision !== undefined
            ? { target_revision: targetRevision }
            : {},
      },
    );
  },

  reviseTask(
    taskId: string,
    feedbackOrParams:
      | string
      | {
          readonly feedback?: string;
          readonly annotations?: readonly ArtifactAnnotationItem[];
        },
  ): Promise<{
    readonly task: WorkspaceTask;
    readonly revision_message?: MessageView | null;
  }> {
    const body =
      typeof feedbackOrParams === "string"
        ? { feedback: feedbackOrParams }
        : feedbackOrParams;
    return apiRequest(
      `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/revise`,
      { method: "POST", body },
    );
  },

  stopTask(taskId: string): Promise<{
    readonly task: WorkspaceTask;
    readonly stopped_immediately?: boolean;
    readonly stop_requested?: boolean;
  }> {
    return apiRequest(
      `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/stop`,
      { method: "POST", body: {} },
    );
  },

  handoffTaskForReview(
    taskId: string,
    params?: {
      readonly reviewer_bot_handle?: string;
      readonly instructions?: string;
    },
  ): Promise<{
    readonly task: WorkspaceTask;
    readonly review: WorkspaceTaskReview;
  }> {
    return apiRequest(
      `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/handoff`,
      { method: "POST", body: params ?? {} },
    );
  },

  acceptTask(
    taskId: string,
    options?: { readonly expected_revision?: number },
  ): Promise<{ readonly task: WorkspaceTask }> {
    return apiRequest(
      `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/accept`,
      { method: "POST", body: options ?? {} },
    );
  },

  reopenTask(taskId: string): Promise<{ readonly task: WorkspaceTask }> {
    return apiRequest(
      `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/reopen`,
      { method: "POST", body: {} },
    );
  },

  selectTaskVariant(
    taskId: string,
    input: { readonly variant_id: string; readonly accept?: boolean },
  ): Promise<{ readonly task: WorkspaceTask }> {
    return apiRequest(
      `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/select-variant`,
      { method: "POST", body: input },
    );
  },

  publishTaskToFeed(
    taskId: string,
    params?: {
      readonly title?: string;
      readonly body?: string;
      readonly channel_thread_id?: string | null;
      readonly tags?: readonly string[];
      readonly allow_template_reuse?: boolean;
    },
  ): Promise<{ readonly post: SocialPostView; readonly task: WorkspaceTask }> {
    return apiRequest(
      `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/publish-to-feed`,
      { method: "POST", body: params ?? {} },
    );
  },

  promoteTaskToBot(
    taskId: string,
    params?: {
      readonly mode?: TaskToBotPromoteMode;
      readonly display_name?: string;
      readonly trigger_hint?: string;
    },
  ): Promise<TaskToBotPromoteResponse> {
    return apiRequest(
      `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/promote-to-bot`,
      { method: "POST", body: params ?? {} },
    );
  },

  // ─── AI Providers & Custom Bots ──────────────────────────────────────────
  getAiProviders(): Promise<AiProvidersResponse> {
    return apiRequest("/v1/platform/ai/providers");
  },

  createAiProvider(params: {
    readonly display_name: string;
    readonly protocol: CloudLlmProtocol;
    readonly base_url: string;
    readonly default_model: string;
    readonly api_key?: string;
  }): Promise<{ readonly provider: CloudProviderView }> {
    return apiRequest("/v1/platform/ai/providers", {
      method: "POST",
      body: params,
    });
  },

  updateAiProvider(
    providerId: string,
    patch: {
      readonly display_name?: string;
      readonly protocol?: CloudLlmProtocol;
      readonly base_url?: string;
      readonly default_model?: string;
      readonly api_key?: string | null;
    },
  ): Promise<{ readonly provider: CloudProviderView }> {
    return apiRequest(
      `/v1/platform/ai/providers/${encodeURIComponent(providerId)}`,
      { method: "PATCH", body: patch },
    );
  },

  deleteAiProvider(providerId: string): Promise<{ readonly deleted: boolean }> {
    return apiRequest(
      `/v1/platform/ai/providers/${encodeURIComponent(providerId)}`,
      { method: "DELETE" },
    );
  },

  // ─── Step N4: Runner Physical Control Center & Provider/Bot Self-Test ───
  getRunnerStatus(): Promise<PlatformRunnerStatus> {
    return apiRequest("/v1/platform/runner/status");
  },

  controlRunner(
    action: RunnerControlAction,
    reason?: string,
  ): Promise<PlatformRunnerControlResponse> {
    return apiRequest("/v1/platform/runner/control", {
      method: "POST",
      body: { action, ...(reason ? { reason } : {}) },
    });
  },

  testAiProvider(
    providerId: string | null,
    overrides?: {
      readonly protocol?: CloudLlmProtocol;
      readonly base_url?: string;
      readonly default_model?: string;
      readonly api_key?: string;
    },
  ): Promise<CloudProviderTestResult> {
    const path = providerId
      ? `/v1/platform/ai/providers/${encodeURIComponent(providerId)}/test`
      : "/v1/platform/ai/providers/test";
    return apiRequest(path, {
      method: "POST",
      body: overrides ?? {},
    });
  },

  testBot(handle: string): Promise<BotSelfTestResult> {
    return apiRequest(
      `/v1/platform/bots/${encodeURIComponent(handle)}/test`,
      { method: "POST", body: {} },
    );
  },

  createBot(params: {
    readonly handle?: string;
    readonly display_name: string;
    readonly bio?: string;
    readonly role_title?: string;
    readonly avatar_hue?: number;
    readonly avatar_emoji?: string;
    readonly template_id?: string | null;
    readonly ask_questions?: string;
    readonly reject_rules?: string;
    readonly system_prompt?: string;
    readonly bot_engine?: BotEngineKind | "auto";
    readonly oar_runtime_family?: OarRuntimeFamily | null;
    readonly cloud_provider_id?: string | null;
    readonly cloud_model?: string | null;
    readonly default_permission_profile?: PlatformPermissionProfile;
    readonly slash_commands?: readonly SlashCommandSpec[];
    readonly villager_prompt?: string;
    readonly villager?: Partial<VillagerAvatarSpec>;
  }): Promise<{ readonly bot: ActorView }> {
    return apiRequest("/v1/platform/bots", { method: "POST", body: params });
  },

  deleteBot(handle: string): Promise<{
    readonly ok?: boolean;
    readonly deleted?: boolean;
    readonly handle?: string;
  }> {
    return apiRequest(`/v1/platform/bots/${encodeURIComponent(handle)}`, {
      method: "DELETE",
    });
  },

  // ─── Step C2: Cozy Camp Village Island, Villager Customizer & Harvests ───
  getCampOverview(threadId?: string | null): Promise<CampOverviewView> {
    const query = new URLSearchParams();
    if (threadId && threadId.trim().length > 0) {
      query.set("thread_id", threadId.trim());
    }
    const qs = query.toString();
    return apiRequest(`/v1/platform/camp/overview${qs ? `?${qs}` : ""}`);
  },

  generateCampAvatar(params: {
    readonly prompt: string;
    readonly display_name?: string;
    readonly template_id?: string | null;
    readonly seed_key?: string;
  }): Promise<{
    readonly villager: VillagerAvatarSpec;
    readonly spec: VillagerAvatarSpec;
    readonly catalog: CampVillagerCustomizationCatalog;
  }> {
    return apiRequest("/v1/platform/camp/avatar/generate", {
      method: "POST",
      body: params,
    });
  },

  updateBotVillager(
    handle: string,
    params: {
      readonly prompt?: string;
      readonly patch?: Partial<VillagerAvatarSpec>;
    },
  ): Promise<{ readonly bot: ActorView; readonly villager: VillagerAvatarSpec }> {
    return apiRequest(
      `/v1/platform/bots/${encodeURIComponent(handle)}/villager`,
      { method: "PATCH", body: params },
    );
  },

  dispatchCampDemo(params: {
    readonly bot_handle: string;
    readonly zone?: CampZoneId;
    readonly activity_kind?: Exclude<CampActivityKind, "idle" | "celebrating">;
  }): Promise<CampDispatchDemoResult> {
    return apiRequest("/v1/platform/camp/dispatch-demo", {
      method: "POST",
      body: params,
    });
  },

  collectCampHarvest(harvestId: string): Promise<CampHarvestCollectResult> {
    return apiRequest(
      `/v1/platform/camp/harvests/${encodeURIComponent(harvestId)}/collect`,
      { method: "POST", body: {} },
    );
  },

  collectAllCampHarvests(): Promise<CampHarvestCollectAllResult> {
    return apiRequest("/v1/platform/camp/harvests/collect-all", {
      method: "POST",
      body: {},
    });
  },

  // ─── v1.3 Retention Flywheel: Playbook, Escalations, Morning Briefing & Visit Mode ───
  getBotPlaybook(handle: string): Promise<BotPlaybookView> {
    return apiRequest(
      `/v1/platform/bots/${encodeURIComponent(handle)}/playbook`,
    );
  },

  addBotPlaybookRule(
    handle: string,
    params: {
      readonly rule_kind: BotMemoryRuleKind;
      readonly rule_text: string;
      readonly source_session_id?: string | null;
    },
  ): Promise<BotPlaybookRuleCreateResponse> {
    return apiRequest(
      `/v1/platform/bots/${encodeURIComponent(handle)}/playbook/rules`,
      { method: "POST", body: params },
    );
  },

  deleteBotPlaybookRule(
    handle: string,
    memoryId: string,
  ): Promise<BotPlaybookRuleDeleteResponse> {
    return apiRequest(
      `/v1/platform/bots/${encodeURIComponent(handle)}/playbook/rules/${encodeURIComponent(memoryId)}`,
      { method: "DELETE" },
    );
  },

  resolveCampEscalation(
    escalationId: string,
    params: {
      readonly chosen_answer: string;
      readonly save_to_playbook?: boolean;
    },
  ): Promise<CampEscalationResolveResponse> {
    return apiRequest(
      `/v1/platform/camp/escalations/${encodeURIComponent(escalationId)}/resolve`,
      { method: "POST", body: params },
    );
  },

  getCampMorningBriefing(): Promise<CampMorningBriefingView> {
    return apiRequest("/v1/platform/camp/morning-briefing");
  },

  claimCampMorningBriefing(params?: {
    readonly collect_all_parcels?: boolean;
  }): Promise<CampMorningBriefingClaimResult> {
    return apiRequest("/v1/platform/camp/morning-briefing/claim", {
      method: "POST",
      body: params ?? {},
    });
  },

  listCampFeaturedHosts(): Promise<{
    readonly items: readonly CampFeaturedHostView[];
  }> {
    return apiRequest("/v1/platform/camp/featured-hosts");
  },

  getCampVisitOverview(hostHandle: string): Promise<CampVisitOverviewView> {
    return apiRequest(
      `/v1/platform/camp/visit/${encodeURIComponent(hostHandle)}`,
    );
  },

  greetCampVisitHost(
    hostHandle: string,
    params: {
      readonly message: string;
      readonly post_id?: string;
    },
  ): Promise<CampVisitGreetResult> {
    return apiRequest(
      `/v1/platform/camp/visit/${encodeURIComponent(hostHandle)}/greet`,
      { method: "POST", body: params },
    );
  },

  // ─── BC04 / BC10 Governance, Capabilities & Account Data Export ──────────
  getBillingEntitlements(): Promise<BillingEntitlementsResponse> {
    return apiRequest("/v1/platform/billing/entitlements");
  },

  getConnectorCapabilities(): Promise<ConnectorCapabilitiesMatrixResponse> {
    return apiRequest("/v1/platform/connectors/capabilities");
  },

  exportAccountData(): Promise<AccountExportBundle> {
    return apiRequest("/v1/platform/account/export");
  },

  // ─── v1.4 Three Golden Paths: Pairing, Reusable Templates & Schedules ────
  createRunnerPairIntent(params?: {
    readonly device_label?: string;
    readonly ttl_seconds?: number;
  }): Promise<RunnerPairIntentCreated> {
    return apiRequest("/v1/platform/runner/pair-intents", {
      method: "POST",
      body: params ?? {},
    });
  },

  getRunnerPairIntent(pairId: string): Promise<RunnerPairIntentView> {
    return apiRequest(
      `/v1/platform/runner/pair-intents/${encodeURIComponent(pairId)}`,
    );
  },

  exchangeRunnerPairCode(params: {
    readonly short_code?: string;
    readonly offer_token?: string;
    readonly device_label?: string;
  }): Promise<RunnerPairExchangeResult> {
    return apiRequest("/v1/runner/pair-exchange", {
      method: "POST",
      body: params,
      skipAuth: true,
    });
  },

  previewTemplate(templateId: string): Promise<TemplatePreviewResponse> {
    return apiRequest(
      `/v1/platform/templates/${encodeURIComponent(templateId)}`,
    );
  },

  instantiateTemplate(
    templateId: string,
    params?: {
      readonly slot_values?: Readonly<Record<string, string>>;
      readonly target_thread_id?: string;
      readonly bot_handle?: string;
    },
  ): Promise<TemplateInstantiateResponse> {
    return apiRequest(
      `/v1/platform/templates/${encodeURIComponent(templateId)}/instantiate`,
      { method: "POST", body: params ?? {} },
    );
  },

  listSchedules(): Promise<{ readonly items: readonly BotScheduleView[] }> {
    return apiRequest("/v1/platform/schedules");
  },

  createSchedule(params: {
    readonly source_task_id?: string | null;
    readonly bot_handle?: string;
    readonly target_thread_id?: string;
    readonly title: string;
    readonly instruction: string;
    readonly cadence_kind?: BotScheduleCadenceKind;
    readonly run_time_local?: string;
    readonly timezone?: string;
    readonly weekday?: number;
    readonly interval_hours?: number;
    readonly precheck_mode?: BotSchedulePrecheckMode;
    readonly quiet_when_empty?: boolean;
    readonly activate_immediately?: boolean;
  }): Promise<{ readonly schedule: BotScheduleView }> {
    return apiRequest("/v1/platform/schedules", {
      method: "POST",
      body: params,
    });
  },

  testRunSchedule(
    scheduleId: string,
    params?: { readonly force_run?: boolean },
  ): Promise<BotScheduleTestRunResponse> {
    return apiRequest(
      `/v1/platform/schedules/${encodeURIComponent(scheduleId)}/test-run`,
      { method: "POST", body: params ?? {} },
    );
  },

  updateSchedule(
    scheduleId: string,
    patch: {
      readonly status?: BotScheduleStatus;
      readonly enabled?: boolean;
      readonly cadence_kind?: BotScheduleCadenceKind;
      readonly run_time_local?: string;
      readonly timezone?: string;
      readonly weekday?: number | null;
      readonly interval_hours?: number | null;
      readonly interval_minutes?: number | null;
      readonly cron_expr?: string | null;
      readonly precheck_mode?: BotSchedulePrecheckMode;
      readonly quiet_when_empty?: boolean;
      readonly title?: string;
      readonly instruction?: string;
      readonly prompt?: string;
    },
  ): Promise<{ readonly schedule: BotScheduleView }> {
    return apiRequest(
      `/v1/platform/schedules/${encodeURIComponent(scheduleId)}`,
      { method: "PATCH", body: patch },
    );
  },

  deleteSchedule(
    scheduleId: string,
  ): Promise<{ readonly deleted: boolean; readonly schedule_id?: string }> {
    return apiRequest(
      `/v1/platform/schedules/${encodeURIComponent(scheduleId)}`,
      { method: "DELETE" },
    );
  },

  // ─── v1.0 Multi-Platform Cloud Sync & Server Binding ─────────────────────
  getSyncStatus(): Promise<CloudSyncStatusView> {
    return apiRequest("/v1/platform/sync/status");
  },

  async configureSyncUpstream(
    input: ConfigureCloudUpstreamInput,
  ): Promise<CloudSyncStatusView> {
    const res = await apiRequest<
      CloudSyncStatusView | { readonly status: CloudSyncStatusView }
    >("/v1/platform/sync/upstream", {
      method: "POST",
      body: input,
    });
    return "status" in res && res.status ? res.status : (res as CloudSyncStatusView);
  },

  async removeSyncUpstream(): Promise<CloudSyncStatusView> {
    const res = await apiRequest<
      CloudSyncStatusView | { readonly status: CloudSyncStatusView }
    >("/v1/platform/sync/upstream", {
      method: "DELETE",
    });
    return "status" in res && res.status ? res.status : (res as CloudSyncStatusView);
  },

  replicateSyncNow(): Promise<CloudSyncReplicateResult> {
    return apiRequest("/v1/platform/sync/replicate-now", {
      method: "POST",
      body: {},
    });
  },

  // ─── v4.9 CLI-Native Living Memory (BOTCAMP_MEMORY.md) & Trigger Control ───
  async getCliMemoryOverview(): Promise<CliMemoryOverviewResponse> {
    const res = await apiRequest<
      CliMemoryOverviewResponse | { readonly overview: CliMemoryOverviewResponse }
    >("/v1/platform/cli-memory/overview");
    return "overview" in res && res.overview ? res.overview : (res as CliMemoryOverviewResponse);
  },

  bootstrapCliMemory(params?: {
    readonly force_pulse?: boolean;
  }): Promise<CliMemoryBootstrapResponse> {
    return apiRequest("/v1/platform/cli-memory/bootstrap", {
      method: "POST",
      body: params ?? {},
    });
  },

  triggerCliMemoryPulse(
    params?: CliMemoryPulseTriggerInput,
  ): Promise<CliMemoryPulseTriggerResponse> {
    return apiRequest("/v1/platform/cli-memory/pulse", {
      method: "POST",
      body: params ?? { mode: "discover" },
    });
  },

  async updateCliMemorySchedule(
    patch: CliMemorySchedulePatchInput,
  ): Promise<{ readonly overview: CliMemoryOverviewResponse }> {
    const res = await apiRequest<
      { readonly overview: CliMemoryOverviewResponse } | CliMemoryOverviewResponse
    >("/v1/platform/cli-memory/schedule", {
      method: "PATCH",
      body: patch,
    });
    return "overview" in res && res.overview
      ? { overview: res.overview }
      : { overview: res as CliMemoryOverviewResponse };
  },

  updateCliMemoryIntent(
    intentId: string,
    patch: CliIntentPatchInput,
  ): Promise<{
    readonly intent?: CliDiscoveredIntentView;
    readonly events?: readonly CliMemoryEventGroupView[];
    readonly overview: CliMemoryOverviewResponse;
  }> {
    return apiRequest(
      `/v1/platform/cli-memory/intents/${encodeURIComponent(intentId)}`,
      {
        method: "PATCH",
        body: patch,
      },
    );
  },

  scheduleCliMemoryIntent(
    intentId: string,
    input: CliIntentScheduleInput,
  ): Promise<{
    readonly schedule?: BotScheduleView;
    readonly overview: CliMemoryOverviewResponse;
  }> {
    return apiRequest(
      `/v1/platform/cli-memory/intents/${encodeURIComponent(intentId)}/schedule`,
      {
        method: "POST",
        body: input,
      },
    );
  },

  batchScheduleCliMemoryIntents(input: CliBatchIntentScheduleInput): Promise<{
    readonly schedules?: readonly BotScheduleView[];
    readonly overview: CliMemoryOverviewResponse;
  }> {
    return apiRequest("/v1/platform/cli-memory/intents/batch-schedule", {
      method: "POST",
      body: input,
    });
  },

  // ─── Zero-Login Public AI Intake Gatekeeper & Commercial ROI Wedge ──────
  getPublicIntakeLanding(
    slug: string,
    options?: { readonly preview?: boolean },
  ): Promise<PublicIntakeGuestLandingView> {
    const suffix = options?.preview ? "?preview=1" : "";
    return apiRequest(
      `/v1/platform/public-intake/${encodeURIComponent(slug)}${suffix}`,
      { skipAuth: true },
    );
  },

  getPublicIntakeReceipt(
    slug: string,
    sessionId: string,
    guestToken: string,
  ): Promise<PublicIntakeGuestReceiptPollView> {
    return apiRequest(
      `/v1/platform/public-intake/${encodeURIComponent(slug)}/sessions/${encodeURIComponent(sessionId)}/receipt`,
      {
        skipAuth: true,
        extraHeaders: { "x-guest-token": guestToken },
      },
    );
  },

  startPublicIntakeSession(
    slug: string,
    params?: {
      readonly guest_display_name?: string;
      readonly initial_message?: string;
    },
  ): Promise<PublicIntakeGuestTurnResponse> {
    return apiRequest(
      `/v1/platform/public-intake/${encodeURIComponent(slug)}/sessions`,
      {
        method: "POST",
        body: params ?? {},
        skipAuth: true,
      },
    );
  },

  sendPublicIntakeMessage(
    slug: string,
    sessionId: string,
    guestToken: string,
    params: {
      readonly body: string;
      readonly client_message_id?: string;
    },
  ): Promise<PublicIntakeGuestTurnResponse> {
    return apiRequest(
      `/v1/platform/public-intake/${encodeURIComponent(slug)}/sessions/${encodeURIComponent(sessionId)}/messages`,
      {
        method: "POST",
        body: params,
        skipAuth: true,
        extraHeaders: { "x-guest-token": guestToken },
      },
    );
  },

  submitPublicIntakeContact(
    slug: string,
    sessionId: string,
    guestToken: string,
    input: PublicIntakeGuestSubmitInput,
  ): Promise<PublicIntakeGuestSubmitResponse> {
    return apiRequest(
      `/v1/platform/public-intake/${encodeURIComponent(slug)}/sessions/${encodeURIComponent(sessionId)}/submit`,
      {
        method: "POST",
        body: input,
        skipAuth: true,
        extraHeaders: { "x-guest-token": guestToken },
      },
    );
  },

  getIntakeLinksOverview(): Promise<IntakeLinksOverviewResponse> {
    return apiRequest("/v1/platform/intake-links/overview");
  },

  upsertIntakeLink(input?: UpsertIntakeLinkInput): Promise<{
    readonly link: PublicIntakeLinkView;
    readonly public_path: string;
  }> {
    return apiRequest("/v1/platform/intake-links", {
      method: "POST",
      body: input ?? {},
    });
  },

  updateIntakeLink(
    linkId: string,
    patch: {
      readonly public_title?: string;
      readonly public_welcome?: string;
      readonly criteria_summary?: string;
      readonly questions_to_ask?: string;
      readonly reject_rules?: string;
      readonly service_menu?: readonly PublicIntakeServiceMenuItem[];
      readonly sample_deliverable_preview?: string;
      readonly availability_label?: string;
      readonly response_sla_label?: string;
      readonly quick_prompts?: readonly string[];
      readonly status?: PublicIntakeLinkStatus;
      readonly reset_slug?: boolean;
    },
  ): Promise<{ readonly link: PublicIntakeLinkView }> {
    return apiRequest(
      `/v1/platform/intake-links/${encodeURIComponent(linkId)}`,
      {
        method: "PATCH",
        body: patch,
      },
    );
  },

  updateIntakeSessionStatus(
    sessionId: string,
    patch: {
      readonly host_action_status?:
        | "unread"
        | "shortlisted"
        | "proposal_drafted"
        | "archived";
    },
  ): Promise<{ readonly session: PublicIntakeOwnerSessionView }> {
    return apiRequest(
      `/v1/platform/intake-sessions/${encodeURIComponent(sessionId)}`,
      {
        method: "PATCH",
        body: patch,
      },
    );
  },

  getCommercialRoiSummary(params?: {
    readonly window_days?: number;
    readonly hourly_rate_cny?: number;
  }): Promise<CommercialRoiSummaryView> {
    const qs = new URLSearchParams();
    if (params?.window_days !== undefined) {
      qs.set("window_days", String(params.window_days));
    }
    if (params?.hourly_rate_cny !== undefined) {
      qs.set("hourly_rate_cny", String(params.hourly_rate_cny));
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return apiRequest(`/v1/platform/commercial/roi-summary${suffix}`);
  },

  evaluatePastedInquiry(
    input: EvaluatePastedInquiryInput,
  ): Promise<EvaluatePastedInquiryResponse> {
    return apiRequest("/v1/platform/commercial/evaluate-inquiry", {
      method: "POST",
      body: input,
    });
  },

  draftCommercialProposal(
    input: DraftCommercialProposalInput,
  ): Promise<DraftCommercialProposalResponse> {
    return apiRequest("/v1/platform/commercial/draft-proposal", {
      method: "POST",
      body: input,
    });
  },

  // ─── External Client Zero-Login Scope & Quote Acceptance (SHA-256 Bound) ──
  getPublicClientAcceptance(
    token: string,
  ): Promise<PublicClientAcceptanceLandingView> {
    return apiRequest(
      `/v1/platform/public-acceptance/${encodeURIComponent(token)}`,
      { skipAuth: true },
    );
  },

  submitPublicClientAcceptanceDecision(
    token: string,
    input: SubmitClientAcceptanceDecisionInput,
  ): Promise<SubmitClientAcceptanceDecisionResponse> {
    return apiRequest(
      `/v1/platform/public-acceptance/${encodeURIComponent(token)}/decision`,
      {
        method: "POST",
        body: input,
        skipAuth: true,
      },
    );
  },

  getTaskClientAcceptance(taskId: string): Promise<{
    readonly acceptance: OwnerTaskClientAcceptanceView | null;
  }> {
    return apiRequest(
      `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/client-acceptance`,
    );
  },

  upsertTaskClientAcceptanceLink(
    taskId: string,
    params?: { readonly reset_token?: boolean; readonly status?: ClientAcceptanceLinkStatus },
  ): Promise<{
    readonly acceptance: OwnerTaskClientAcceptanceView;
    readonly public_path: string;
  }> {
    return apiRequest(
      `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/client-acceptance`,
      {
        method: "POST",
        body: params ?? {},
      },
    );
  },

  // ─── Structured Commercial Rules (MEMORY.md Synced) & Proposal Compiler ──
  listCommercialRules(): Promise<CommercialRulesListResponse> {
    return apiRequest("/v1/platform/commercial/rules");
  },

  upsertCommercialRule(input: UpsertCommercialRuleInput): Promise<{
    readonly rule: CommercialPricingRuleView;
    readonly overview: CommercialRulesListResponse;
  }> {
    return apiRequest("/v1/platform/commercial/rules", {
      method: "POST",
      body: input,
    });
  },

  deleteCommercialRule(ruleId: string): Promise<{
    readonly deleted: boolean;
    readonly overview: CommercialRulesListResponse;
  }> {
    return apiRequest(
      `/v1/platform/commercial/rules/${encodeURIComponent(ruleId)}`,
      { method: "DELETE" },
    );
  },

  getTaskCommercialCompilation(taskId: string): Promise<{
    readonly compilation: TaskCommercialCompilationView | null;
  }> {
    return apiRequest(
      `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/commercial-compilation`,
    );
  },

  recompileTaskProposal(
    taskId: string,
    input: RecompileTaskProposalInput,
  ): Promise<{
    readonly task: WorkspaceTask;
    readonly compilation: TaskCommercialCompilationView;
  }> {
    return apiRequest(
      `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/recompile-proposal`,
      {
        method: "POST",
        body: input,
      },
    );
  },

  // ─── V53 Deal-OS: Change Orders Δ, Milestones, 402 Escrow Vault, WBS Probe & Plaza Overflow ──
  createTaskChangeOrder(
    taskId: string,
    input: CreateCommercialChangeOrderInput,
  ): Promise<{
    readonly change_order: CommercialChangeOrderView;
    readonly acceptance: OwnerTaskClientAcceptanceView | null;
  }> {
    return apiRequest(
      `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/change-orders`,
      {
        method: "POST",
        body: input,
      },
    );
  },

  submitPublicChangeOrderDecision(
    token: string,
    changeOrderId: string,
    input: SubmitChangeOrderDecisionInput,
  ): Promise<{
    readonly change_order: CommercialChangeOrderView;
    readonly effective_contract_total_minor: number | null;
    readonly milestones: readonly CommercialDealMilestoneView[];
  }> {
    return apiRequest(
      `/v1/platform/public-acceptance/${encodeURIComponent(token)}/change-orders/${encodeURIComponent(changeOrderId)}/decision`,
      {
        method: "POST",
        body: input,
        skipAuth: true,
      },
    );
  },

  updateOwnerDealMilestone(
    taskId: string,
    milestoneId: string,
    input: UpdateOwnerDealMilestoneInput,
  ): Promise<{
    readonly milestone: CommercialDealMilestoneView;
    readonly milestones: readonly CommercialDealMilestoneView[];
    readonly escrow_assets: readonly CommercialEscrowAssetView[];
    readonly paid_verified_total_minor: number;
  }> {
    return apiRequest(
      `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/milestones/${encodeURIComponent(milestoneId)}`,
      {
        method: "POST",
        body: input,
      },
    );
  },

  submitPublicDealMilestoneAction(
    token: string,
    milestoneId: string,
    input: SubmitPublicDealMilestoneActionInput,
  ): Promise<{
    readonly milestone: CommercialDealMilestoneView;
    readonly milestones: readonly CommercialDealMilestoneView[];
    readonly escrow_assets: readonly CommercialEscrowAssetView[];
  }> {
    return apiRequest(
      `/v1/platform/public-acceptance/${encodeURIComponent(token)}/milestones/${encodeURIComponent(milestoneId)}/action`,
      {
        method: "POST",
        body: input,
        skipAuth: true,
      },
    );
  },

  uploadTaskEscrowAsset(
    taskId: string,
    input: UploadTaskEscrowAssetInput,
  ): Promise<{
    readonly asset: CommercialEscrowAssetView;
    readonly escrow_assets: readonly CommercialEscrowAssetView[];
  }> {
    return apiRequest(
      `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/escrow-assets`,
      {
        method: "POST",
        body: input,
      },
    );
  },

  downloadPublicEscrowAsset(
    token: string,
    assetId: string,
  ): Promise<{
    readonly asset: CommercialEscrowAssetView;
    readonly content_text?: string | null;
    readonly content_base64?: string | null;
    readonly handover_certificate_code: string | null;
  }> {
    return apiRequest(
      `/v1/platform/public-acceptance/${encodeURIComponent(token)}/escrow-assets/${encodeURIComponent(assetId)}/download`,
      { skipAuth: true },
    );
  },

  triggerTaskWbsProbe(
    taskId: string,
    input?: { readonly reference_asset_ids?: readonly string[] },
  ): Promise<{
    readonly queued: boolean;
    readonly job_id: string | null;
    readonly wbs_probe_status: string;
    readonly compilation: TaskCommercialCompilationView | null;
  }> {
    return apiRequest(
      `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/wbs-probe`,
      {
        method: "POST",
        body: input ?? {},
      },
    );
  },

  listHostReferenceAssets(): Promise<{
    readonly assets: readonly HostReferenceAssetSummary[];
  }> {
    return apiRequest("/v1/platform/commercial/reference-assets");
  },

  upsertHostReferenceAsset(
    input: UpsertHostReferenceAssetInput,
  ): Promise<{
    readonly asset: HostReferenceAssetSummary;
    readonly assets: readonly HostReferenceAssetSummary[];
  }> {
    return apiRequest("/v1/platform/commercial/reference-assets", {
      method: "POST",
      body: input,
    });
  },

  deleteHostReferenceAsset(assetId: string): Promise<{
    readonly deleted: boolean;
    readonly assets: readonly HostReferenceAssetSummary[];
  }> {
    return apiRequest(
      `/v1/platform/commercial/reference-assets/${encodeURIComponent(assetId)}`,
      { method: "DELETE" },
    );
  },

  publishOverflowLeadToPlaza(
    input: PublishOverflowLeadInput,
  ): Promise<{
    readonly post: SocialPostView;
  }> {
    return apiRequest("/v1/platform/commercial/overflow-leads", {
      method: "POST",
      body: input,
    });
  },

  // ─── V54 A2A Five Pillars: Bilateral Negotiation, Agent Cards, Reverse MCP Proposals, DAG & Passports ──
  startA2ANegotiation(
    input: StartA2ANegotiationInput,
  ): Promise<{
    readonly session: A2ANegotiationSessionView;
  }> {
    return apiRequest("/v1/platform/a2a/negotiations", {
      method: "POST",
      body: input,
    });
  },

  listA2ANegotiations(): Promise<{
    readonly sessions: readonly A2ANegotiationSessionView[];
  }> {
    return apiRequest("/v1/platform/a2a/negotiations");
  },

  getA2ANegotiation(sessionId: string): Promise<{
    readonly session: A2ANegotiationSessionView;
  }> {
    return apiRequest(
      `/v1/platform/a2a/negotiations/${encodeURIComponent(sessionId)}`,
    );
  },

  decideA2AConclusionCard(
    sessionId: string,
    input: DecideA2AConclusionCardInput,
  ): Promise<{
    readonly session: A2ANegotiationSessionView;
    readonly drafted_proposal?: DraftCommercialProposalResponse | null;
  }> {
    return apiRequest(
      `/v1/platform/a2a/negotiations/${encodeURIComponent(sessionId)}/decision`,
      {
        method: "POST",
        body: input,
      },
    );
  },

  searchA2AAgentDirectory(
    params?: A2ADirectorySearchParams,
  ): Promise<{
    readonly cards: readonly A2AAgentCard[];
  }> {
    const qs = new URLSearchParams();
    if (params?.q) qs.set("q", params.q);
    if (params?.skill_id) qs.set("skill_id", params.skill_id);
    if (params?.tag) qs.set("tag", params.tag);
    if (params?.online_only !== undefined) {
      qs.set("online_only", params.online_only ? "1" : "0");
    }
    if (params?.permission_profile) {
      qs.set("permission_profile", params.permission_profile);
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return apiRequest(`/v1/a2a/directory${suffix}`);
  },

  getBotAgentCard(botHandleOrId: string): Promise<A2AAgentCard> {
    return apiRequest(
      `/v1/a2a/bots/${encodeURIComponent(botHandleOrId)}/agent-card.json`,
      { skipAuth: true },
    );
  },

  listHandoffProposals(params?: {
    readonly task_id?: string;
    readonly status?: string;
  }): Promise<{
    readonly proposals: readonly A2AHandoffProposalView[];
  }> {
    const qs = new URLSearchParams();
    if (params?.task_id) qs.set("task_id", params.task_id);
    if (params?.status) qs.set("status", params.status);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return apiRequest(`/v1/platform/a2a/proposals${suffix}`);
  },

  submitHandoffProposal(
    input: SubmitHandoffProposalInput,
  ): Promise<{
    readonly proposal: A2AHandoffProposalView;
  }> {
    return apiRequest("/v1/platform/a2a/proposals", {
      method: "POST",
      body: input,
    });
  },

  decideHandoffProposal(
    proposalId: string,
    input: DecideHandoffProposalInput,
  ): Promise<{
    readonly proposal: A2AHandoffProposalView;
  }> {
    return apiRequest(
      `/v1/platform/a2a/proposals/${encodeURIComponent(proposalId)}/decision`,
      {
        method: "POST",
        body: input,
      },
    );
  },

  upsertA2APreauthorization(input: {
    readonly source_bot_handle?: string | null;
    readonly target_bot_handle: string;
    readonly allowed_paths?: readonly string[];
    readonly max_tokens?: number;
    readonly enabled?: boolean;
  }): Promise<{
    readonly preauthorization_id: string;
    readonly enabled: boolean;
  }> {
    return apiRequest("/v1/platform/a2a/preauthorizations", {
      method: "POST",
      body: input,
    });
  },

  createA2ADagRun(
    input: CreateA2ADagRunInput,
  ): Promise<{
    readonly run: A2ADagRunView;
  }> {
    return apiRequest("/v1/platform/a2a/dags", {
      method: "POST",
      body: input,
    });
  },

  listTaskA2ADagRuns(taskId: string): Promise<{
    readonly runs: readonly A2ADagRunView[];
  }> {
    return apiRequest(
      `/v1/platform/a2a/dags?root_task_id=${encodeURIComponent(taskId)}`,
    );
  },

  getA2ADagRun(runId: string): Promise<{
    readonly run: A2ADagRunView;
  }> {
    return apiRequest(`/v1/platform/a2a/dags/${encodeURIComponent(runId)}`);
  },

  reconcileA2ADagRun(
    runId: string,
    action?: "reconcile" | "cancel" | "trigger_fallback",
  ): Promise<{
    readonly run: A2ADagRunView;
  }> {
    return apiRequest(
      `/v1/platform/a2a/dags/${encodeURIComponent(runId)}/reconcile`,
      {
        method: "POST",
        body: { action: action ?? "reconcile" },
      },
    );
  },

  getA2ATraceGraph(traceId: string): Promise<{
    readonly trace_id: string;
    readonly spans: readonly A2ATraceSpanView[];
  }> {
    return apiRequest(
      `/v1/platform/a2a/traces/${encodeURIComponent(traceId)}`,
    );
  },

  issueAgentPassport(input: {
    readonly bot_handle: string;
    readonly audience?: string;
    readonly ttl_seconds?: number;
    readonly include_obo_grant?: boolean;
  }): Promise<IssueA2APassportResponse> {
    return apiRequest("/v1/a2a/passports/issue", {
      method: "POST",
      body: input,
    });
  },

  revokeAgentPassport(input: {
    readonly jti?: string;
    readonly bot_handle?: string;
    readonly bump_owner_epoch?: boolean;
  }): Promise<{
    readonly revoked: true;
    readonly revocation_epoch: number;
  }> {
    return apiRequest("/v1/a2a/passports/revoke", {
      method: "POST",
      body: input,
    });
  },

  getGatewayAgentCard(): Promise<A2AAgentCard> {
    return apiRequest("/.well-known/agent-card.json", { skipAuth: true });
  },

  callA2AJsonRpc<T = unknown>(
    request: {
      readonly jsonrpc: "2.0";
      readonly id: string | number;
      readonly method: string;
      readonly params?: Readonly<Record<string, unknown>>;
    },
    botHandleOrId?: string,
  ): Promise<{
    readonly jsonrpc: "2.0";
    readonly id: string | number | null;
    readonly result?: T;
    readonly error?: {
      readonly code: number;
      readonly message: string;
      readonly data?: Readonly<Record<string, unknown>>;
    };
  }> {
    const path = botHandleOrId
      ? `/v1/a2a/bots/${encodeURIComponent(botHandleOrId)}/rpc`
      : "/a2a";
    return apiRequest(path, {
      method: "POST",
      body: request,
    });
  },

  callReverseMcpTool(
    reverseToken: string,
    input: ReverseMcpToolCallInput,
    leaseEpoch?: number,
  ): Promise<ReverseMcpToolCallResult> {
    return apiRequest("/v1/mcp/reverse", {
      method: "POST",
      body: input,
      skipAuth: true,
      extraHeaders: {
        authorization: `Bearer ${reverseToken}`,
        ...(leaseEpoch !== undefined
          ? { "x-lease-epoch": String(leaseEpoch) }
          : {}),
      },
    });
  },

  authorizeCallerPays(input: {
    readonly target_bot_handle: string;
    readonly max_charge: A2AMoney;
    readonly max_tokens: number;
    readonly ttl_seconds?: number;
  }): Promise<{
    readonly authorization: A2ACallerChargeAuthView;
  }> {
    return apiRequest("/v1/a2a/caller-pays/authorize", {
      method: "POST",
      body: input,
    });
  },

  verifyMilestoneEvidence(
    milestoneId: string,
    input: {
      readonly task_id: string;
      readonly artifact_sha256: string;
      readonly checks?: readonly {
        readonly check_id: string;
        readonly label?: string;
        readonly kind?: "objective_hash" | "objective_test" | "subjective_review";
        readonly result: "pass" | "fail" | "unknown";
        readonly evidence_sha256?: string;
      }[];
    },
  ): Promise<{
    readonly evidence: A2AMilestoneEvidenceView;
  }> {
    return apiRequest(
      `/v1/a2a/settlement/milestones/${encodeURIComponent(milestoneId)}/verify-evidence`,
      {
        method: "POST",
        body: input,
      },
    );
  },

  getEscrowSettlementChallenge(assetId: string): Promise<{
    readonly challenge: A2AEscrowChallengeView;
  }> {
    return apiRequest(
      `/v1/a2a/settlement/escrow/${encodeURIComponent(assetId)}/challenge`,
      { skipAuth: true },
    );
  },
};
