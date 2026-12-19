import { assertGroupWritable } from "./group-interactions.js";
import type { AssistantConnectionView } from "./assistant-connections.js";
import { AgentTimeline } from "./agent-timeline.js";
import { planAgentTurn, timelineRequest } from "./agent-routing.js";
import { specialistIntent, specialistService } from "./specialists.js";
import type { TimingInference } from "./agent-timing.js";
import { assistantIntent, introductionCommand, isRecommendationFeedbackTurn, preferencePlan } from "@botcamp/contracts";
import { recommendationFeedbackTurn } from "./botrank/feedback-turn.js";
import { discussPost } from "./post-discussion.js";
import { forwardArtifact } from "./forward-artifact.js";
import { lookupArtifacts } from "./artifact-lookup.js";
import { mobileRemoteEnabled } from "./mobile-remote.js";
import { mobileNotifyFor } from "./mobile-notify.js";
import { visitorQuestions } from "./visitor-questions.js";
import { questionPortfolio } from "./visitor-target.js";
import { memberProfile } from "./member-profile.js";
import { postDraftRequest } from "./post-drafts.js";
import { collaborationRecords } from "./collaboration-records.js";
import { privacyRequest } from "./privacy.js";
import { botRankFor } from "./botrank/service.js";
import type { RegionService } from "./a2a/region.js";
import { collaborationFor } from "./a2a/v55-projects.js";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  redactSensitiveDiagnostics,
  type ConnectionInspection,
} from "@botcamp/agent-adapter";
import {
  API_ERROR_CODES,
  BotCampApiError,
  commercialDeliveryWeeks,
  OAR_RUNTIME_CATALOG,
  isCliEntryTier,
  isCliEventCategory,
  isOarRuntimeFamily,
  parseOarFamilyFromConnectorId,
  resolveOarRuntimeCatalogEntry,
  type CliEntryTier,
  type CliEventCategory,
  type CommercialChangeOrderReasonKind,
  type CommercialChangeOrderSettlementPolicy,
  type CommercialPricingMode,
  type CommercialProposalAddonOption,
  type CommercialProposalTierOption,
  type CreateCommercialChangeOrderInput,
  type DealMilestoneDeliveryStatus,
  type DealMilestonePaymentChannel,
  type EscrowUnlockPolicy,
  type IndustryTemplateKind,
  type SyncDeltaBundle,
} from "@botcamp/contracts";
import {
  validateMarkdownAnnotationsPreFlight,
  type BotOrchestrator,
} from "./bot-orchestrator.js";
import type {
  CliIntentStatus,
  CliMemoryCadenceKind,
  CliMemoryPulseMode,
  CliMemoryService,
} from "./cli-memory-service.js";
import type { CloudLlmDriver } from "./cloud-llm-driver.js";
import {
  SseSubscriberLimitError,
  formatSseFrame,
  type PlatformEventHub,
  type PlatformRealtimeEvent,
} from "./platform-events.js";
import {
  BC_LEDGER_ERROR_CODES,
  BOT_SCENARIO_TEMPLATES,
  BcLedgerError,
  CAMP_VILLAGER_CUSTOMIZATION_CATALOG,
  CAMP_ZONE_LABELS,
  SHARE_REVOCATION_HONESTY_NOTICE,
  TELEMETRY_ENVIRONMENTS,
  TELEMETRY_EVENT_NAMES,
  VALID_SOCIAL_POST_CATEGORIES,
  assertConnectorActionAllowed,
  assertSafeProviderBaseUrl,
  buildMandatoryFourScenarioContributionModels,
  defaultActivityKindForZone,
  defaultZoneForActivityKind,
  evaluatePilotScaleUpGate,
  generateVillagerSpecFromPrompt,
  inferPreferredWorkZoneForBot,
  isValidBillingMode,
  isValidBotMemoryRuleKind,
  isValidCampZone,
  isValidCircleMineralTone,
  isValidContentModality,
  isValidFeedbackKind,
  isValidLedgerTaskState,
  isValidResourceDomain,
  normalizeAndValidateSourceProjectDir,
  parseArtifactAnnotations,
  resolveTruthfulConnectionState,
  validateAndNormalizeSlashCommands,
  type ActorGatekeeperPatchInput,
  type BcApprovalActionKind,
  type BcArtifactFileEntry,
  type BcBillingAccountStatus,
  type BcBillingMemberRole,
  type BcBillingMode,
  type BcDomainGrantResourceKind,
  type BcDomainGrantScope,
  type BcLedgerTaskState,
  type BcReconcileAction,
  type BcResourceDomain,
  type BcRunnerConnectivity,
  type BcSandboxWebhookInput,
  type BotEngineKind,
  type BotMemoryRuleKind,
  type BotRuntimeStatusView,
  type BotScheduleCadenceKind,
  type BotSchedulePrecheckMode,
  type BotScheduleStatus,
  type TaskToBotPromoteMode,
  type CampActivityKind,
  type CampActivityTracker,
  type CampVisitGreetMode,
  type CampVisitGreetResult,
  type CampZoneId,
  type CircleMineralTone,
  type ClientAcceptanceLinkStatus,
  type CloudLlmProtocol,
  type CollabExecutionMode,
  type CommercialRuleCategory,
  type CommercialRuleVisibility,
  type ConnectorGuardAction,
  type ContentModality,
  type ContentReportReasonCategory,
  type ControlledShareScope,
  type DistributionFeedbackKind,
  type FeedPaginationAction,
  type GovernanceActorKind,
  type HandoffBudgetCap,
  type HandoffPermissionProfile,
  type HandoffTriggerSource,
  type ModerationTargetKind,
  type ModeratorRole,
  type OarRuntimeFamily,
  type OnboardingActionKind,
  type OnlineState,
  type PlatformPermissionProfile,
  type PlatformSearchScope,
  type PlatformStorageBackendMetadata,
  type PlatformStore,
  type PlatformThreadBotMode,
  type PlatformThreadCollabMode,
  type PlatformMessageView,
  type PublicActorView,
  type PublicIntakeGuestContactKind,
  type PublicIntakeGuestTurnResponse,
  type PublicIntakeHostActionStatus,
  type PublicIntakeLinkStatus,
  type PublicIntakeServiceMenuItem,
  type PublicIntakeTrack,
  type RunnerBotJobView,
  type ScreeningSessionStatus,
  type ShareResourceKind,
  type SlashCommandSpec,
  type SocialFeedTab,
  type SocialPostCategory,
  type SocialPostScreeningInput,
  type TelemetryActorKind,
  type TelemetryEnvironment,
  type TelemetryEventName,
  type TelemetryOutcome,
  type TelemetrySource,
  type TelemetrySpaceDomain,
  type VillagerAvatarSpec,
  type WorkspaceTaskStatus,
} from "./platform-store.js";

export type RunnerControlDirective =
  | "pause"
  | "resume"
  | "emergency_stop"
  | "reprobe";

export interface PlatformRunnerStatusView extends Partial<AssistantConnectionView> {
  readonly runner_online: boolean;
  readonly device_id: string | null;
  readonly paused: boolean;
  readonly last_heartbeat_at: string | null;
  readonly active_workspace_roots: readonly string[];
  readonly active_jobs: readonly RunnerBotJobView[];
  readonly local_oar_runtimes: readonly ConnectionInspection[];
  readonly storage_backend: PlatformStorageBackendMetadata;
}

export interface PlatformRunnerControlResult {
  readonly ok: true;
  readonly action: RunnerControlDirective;
  readonly paused: boolean;
  readonly queued?: boolean;
  readonly stopped_job_count?: number;
  readonly stopped_cloud_count?: number;
  readonly runner_status: PlatformRunnerStatusView;
}

export interface CloudProviderTestResult {
  readonly ok: boolean;
  readonly state: "available" | "missing_api_key" | "invalid_config" | "error";
  readonly latency_ms: number;
  readonly model: string;
  readonly protocol: CloudLlmProtocol;
  readonly reply_preview?: string;
  readonly summary: string;
}

export interface BotSelfTestResult {
  readonly ok: boolean;
  readonly engine: BotEngineKind;
  readonly bot_handle: string;
  readonly state: string;
  readonly latency_ms: number;
  readonly model?: string | null;
  readonly protocol?: CloudLlmProtocol | null;
  readonly runtime_version?: string | null;
  readonly reply_preview?: string;
  readonly summary: string;
  readonly action_hint: string | null;
}

export interface PlatformRouteContext {
  readonly regions?: RegionService;
  readonly store: PlatformStore;
  readonly events: PlatformEventHub;
  readonly campActivityTracker?: CampActivityTracker;
  readonly orchestrator?: BotOrchestrator;
  readonly cliMemoryService?: CliMemoryService;
  readonly cloudLlmDriver?: CloudLlmDriver;
  readonly defaultDemoHandle: string | null;
  readonly allowDevImpersonation: boolean;
  readonly allowUnsignedSandboxWebhooks: boolean;
  readonly billingWebhookSecret?: string | null;
  readonly getLiveRuntimeInspections: (ownerActorId?: string) => {
    readonly runnerOnline: boolean;
    readonly inspections: readonly ConnectionInspection[];
  };
  readonly revokeOwnedDevice?: (deviceId:string)=>{readonly revoked:boolean};
  readonly getRunnerStatus: (ownerActorId?: string) => PlatformRunnerStatusView;
  readonly getRunnerDeviceHeartbeatStatus?: (
    deviceId: string | null,
    ownerActorId?: string,
  ) => {
    readonly runnerOnline: boolean;
    readonly lastHeartbeatAt: string | null;
  };
  readonly controlRunner: (params: {
    readonly action: RunnerControlDirective;
    readonly deviceId?: string;
    readonly reason?: string;
    readonly actorHandle: string;
    readonly actorId: string;
  }) => PlatformRunnerControlResult;
  readonly onBackupSuccess?: (timestampSec: number) => void;
}

export interface PlatformRouteRequest {
  readonly method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly bearerToken: string | null;
  readonly body: unknown;
  readonly rawBody?: string;
  readonly isLoopbackRequest?: boolean;
  readonly remoteAddress?: string | null;
}

export interface PlatformRouteResponse {
  readonly status: number;
  readonly body: unknown;
  readonly contentType?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

function asObject(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asOptionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function asStrictOptionalBoolean(
  value: unknown,
  fieldName: string,
): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid "${fieldName}": must be a boolean.`,
    );
  }
  return value;
}

const MAX_SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

function parseStrictNonNegativeSafeIntegerCursor(
  raw: string,
  sourceName: string,
): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid ${sourceName}: must be a non-negative safe integer.`,
    );
  }
  const parsedBig = BigInt(trimmed);
  if (parsedBig > MAX_SAFE_INTEGER_BIGINT) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid ${sourceName}: exceeds safe integer range.`,
    );
  }
  return Number(parsedBig);
}

/**
 * Shared SSE reconnect cursor parser.
 * Precedence: `Last-Event-ID` header > `?since_seq=` > `?since=`.
 * Any explicitly supplied invalid/negative/overflow cursor throws `400 VALIDATION_FAILED`.
 */
function parseSseSinceSeqParam(
  headers: Readonly<Record<string, string | undefined>>,
  searchParams: URLSearchParams,
): number | undefined {
  const rawLastEventId = headers["last-event-id"];
  if (rawLastEventId !== undefined && rawLastEventId.trim().length > 0) {
    return parseStrictNonNegativeSafeIntegerCursor(
      rawLastEventId,
      "Last-Event-ID",
    );
  }
  if (searchParams.has("since_seq")) {
    const rawSinceSeq = searchParams.get("since_seq") ?? "";
    return parseStrictNonNegativeSafeIntegerCursor(rawSinceSeq, "since_seq");
  }
  if (searchParams.has("since")) {
    const rawSince = searchParams.get("since") ?? "";
    return parseStrictNonNegativeSafeIntegerCursor(rawSince, "since");
  }
  return undefined;
}

function asOptionalVillagerPatch(
  value: unknown,
): Partial<VillagerAvatarSpec> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return value as Partial<VillagerAvatarSpec>;
}

function asStringArray(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return Object.freeze(
    value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  );
}

function asStrictOptionalString(
  value: unknown,
  fieldName: string,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid "${fieldName}": must be a string.`,
    );
  }
  return value;
}

function asStrictOptionalNullableString(
  value: unknown,
  fieldName: string,
): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid "${fieldName}": must be a string or null.`,
    );
  }
  return value;
}

function asStrictOptionalIdRef(
  value: unknown,
  fieldName: string,
): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid "${fieldName}": must be a non-empty string or null.`,
    );
  }
  return value.trim();
}

function asStrictStringArray(
  value: unknown,
  fieldName: string,
): readonly string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid "${fieldName}": must be an array of strings.`,
    );
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "${fieldName}": every item must be a string.`,
      );
    }
    const trimmed = item.trim();
    if (trimmed.length > 0) {
      out.push(trimmed);
    }
  }
  return Object.freeze(out);
}

function parseOptionalServiceMenuInput(
  value: unknown,
): readonly PublicIntakeServiceMenuItem[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      'Invalid "service_menu": must be an array.',
    );
  }
  const items: PublicIntakeServiceMenuItem[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const raw = value[i];
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "service_menu[${String(i)}]": must be an object.`,
      );
    }
    const obj = raw as Record<string, unknown>;
    const itemId =
      asStrictOptionalString(
        obj["id"] ?? obj["package_id"],
        `service_menu[${String(i)}].id`,
      )?.trim() || `pkg_${String(i + 1)}`;
    const title =
      asStrictOptionalString(
        obj["title"],
        `service_menu[${String(i)}].title`,
      ) ?? "";
    const deliverableSummary =
      asStrictOptionalString(
        obj["deliverable_summary"],
        `service_menu[${String(i)}].deliverable_summary`,
      ) ?? "";
    const timelineLabel =
      asStrictOptionalString(
        obj["timeline_label"],
        `service_menu[${String(i)}].timeline_label`,
      ) ?? "";
    const budgetBandLabel =
      asStrictOptionalString(
        obj["budget_band_label"],
        `service_menu[${String(i)}].budget_band_label`,
      ) ?? "";
    items.push(
      Object.freeze({
        id: itemId,
        title,
        deliverable_summary: deliverableSummary,
        timeline_label: timelineLabel,
        budget_band_label: budgetBandLabel,
      }),
    );
  }
  return Object.freeze(items);
}

function parseOptionalNullableMinorAmount(
  value: unknown,
  fieldName: string,
): number | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid "${fieldName}": must be a non-negative safe integer minor amount or null.`,
    );
  }
  return value;
}

function parseOptionalPositiveWeeks(
  value: unknown,
  fieldName: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 1 / 7 ||
    value > 104
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid "${fieldName}": expected a duration between 1 day and 104 weeks.`,
    );
  }
  return commercialDeliveryWeeks(value);
}

function parseOptionalIndustryTemplateKind(
  value: unknown,
  fieldName = "industry_template_kind",
): IndustryTemplateKind | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (
    value !== "software_ai" &&
    value !== "design_creative" &&
    value !== "consulting_retainer" &&
    value !== "agency_ops"
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid "${fieldName}": expected "software_ai", "design_creative", "consulting_retainer", or "agency_ops".`,
    );
  }
  return value;
}

function parseOptionalCommercialPricingMode(
  value: unknown,
  fieldName = "pricing_mode",
): CommercialPricingMode | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value !== "single" && value !== "tiered_gbb") {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid "${fieldName}": expected "single" or "tiered_gbb".`,
    );
  }
  return value;
}

function parseOptionalProposalTiers(
  value: unknown,
): readonly CommercialProposalTierOption[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      'Invalid "tiers": expected an array of tier objects.',
    );
  }
  const out: CommercialProposalTierOption[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const raw = value[i];
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "tiers[${String(i)}]": expected an object.`,
      );
    }
    const obj = raw as Record<string, unknown>;
    const tierId =
      asStrictOptionalString(obj["tier_id"], `tiers[${String(i)}].tier_id`)?.trim() ||
      `tier_${String(i + 1)}`;
    const name =
      asStrictOptionalString(obj["name"], `tiers[${String(i)}].name`) ?? "";
    const badgeLabel =
      asStrictOptionalNullableString(
        obj["badge_label"],
        `tiers[${String(i)}].badge_label`,
      ) ?? null;
    const isRecommended =
      asStrictOptionalBoolean(
        obj["is_recommended"],
        `tiers[${String(i)}].is_recommended`,
      ) ?? false;
    const summary =
      asStrictOptionalString(obj["summary"], `tiers[${String(i)}].summary`) ?? "";
    const deliverables =
      asStrictStringArray(
        obj["deliverables"],
        `tiers[${String(i)}].deliverables`,
      ) ?? Object.freeze([]);
    const exclusions =
      asStrictStringArray(
        obj["exclusions"],
        `tiers[${String(i)}].exclusions`,
      ) ?? Object.freeze([]);
    const rawTotal = obj["quoted_total_minor"];
    if (
      typeof rawTotal !== "number" ||
      !Number.isSafeInteger(rawTotal) ||
      rawTotal <= 0
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "tiers[${String(i)}].quoted_total_minor": expected a positive safe integer minor amount.`,
      );
    }
    const deliveryWeeks =
      parseOptionalPositiveWeeks(
        obj["delivery_weeks"],
        `tiers[${String(i)}].delivery_weeks`,
      ) ?? 4;
    let paymentSplitsPct: readonly number[] = Object.freeze([50, 50]);
    if (obj["payment_splits_pct"] !== undefined) {
      if (!Array.isArray(obj["payment_splits_pct"])) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid "tiers[${String(i)}].payment_splits_pct": expected an array of positive integers.`,
        );
      }
      const nums: number[] = [];
      for (const s of obj["payment_splits_pct"]) {
        if (typeof s !== "number" || !Number.isSafeInteger(s) || s <= 0) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            `Invalid "tiers[${String(i)}].payment_splits_pct": every item must be a positive integer.`,
          );
        }
        nums.push(s);
      }
      paymentSplitsPct = Object.freeze(nums);
    }
    const rawMaxRev = obj["max_free_revisions"];
    const maxFreeRevisions =
      typeof rawMaxRev === "number" &&
      Number.isFinite(rawMaxRev) &&
      rawMaxRev >= 0
        ? Math.min(20, Math.round(rawMaxRev))
        : 2;
    const rawWarranty = obj["warranty_days"];
    const warrantyDays =
      typeof rawWarranty === "number" &&
      Number.isFinite(rawWarranty) &&
      rawWarranty >= 0
        ? Math.min(730, Math.round(rawWarranty))
        : 30;
    const rawHandover = obj["handover_policy"];
    const handoverPolicy: "after_100pct_payment" | "on_final_acceptance" =
      rawHandover === "on_final_acceptance"
        ? "on_final_acceptance"
        : "after_100pct_payment";

    out.push(
      Object.freeze({
        tier_id: tierId,
        name,
        badge_label: badgeLabel,
        is_recommended: isRecommended,
        summary,
        deliverables,
        exclusions,
        quoted_total_minor: rawTotal,
        delivery_weeks: deliveryWeeks,
        payment_splits_pct: paymentSplitsPct,
        max_free_revisions: maxFreeRevisions,
        warranty_days: warrantyDays,
        handover_policy: handoverPolicy,
      }),
    );
  }
  return Object.freeze(out);
}

function parseOptionalProposalAddons(
  value: unknown,
): readonly CommercialProposalAddonOption[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      'Invalid "addons": expected an array of add-on objects.',
    );
  }
  const out: CommercialProposalAddonOption[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const raw = value[i];
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "addons[${String(i)}]": expected an object.`,
      );
    }
    const obj = raw as Record<string, unknown>;
    const addonId =
      asStrictOptionalString(
        obj["addon_id"],
        `addons[${String(i)}].addon_id`,
      )?.trim() || `addon_${String(i + 1)}`;
    const title =
      asStrictOptionalString(obj["title"], `addons[${String(i)}].title`) ?? "";
    const summary =
      asStrictOptionalString(obj["summary"], `addons[${String(i)}].summary`) ??
      "";
    const rawPrice = obj["price_minor"];
    if (
      typeof rawPrice !== "number" ||
      !Number.isSafeInteger(rawPrice) ||
      rawPrice < 0
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "addons[${String(i)}].price_minor": expected a non-negative safe integer minor amount.`,
      );
    }
    const rawDeltaWeeks = obj["delta_delivery_weeks"];
    const deltaDeliveryWeeks =
      typeof rawDeltaWeeks === "number" &&
      Number.isFinite(rawDeltaWeeks) &&
      rawDeltaWeeks >= 0
        ? Math.min(52, Math.round(rawDeltaWeeks))
        : 0;
    const defaultSelected =
      asStrictOptionalBoolean(
        obj["default_selected"],
        `addons[${String(i)}].default_selected`,
      ) ?? false;

    out.push(
      Object.freeze({
        addon_id: addonId,
        title,
        summary,
        price_minor: Math.round(rawPrice),
        delta_delivery_weeks: deltaDeliveryWeeks,
        default_selected: defaultSelected,
      }),
    );
  }
  return Object.freeze(out);
}

function parseOptionalChangeOrderReasonKind(
  value: unknown,
): CommercialChangeOrderReasonKind | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (
    value !== "scope_addition" &&
    value !== "exceeded_free_revisions" &&
    value !== "schedule_expedite" &&
    value !== "spec_reduction"
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      'Invalid "reason_kind": expected "scope_addition", "exceeded_free_revisions", "schedule_expedite", or "spec_reduction".',
    );
  }
  return value;
}

function parseOptionalChangeOrderSettlementPolicy(
  value: unknown,
): CommercialChangeOrderSettlementPolicy | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (
    value !== "upfront_100pct" &&
    value !== "split_50_50" &&
    value !== "append_to_final_milestone"
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      'Invalid "settlement_policy": expected "upfront_100pct", "split_50_50", or "append_to_final_milestone".',
    );
  }
  return value;
}

function parseOptionalChangeOrderDeltaItems(
  value: unknown,
): CreateCommercialChangeOrderInput["delta_items"] {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      'Invalid "delta_items": expected an array.',
    );
  }
  const items: {
    readonly title: string;
    readonly scope_detail?: string;
    readonly amount_minor: number;
    readonly delta_weeks?: number;
  }[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const raw = value[i];
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "delta_items[${String(i)}]": expected an object.`,
      );
    }
    const obj = raw as Record<string, unknown>;
    const title =
      asStrictOptionalString(
        obj["title"],
        `delta_items[${String(i)}].title`,
      ) ?? "";
    const scopeDetail = asStrictOptionalString(
      obj["scope_detail"],
      `delta_items[${String(i)}].scope_detail`,
    );
    const rawAmt = obj["amount_minor"];
    if (typeof rawAmt !== "number" || !Number.isSafeInteger(rawAmt)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "delta_items[${String(i)}].amount_minor": expected a safe integer minor amount.`,
      );
    }
    const rawWeeks = obj["delta_weeks"];
    let deltaWeeks: number | undefined;
    if (rawWeeks !== undefined) {
      if (typeof rawWeeks !== "number" || !Number.isFinite(rawWeeks)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid "delta_items[${String(i)}].delta_weeks": expected a number.`,
        );
      }
      deltaWeeks = Math.round(rawWeeks);
    }
    items.push(
      Object.freeze({
        title,
        ...(scopeDetail !== undefined ? { scope_detail: scopeDetail } : {}),
        amount_minor: Math.round(rawAmt),
        ...(deltaWeeks !== undefined ? { delta_weeks: deltaWeeks } : {}),
      }),
    );
  }
  return Object.freeze(items);
}

function parseOptionalMilestoneDeliveryStatus(
  value: unknown,
): DealMilestoneDeliveryStatus | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (
    value !== "pending" &&
    value !== "in_progress" &&
    value !== "preview_submitted" &&
    value !== "client_accepted"
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      'Invalid "delivery_status": expected "pending", "in_progress", "preview_submitted", or "client_accepted".',
    );
  }
  return value;
}

function parseOptionalMilestonePaymentChannel(
  value: unknown,
): DealMilestonePaymentChannel | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (
    value !== "offline_bank_wire" &&
    value !== "stripe_checkout" &&
    value !== "wechat_pay" &&
    value !== "alipay"
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      'Invalid "payment_channel": expected "offline_bank_wire", "stripe_checkout", "wechat_pay", or "alipay".',
    );
  }
  return value;
}

function parseOptionalEscrowUnlockPolicy(
  value: unknown,
): EscrowUnlockPolicy | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (
    value !== "after_100pct_payment" &&
    value !== "after_linked_milestone_paid" &&
    value !== "on_final_acceptance" &&
    value !== "manual_host_release"
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      'Invalid "unlock_policy": expected "after_100pct_payment", "after_linked_milestone_paid", "on_final_acceptance", or "manual_host_release".',
    );
  }
  return value;
}

function resolveReadyLocalOarFamilyForActor(
  ctx: PlatformRouteContext,
  actorId: string,
): OarRuntimeFamily | null {
  let readyLocalOarFamily: OarRuntimeFamily | null = null;
  const live = ctx.getLiveRuntimeInspections(actorId);
  if (ctx.cliMemoryService && live.runnerOnline) {
    const memOv = ctx.cliMemoryService.getOverview(actorId);
    const readyCli = memOv.connected_clis.find((c) => c.ready);
    if (readyCli && isOarRuntimeFamily(readyCli.oar_runtime_family)) {
      readyLocalOarFamily = readyCli.oar_runtime_family;
    }
  }
  if (!readyLocalOarFamily && live.runnerOnline) {
    for (const insp of live.inspections) {
      if (insp.state === "available" && insp.authenticated && insp.model_ready) {
        const fam = parseOarFamilyFromConnectorId(insp.connector_id);
        if (fam && isOarRuntimeFamily(fam)) {
          readyLocalOarFamily = fam;
          break;
        }
      }
    }
  }
  return readyLocalOarFamily;
}

async function maybePolishPublicIntakeTurnWithCloudLlm(
  ctx: PlatformRouteContext,
  slug: string,
  turnResponse: PublicIntakeGuestTurnResponse,
): Promise<PublicIntakeGuestTurnResponse> {
  if (
    !ctx.cloudLlmDriver ||
    !turnResponse.reply_message ||
    turnResponse.intake_phase === "polite_closed" ||
    turnResponse.submitted
  ) {
    return turnResponse;
  }
  const polishCtx = ctx.store.resolvePublicIntakeCloudPolishContext({
    slug,
    sessionId: turnResponse.intake_session_id,
  });
  if (!polishCtx) {
    return turnResponse;
  }
  try {
    const llmRes = await ctx.cloudLlmDriver.streamCompletion({
      protocol: polishCtx.protocol,
      baseUrl: polishCtx.baseUrl,
      apiKey: polishCtx.apiKey,
      model: polishCtx.model,
      systemPrompt: polishCtx.systemPrompt,
      messages:
        polishCtx.chatMessages.length > 0
          ? polishCtx.chatMessages
          : [{ role: "user", content: polishCtx.userPrompt }],
      timeoutMs: 4_500,
    });
    const updatedBubble = ctx.store.applyPolishedPublicIntakeAssistantReply({
      sessionId: turnResponse.intake_session_id,
      rawCloudReply: llmRes.fullText,
      rejectRules: polishCtx.rejectRules,
      botRejectRules: polishCtx.botRejectRules,
    });
    if (!updatedBubble) {
      return turnResponse;
    }
    const nextMessages = turnResponse.messages.map((m) =>
      m.message_id === updatedBubble.message_id ? updatedBubble : m,
    );
    return Object.freeze({
      ...turnResponse,
      messages: Object.freeze(nextMessages),
      reply_message: updatedBubble,
    });
  } catch {
    return turnResponse;
  }
}

function parseOptionalStewardBlacklistPayload(
  payload: Readonly<Record<string, unknown>>,
): readonly string[] | undefined {
  const hasBlacklist =
    Object.prototype.hasOwnProperty.call(payload, "steward_blacklist") &&
    payload["steward_blacklist"] !== undefined;
  const hasBlockedKeywords =
    Object.prototype.hasOwnProperty.call(payload, "steward_blocked_keywords") &&
    payload["steward_blocked_keywords"] !== undefined;
  const bl = hasBlacklist
    ? asStrictStringArray(payload["steward_blacklist"], "steward_blacklist")
    : undefined;
  const bk = hasBlockedKeywords
    ? asStrictStringArray(
        payload["steward_blocked_keywords"],
        "steward_blocked_keywords",
      )
    : undefined;
  if (bl !== undefined && bk !== undefined) {
    if (JSON.stringify(bl) !== JSON.stringify(bk)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Conflicting "steward_blacklist" and "steward_blocked_keywords" fields.',
      );
    }
    return bl;
  }
  return bl ?? bk;
}

function decodeSegment(raw: string | undefined): string {
  try {
    return decodeURIComponent(raw ?? "");
  } catch {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      "Malformed URI path parameter.",
    );
  }
}

function matchesIfNoneMatchHeader(
  ifNoneMatch: string | undefined,
  etag: string,
): boolean {
  const raw = ifNoneMatch?.trim() ?? "";
  if (raw.length === 0) {
    return false;
  }
  if (raw === "*") {
    return true;
  }
  const normalizedTarget = etag.trim().replace(/^W\//, "");
  const matches = raw.match(/(?:W\/)?"(?:[^"\\]|\\.)*"/g) ?? [];
  for (const token of matches) {
    if (token.replace(/^W\//, "") === normalizedTarget) {
      return true;
    }
  }
  return false;
}

function buildConditionalJsonResponse(
  body: unknown,
  ifNoneMatch: string | undefined,
  viewerActorId?: string | null,
): PlatformRouteResponse {
  const principalScope =
    viewerActorId && viewerActorId.trim().length > 0
      ? viewerActorId.trim()
      : "anon";
  const serialized = JSON.stringify(body);
  const digest = createHash("sha256")
    .update(principalScope, "utf8")
    .update("\0", "utf8")
    .update(serialized, "utf8")
    .digest("hex");
  const etag = `"j-${digest.slice(0, 24)}"`;
  const headers = Object.freeze({
    etag,
    "cache-control": "private, max-age=0, must-revalidate",
    vary: "Authorization, Cookie",
  });
  if (matchesIfNoneMatchHeader(ifNoneMatch, etag)) {
    return {
      status: 304,
      headers,
      body: "",
    };
  }
  return {
    status: 200,
    headers,
    body,
  };
}

export const SESSION_COOKIE_NAME = "botcamp_session";
const SESSION_COOKIE_MAX_AGE_SECONDS = 2_592_000; // 30 days

export function extractSessionCookieToken(
  cookieHeader: string | undefined,
): string | null {
  if (!cookieHeader || cookieHeader.trim().length === 0) {
    return null;
  }
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const name = part.slice(0, eqIdx).trim();
    if (name !== SESSION_COOKIE_NAME) continue;
    const rawVal = part.slice(eqIdx + 1).trim();
    if (rawVal.length === 0) return null;
    try {
      const decoded = decodeURIComponent(rawVal).trim();
      return decoded.length > 0 ? decoded : null;
    } catch {
      return rawVal;
    }
  }
  return null;
}

function isTrustedProxyEnabled(): boolean {
  const raw = (process.env["BOTCAMP_TRUST_PROXY"] ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

function isCookieSecureForced(): boolean {
  const raw = (process.env["BOTCAMP_COOKIE_SECURE"] ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

function shouldUseSecureCookie(
  reqHeaders?: Readonly<Record<string, string | undefined>>,
): boolean {
  if (isCookieSecureForced()) {
    return true;
  }
  if (!isTrustedProxyEnabled()) {
    return false;
  }
  return (
    reqHeaders?.["x-forwarded-proto"]?.split(",")[0]?.trim().toLowerCase() ===
    "https"
  );
}

export function buildSessionCookieHeader(
  token: string,
  reqHeaders?: Readonly<Record<string, string | undefined>>,
): string {
  const isHttps = shouldUseSecureCookie(reqHeaders);
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${String(SESSION_COOKIE_MAX_AGE_SECONDS)}${isHttps ? "; Secure" : ""}`;
}

export function buildClearSessionCookieHeader(
  reqHeaders?: Readonly<Record<string, string | undefined>>,
): string {
  const isHttps = shouldUseSecureCookie(reqHeaders);
  return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${isHttps ? "; Secure" : ""}`;
}

/**
 * CSRF protection for cookie-authenticated requests:
 * - Safe methods (`GET`, `HEAD`) are always permitted to fall back to `botcamp_session`.
 * - Mutating methods (`POST`, `PUT`, `PATCH`, `DELETE`) permit cookie fallback ONLY when
 *   `Sec-Fetch-Site` is `same-origin` or `none` (when present) AND `Origin` (when present)
 *   matches the target `Host` (and `x-forwarded-host` only when `BOTCAMP_TRUST_PROXY` is enabled).
 */
export function isCookieAuthAllowedForRequest(
  method: string,
  headers: Readonly<Record<string, string | undefined>>,
): boolean {
  const upper = method.toUpperCase();
  if (upper === "GET" || upper === "HEAD") {
    return true;
  }

  const secFetchSite = headers["sec-fetch-site"]?.trim().toLowerCase();
  if (
    secFetchSite &&
    secFetchSite !== "same-origin" &&
    secFetchSite !== "none"
  ) {
    return false;
  }

  const requestHost = (
    (isTrustedProxyEnabled()
      ? headers["x-forwarded-host"]?.split(",")[0]
      : undefined) ??
    headers["host"] ??
    ""
  )
    .trim()
    .toLowerCase();

  const origin = headers["origin"]?.trim();
  if (origin !== undefined && origin.length > 0) {
    if (origin.toLowerCase() === "null") {
      return false;
    }
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (requestHost.length > 0) {
        return originHost === requestHost;
      }
      return secFetchSite === "same-origin";
    } catch {
      return false;
    }
  }

  const referer = headers["referer"]?.trim();
  if (referer && requestHost.length > 0) {
    try {
      const refererHost = new URL(referer).host.toLowerCase();
      if (refererHost !== requestHost) {
        return false;
      }
    } catch {
      return false;
    }
  }

  return true;
}

function assertJsonContentTypeForAuth(
  headers: Readonly<Record<string, string | undefined>>,
  rawBody?: string,
): void {
  const rawCt = headers["content-type"]?.trim();
  const hasRawBody = rawBody !== undefined && rawBody.trim().length > 0;
  if (!rawCt && !hasRawBody) {
    return;
  }
  const mediaType = (rawCt ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (mediaType !== "application/json") {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      415,
      'Authentication endpoints require "Content-Type: application/json".',
    );
  }
}

const LOGIN_RATE_LIMIT_WINDOW_MS = 60_000;
const LOGIN_RATE_LIMIT_MAX_ACCOUNT_FAILURES = 15;
const LOGIN_RATE_LIMIT_MAX_IP_FAILURES = 60;
const LOGIN_RATE_LIMIT_MAX_ENTRIES = 5_000;

interface LoginRateLimitBucket {
  failures: number[];
  inFlight: number;
  lastActiveMs: number;
}

const failedLoginWindowsByStore = new WeakMap<
  PlatformStore,
  Map<string, LoginRateLimitBucket>
>();
const backupInProgressByStore = new WeakSet<PlatformStore>();
const DEFAULT_ADMIN_BACKUP_COOLDOWN_MS = 5_000;
const backupCooldownUntilByDbKey = new Map<string, number>();

function getAdminBackupCooldownMs(): number {
  const raw = process.env["BOTCAMP_BACKUP_COOLDOWN_MS"]?.trim();
  if (raw && /^\d+$/.test(raw)) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isSafeInteger(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return DEFAULT_ADMIN_BACKUP_COOLDOWN_MS;
}

function resolveNearestRealPathForBackup(targetPath: string): string {
  let current = path.resolve(targetPath);
  const tail: string[] = [];
  while (true) {
    try {
      const real = fs.realpathSync(current);
      return tail.length > 0 ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return path.resolve(targetPath);
      }
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

function isSameOrSubpath(candidateReal: string, baseReal: string): boolean {
  const normBase =
    baseReal.length > 1 && baseReal.endsWith(path.sep)
      ? baseReal.slice(0, -1)
      : baseReal;
  const normCand =
    candidateReal.length > 1 && candidateReal.endsWith(path.sep)
      ? candidateReal.slice(0, -1)
      : candidateReal;
  if (normCand === normBase) {
    return true;
  }
  const prefix = normBase.endsWith(path.sep) ? normBase : `${normBase}${path.sep}`;
  return normCand.startsWith(prefix);
}

function getFailedLoginStoreMap(
  store: PlatformStore,
): Map<string, LoginRateLimitBucket> {
  let map = failedLoginWindowsByStore.get(store);
  if (!map) {
    map = new Map<string, LoginRateLimitBucket>();
    failedLoginWindowsByStore.set(store, map);
  }
  return map;
}

function isLoopbackAddress(raw: string | null | undefined): boolean {
  const cleaned = (raw ?? "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  return (
    cleaned === "127.0.0.1" ||
    cleaned === "::1" ||
    cleaned === "::ffff:127.0.0.1"
  );
}

function extractClientIpForRateLimit(
  headers: Readonly<Record<string, string | undefined>>,
  remoteAddress?: string | null,
): string {
  const directPeer = remoteAddress?.trim() || null;
  if (
    isTrustedProxyEnabled() &&
    (directPeer === null || isLoopbackAddress(directPeer))
  ) {
    const xff = headers["x-forwarded-for"]?.split(",")[0]?.trim();
    if (xff) return xff;
    const realIp = headers["x-real-ip"]?.trim();
    if (realIp) return realIp;
  }
  if (directPeer) {
    return directPeer;
  }
  return "local";
}

function pruneLoginRateLimitBucket(
  bucket: LoginRateLimitBucket,
  nowMs: number,
): void {
  if (bucket.failures.length > 0) {
    bucket.failures = bucket.failures.filter(
      (ts) => nowMs - ts < LOGIN_RATE_LIMIT_WINDOW_MS,
    );
  }
}

function pruneExpiredLoginRateLimitEntries(
  map: Map<string, LoginRateLimitBucket>,
  nowMs: number,
): void {
  for (const [k, bucket] of map.entries()) {
    pruneLoginRateLimitBucket(bucket, nowMs);
    if (bucket.failures.length === 0 && bucket.inFlight <= 0) {
      map.delete(k);
    }
  }
}

function touchLoginRateLimitBucket(
  map: Map<string, LoginRateLimitBucket>,
  key: string,
  nowMs: number,
): LoginRateLimitBucket {
  const existing = map.get(key);
  if (existing) {
    pruneLoginRateLimitBucket(existing, nowMs);
    existing.lastActiveMs = nowMs;
    // Promote LRU recency
    map.delete(key);
    map.set(key, existing);
    return existing;
  }
  if (map.size >= LOGIN_RATE_LIMIT_MAX_ENTRIES) {
    pruneExpiredLoginRateLimitEntries(map, nowMs);
  }
  if (map.size >= LOGIN_RATE_LIMIT_MAX_ENTRIES) {
    // Fail-closed if all 5,000 slots hold active in-window failures/in-flight attempts
    throw new BotCampApiError(
      API_ERROR_CODES.RATE_LIMITED,
      429,
      "Too many login attempts right now. Please wait 60 seconds and try again.",
      true,
    );
  }
  const fresh: LoginRateLimitBucket = {
    failures: [],
    inFlight: 0,
    lastActiveMs: nowMs,
  };
  map.set(key, fresh);
  return fresh;
}

interface LoginAttemptReservation {
  readonly accountKey: string;
  readonly ipKey: string;
  readonly map: Map<string, LoginRateLimitBucket>;
  settled: boolean;
}

function reserveLoginAttemptSlot(
  store: PlatformStore,
  handle: string,
  headers: Readonly<Record<string, string | undefined>>,
  remoteAddress?: string | null,
): LoginAttemptReservation {
  const map = getFailedLoginStoreMap(store);
  const nowMs = Date.now();
  const normHandle = handle.trim().replace(/^@+/, "").toLowerCase() || "_";
  const ip = extractClientIpForRateLimit(headers, remoteAddress);
  const accountKey = `h:${normHandle}`;
  const ipKey = `ip:${ip}`;

  const accountBucket = touchLoginRateLimitBucket(map, accountKey, nowMs);
  if (
    accountBucket.failures.length + accountBucket.inFlight >=
    LOGIN_RATE_LIMIT_MAX_ACCOUNT_FAILURES
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.RATE_LIMITED,
      429,
      "Too many failed login attempts. Please wait 60 seconds and try again.",
      true,
    );
  }

  const ipBucket = touchLoginRateLimitBucket(map, ipKey, nowMs);
  if (
    ipBucket.failures.length + ipBucket.inFlight >=
    LOGIN_RATE_LIMIT_MAX_IP_FAILURES
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.RATE_LIMITED,
      429,
      "Too many failed login attempts from this network. Please wait 60 seconds and try again.",
      true,
    );
  }

  accountBucket.inFlight += 1;
  ipBucket.inFlight += 1;
  return {
    accountKey,
    ipKey,
    map,
    settled: false,
  };
}

function settleLoginAttemptSlot(
  reservation: LoginAttemptReservation,
  outcome: "success" | "failure" | "abort",
): void {
  if (reservation.settled) {
    return;
  }
  reservation.settled = true;
  const nowMs = Date.now();
  const accountBucket = reservation.map.get(reservation.accountKey);
  if (accountBucket) {
    accountBucket.inFlight = Math.max(0, accountBucket.inFlight - 1);
    if (outcome === "success") {
      accountBucket.failures = [];
    } else if (outcome === "failure") {
      pruneLoginRateLimitBucket(accountBucket, nowMs);
      accountBucket.failures.push(nowMs);
    } else {
      pruneLoginRateLimitBucket(accountBucket, nowMs);
    }
    if (accountBucket.failures.length === 0 && accountBucket.inFlight === 0) {
      reservation.map.delete(reservation.accountKey);
    }
  }

  const ipBucket = reservation.map.get(reservation.ipKey);
  if (ipBucket) {
    ipBucket.inFlight = Math.max(0, ipBucket.inFlight - 1);
    if (outcome === "failure") {
      pruneLoginRateLimitBucket(ipBucket, nowMs);
      ipBucket.failures.push(nowMs);
    } else {
      pruneLoginRateLimitBucket(ipBucket, nowMs);
    }
    if (ipBucket.failures.length === 0 && ipBucket.inFlight === 0) {
      reservation.map.delete(reservation.ipKey);
    }
  }
}

function parseOptionalPasswordStrict(
  payload: Record<string, unknown>,
): string | undefined {
  if (
    !Object.prototype.hasOwnProperty.call(payload, "password") ||
    payload["password"] === undefined
  ) {
    return undefined;
  }
  if (typeof payload["password"] !== "string") {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      'Invalid "password": expected a string.',
    );
  }
  return payload["password"];
}

function parseCollabExecutionModeStrict(
  payload: Record<string, unknown>,
): CollabExecutionMode | undefined {
  if (
    !Object.prototype.hasOwnProperty.call(payload, "collab_execution_mode") ||
    payload["collab_execution_mode"] === undefined ||
    payload["collab_execution_mode"] === null
  ) {
    return undefined;
  }
  if (typeof payload["collab_execution_mode"] !== "string") {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      'Invalid "collab_execution_mode": expected "single", "split_roles", "lead_reviewer", or "compare_two".',
    );
  }
  const trimmed = payload["collab_execution_mode"].trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (
    trimmed === "single" ||
    trimmed === "split_roles" ||
    trimmed === "compare_two"
  ) {
    return trimmed;
  }
  if (trimmed === "lead_reviewer") {
    return "split_roles";
  }
  throw new BotCampApiError(
    API_ERROR_CODES.VALIDATION_FAILED,
    400,
    `Invalid "collab_execution_mode": "${trimmed}". Expected "single", "split_roles", "lead_reviewer", or "compare_two".`,
  );
}

function deriveRequestApiBaseUrl(
  headers: Readonly<Record<string, string | undefined>>,
): string | null {
  const host = (
    headers["x-forwarded-host"]?.split(",")[0] ??
    headers["host"] ??
    ""
  ).trim();
  if (host.length > 0 && !/[\s\r\n"'`\\]/.test(host)) {
    const xfProto = headers["x-forwarded-proto"]
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();
    let proto = xfProto === "https" || xfProto === "http" ? xfProto : "";
    if (!proto) {
      const origin = headers["origin"]?.trim();
      if (origin) {
        try {
          const parsed = new URL(origin);
          if (parsed.protocol === "https:" || parsed.protocol === "http:") {
            proto = parsed.protocol.slice(0, -1);
          }
        } catch {
          // Ignore malformed Origin header
        }
      }
    }
    return `${proto || "http"}://${host}`;
  }
  const origin = headers["origin"]?.trim();
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.origin;
      }
    } catch {
      // Ignore malformed Origin header
    }
  }
  return null;
}

function moderationTarget(value: unknown): ModerationTargetKind {
  if (value === "post" || value === "share" || value === "template" || value === "comment") return value;
  throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED,400,"未知的审核对象。");
}

function resolvePlatformSessionToken(params: {
  readonly method?: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly bearerToken: string | null;
  readonly searchParams?: URLSearchParams;
}): string | null {
  const queryToken = params.searchParams?.get("token")?.trim() || null;
  if (params.bearerToken !== null) {
    return params.bearerToken;
  }
  if (queryToken !== null) {
    return queryToken;
  }
  if (isCookieAuthAllowedForRequest(params.method ?? "GET", params.headers)) {
    return extractSessionCookieToken(params.headers["cookie"]);
  }
  return null;
}

export function resolvePlatformActor(params: {
  readonly ctx: PlatformRouteContext;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly bearerToken: string | null;
  readonly searchParams?: URLSearchParams;
  readonly method?: string;
}): PublicActorView {
  const queryToken = params.searchParams?.get("token")?.trim() || null;
  const effectiveToken = params.bearerToken ?? queryToken;

  if (effectiveToken !== null) {
    const actor = params.ctx.store.resolveActorBySessionToken(effectiveToken);
    if (!actor) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Invalid or expired platform session token.",
      );
    }
    return actor;
  }

  const cookieToken = extractSessionCookieToken(params.headers["cookie"]);
  if (cookieToken !== null) {
    if (!isCookieAuthAllowedForRequest(params.method ?? "GET", params.headers)) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Cross-site cookie request blocked by CSRF origin check.",
      );
    }
    const cookieActor = params.ctx.store.resolveActorBySessionToken(cookieToken);
    if (cookieActor) {
      return cookieActor;
    }
    if (!params.ctx.allowDevImpersonation) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Invalid or expired platform session cookie.",
      );
    }
  }

  // Fail-closed in production / disableDemoSeed mode: strictly reject x-actor-handle, ?handle=, and demo fallback!
  if (!params.ctx.allowDevImpersonation) {
    throw new BotCampApiError(
      API_ERROR_CODES.UNAUTHORIZED,
      401,
      "Authentication required: present a valid Bearer session token.",
    );
  }

  const headerHandle = params.headers["x-actor-handle"]?.trim() || null;
  const queryHandle = params.searchParams?.get("handle")?.trim() || null;
  const effectiveHandle = headerHandle ?? queryHandle;

  if (effectiveHandle !== null) {
    const actor = params.ctx.store.resolveActorByHandle(effectiveHandle);
    if (!actor) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        `Unknown actor handle "${effectiveHandle}".`,
      );
    }
    return actor;
  }

  if (params.ctx.defaultDemoHandle) {
    const fallback = params.ctx.store.resolveActorByHandle(
      params.ctx.defaultDemoHandle,
    );
    if (fallback) {
      return fallback;
    }
  }

  throw new BotCampApiError(
    API_ERROR_CODES.UNAUTHORIZED,
    401,
    "Missing platform authentication (Authorization: Bearer <session_token> or x-actor-handle).",
  );
}

function buildBotRuntimeStatusResolver(
  ctx: PlatformRouteContext,
  ownerActorId?: string,
): (actor: PublicActorView) => BotRuntimeStatusView | null {
  return (actor) => {
    if (actor.kind !== "bot") {
      return null;
    }
    const engine = actor.bot_engine ?? "builtin";
    if (engine === "cloud_api") {
      return Object.freeze({
        engine,
        oar_runtime_family: null,
        connector_id: actor.connector_id,
        state: "cloud_ready",
        summary: "云端兼容 API 驱动通道（支持配置 OpenAI / DeepSeek / Claude）",
      });
    }

    const { runnerOnline, inspections } =
      ctx.getLiveRuntimeInspections(ownerActorId);
    const matched = actor.connector_id
      ? inspections.find((item) => item.connector_id === actor.connector_id)
      : undefined;

    if (runnerOnline && matched) {
      return Object.freeze({
        engine,
        oar_runtime_family: actor.oar_runtime_family,
        connector_id: actor.connector_id,
        state: matched.state,
        summary:
          matched.state === "available"
            ? `本机 Runner 在线，${matched.connector_id} (${matched.runtime_version}) 已完成原生登录并就绪`
            : `本机 Runner 在线，运行时状态：${matched.state}`,
      });
    }

    return Object.freeze({
      engine,
      oar_runtime_family: actor.oar_runtime_family,
      connector_id: actor.connector_id,
      state: runnerOnline ? "disconnected" : "device_offline",
      summary: runnerOnline
        ? `本机 Runner 在线，未检测到 ${actor.connector_id ?? "对应 OAR 运行时"}`
        : "等待本机 Runner 心跳连接（启动 pnpm start:runner 后自动上线）",
    });
  };
}

function scrubProviderTestError(raw: string, apiKey: string): string {
  let cleaned = raw;
  const trimmedKey = apiKey.trim();
  if (trimmedKey.length > 0) {
    cleaned = cleaned.split(trimmedKey).join("[REDACTED_API_KEY]");
  }
  cleaned = cleaned.replace(/\bsk-[A-Za-z0-9._-]{3,}/gi, "[REDACTED_API_KEY]");
  return redactSensitiveDiagnostics(cleaned).slice(0, 400);
}

function loginCommandHintForRuntime(family: OarRuntimeFamily | null): string {
  if (!family) return "agy login";
  return resolveOarRuntimeCatalogEntry(family)?.loginCmd ?? "agy login";
}

async function runCloudProviderConnectivityProbe(params: {
  readonly driver: CloudLlmDriver | undefined;
  readonly protocol: CloudLlmProtocol;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly apiKey: string | null;
}): Promise<CloudProviderTestResult> {
  const apiKey = params.apiKey?.trim() ?? "";
  const model = params.defaultModel.trim() || "default";
  if (apiKey.length === 0) {
    return Object.freeze({
      ok: false,
      state: "missing_api_key",
      latency_ms: 0,
      model,
      protocol: params.protocol,
      summary: "尚未配置 API Key，请先填写密钥后再测试。",
    });
  }

  let safeBaseUrl: string;
  try {
    safeBaseUrl = assertSafeProviderBaseUrl(params.baseUrl);
  } catch (err) {
    return Object.freeze({
      ok: false,
      state: "invalid_config",
      latency_ms: 0,
      model,
      protocol: params.protocol,
      summary: scrubProviderTestError(
        err instanceof Error ? err.message : "Base URL 配置无效",
        apiKey,
      ),
    });
  }

  if (!params.driver) {
    return Object.freeze({
      ok: false,
      state: "error",
      latency_ms: 0,
      model,
      protocol: params.protocol,
      summary: "当前网关未初始化云端模型驱动。",
    });
  }

  const startedAt = Date.now();
  try {
    const result = await params.driver.streamCompletion({
      protocol: params.protocol,
      baseUrl: safeBaseUrl,
      apiKey,
      model,
      systemPrompt: "You are a connectivity probe. Reply concisely with OK.",
      messages: [{ role: "user", content: "Ping. Reply with OK." }],
      timeoutMs: 10_000,
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const preview = scrubProviderTestError(
      result.fullText.trim() || "OK",
      apiKey,
    ).slice(0, 120);
    return Object.freeze({
      ok: true,
      state: "available",
      latency_ms: latencyMs,
      model: result.model || model,
      protocol: params.protocol,
      reply_preview: preview,
      summary: `连接正常（${String(latencyMs)} ms · 模型 ${result.model || model}）`,
    });
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const rawMsg = err instanceof Error ? err.message : String(err);
    return Object.freeze({
      ok: false,
      state: "error",
      latency_ms: latencyMs,
      model,
      protocol: params.protocol,
      summary: scrubProviderTestError(rawMsg, apiKey),
    });
  }
}

export async function handlePlatformRoute(
  req: PlatformRouteRequest,
  ctx: PlatformRouteContext,
): Promise<PlatformRouteResponse | null> {
  const { method, pathname, searchParams, headers, bearerToken } = req;

  if (method === "GET" && (pathname === "/healthz" || pathname === "/readyz")) {
    const dbOk = ctx.store.pingDatabase();
    return {
      status: dbOk ? 200 : 503,
      body: Object.freeze({
        status: dbOk ? "ok" : "unavailable",
        ok: dbOk,
        ready: dbOk,
        db_ok: dbOk,
        deployment_mode: ctx.store.deploymentMode,
        server_instance_id: ctx.store.cloudSync.getServerInstanceId(),
      }),
    };
  }

  if (!pathname.startsWith("/v1/platform/")) {
    return null;
  }

  // ─── Public Auth & Account Discovery Endpoints ───────────────────────────

  if (method === "GET" && pathname === "/v1/platform/auth/accounts") {
    if (!ctx.allowDevImpersonation) {
      const queryToken = searchParams.get("token")?.trim() || null;
      const cookieToken = isCookieAuthAllowedForRequest(method, headers)
        ? extractSessionCookieToken(headers["cookie"])
        : null;
      const effectiveToken = bearerToken ?? queryToken ?? cookieToken;
      if (
        effectiveToken === null ||
        !ctx.store.resolveActorBySessionToken(effectiveToken)
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          "Unauthenticated account enumeration is disabled.",
        );
      }
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Account directory enumeration is disabled in production mode.",
      );
    }
    return {
      status: 200,
      body: ctx.store.listSwitchableAccounts(),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/auth/register") {
    assertJsonContentTypeForAuth(headers, req.rawBody);
    const payload = asObject(req.body);
    if (!ctx.regions && payload.home_region !== undefined) {
      throw new BotCampApiError(API_ERROR_CODES.POLICY_VIOLATION, 409, "账号归属区与当前站点不一致。");
    }
    const handle = asOptionalString(payload["handle"]) ?? "";
    const displayName = asOptionalString(payload["display_name"]) ?? "";
    const password = parseOptionalPasswordStrict(payload);
    if (password === undefined || password.length < 6 || password.length > 256) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Password is required and must be between 6 and 256 characters.",
      );
    }
    const bio = asOptionalString(payload["bio"]);
    const roleTitle = asOptionalString(payload["role_title"]);
    const avatarHue = asOptionalNumber(payload["avatar_hue"]);
    const avatarEmoji = asOptionalString(payload["avatar_emoji"]);

    const result = await ctx.store.registerHumanAccountAsync({
      ...(typeof payload.home_region === "string" ? { home_region: payload.home_region } : {}),
      ...(typeof payload.invitation_code === "string" ? { invitation_code: payload.invitation_code } : {}),
      handle,
      display_name: displayName,
      password,
      ...(bio !== undefined ? { bio } : {}),
      ...(roleTitle !== undefined ? { role_title: roleTitle } : {}),
      ...(avatarHue !== undefined ? { avatar_hue: avatarHue } : {}),
      ...(avatarEmoji !== undefined ? { avatar_emoji: avatarEmoji } : {}),
    });

    ctx.events.publish({
      type: "profile.updated",
      actorHandle: result.actor.handle,
      targetActorIds: null,
      payload: Object.freeze({
        kind: "registered",
        actor: result.actor,
      }),
    });

    const allowSetCookie = isCookieAuthAllowedForRequest(method, headers);
    return {
      status: 201,
      ...(allowSetCookie
        ? {
            headers: Object.freeze({
              "set-cookie": buildSessionCookieHeader(
                result.session_token,
                headers,
              ),
            }),
          }
        : {}),
      body: ctx.regions ? {...result, ...ctx.regions.identity(result.actor.actor_id)} : result,
    };
  }

  if (method === "POST" && pathname === "/v1/platform/auth/login") {
    assertJsonContentTypeForAuth(headers, req.rawBody);
    const payload = asObject(req.body);
    const handle = asOptionalString(payload["handle"]) ?? "";
    const password = parseOptionalPasswordStrict(payload);
    const reservation = reserveLoginAttemptSlot(
      ctx.store,
      handle,
      headers,
      req.remoteAddress,
    );
    try {
      const result = await ctx.store.loginHumanAccountAsync({
        handle,
        ...(password !== undefined ? { password } : {}),
      });
      settleLoginAttemptSlot(reservation, "success");
      const allowSetCookie = isCookieAuthAllowedForRequest(method, headers);
      return {
        status: 200,
        ...(allowSetCookie
          ? {
              headers: Object.freeze({
                "set-cookie": buildSessionCookieHeader(
                  result.session_token,
                  headers,
                ),
              }),
            }
          : {}),
        body: ctx.regions ? {...result, ...ctx.regions.identity(result.actor.actor_id)} : result,
      };
    } catch (err) {
      if (err instanceof BotCampApiError && err.httpStatus === 401) {
        settleLoginAttemptSlot(reservation, "failure");
      } else {
        settleLoginAttemptSlot(reservation, "abort");
      }
      throw err;
    } finally {
      settleLoginAttemptSlot(reservation, "abort");
    }
  }

  if (method === "POST" && pathname === "/v1/platform/auth/logout") {
    const cookieAuthAllowed = isCookieAuthAllowedForRequest(method, headers);
    const queryToken = searchParams.get("token")?.trim() || null;
    const rawCookieToken = extractSessionCookieToken(headers["cookie"]);
    const cookieToken = cookieAuthAllowed ? rawCookieToken : null;
    const tokenToRevoke = bearerToken ?? queryToken ?? cookieToken;
    const revoked =
      tokenToRevoke !== null
        ? ctx.store.revokeSessionToken(tokenToRevoke)
        : false;
    if (tokenToRevoke !== null) {
      ctx.events.evictSubscribersBySessionToken(tokenToRevoke);
    }
    const shouldClearCookie =
      cookieAuthAllowed && (rawCookieToken !== null || revoked);
    return {
      status: 200,
      ...(shouldClearCookie
        ? {
            headers: Object.freeze({
              "set-cookie": buildClearSessionCookieHeader(headers),
            }),
          }
        : {}),
      body: Object.freeze({ ok: true, revoked }),
    };
  }

  // Public / optionally authenticated share resolution (`GET /v1/platform/shares/:token`)
  // Placed before mandatory auth so `public_read` links work anonymously while still
  // enforcing `invited_viewer` / `space_members` / `410 SHARE_REVOKED` / `410 CONTENT_REMOVED`.
  const shareResolveMatch = /^\/v1\/platform\/shares\/([^/]+)$/.exec(pathname);
  if (method === "GET" && shareResolveMatch) {
    const shareToken = decodeSegment(shareResolveMatch[1]);
    let viewer: PublicActorView | null = null;
    const queryToken = searchParams.get("token")?.trim() || null;
    const cookieToken = isCookieAuthAllowedForRequest(method, headers)
      ? extractSessionCookieToken(headers["cookie"])
      : null;
    const effectiveToken = bearerToken ?? queryToken ?? cookieToken;
    const explicitHandle =
      headers["x-actor-handle"]?.trim() ||
      searchParams.get("handle")?.trim() ||
      null;
    if (effectiveToken !== null || explicitHandle !== null) {
      viewer = resolvePlatformActor({
        ctx,
        headers,
        bearerToken,
        searchParams,
        method,
      });
    }
    const viewerSpaceIds = viewer
      ? ctx.store.listThreadsForActor(viewer.actor_id).map((t) => t.thread_id)
      : undefined;
    const resolved = ctx.store.governance.resolveControlledShare({
      share_token: shareToken,
      viewer_actor_id: viewer?.actor_id ?? null,
      ...(viewerSpaceIds !== undefined ? { viewer_space_ids: viewerSpaceIds } : {}),
    });
    return { status: 200, body: resolved };
  }

  // Public / optionally authenticated reusable template preview (`GET /v1/platform/templates/:templateId`)
  const templatePreviewMatch = /^\/v1\/platform\/templates\/([^/]+)$/.exec(
    pathname,
  );
  if (method === "GET" && templatePreviewMatch) {
    const templateId = decodeSegment(templatePreviewMatch[1]);
    return {
      status: 200,
      body: ctx.store.previewReusableTemplate(templateId),
    };
  }

  // ─── Zero-Login External Guest Public AI Intake Gatekeeper (`/v1/platform/public-intake/*`) ──
  // Mounted BEFORE mandatory `resolvePlatformActor` so anonymous external guests work with zero auth token
  // even when `allowDevImpersonation: false` in production mode.
  if (pathname.startsWith("/v1/platform/public-intake/")) {
    const landingMatch = /^\/v1\/platform\/public-intake\/([^/]+)$/.exec(
      pathname,
    );
    if (method === "GET" && landingMatch) {
      const slug = decodeSegment(landingMatch[1]);
      const rawPreview = (searchParams.get("preview") ?? "")
        .trim()
        .toLowerCase();
      const isPreview = rawPreview === "1" || rawPreview === "true";
      return {
        status: 200,
        body: ctx.store.getPublicIntakeGuestLanding(slug, {
          preview: isPreview,
        }),
      };
    }

    const startSessionMatch =
      /^\/v1\/platform\/public-intake\/([^/]+)\/sessions$/.exec(pathname);
    if (method === "POST" && startSessionMatch) {
      const slug = decodeSegment(startSessionMatch[1]);
      const payload = asObject(req.body);
      const guestDisplayName = asStrictOptionalString(
        payload["guest_display_name"],
        "guest_display_name",
      );
      const initialMessage = asStrictOptionalString(
        payload["initial_message"],
        "initial_message",
      );
      const created = ctx.store.startPublicIntakeGuestSession({
        slug,
        ...(guestDisplayName !== undefined ? { guestDisplayName } : {}),
        ...(initialMessage !== undefined ? { initialMessage } : {}),
      });
      const finalResponse =
        initialMessage && initialMessage.trim().length > 0
          ? await maybePolishPublicIntakeTurnWithCloudLlm(
              ctx,
              slug,
              created.response,
            )
          : created.response;
      ctx.events.publish({
        type: "screening.session.updated",
        actorHandle: created.hostHandle,
        targetActorIds: Object.freeze([created.hostActorId]),
        payload: Object.freeze({
          action: "public_intake_started",
          intake_session_id: finalResponse.intake_session_id,
          slug,
        }),
      });
      return {
        status: 201,
        body: finalResponse,
      };
    }

    const resumeSessionMatch =
      /^\/v1\/platform\/public-intake\/([^/]+)\/sessions\/([^/]+)$/.exec(
        pathname,
      );
    if (method === "GET" && resumeSessionMatch) {
      const slug = decodeSegment(resumeSessionMatch[1]);
      const sessionId = decodeSegment(resumeSessionMatch[2]);
      const guestToken =
        headers["x-guest-token"]?.trim() ||
        searchParams.get("t")?.trim() ||
        undefined;
      return {
        status: 200,
        body: ctx.store.resumePublicIntakeGuestSession({
          slug,
          sessionId,
          guestToken,
        }),
      };
    }

    const sendMsgMatch =
      /^\/v1\/platform\/public-intake\/([^/]+)\/sessions\/([^/]+)\/messages$/.exec(
        pathname,
      );
    if (method === "POST" && sendMsgMatch) {
      const slug = decodeSegment(sendMsgMatch[1]);
      const sessionId = decodeSegment(sendMsgMatch[2]);
      const payload = asObject(req.body);
      const bodyText = asStrictOptionalString(payload["body"], "body") ?? "";
      const clientMessageId = asStrictOptionalString(
        payload["client_message_id"],
        "client_message_id",
      );
      const guestToken = headers["x-guest-token"];
      const turn = ctx.store.sendPublicIntakeGuestMessage({
        slug,
        sessionId,
        guestToken,
        body: bodyText,
        ...(clientMessageId !== undefined ? { clientMessageId } : {}),
      });
      const finalResponse = await maybePolishPublicIntakeTurnWithCloudLlm(
        ctx,
        slug,
        turn.response,
      );
      ctx.events.publish({
        type: "screening.session.updated",
        actorHandle: turn.hostHandle,
        targetActorIds: Object.freeze([turn.hostActorId]),
        payload: Object.freeze({
          action: "public_intake_turn",
          intake_session_id: finalResponse.intake_session_id,
          intake_phase: finalResponse.intake_phase,
          slug,
        }),
      });
      return {
        status: 200,
        body: finalResponse,
      };
    }

    const submitMatch =
      /^\/v1\/platform\/public-intake\/([^/]+)\/sessions\/([^/]+)\/submit$/.exec(
        pathname,
      );
    if (method === "POST" && submitMatch) {
      const slug = decodeSegment(submitMatch[1]);
      const sessionId = decodeSegment(submitMatch[2]);
      const payload = asObject(req.body);
      const guestDisplayName =
        asStrictOptionalString(
          payload["guest_display_name"],
          "guest_display_name",
        ) ?? "";
      const guestOrg = asStrictOptionalString(payload["guest_org"], "guest_org");
      const rawContactKind =
        asStrictOptionalString(payload["contact_kind"], "contact_kind") ?? "";
      if (
        rawContactKind !== "wechat" &&
        rawContactKind !== "email" &&
        rawContactKind !== "phone"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "contact_kind": expected "wechat", "email", or "phone".',
        );
      }
      const contactKind: PublicIntakeGuestContactKind = rawContactKind;
      const contactValue =
        asStrictOptionalString(payload["contact_value"], "contact_value") ?? "";
      const finalNote = asStrictOptionalString(
        payload["final_note"],
        "final_note",
      );
      const rawIntakeTrack = asStrictOptionalString(
        payload["intake_track"],
        "intake_track",
      );
      let intakeTrack: PublicIntakeTrack | undefined;
      if (rawIntakeTrack !== undefined) {
        if (
          rawIntakeTrack !== "consultative" &&
          rawIntakeTrack !== "vip_fast_track" &&
          rawIntakeTrack !== "paid_discovery"
        ) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            'Invalid "intake_track": expected "consultative", "vip_fast_track", or "paid_discovery".',
          );
        }
        intakeTrack = rawIntakeTrack;
      }
      const preferredContactWindow = asStrictOptionalString(
        payload["preferred_contact_window"],
        "preferred_contact_window",
      );
      const budgetStatusNote = asStrictOptionalString(
        payload["budget_status_note"],
        "budget_status_note",
      );
      const allowPeerOverflowReferral = asStrictOptionalBoolean(
        payload["allow_peer_overflow_referral"],
        "allow_peer_overflow_referral",
      );
      const guestToken =
        headers["x-guest-token"]?.trim() ||
        searchParams.get("t")?.trim() ||
        undefined;

      const submitted = ctx.store.submitPublicIntakeGuestContact({
        slug,
        sessionId,
        guestToken,
        input: {
          guest_display_name: guestDisplayName,
          ...(guestOrg !== undefined ? { guest_org: guestOrg } : {}),
          contact_kind: contactKind,
          contact_value: contactValue,
          ...(finalNote !== undefined ? { final_note: finalNote } : {}),
          ...(intakeTrack !== undefined ? { intake_track: intakeTrack } : {}),
          ...(preferredContactWindow !== undefined
            ? { preferred_contact_window: preferredContactWindow }
            : {}),
          ...(budgetStatusNote !== undefined
            ? { budget_status_note: budgetStatusNote }
            : {}),
          ...(allowPeerOverflowReferral !== undefined
            ? { allow_peer_overflow_referral: allowPeerOverflowReferral }
            : {}),
        },
      });
      ctx.events.publish({
        type: "screening.session.updated",
        actorHandle: submitted.hostHandle,
        targetActorIds: Object.freeze([submitted.hostActorId]),
        payload: Object.freeze({
          action: "public_intake_submitted",
          intake_session_id: submitted.response.intake_session_id,
          slug,
        }),
      });
      return {
        status: 200,
        body: submitted.response,
      };
    }

    const receiptMatch =
      /^\/v1\/platform\/public-intake\/([^/]+)\/sessions\/([^/]+)\/receipt$/.exec(
        pathname,
      );
    if (method === "GET" && receiptMatch) {
      const slug = decodeSegment(receiptMatch[1]);
      const sessionId = decodeSegment(receiptMatch[2]);
      const guestToken =
        headers["x-guest-token"]?.trim() ||
        searchParams.get("t")?.trim() ||
        undefined;
      return {
        status: 200,
        body: ctx.store.getPublicIntakeGuestReceipt({
          slug,
          sessionId,
          guestToken,
        }),
      };
    }

    throw new BotCampApiError(
      API_ERROR_CODES.NOT_FOUND,
      404,
      `Unknown public intake route "${method} ${pathname}".`,
    );
  }

  // ─── Zero-Login External Client Scope & Quote Acceptance (`/v1/platform/public-acceptance/*`) ──
  // Mounted BEFORE mandatory `resolvePlatformActor` so anonymous external clients can review & sign
  // deliverables with SHA-256 version binding, zero host execution privilege, and zero local path leakage.
  if (pathname.startsWith("/v1/platform/public-acceptance/")) {
    const landingMatch = /^\/v1\/platform\/public-acceptance\/([^/]+)$/.exec(
      pathname,
    );
    if (method === "GET" && landingMatch) {
      const token = decodeSegment(landingMatch[1]);
      return {
        status: 200,
        body: ctx.store.getPublicClientAcceptanceLanding(token),
      };
    }

    const decisionMatch =
      /^\/v1\/platform\/public-acceptance\/([^/]+)\/decision$/.exec(pathname);
    if (method === "POST" && decisionMatch) {
      const token = decodeSegment(decisionMatch[1]);
      const payload = asObject(req.body);
      const rawDecision =
        asStrictOptionalString(payload["decision"], "decision") ?? "";
      if (
        rawDecision !== "accept_scope" &&
        rawDecision !== "request_revision"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "decision": expected "accept_scope" or "request_revision".',
        );
      }
      const rawExpectedRevision = payload["expected_revision"];
      if (
        typeof rawExpectedRevision !== "number" ||
        !Number.isSafeInteger(rawExpectedRevision) ||
        rawExpectedRevision < 1
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "expected_revision": expected a positive integer.',
        );
      }
      const expectedContentSha256 =
        asStrictOptionalString(
          payload["expected_content_sha256"],
          "expected_content_sha256",
        ) ?? "";
      const signerName =
        asStrictOptionalString(payload["signer_name"], "signer_name") ?? "";
      const signerOrg = asStrictOptionalString(
        payload["signer_org"],
        "signer_org",
      );
      const signerContact =
        asStrictOptionalString(payload["signer_contact"], "signer_contact") ??
        "";
      const note = asStrictOptionalString(payload["note"], "note");
      const selectedTierId = asStrictOptionalNullableString(
        payload["selected_tier_id"],
        "selected_tier_id",
      );
      const selectedAddonIds = asStrictStringArray(
        payload["selected_addon_ids"],
        "selected_addon_ids",
      );

      const submitted = ctx.store.submitPublicClientAcceptanceDecision({
        token,
        input: {
          decision: rawDecision,
          expected_revision: rawExpectedRevision,
          expected_content_sha256: expectedContentSha256,
          signer_name: signerName,
          ...(signerOrg !== undefined ? { signer_org: signerOrg } : {}),
          signer_contact: signerContact,
          ...(note !== undefined ? { note } : {}),
          ...(selectedTierId !== undefined
            ? { selected_tier_id: selectedTierId }
            : {}),
          ...(selectedAddonIds !== undefined
            ? { selected_addon_ids: selectedAddonIds }
            : {}),
        },
      });

      if (submitted.threadMessage && submitted.threadId) {
        ctx.events.publish({
          type: "im.message.created",
          actorHandle: submitted.threadMessage.sender.handle,
          targetActorIds: submitted.threadMemberActorIds,
          payload: Object.freeze({
            thread_id: submitted.threadId,
            message: submitted.threadMessage,
          }),
        });
        ctx.events.publish({
          type: "im.thread.updated",
          actorHandle: submitted.threadMessage.sender.handle,
          targetActorIds: submitted.threadMemberActorIds,
          payload: Object.freeze({
            thread_id: submitted.threadId,
            last_message_seq: submitted.threadMessage.seq,
            last_message_at: submitted.threadMessage.created_at,
            reason: "client_revision_requested",
          }),
        });
      }

      ctx.events.publish({
        type: "workspace.task.updated",
        actorHandle: submitted.hostHandle,
        targetActorIds: Object.freeze([submitted.hostActorId]),
        payload: Object.freeze({
          action:
            rawDecision === "accept_scope"
              ? "client_scope_accepted"
              : "client_revision_requested",
          task: submitted.task,
          acceptance_state: submitted.response.acceptance_state,
        }),
      });

      return {
        status: 200,
        body: submitted.response,
      };
    }

    const changeOrderDecisionMatch =
      /^\/v1\/platform\/public-acceptance\/([^/]+)\/change-orders\/([^/]+)\/decision$/.exec(
        pathname,
      );
    if (method === "POST" && changeOrderDecisionMatch) {
      const token = decodeSegment(changeOrderDecisionMatch[1]);
      const changeOrderId = decodeSegment(changeOrderDecisionMatch[2]);
      const payload = asObject(req.body);
      const rawDecision =
        asStrictOptionalString(payload["decision"], "decision") ?? "";
      if (
        rawDecision !== "accept_change_order" &&
        rawDecision !== "decline_change_order"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "decision": expected "accept_change_order" or "decline_change_order".',
        );
      }
      const expectedContentSha256 =
        asStrictOptionalString(
          payload["expected_content_sha256"],
          "expected_content_sha256",
        ) ?? "";
      const signerName =
        asStrictOptionalString(payload["signer_name"], "signer_name") ?? "";
      const signerOrg = asStrictOptionalString(
        payload["signer_org"],
        "signer_org",
      );
      const signerContact =
        asStrictOptionalString(payload["signer_contact"], "signer_contact") ??
        "";
      const note = asStrictOptionalString(payload["note"], "note");

      const submitted = ctx.store.submitPublicChangeOrderDecision({
        token,
        changeOrderId,
        input: {
          decision: rawDecision,
          expected_content_sha256: expectedContentSha256,
          signer_name: signerName,
          ...(signerOrg !== undefined ? { signer_org: signerOrg } : {}),
          signer_contact: signerContact,
          ...(note !== undefined ? { note } : {}),
        },
      });

      ctx.events.publish({
        type: "workspace.task.updated",
        actorHandle: submitted.hostHandle,
        targetActorIds: Object.freeze([submitted.hostActorId]),
        payload: Object.freeze({
          action:
            rawDecision === "accept_change_order"
              ? "change_order_accepted"
              : "change_order_declined",
          task: submitted.task,
          change_order: submitted.response.change_order,
        }),
      });

      return {
        status: 200,
        body: submitted.response,
      };
    }

    const milestoneActionMatch =
      /^\/v1\/platform\/public-acceptance\/([^/]+)\/milestones\/([^/]+)\/action$/.exec(
        pathname,
      );
    if (method === "POST" && milestoneActionMatch) {
      const token = decodeSegment(milestoneActionMatch[1]);
      const milestoneId = decodeSegment(milestoneActionMatch[2]);
      const payload = asObject(req.body);
      const rawAction =
        asStrictOptionalString(payload["action"], "action") ?? "";
      if (
        rawAction !== "accept_stage_delivery" &&
        rawAction !== "submit_payment_proof"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "action": expected "accept_stage_delivery" or "submit_payment_proof".',
        );
      }
      const actorName = asStrictOptionalString(
        payload["actor_name"],
        "actor_name",
      );
      const paymentChannel = parseOptionalMilestonePaymentChannel(
        payload["payment_channel"],
      );
      const paymentReference = asStrictOptionalString(
        payload["payment_reference"],
        "payment_reference",
      );
      const note = asStrictOptionalString(payload["note"], "note");

      const expectedPreview = asStrictOptionalString(
        payload["expected_preview_sha256"],
        "expected_preview_sha256",
      );
      const submitted = ctx.store.submitPublicDealMilestoneAction({
        token,
        milestoneId,
        input: {
          action: rawAction,
          ...(expectedPreview !== undefined ? { expected_preview_sha256: expectedPreview } : {}),
          ...(actorName !== undefined ? { actor_name: actorName } : {}),
          ...(paymentChannel !== undefined
            ? { payment_channel: paymentChannel }
            : {}),
          ...(paymentReference !== undefined
            ? { payment_reference: paymentReference }
            : {}),
          ...(note !== undefined ? { note } : {}),
        },
      });

      ctx.events.publish({
        type: "workspace.task.updated",
        actorHandle: submitted.hostHandle,
        targetActorIds: Object.freeze([submitted.hostActorId]),
        payload: Object.freeze({
          action: "deal_milestone_client_action",
          task: submitted.task,
          milestone: submitted.response.milestone,
        }),
      });

      return {
        status: 200,
        body: submitted.response,
      };
    }

    const escrowDownloadMatch =
      /^\/v1\/platform\/public-acceptance\/([^/]+)\/escrow-assets\/([^/]+)\/download$/.exec(
        pathname,
      );
    if (method === "GET" && escrowDownloadMatch) {
      const token = decodeSegment(escrowDownloadMatch[1]);
      const assetId = decodeSegment(escrowDownloadMatch[2]);
      try {
        return {
          status: 200,
          body: ctx.store.downloadPublicEscrowAsset({
            token,
            assetId,
          }),
        };
      } catch (err) {
        if (err instanceof BotCampApiError && err.httpStatus === 402) {
          const baseOrigin = deriveRequestApiBaseUrl(headers) ?? "";
          let challenge: ReturnType<
            typeof ctx.store.a2a.settlement.buildEscrowChallenge
          > | null = null;
          try {
            challenge = ctx.store.a2a.settlement.buildEscrowChallenge(
              assetId,
              baseOrigin,
            );
          } catch {
            // Keep null when challenge cannot be built
          }
          const correlationId =
            headers["x-correlation-id"] ?? "corr_default_v1";
          const env = err.toEnvelope(correlationId);
          return {
            status: 402,
            body: Object.freeze({
              ...env,
              ...(challenge
                ? { challenge, escrow_challenge: challenge }
                : {}),
            }),
          };
        }
        throw err;
      }
    }

    throw new BotCampApiError(
      API_ERROR_CODES.NOT_FOUND,
      404,
      `Unknown public client acceptance route "${method} ${pathname}".`,
    );
  }

  // Non-streaming snapshot fallback if `/v1/platform/events` is invoked via dispatch()
  // Handled before standard resolvePlatformActor so single-use `?ticket=st_*` works identically to live SSE.
  if (method === "GET" && pathname === "/v1/platform/events") {
    const sseTicket = searchParams.get("ticket")?.trim() || null;
    const sseActor =
      sseTicket !== null
        ? (() => {
            const consumed = ctx.store.consumeSseTicket(sseTicket);
            if (!consumed) {
              throw new BotCampApiError(
                API_ERROR_CODES.UNAUTHORIZED,
                401,
                "Invalid, expired, or already used SSE ticket.",
              );
            }
            return consumed;
          })()
        : resolvePlatformActor({
            ctx,
            headers,
            bearerToken,
            searchParams,
            method,
          });

    const sinceSeq = parseSseSinceSeqParam(headers, searchParams);
    const lastEpoch = searchParams.get("last_epoch")?.trim() || null;
    const negotiation = ctx.events.computeSseNegotiation({
      ...(sinceSeq !== undefined ? { sinceSeq } : {}),
      lastEpoch,
    });
    const missedEvents =
      negotiation.requestedSinceSeq !== null && !negotiation.resetRequired
        ? ctx.events.getEventsSince(
            negotiation.requestedSinceSeq,
            sseActor.actor_id,
            {
              isBlockedBetween: (actorA, actorB) =>
                ctx.store.isBlockedEitherDirection(actorA, actorB),
              resolveActorIdByHandle: (handle) =>
                ctx.store.resolveActorByHandle(handle)?.actor_id ?? null,
              canAccessThread: (tid, aid) =>
                ctx.store.canActorAccessThreadForSse(tid, aid),
            },
          )
        : [];
    const welcome: PlatformRealtimeEvent = Object.freeze({
      id: "conn_snapshot",
      seq: negotiation.latestSeq,
      type: "connected",
      timestamp: new Date().toISOString(),
      actor_handle: sseActor.handle,
      payload: Object.freeze({
        handle: sseActor.handle,
        seq: negotiation.latestSeq,
        latest_seq: negotiation.latestSeq,
        server_epoch: ctx.events.getServerEpoch(),
        history_floor: negotiation.historyFloor,
        reset_required: negotiation.resetRequired,
      }),
    });
    const frames = [
      formatSseFrame(welcome, { omitId: missedEvents.length > 0 }),
    ];
    for (const evt of missedEvents) {
      frames.push(formatSseFrame(evt));
    }
    return {
      status: 200,
      contentType: "text/event-stream; charset=utf-8",
      headers: Object.freeze({
        "cache-control": "no-cache, no-transform",
      }),
      body: frames.join(""),
    };
  }

  // ─── All remaining /v1/platform/* routes require an authenticated actor ──

  const me = resolvePlatformActor({
    ctx,
    headers,
    bearerToken,
    searchParams,
    method,
  });

  if (((pathname === "/v1/platform/region" || pathname === "/v1/platform/region/sync")
      && (method === "GET" || method === "POST")) ||
      (pathname === "/v1/platform/region/messages" && method === "GET")) {
    if (!ctx.regions) throw new BotCampApiError(API_ERROR_CODES.NOT_FOUND,404,"未启用跨区协作。");
    if (me.kind !== "human" || searchParams.has("token")) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"请使用本人登录的客户端。");
    }
    if (method === "POST") assertJsonContentTypeForAuth(headers,req.rawBody);
    const input = method === "GET" ? undefined : asObject(req.body);
    const limit = searchParams.get("limit");
    const result = pathname === "/v1/platform/region/messages"
      ? ctx.regions.messages(me.actor_id, searchParams.get("projectId") ?? "", searchParams.get("before") ?? undefined,
        limit === null ? undefined : /^\d{1,3}$/.test(limit) ? Number(limit) : NaN)
      : pathname === "/v1/platform/region/sync"
        ? await ctx.regions.sync(me.actor_id, searchParams.get("cursor") ?? undefined, input)
        : await ctx.regions.request(me.actor_id, input);
    // A search may have awaited the other region while this session was revoked.
    const current = resolvePlatformActor({ctx, headers, bearerToken, searchParams, method});
    if (current.actor_id !== me.actor_id) {
      throw new BotCampApiError(API_ERROR_CODES.UNAUTHORIZED,401,"登录已改变，请重新登录。");
    }
    return {status:200,headers:{"cache-control":"private, no-store"},body:result};
  }

  function specialists() {
    const token=resolvePlatformSessionToken({method,headers,bearerToken,searchParams});
    if (me.kind!=="human" || searchParams.size || !token)
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"需要本人登录会话。");
    assertJsonContentTypeForAuth(headers,req.rawBody);
    return specialistService(ctx.store,me.actor_id,ctx.cloudLlmDriver,
      ()=>ctx.store.resolveActorBySessionToken(token)?.actor_id===me.actor_id);
  }
  if (pathname==="/v1/platform/specialists" && method==="POST") {
    const body=await specialists().request(asObject(req.body));
    return {status:200,headers:{"cache-control":"private, no-store"},body};
  }

  if ((pathname === "/v1/platform/privacy" || pathname === "/v1/platform/privacy/assistant") && method === "POST") {
    const token = resolvePlatformSessionToken({method,headers,bearerToken,searchParams});
    if (me.kind !== "human" || searchParams.size || !token || ctx.store.resolveActorBySessionToken(token)?.actor_id !== me.actor_id)
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"需要本人登录会话。");
    assertJsonContentTypeForAuth(headers,req.rawBody);
    const body = privacyRequest(ctx.store,me.actor_id,asObject(req.body),pathname.endsWith("/assistant"));
    return {status:200,headers:{"cache-control":"private, no-store"},body};
  }

  if ((pathname === "/v1/platform/personal-agent" || pathname === "/v1/platform/mobile-notify" ||
       pathname === "/v1/platform/memory-sync") && method === "POST") {
    const token = resolvePlatformSessionToken({method,headers,bearerToken,searchParams});
    if (me.kind !== "human" || searchParams.size || !token || ctx.store.resolveActorBySessionToken(token)?.actor_id !== me.actor_id)
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"需要本人登录会话。");
    assertJsonContentTypeForAuth(headers,req.rawBody);
    const input = asObject(req.body);
    const body = pathname === "/v1/platform/personal-agent"
      ? {...botRankFor(ctx.store).personal(me.actor_id,input),remoteEnabled:mobileRemoteEnabled(ctx.store)}
      : pathname === "/v1/platform/memory-sync"
        ? botRankFor(ctx.store).memorySync(me.actor_id,input)
        : mobileNotifyFor(ctx.store).request(me.actor_id,input,token);
    return {status:200,headers:{"cache-control":"private, no-store"},body};
  }

  if ((pathname === "/v1/platform/botrank" || pathname === "/v1/platform/botrank/assistant") && method === "POST") {
    const token=resolvePlatformSessionToken({method,headers,bearerToken,searchParams});
    if (me.kind !== "human" || searchParams.size || !token || ctx.store.resolveActorBySessionToken(token)?.actor_id !== me.actor_id) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"需要有效的个人会话。");
    }
    assertJsonContentTypeForAuth(headers,req.rawBody);
    const current = () => ctx.store.resolveActorBySessionToken(token)?.actor_id === me.actor_id;
    const action=asObject(req.body);
    const body = await botRankFor(ctx.store).request(me.actor_id,action,current,pathname.endsWith("/assistant"));
    if (!current()) throw new BotCampApiError(API_ERROR_CODES.UNAUTHORIZED,401,"登录已改变，请重新登录。");
    if(action["kind"]==="list" && action["circleId"]===undefined && !pathname.endsWith("/assistant"))
      ctx.store.notices.matches(me.actor_id,body);
    return {status:200, headers:{"cache-control":"private, no-store"},body};
  }

  if (pathname === "/v1/platform/circle-hub" && method === "POST") {
    if (me.kind !== "human" || searchParams.has("token")) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "请使用本人登录的客户端。");
    }
    assertJsonContentTypeForAuth(headers, req.rawBody);
    const body = await ctx.store.circleHubRequest(me.actor_id, asObject(req.body));
    if (resolvePlatformActor({ctx, headers, bearerToken, searchParams, method}).actor_id !== me.actor_id) {
      throw new BotCampApiError(API_ERROR_CODES.UNAUTHORIZED,401,"登录已改变，请重新登录。");
    }
    return {status:200, headers:{"cache-control":"private, no-store"},body};
  }

  const scopedCollaboration = pathname === "/v1/platform/collaboration/circle";
  if ((pathname === "/v1/platform/collaboration" || scopedCollaboration) &&
      (method === "GET" || method === "POST")) {
    if (me.kind !== "human") {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_EXTERNAL_COLLABORATION, 403, "需要本人账号。");
    }
    const circleId = searchParams.get("circleId")?.trim();
    if (scopedCollaboration || circleId !== undefined) {
      if (!circleId || circleId.length > 120 || searchParams.getAll("circleId").length !== 1) {
        throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "请指定一个有效的圈子。");
      }
      if (searchParams.has("token")) {
        throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "请使用本人登录的客户端。");
      }
      if (method === "POST") assertJsonContentTypeForAuth(headers, req.rawBody);
    }
    const service = collaborationFor(ctx.store);
    if (method === "POST") service.act(me.actor_id, asObject(req.body), circleId);
    return {
      status: 200,
      headers: { "cache-control": "private, no-store" },
      body: method === "GET" && searchParams.get("view") === "links"
        ? service.links(me.actor_id, circleId)
        : service.home(me.actor_id, searchParams.get("cursor") ?? undefined, circleId),
    };
  }

  if (pathname.startsWith("/v1/platform/a2a/")) {
    const qsSuffix = searchParams.toString();
    const routeUrl = new URL(
      `http://botcamp.local${pathname}${qsSuffix ? `?${qsSuffix}` : ""}`,
    );
    const a2aHandled = ctx.store.a2a.tryHandlePlatformA2ARoute({
      method,
      url: routeUrl,
      actorId: me.actor_id,
      body: req.body,
      callerIpKey:
        req.remoteAddress ||
        headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
        "local",
    });
    if (a2aHandled !== null) {
      return a2aHandled;
    }
  }

  if (method === "POST" && pathname === "/v1/platform/auth/sse-ticket") {
    const currentSessionToken = resolvePlatformSessionToken({
      method,
      headers,
      bearerToken,
      searchParams,
    });
    return {
      status: 200,
      body: ctx.store.issueSseTicket(me.actor_id, currentSessionToken),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/auth/password") {
    const payload = asObject(req.body);
    let currentPassword: string | undefined;
    if (
      Object.prototype.hasOwnProperty.call(payload, "current_password") &&
      payload["current_password"] !== undefined &&
      payload["current_password"] !== null
    ) {
      if (typeof payload["current_password"] !== "string") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "current_password": expected a string.',
        );
      }
      currentPassword = payload["current_password"];
    }
    if (typeof payload["new_password"] !== "string") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid "new_password": expected a string.',
      );
    }
    const newPassword = payload["new_password"];
    const currentSessionToken = resolvePlatformSessionToken({
      method,
      headers,
      bearerToken,
      searchParams,
    });

    const result = await ctx.store.changePasswordAsync({
      actorId: me.actor_id,
      ...(currentPassword !== undefined ? { currentPassword } : {}),
      newPassword,
      currentSessionToken,
    });
    ctx.events.evictSubscribersForActorExceptSession(
      me.actor_id,
      currentSessionToken,
    );
    return { status: 200, body: result };
  }

  if (method === "POST" && pathname === "/v1/platform/auth/logout-all") {
    const result = ctx.store.revokeAllSessionsForActor(me.actor_id);
    ctx.events.evictSubscribersForActor(me.actor_id);
    const allowClearCookie = isCookieAuthAllowedForRequest(method, headers);
    return {
      status: 200,
      ...(allowClearCookie
        ? {
            headers: Object.freeze({
              "set-cookie": buildClearSessionCookieHeader(headers),
            }),
          }
        : {}),
      body: result,
    };
  }

  // ─── Self Profile ────────────────────────────────────────────────────────

  if (method === "GET" && pathname === "/v1/platform/auth/me") {
    return {
      status: 200,
      body: Object.freeze({ actor: ctx.store.getMe(me.actor_id), ...(ctx.regions ? ctx.regions.identity(me.actor_id) : {}) }),
    };
  }

  if (
    method === "PATCH" &&
    (pathname === "/v1/platform/auth/me" ||
      pathname === "/v1/platform/profiles/me")
  ) {
    const payload = asObject(req.body);
    const displayName = asOptionalString(payload["display_name"]);
    const bio = asOptionalString(payload["bio"]);
    const roleTitle = asOptionalString(payload["role_title"]);
    const avatarHue = asOptionalNumber(payload["avatar_hue"]);
    const avatarEmoji = asOptionalString(payload["avatar_emoji"]);
    const rawOnline = asOptionalString(payload["online_state"]);
    const onlineState: OnlineState | undefined =
      rawOnline === "online" ||
      rawOnline === "offline" ||
      rawOnline === "busy"
        ? rawOnline
        : undefined;

    let gatekeeper: ActorGatekeeperPatchInput | null | undefined;
    if (Object.prototype.hasOwnProperty.call(payload, "gatekeeper")) {
      const rawGk = payload["gatekeeper"];
      if (rawGk === null) {
        gatekeeper = null;
      } else if (typeof rawGk === "object" && !Array.isArray(rawGk)) {
        const gkObj = rawGk as Record<string, unknown>;
        const enabled = asOptionalBoolean(gkObj["enabled"]);
        const welcomeTip = asOptionalString(gkObj["welcome_tip"]);
        const rules = asOptionalString(gkObj["rules"]);
        const botHandle =
          gkObj["bot_handle"] === null
            ? null
            : asOptionalString(gkObj["bot_handle"]);
        gatekeeper = {
          ...(enabled !== undefined ? { enabled } : {}),
          ...(botHandle !== undefined ? { bot_handle: botHandle } : {}),
          ...(welcomeTip !== undefined ? { welcome_tip: welcomeTip } : {}),
          ...(rules !== undefined ? { rules } : {}),
        };
      } else {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "gatekeeper" configuration: expected an object or null.',
        );
      }
    }

    const updated = ctx.store.updateMyProfile(me.actor_id, {
      ...(displayName !== undefined ? { display_name: displayName } : {}),
      ...(bio !== undefined ? { bio } : {}),
      ...(roleTitle !== undefined ? { role_title: roleTitle } : {}),
      ...(avatarHue !== undefined ? { avatar_hue: avatarHue } : {}),
      ...(avatarEmoji !== undefined ? { avatar_emoji: avatarEmoji } : {}),
      ...(onlineState !== undefined ? { online_state: onlineState } : {}),
      ...(gatekeeper !== undefined ? { gatekeeper } : {}),
    });

    ctx.events.publish({
      type: "profile.updated",
      actorHandle: updated.handle,
      targetActorIds: null,
      payload: Object.freeze({ kind: "updated", actor: updated }),
    });

    if (updated.gatekeeper?.enabled && updated.kind === "human") {
      ctx.events.publish({
        type: "onboarding.updated",
        actorHandle: updated.handle,
        targetActorIds: Object.freeze([updated.actor_id]),
        payload: Object.freeze({
          action: "gatekeeper_enabled",
          state: ctx.store.getOnboardingState(updated.actor_id),
        }),
      });
    }

    return { status: 200, body: Object.freeze({ actor: updated }) };
  }

  // ─── Profiles & Social Graph ─────────────────────────────────────────────

  if (method === "GET" && pathname === "/v1/platform/profiles") {
    const rawKind = searchParams.get("kind");
    const kind: "all" | "human" | "bot" =
      rawKind === "human" || rawKind === "bot" ? rawKind : "all";
    const q = searchParams.get("q") ?? undefined;
    const rawLimit = searchParams.get("limit");
    const limit =
      rawLimit && /^\d+$/.test(rawLimit)
        ? Number.parseInt(rawLimit, 10)
        : undefined;
    const following = searchParams.get("following") === "1";
    const after = following && searchParams.get("after");
    const items = ctx.store.listProfiles({
      viewerActorId: me.actor_id,
      kind,
      following,
      ...(after ? { after } : {}),
      ...(q !== undefined ? { q } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
    return buildConditionalJsonResponse(
      Object.freeze({ items }),
      headers["if-none-match"],
      me.actor_id,
    );
  }

  const followMatch =
    /^\/v1\/platform\/profiles\/([^/]+)\/(follow|unfollow)$/.exec(pathname);
  if (method === "POST" && followMatch) {
    const targetHandle = decodeSegment(followMatch[1]);
    const action = followMatch[2] as "follow" | "unfollow";
    const result =
      action === "follow"
        ? ctx.store.followProfile(me.actor_id, targetHandle)
        : ctx.store.unfollowProfile(me.actor_id, targetHandle);

    ctx.events.publish({
      type: "profile.updated",
      actorHandle: me.handle,
      senderActorId: me.actor_id,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        kind: action,
        follower_handle: me.handle,
        target_handle: result.handle,
        followers_count: result.followers_count,
      }),
    });

    return { status: 200, body: result };
  }

  const profileInquireMatch = /^\/v1\/platform\/profiles\/([^/]+)\/inquire$/.exec(
    pathname,
  );
  if (method === "POST" && profileInquireMatch) {
    const targetHandle = decodeSegment(profileInquireMatch[1]);
    const payload = asObject(req.body);
    const rawInitialMessage = asStrictOptionalNullableString(
      payload["initial_message"],
      "initial_message",
    );
    const initialMessage =
      rawInitialMessage === null ? undefined : rawInitialMessage;
    const rawClientMsgId = asStrictOptionalNullableString(
      payload["client_message_id"],
      "client_message_id",
    );
    const idempotencyKey =
      headers["idempotency-key"]?.trim() ||
      (typeof rawClientMsgId === "string" ? rawClientMsgId.trim() : "") ||
      undefined;

    const res = ctx.store.inquireUserProfile({
      targetHandle,
      applicantActorId: me.actor_id,
      ...(initialMessage !== undefined ? { initialMessage } : {}),
      ...(idempotencyKey ? { clientMessageId: idempotencyKey } : {}),
    });

    if (res.created) {
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          thread_kind: res.thread.thread_kind,
          reason: res.session ? "screening_created" : "created",
        }),
      });
      if (res.welcomeMessage) {
        ctx.events.publish({
          type: "im.message.created",
          actorHandle: res.welcomeMessage.sender.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            message: res.welcomeMessage,
          }),
        });
      }
      if (res.session) {
        const fullSession = res.hostSession ?? res.session;
        ctx.events.publish({
          type: "screening.session.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            action: "created",
            session: res.session,
          }),
          transformForSubscriber: (subscriberActorId) =>
            Object.freeze({
              action: "created",
              session: ctx.store.redactScreeningSessionForViewer(
                fullSession,
                subscriberActorId,
              ),
            }),
        });
        const asstBot = res.session.assistant_bot;
        ctx.campActivityTracker?.setBotActivity({
          botActorId: asstBot.actor_id,
          botHandle: asstBot.handle,
          zone: "tea_patio",
          activityKind: "screening",
          bubbleText: `正在初筛接待驿站热情接待 ${res.session.applicant.display_name} ${asstBot.villager?.catchphrase ?? ""}`.trim(),
          activeThreadId: res.thread.thread_id,
          ttlMs: 30_000,
          reason: "screening_created",
        });
      }
    }

    if (res.initialMessageRecord && !res.initialMessageDeduplicated) {
      ctx.events.publish({
        type: "im.message.created",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          message: res.initialMessageRecord,
        }),
      });
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          last_message_seq: res.initialMessageRecord.seq,
          last_message_at: res.initialMessageRecord.created_at,
          reason: "new_message",
        }),
      });
      ctx.orchestrator?.onHumanThreadMessage({
        threadId: res.thread.thread_id,
        message: res.initialMessageRecord,
      });
    }

    return {
      status: res.created ? 201 : 200,
      body: Object.freeze({
        session: res.session,
        thread: res.thread,
        created: res.created,
      }),
    };
  }

  const profileDetailMatch = /^\/v1\/platform\/profiles\/([^/]+)$/.exec(
    pathname,
  );
  if (method === "GET" && profileDetailMatch) {
    const rawHandle = decodeSegment(profileDetailMatch[1]);
    const handle = rawHandle.toLowerCase() === "me" ? me.handle : rawHandle;
    const detail = ctx.store.getProfileDetail({
      handle,
      viewerActorId: me.actor_id,
      botRuntimeStatusResolver: buildBotRuntimeStatusResolver(ctx, me.actor_id),
    });
    return { status: 200, body: detail };
  }

  // ─── Telegram-Grade IM Threads & Messages ────────────────────────────────

  if (method === "GET" && pathname === "/v1/platform/im/threads") {
    const mainId = me.kind === "human" ? ctx.store.projectReviews.main(me.actor_id)?.actor_id : null;
    const threads = ctx.store.listThreadsForActor(me.actor_id).map((thread) =>
      Object.freeze({
        ...thread,
        ...(mainId && !thread.is_agent_task && thread.thread_kind === "direct" &&
          thread.peer_actor?.actor_id === mainId ? { is_main_agent_dm: true } : {}),
        active_typers: ctx.events.getActiveTypers(
          thread.thread_id,
          me.actor_id,
          (a, b) => ctx.store.isBlockedEitherDirection(a, b),
        ),
      }),
    );
    return {
      status: 200,
      body: Object.freeze({ items: Object.freeze(threads) }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/im/threads") {
    const payload = asObject(req.body);
    const rawThreadKindVal =
      payload["thread_kind"] !== undefined
        ? payload["thread_kind"]
        : payload["kind"];
    if (
      rawThreadKindVal !== undefined &&
      typeof rawThreadKindVal !== "string"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid "thread_kind": must be "direct", "group", or "channel".',
      );
    }
    const rawKind =
      typeof rawThreadKindVal === "string"
        ? rawThreadKindVal.trim()
        : undefined;
    if (
      rawKind !== undefined &&
      rawKind !== "direct" &&
      rawKind !== "group" &&
      rawKind !== "channel"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        rawKind === "saved"
          ? 'Cannot create a "saved" thread via POST /v1/platform/im/threads; use GET /v1/platform/im/saved instead.'
          : `Unsupported "thread_kind" "${rawKind}": must be "direct", "group", or "channel".`,
      );
    }
    const targetHandle = asOptionalString(payload["target_handle"]);

    if (rawKind === "direct" || (!rawKind && targetHandle !== undefined)) {
      if (!targetHandle || targetHandle.trim().length === 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Creating a direct chat requires a non-empty "target_handle".',
        );
      }
      const res = ctx.store.createOrGetDirectThread(me.actor_id, targetHandle);
      if (res.created) {
        ctx.events.publish({
          type: "im.thread.updated",
          actorHandle: me.handle,
          senderActorId: me.actor_id,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            thread_kind: res.thread.thread_kind,
            reason: "created",
          }),
        });
      }
      return {
        status: res.created ? 201 : 200,
        body: Object.freeze({ thread: res.thread, created: res.created }),
      };
    }

    if (rawKind === "channel") {
      const title = asOptionalString(payload["title"]) ?? "";
      if (
        payload["handle"] !== undefined &&
        typeof payload["handle"] !== "string"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "handle": must be a string.',
        );
      }
      const handle = asOptionalString(payload["handle"]);
      const description = asOptionalString(payload["description"]);
      const isPublic = asStrictOptionalBoolean(
        payload["is_public"],
        "is_public",
      );
      const avatarHue = asOptionalNumber(payload["avatar_hue"]);
      const avatarEmoji = asOptionalString(payload["avatar_emoji"]);

      const res = ctx.store.createChannelThread({
        creatorActorId: me.actor_id,
        title,
        ...(handle !== undefined ? { handle } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(isPublic !== undefined ? { isPublic } : {}),
        ...(avatarHue !== undefined ? { avatarHue } : {}),
        ...(avatarEmoji !== undefined ? { avatarEmoji } : {}),
      });
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        senderActorId: me.actor_id,
        targetActorIds: res.thread.is_public ? null : res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          thread_kind: "channel",
          reason: "created",
        }),
      });
      return {
        status: 201,
        body: Object.freeze({ thread: res.thread, created: true }),
      };
    }

    // Default / "group"
    const title = asOptionalString(payload["title"]) ?? "";
    const description = asOptionalString(payload["description"]);
    const memberHandles = asStringArray(payload["member_handles"]);
    const workspaceLabel = asOptionalString(payload["workspace_label"]);
    const rawSourceProjectDir = payload["source_project_dir"];
    if (
      rawSourceProjectDir !== undefined &&
      rawSourceProjectDir !== null &&
      typeof rawSourceProjectDir !== "string"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid "source_project_dir": must be a string or null.',
      );
    }
    const sourceProjectDir =
      rawSourceProjectDir === undefined ? undefined : rawSourceProjectDir;
    const avatarHue = asOptionalNumber(payload["avatar_hue"]);
    const avatarEmoji = asOptionalString(payload["avatar_emoji"]);

    const clientThreadId = payload["client_thread_id"];
    if (clientThreadId !== undefined && typeof clientThreadId !== "string") {
      throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "Invalid client_thread_id.");
    }
    const res = ctx.store.createGroupThread({
      creatorActorId: me.actor_id,
      ...(clientThreadId !== undefined ? { clientThreadId } : {}),
      title,
      ...(description !== undefined ? { description } : {}),
      ...(memberHandles !== undefined ? { memberHandles } : {}),
      ...(workspaceLabel !== undefined ? { workspaceLabel } : {}),
      ...(sourceProjectDir !== undefined ? { sourceProjectDir } : {}),
      ...(avatarHue !== undefined ? { avatarHue } : {}),
      ...(avatarEmoji !== undefined ? { avatarEmoji } : {}),
    });
    if (!res.created) return { status: 200, body: Object.freeze(res) };

    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: me.handle,
      senderActorId: me.actor_id,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: res.thread.thread_id,
        thread_kind: "group",
        title: res.thread.title,
        reason: "created",
      }),
    });
    ctx.events.publish({
      type: "im.message.created",
      actorHandle: me.handle,
      senderActorId: me.actor_id,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: res.thread.thread_id,
        message: res.systemMessage,
      }),
    });

    return {
      status: 201,
      body: Object.freeze({
        thread: res.thread,
        created: true,
        system_message: res.systemMessage,
      }),
    };
  }

  const threadPrefsMatch =
    /^\/v1\/platform\/im\/threads\/([^/]+)(?:\/settings)?$/.exec(pathname);
  if (method === "PATCH" && threadPrefsMatch) {
    const threadId = decodeSegment(threadPrefsMatch[1]);
    const payload = asObject(req.body);
    const pinned = asStrictOptionalBoolean(payload["pinned"], "pinned");
    const muted = asStrictOptionalBoolean(payload["muted"], "muted");
    const isPublic = asStrictOptionalBoolean(payload["is_public"], "is_public");

    let channelHandle: string | undefined;
    if (Object.prototype.hasOwnProperty.call(payload, "handle")) {
      const rawHandle = payload["handle"];
      if (typeof rawHandle !== "string") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "handle": must be a non-empty string.',
        );
      }
      channelHandle = rawHandle;
    }

    let ownerHandle: string | undefined;
    if (Object.prototype.hasOwnProperty.call(payload, "owner_handle")) {
      const rawOwner = payload["owner_handle"];
      if (typeof rawOwner !== "string" || rawOwner.trim().length === 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "owner_handle": must be a non-empty member handle string.',
        );
      }
      ownerHandle = rawOwner;
    }

    const rawBotMode = payload["bot_mode"];
    let botMode: PlatformThreadBotMode | undefined;
    if (rawBotMode !== undefined) {
      if (rawBotMode !== "smart" && rawBotMode !== "mention_only") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "bot_mode": must be "smart" or "mention_only".',
        );
      }
      botMode = rawBotMode;
    }

    const hasSourceProjectDir = Object.prototype.hasOwnProperty.call(
      payload,
      "source_project_dir",
    );
    let sourceProjectDir: string | null | undefined;
    if (hasSourceProjectDir) {
      const rawDir = payload["source_project_dir"];
      if (rawDir !== null && typeof rawDir !== "string") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "source_project_dir": must be an absolute path string or null.',
        );
      }
      sourceProjectDir = rawDir;
    }

    const rawCollabMode = payload["collab_mode"];
    let collabMode: PlatformThreadCollabMode | undefined;
    if (rawCollabMode !== undefined) {
      if (rawCollabMode !== "off" && rawCollabMode !== "auto_review") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "collab_mode": must be "off" or "auto_review".',
        );
      }
      collabMode = rawCollabMode;
    }

    const hasReviewerBotHandle = Object.prototype.hasOwnProperty.call(
      payload,
      "reviewer_bot_handle",
    );
    let reviewerBotHandle: string | null | undefined;
    if (hasReviewerBotHandle) {
      const rawRev = payload["reviewer_bot_handle"];
      if (rawRev !== null && typeof rawRev !== "string") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "reviewer_bot_handle": must be a Bot handle string or null.',
        );
      }
      reviewerBotHandle = rawRev;
    }

    const hasSharedThreadSettingsChange =
      botMode !== undefined ||
      hasSourceProjectDir ||
      collabMode !== undefined ||
      hasReviewerBotHandle ||
      isPublic !== undefined ||
      channelHandle !== undefined ||
      ownerHandle !== undefined;

    // Validate and commit preferences + shared thread settings atomically in a single transaction
    const settingsRes = ctx.store.updateThreadSettings(threadId, me.actor_id, {
      ...(pinned !== undefined ? { pinned } : {}),
      ...(muted !== undefined ? { muted } : {}),
      ...(botMode !== undefined ? { bot_mode: botMode } : {}),
      ...(collabMode !== undefined ? { collab_mode: collabMode } : {}),
      ...(hasReviewerBotHandle
        ? {
            reviewer_bot_handle: reviewerBotHandle ?? null,
            hasReviewerBotHandle: true,
          }
        : {}),
      ...(hasSourceProjectDir
        ? {
            source_project_dir: sourceProjectDir ?? null,
            hasSourceProjectDir: true,
          }
        : {}),
      ...(isPublic !== undefined ? { is_public: isPublic } : {}),
      ...(channelHandle !== undefined ? { handle: channelHandle } : {}),
      ...(ownerHandle !== undefined ? { owner_handle: ownerHandle } : {}),
    });

    if (hasSharedThreadSettingsChange) {
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        senderActorId: me.actor_id,
        targetActorIds: settingsRes.memberActorIds,
        payload: Object.freeze({
          thread_id: threadId,
          ...(botMode !== undefined ? { bot_mode: botMode } : {}),
          ...(collabMode !== undefined ? { collab_mode: collabMode } : {}),
          ...(hasReviewerBotHandle
            ? { reviewer_bot_handle: settingsRes.thread.reviewer_bot_handle }
            : {}),
          ...(hasSourceProjectDir
            ? { source_project_dir: settingsRes.thread.source_project_dir }
            : {}),
          ...(isPublic !== undefined
            ? { is_public: settingsRes.thread.is_public }
            : {}),
          ...(channelHandle !== undefined
            ? { handle: settingsRes.thread.handle }
            : {}),
          ...(ownerHandle !== undefined
            ? { authority_owner_handle: settingsRes.thread.authority_owner_handle }
            : {}),
          reason:
            ownerHandle !== undefined
              ? "owner_transferred"
              : isPublic !== undefined || channelHandle !== undefined
                ? "channel_settings_updated"
                : hasSourceProjectDir
                  ? "source_project_dir_updated"
                  : collabMode !== undefined || hasReviewerBotHandle
                    ? "collab_mode_updated"
                    : "bot_mode_updated",
        }),
      });
    }

    return { status: 200, body: Object.freeze({ thread: settingsRes.thread }) };
  }

  const threadMembersMatch =
    /^\/v1\/platform\/im\/threads\/([^/]+)\/members$/.exec(pathname);
  if (method === "POST" && threadMembersMatch) {
    const threadId = decodeSegment(threadMembersMatch[1]);
    const payload = asObject(req.body);
    const singleHandle = asOptionalString(payload["handle"]);
    const listHandles =
      asStringArray(payload["handles"]) ??
      asStringArray(payload["member_handles"]);
    const handles: string[] = [];
    if (singleHandle && singleHandle.trim().length > 0) {
      handles.push(singleHandle.trim());
    }
    if (listHandles) {
      for (const h of listHandles) {
        if (!handles.includes(h)) {
          handles.push(h);
        }
      }
    }

    const res = ctx.store.addMembersToThread({
      threadId,
      actorId: me.actor_id,
      handles,
    });

    if (res.systemMessage) {
      ctx.events.publish({
        type: "im.message.created",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: threadId,
          message: res.systemMessage,
        }),
      });
    }
    if (res.addedHandles.length > 0) {
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: threadId,
          reason: "members_added",
          added_handles: res.addedHandles,
        }),
      });
    }

    return {
      status: 200,
      body: Object.freeze({
        thread: res.thread,
        added_handles: res.addedHandles,
        system_message: res.systemMessage,
      }),
    };
  }

  const threadMemberRemoveMatch =
    /^\/v1\/platform\/im\/threads\/([^/]+)\/members\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && threadMemberRemoveMatch) {
    const threadId = decodeSegment(threadMemberRemoveMatch[1]);
    const targetRef = decodeSegment(threadMemberRemoveMatch[2]);
    const payload = asObject(req.body);
    const reason = asOptionalString(payload["reason"]);

    const res = ctx.store.removeMemberFromThread({
      threadId,
      actorId: me.actor_id,
      targetHandleOrActorId: targetRef,
      ...(reason !== undefined ? { reason } : {}),
    });

    // Notify ONLY remaining authorized members — the revoked actor receives ZERO future SSE frames for this thread!
    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: me.handle,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: threadId,
        reason: "member_revoked",
        removed_handle: res.removed_actor.handle,
      }),
    });

    return {
      status: 200,
      body: Object.freeze({
        ok: true,
        thread: res.thread,
        removed_actor: res.removed_actor,
        revoked_grants_count: res.revoked_grants_count,
      }),
    };
  }

  if (method === "PATCH" && threadMemberRemoveMatch) {
    const threadId = decodeSegment(threadMemberRemoveMatch[1]);
    const targetRef = decodeSegment(threadMemberRemoveMatch[2]);
    const payload = asObject(req.body);
    const rawRole = payload["role"];
    if (
      rawRole !== "owner" &&
      rawRole !== "admin" &&
      rawRole !== "member" &&
      rawRole !== "subscriber"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid "role": must be "owner", "admin", "member", or "subscriber".',
      );
    }

    const res = ctx.store.updateThreadMemberRole({
      threadId,
      actorId: me.actor_id,
      targetHandleOrActorId: targetRef,
      role: rawRole,
    });

    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: me.handle,
      senderActorId: me.actor_id,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: threadId,
        reason: rawRole === "owner" ? "owner_transferred" : "member_role_updated",
        target_handle: res.target_actor.handle,
        role: res.role,
        authority_owner_handle: res.thread.authority_owner_handle,
      }),
    });

    return {
      status: 200,
      body: Object.freeze({
        ok: true,
        thread: res.thread,
        target_actor: res.target_actor,
        role: res.role,
      }),
    };
  }

  const threadSubscribeMatch =
    /^\/v1\/platform\/im\/threads\/([^/]+)\/(?:subscribe|join)$/.exec(pathname);
  if (method === "POST" && threadSubscribeMatch) {
    const threadId = decodeSegment(threadSubscribeMatch[1]);
    const res = ctx.store.addMembersToThread({
      threadId,
      actorId: me.actor_id,
      handles: [me.handle],
      selfSubscribeOnly: true,
    });
    return {
      status: 200,
      body: Object.freeze({ thread: res.thread, subscribed: true }),
    };
  }

  const draftPath = "/v1/platform/post-drafts";
  if ((method === "GET" && pathname === draftPath) ||
      (method === "POST" && (pathname === draftPath || pathname === draftPath + "/assistant"))) {
    const token = resolvePlatformSessionToken({method,headers,bearerToken,searchParams});
    if (!token || me.kind !== "human" || searchParams.size ||
        ctx.store.resolveActorBySessionToken(token)?.actor_id !== me.actor_id)
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"请使用本人登录会话。");
    if (method === "POST") assertJsonContentTypeForAuth(headers,req.rawBody);
    const body = postDraftRequest(ctx.store,me.actor_id,method === "GET" ? {kind:"list"} : asObject(req.body),
      ctx.cliMemoryService,pathname !== draftPath);
    if ("post" in body && !body.replayed) {
      ctx.events.publish({
        type:"social.post.created", actorHandle:me.handle,
        targetActorIds:ctx.store.distribution.isPostStewardFiltered(body.post.post_id) ? [me.actor_id] :
          ctx.store.getSocialPostEventTargetActorIdsByPostId(body.post.post_id),
        payload:{post:body.post},
      });
    }
    return {status:200,headers:{"cache-control":"private, no-store"},body};
  }

  const questionPath = "/v1/platform/visitor-questions";
  if (method === "POST" && (pathname === questionPath || pathname === questionPath + "/assistant")) {
    const token = resolvePlatformSessionToken({method, headers, bearerToken, searchParams});
    if (me.kind !== "human" || !token || searchParams.size)
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "请使用本人登录会话。");
    assertJsonContentTypeForAuth(headers, req.rawBody);
    const body = await visitorQuestions(ctx.store, me.actor_id, asObject(req.body), pathname !== questionPath,
      () => ctx.store.resolveActorBySessionToken(token)?.actor_id === me.actor_id, ctx.cloudLlmDriver);
    return {status: 200, headers: {"cache-control": "private, no-store"}, body};
  }

  const recordsPath = "/v1/platform/collaboration-records";
  if (method === "POST" && (pathname === recordsPath || pathname === recordsPath + "/assistant")) {
    const token = resolvePlatformSessionToken({method, headers, bearerToken, searchParams});
    if (me.kind !== "human" || !token || searchParams.size ||
        ctx.store.resolveActorBySessionToken(token)?.actor_id !== me.actor_id) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "请使用本人登录会话。");
    }
    assertJsonContentTypeForAuth(headers, req.rawBody);
    // An invalid selection must never be coerced to the owner's full list.
    if (!req.body || Array.isArray(req.body) || typeof req.body !== "object") {
      throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "请检查查询条件。");
    }
    const body = collaborationRecords(ctx.store, me.actor_id, asObject(req.body), pathname !== recordsPath);
    return {status: 200, headers: {"cache-control": "private, no-store"}, body};
  }

  const portfolio = /^\/v1\/platform\/portfolio\/([\w-]+)$/.exec(pathname);
  if (ctx.store.inbox.enabled && (portfolio || pathname==="/v1/platform/runner/unpair") && (method==="GET" || method==="POST")) {
    const token=resolvePlatformSessionToken({method,headers,bearerToken,searchParams});
    if(!token || me.kind!=="human" || searchParams.size || ctx.store.resolveActorBySessionToken(token)?.actor_id!==me.actor_id)
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"请使用本人会话。");
    if(method==="POST")assertJsonContentTypeForAuth(headers,req.rawBody);
    if(portfolio){
      botRankFor(ctx.store);
      const owner=portfolio[1]??"";
      const profile=memberProfile(ctx.store,me.actor_id,owner,method==="POST"?asObject(req.body):undefined);
      return {status:200,headers:{"cache-control":"private, no-store"},body:questionPortfolio(ctx.store,me.actor_id,owner,profile)};
    }
    const id=asOptionalString(asObject(req.body)["device_id"]);
    if(method!=="POST" || !id || !ctx.revokeOwnedDevice || !ctx.store.v55Execution.listDevices(me.actor_id).some(d=>d.device_id===id))
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"只能断开自己的电脑。");
    return {status:200,body:{revoked:ctx.revokeOwnedDevice(id).revoked}};
  }

  if (ctx.store.inbox.enabled && pathname==="/v1/platform/im/inbox" && (method==="GET" || method==="POST")) {
    const token=resolvePlatformSessionToken({method,headers,bearerToken,searchParams});
    if (!token || searchParams.size || me.kind!=="human" || ctx.store.resolveActorBySessionToken(token)?.actor_id!==me.actor_id)
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"请使用本人登录会话。");
    if(method==="POST")assertJsonContentTypeForAuth(headers,req.rawBody);
    return {status:200,headers:{"cache-control":"private, no-store"},body:method==="GET"?ctx.store.inbox.state(me.actor_id):ctx.store.inboxAction(me.actor_id,asObject(req.body))};
  }

  const forwardPath = "/v1/platform/im/forward-artifact";
  if (method === "POST" && (pathname === forwardPath || pathname === forwardPath + "/assistant")) {
    const token = resolvePlatformSessionToken({method, headers, bearerToken, searchParams});
    if (!token || searchParams.size || me.kind !== "human" ||
        ctx.store.resolveActorBySessionToken(token)?.actor_id !== me.actor_id) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "请使用本人登录会话。");
    }
    assertJsonContentTypeForAuth(headers, req.rawBody);
    const result = forwardArtifact(ctx.store, me.actor_id, asObject(req.body), pathname !== forwardPath);
    const responseHeaders = {"cache-control": "private, no-store"};
    if (!("message" in result)) return {status: 200, headers: responseHeaders, body: result};
    const {message, deduplicated} = result;
    if (!deduplicated) {
      const threadId = message.thread_id;
      const targets = ctx.store.filterNonBlockedTargetActorIds(me.actor_id, result.memberActorIds, threadId);
      const delivery = {actorHandle: me.handle, senderActorId: me.actor_id, threadId, targetActorIds: targets};
      ctx.events.publish({...delivery, type: "im.message.created", payload: {thread_id: threadId, message}});
      ctx.events.publish({...delivery, type: "im.thread.updated", payload: {
        thread_id: threadId, last_message_seq: message.seq, last_message_at: message.created_at, reason: "new_message",
      }});
    }
    return {status: 201, headers: responseHeaders, body: {message, deduplicated}};
  }

  if (pathname === "/v1/platform/im/main-agent" && method === "POST") {
    const bot = ctx.store.projectReviews.main(me.actor_id);
    if (me.kind !== "human" || !bot) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "请先在设置中选择可用的主 Agent。");
    }
    const input = asObject(req.body);
    const task = Object.keys(input).length ? {
      clientThreadId: asOptionalString(input["client_thread_id"]) ?? "",
      title: asOptionalString(input["title"]) ?? "",
    } : undefined;
    return { status: 200, body: { thread: ctx.store.createOrGetDirectThread(me.actor_id, bot.handle, task).thread } };
  }

  if(pathname==="/v1/platform/im/notice-settings" && (method==="GET"||method==="POST")){
    const token=resolvePlatformSessionToken({method,headers,bearerToken,searchParams});
    if(me.kind!=="human" || !token || searchParams.size || ctx.store.resolveActorBySessionToken(token)?.actor_id!==me.actor_id)
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"请使用本人登录会话。");
    if(method==="POST")assertJsonContentTypeForAuth(headers,req.rawBody);
    return {status:200,headers:{"cache-control":"private, no-store"},
      body:method==="POST"?ctx.store.notices.settings(me.actor_id,asObject(req.body)):ctx.store.notices.current(me.actor_id)};
  }

  if (pathname === "/v1/platform/im/assistant-requests" && (method === "GET" || method === "POST")) {
    const token = resolvePlatformSessionToken({method, headers, bearerToken, searchParams});
    if (me.kind !== "human" || !token || ctx.store.resolveActorBySessionToken(token)?.actor_id !== me.actor_id ||
        (method === "POST" && searchParams.size))
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "请使用本人登录会话。");
    const service = ctx.store.projectReviews.assistantRequests;
    if (method === "POST") assertJsonContentTypeForAuth(headers, req.rawBody);
    return {status:200, headers:{"cache-control":"private, no-store"}, body: method === "GET"
      ? service.list(me.actor_id, searchParams) : service.decide(me.actor_id, asObject(req.body))};
  }

  const consentPath = "/v1/platform/im/review-consent";
  if ((pathname === "/v1/platform/im/project-reviews" || pathname === consentPath) && (method === "GET" || method === "POST")) {
    const token = resolvePlatformSessionToken({method, headers, bearerToken, searchParams});
    if (me.kind !== "human" || searchParams.size || !token || ctx.store.resolveActorBySessionToken(token)?.actor_id !== me.actor_id) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "请使用本人登录会话管理项目授权。");
    }
    const service = ctx.store.projectReviews;
    if (pathname === consentPath) {
      if (method !== "POST" || !ctx.orchestrator) throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "请使用在线任务服务。");
      assertJsonContentTypeForAuth(headers, req.rawBody);
      const input = asObject(req.body);
      const owner = me.actor_id;
      const action = input["action"];
      if (action === "cancel_recovery") {
        const stopped = service.recovery.cancel(owner, String(input["task_id"]), asOptionalString(input["message_id"]) ?? undefined);
        if (!stopped) throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"无法取消这次核对。");
        return {status:200,body:{settled:stopped.settled}};
      }
      if (action === "status") {
        return {status: 200, body: {consent: service.consents.forMessage(owner, String(input["message_id"])) ?? null}};
      }
      const consent_id = asOptionalString(input["consent_id"]);
      if (!consent_id || (action !== "allow" && action !== "decline" && action !== "revoke") ||
          Object.keys(input).some(k => !["consent_id", "action", ...(action === "allow" ? ["limit_reads"] : [])].includes(k))) {
        throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "请核对本次请求和额度。");
      }
      const {message, taskId, resume, draft} = service.consents.decide(owner, action === "allow"
        ? {action, consent_id, limit_reads: asOptionalNumber(input["limit_reads"]) ?? 0} : {action, consent_id});
      if (action === "revoke") ctx.orchestrator.reconcileReviews();
      if (resume) ctx.orchestrator.onHumanThreadMessage({
        message, threadId: message.thread_id, existingTaskId: taskId, ...(draft ? {privateDraft: draft} : {}),
      });
      ctx.orchestrator.publishReviewConsent(owner, taskId);
      return {status: 200, body: {consent: service.consents.forMessage(owner, message.message_id)}};
    }
    if (method === "POST") {
      assertJsonContentTypeForAuth(headers, req.rawBody);
      const input = asObject(req.body);
      const field = (key: string) => asOptionalString(input[key])?.trim() ?? "";
      if (input["action"] === "revoke") service.revoke(me.actor_id, field("grant_id"));
      else if (input["action"] === "grant") service.set(me.actor_id, field("main_id"), field("bot_id"),
        field("device_id"), normalizeAndValidateSourceProjectDir(field("directory")) ?? "", field("expires_at"));
      else throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "未知的授权操作。");
    }
    return { status: 200, body: service.settings(me.actor_id) };
  }

  if (pathname === "/v1/platform/im/draft-agent") {
    if (method === "GET") return { status: 200, body: ctx.store.draftAgents(me.actor_id) };
    if (method === "POST") {
      const botId = asOptionalString(asObject(req.body)["bot_actor_id"]) ?? "";
      return { status: 200, body: { thread: ctx.store.openDraftAgent(me.actor_id, botId) } };
    }
  }

  const draftBodyMatch = /^\/v1\/platform\/im\/threads\/([^/]+)\/draft-body$/.exec(pathname);
  if (draftBodyMatch && method === "POST") {
    const input = asObject(req.body);
    const body = ctx.store.draftBody({
      ownerId: me.actor_id, threadId: decodeSegment(draftBodyMatch[1]),
      sourceThreadId: asOptionalString(input["source_thread_id"]) ?? "",
      sourceId: asOptionalString(input["forwarded_message_id"]) ?? "",
      sourceUpdatedAt: asOptionalString(input["source_updated_at"]) ?? "",
      botId: asOptionalString(input["bot_actor_id"]) ?? "",
      previousId: asOptionalString(input["reply_id"]) ?? null,
    }, input["version"] === undefined ? 0 : Number(input["version"]));
    return { status: 200, body: { body } };
  }

  if (pathname === "/v1/platform/im/main-agent/timeline" && method === "POST") {
    const token=resolvePlatformSessionToken({method,headers,bearerToken,searchParams});
    if (!token || searchParams.size || me.kind!=="human" || ctx.store.resolveActorBySessionToken(token)?.actor_id!==me.actor_id)
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"需要本人登录会话。");
    assertJsonContentTypeForAuth(headers,req.rawBody);
    return {status:200,headers:{"cache-control":"private, no-store"},
      body:timelineRequest(ctx.store,me.actor_id,asObject(req.body))};
  }

  const threadMessagesMatch =
    /^\/v1\/platform\/im\/threads\/([^/]+)\/messages$/.exec(pathname);
  const mainTurn = pathname === "/v1/platform/im/main-agent/turn" && method === "POST";
  if (threadMessagesMatch || mainTurn) {
    // Quoted feedback is a private turn, never a fallback IM, task or forwarded message.
    const input = asObject(req.body);
    if (method === "POST" && "post_id" in input && (!mainTurn || searchParams.size)) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "请在主 Agent 私聊中引用原帖。");
    }
    const recommendationId = asOptionalString(input["recommendation_id"]);
    const plainFeedback = () => Object.keys(input).every(k =>
      ["body","client_message_id","recommendation_id",mainTurn ? "main_id" : "main_agent"].includes(k));
    if (method === "POST" && "recommendation_id" in input &&
        ((!mainTurn && input["main_agent"] !== true) || me.kind !== "human" ||
          !recommendationId?.trim() || recommendationId.length > 128 || !asOptionalString(input["body"])?.trim() || !plainFeedback())) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"请直接在主 Agent 私聊中说明推荐反馈。");
    }
    const main = mainTurn ? ctx.store.projectReviews.main(me.actor_id) : null;
    let threadId: string;
    if (mainTurn) {
      const token=resolvePlatformSessionToken({method,headers,bearerToken,searchParams});
      assertJsonContentTypeForAuth(headers,req.rawBody);
      if (!token || ctx.store.resolveActorBySessionToken(token)?.actor_id!==me.actor_id ||
          !main || me.kind !== "human" || main.actor_id !== input["main_id"] ||
          ("confirm_thread_id" in input && ("task_title" in input || "task_thread_id" in input)) ||
          ("attachments" in input && (!Array.isArray(input["attachments"]) || "draft_source" in input)) ||
          !asOptionalString(input["client_message_id"])?.trim() || !asOptionalString(input["body"])?.trim() ||
          ("task_thread_id" in input && "task_title" in input) ||
          ("draft_source" in input && !("reply_to_message_id" in input)) ||
          ("reply_to_message_id" in input && (!("task_thread_id" in input) ||
            !asOptionalString(input["reply_to_message_id"])?.trim())) ||
          Object.keys(input).some(k => !["main_id", "client_message_id", "body", "post_id", "recommendation_id", "task_thread_id", "task_title", "reply_to_message_id", "draft_source", "attachments", "confirm_thread_id"].includes(k))) {
        throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "请核对主 Agent 和消息内容。");
      }
      if ("post_id" in input) {
        const body = await discussPost(ctx.store, me.actor_id, main.actor_id, input,
          () => ctx.store.resolveActorBySessionToken(token)?.actor_id === me.actor_id, ctx.cloudLlmDriver);
        return {status: 200, headers: {"cache-control": "private, no-store"}, body};
      }
      if (!("task_thread_id" in input) && !("task_title" in input)) {
        const text = String(input["body"]);
        const lookup = recommendationId || isRecommendationFeedbackTurn(text) || introductionCommand(text) || preferencePlan(text,[])
          ? null : lookupArtifacts(ctx.store, me.actor_id, text);
        if (lookup) return { status: 200, body: lookup };
      }
      if (searchParams.has("lookup_only")) {
        throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "请提供查找稿件的请求。");
      }
      if ("task_thread_id" in input) {
        threadId = asOptionalString(input["task_thread_id"]) ?? "";
        const task = ctx.store.getThreadSummaryForActor(threadId, me.actor_id);
        const legacy = task.thread_kind==="group" && input["draft_source"] && task.members.some(m=>m.actor_id===main.actor_id)
          && new AgentTimeline(ctx.store,me.actor_id,main.actor_id).read().rooms.some(r=>r.thread.thread_id===threadId);
        if (!legacy && (!task.is_agent_task || task.peer_actor?.actor_id !== main.actor_id)) {
          throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "只能继续本人和当前主 Agent 的私人任务。");
        }
      } else {
        threadId = ctx.store.createOrGetDirectThread(me.actor_id, main.handle, "task_title" in input ? {
          clientThreadId: String(input["client_message_id"]).trim(),
          title: asOptionalString(input["task_title"]) ?? "",
        } : undefined).thread.thread_id;
      }
    } else {
      threadId = decodeSegment(threadMessagesMatch?.[1] ?? "");
    }

    if (method === "GET") {
      const rawLimit = searchParams.get("limit");
      const rawAfter = searchParams.get("after_seq");
      const rawBefore = searchParams.get("before_seq");
      const limit =
        rawLimit && /^\d+$/.test(rawLimit)
          ? Number.parseInt(rawLimit, 10)
          : undefined;
      const afterSeq =
        rawAfter && /^\d+$/.test(rawAfter)
          ? Number.parseInt(rawAfter, 10)
          : undefined;
      const beforeSeq =
        rawBefore && /^\d+$/.test(rawBefore)
          ? Number.parseInt(rawBefore, 10)
          : undefined;

      const data = ctx.store.listThreadMessages({
        threadId,
        viewerActorId: me.actor_id,
        ...(limit !== undefined ? { limit } : {}),
        ...(afterSeq !== undefined ? { afterSeq } : {}),
        ...(beforeSeq !== undefined ? { beforeSeq } : {}),
      });
      return {
        status: 200,
        headers: { "cache-control": "private, no-store" },
        body: Object.freeze({
          ...data,
          active_typers: ctx.events.getActiveTypers(
            threadId,
            me.actor_id,
            (a, b) => ctx.store.isBlockedEitherDirection(a, b),
          ),
        }),
      };
    }

    if (method === "POST") {
      assertGroupWritable(ctx.store.getDatabaseHandle(),threadId);
      const payload = asObject(req.body);
      const body = asOptionalString(payload["body"]) ?? "";
      let replyToMessageId =
        asOptionalString(payload["reply_to_message_id"]) ?? null;
      const forwardedPostId =
        asOptionalString(payload["forwarded_post_id"]) ?? null;
      const forwardedMessageId =
        asOptionalString(payload["forwarded_message_id"]) ?? null;
      const taskId = asOptionalString(payload["task_id"]) ?? null;
      const collabExecutionMode = parseCollabExecutionModeStrict(payload);
      const headerIdempotencyKey = headers["idempotency-key"]?.trim() || null;
      const bodyIdempotencyKey =
        asOptionalString(payload["idempotency_key"])?.trim() || null;
      const bodyClientMsgId =
        asOptionalString(payload["client_message_id"])?.trim() || null;
      const effectiveIdempotencyKey =
        headerIdempotencyKey ?? bodyIdempotencyKey ?? bodyClientMsgId;
      const clientMessageId = bodyClientMsgId ?? effectiveIdempotencyKey;

      if (collabExecutionMode && collabExecutionMode !== "single" &&
          ctx.store.getThreadSummaryForActor(threadId, me.actor_id).is_agent_task) {
        throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "私人任务由主 Agent 安排分工。");
      }
      let timingInference:TimingInference|undefined;
      if (payload["main_agent"] === true || mainTurn) {
        const current = ctx.store.projectReviews.main(me.actor_id);
        const thread = ctx.store.getThreadSummaryForActor(threadId, me.actor_id);
        const legacy=mainTurn && thread.thread_kind==="group" && payload["draft_source"];
        if (!current || (recommendationId && thread.is_agent_task) ||
            (!legacy && (thread.thread_kind !== "direct" || thread.peer_actor?.actor_id !== current.actor_id))) {
          throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "主 Agent 已变更，请重新发起任务。");
        }
        if (!legacy && me.kind === "human" && !thread.is_agent_task && !replyToMessageId && !forwardedPostId &&
            !forwardedMessageId && !taskId && !payload["private_draft"] && !payload["draft_source"] &&
            (!payload["attachments"] || (Array.isArray(payload["attachments"]) && !payload["attachments"].length))) {
          const assistant = !recommendationId && !payload["confirm_thread_id"] && assistantIntent(body);
          if (assistant && clientMessageId) {
            const token = resolvePlatformSessionToken({method, headers, bearerToken, searchParams});
            if (searchParams.size || !token || ctx.store.resolveActorBySessionToken(token)?.actor_id !== me.actor_id)
              throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "请使用本人登录会话。");
            assertJsonContentTypeForAuth(headers, req.rawBody);
            return {status:200, headers:{"cache-control":"private, no-store"},
              body:ctx.store.projectReviews.assistantRequests.open(me.actor_id, current.actor_id, threadId,
                clientMessageId, body, assistant, mainTurn ? payload : undefined)};
          }
          const feedback = !!recommendationId || isRecommendationFeedbackTurn(body);
          const preferenceIntent=feedback ? null : preferencePlan(body,[]);
          const adjustMeeting=preferenceIntent?.status==="ignored" &&
            (/提醒|提前.+(?:分钟|小时|天)/u.test(body) || ctx.store.notices.hasMeeting(me.actor_id));
          const introduction=introductionCommand(body);
          if (feedback || introduction || (preferenceIntent && !adjustMeeting)) {
            const token=resolvePlatformSessionToken({method,headers,bearerToken,searchParams});
            if (searchParams.size || !token || ctx.store.resolveActorBySessionToken(token)?.actor_id!==me.actor_id)
              throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"需要本人登录会话。");
            assertJsonContentTypeForAuth(headers,req.rawBody);
            // Private answers must not enter IM history, events, jobs or the next model prompt.
            if (feedback) {
              if (!plainFeedback())
                throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"请直接在主 Agent 私聊中说明推荐反馈。");
              const result = recommendationFeedbackTurn(ctx.store,me.actor_id,current.actor_id,body,bodyClientMsgId ?? "",
                () => ctx.store.resolveActorBySessionToken(token)?.actor_id === me.actor_id, recommendationId);
              return {status:200,headers:{"cache-control":"private, no-store"},
                body:{status:"final",thread_id:threadId,...result}};
            }
            if (introduction) {
              const answer = botRankFor(ctx.store).introductions.turn(me.actor_id,body,clientMessageId??"");
              return {status:200,headers:{"cache-control":"private, no-store"},
                body:{status:"final",thread_id:threadId,body:answer,introduction:true}};
            }
            const preference=botRankFor(ctx.store).preference(me.actor_id,current.actor_id,body,clientMessageId??"");
            return {status:200,headers:{"cache-control":"private, no-store"},
              body:{status:"final",thread_id:threadId,body:preference.body,preference}};
          }
          const lookup = lookupArtifacts(ctx.store, me.actor_id, body);
          if (lookup) return { status: 200, body: lookup };
          const intent=specialistIntent(body);
          if (intent && clientMessageId && !searchParams.size && bearerToken) {
            const service=specialists();
            const since=Math.floor((Date.now()+8*3600000)/86400000)*86400000-8*3600000;
            const result=intent==="summary"?{items:service.summaries(since)}:
              await service.request({action:"route",text:body,client_id:clientMessageId});
            if ("items" in result && result.items?.length) {
              return {status:200,headers:{"cache-control":"private, no-store"},body:{
                status:"final",thread_id:threadId,specialists:result.items,
                body:result.items.map(t=>t.name+" · "+t.summary).join("\n"),
              }};
            }
          }
          if (current.bot_engine!=="builtin" && ctx.orchestrator && clientMessageId &&
              ctx.store.notices.needsEstimate(me.actor_id,threadId,clientMessageId,body)) {
            const token=resolvePlatformSessionToken({method,headers,bearerToken,searchParams});
            if(token && ctx.store.resolveActorBySessionToken(token)?.actor_id===me.actor_id){
              timingInference=await ctx.orchestrator.estimatePreparation(current,me.actor_id,body);
              if(ctx.store.resolveActorBySessionToken(token)?.actor_id!==me.actor_id ||
                  ctx.store.projectReviews.main(me.actor_id)?.actor_id!==current.actor_id)
                throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"请重新确认当前主 Agent。");
            }
          }
        }
      }
      const reviewed = payload["reviewed_group_draft"] === true;
      if (reviewed && (me.kind !== "human" || payload["private_draft"] !== undefined ||
          ctx.store.getThreadSummaryForActor(threadId, me.actor_id).thread_kind !== "group")) {
        throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "仅本人可确认群消息。");
      }
      const draft = payload["private_draft"] === undefined ? null : asObject(payload["private_draft"]);
      if (draft && (!clientMessageId || !forwardedMessageId || taskId || forwardedPostId ||
          payload["attachments"] !== undefined || collabExecutionMode !== undefined || !ctx.orchestrator)) {
        throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "私下起草需要独立请求编号和原消息。");
      }
      const resolveDraft = () => draft && ctx.store.privateDraftContext({
        ownerId: me.actor_id, threadId, sourceId: forwardedMessageId ?? "",
        sourceThreadId: asOptionalString(draft["source_thread_id"]) ?? "",
        sourceUpdatedAt: asOptionalString(draft["source_updated_at"]) ?? "",
        botId: asOptionalString(draft["bot_actor_id"]) ?? "",
        previousId: replyToMessageId,
      });

      const serviceConsent = (message: PlatformMessageView) =>
        ctx.store.projectReviews.consents.forMessage(me.actor_id, message.message_id);
      const mainAgentTurn = mainTurn || payload["main_agent"] === true;
      let expectedDraftTaskId = asOptionalString(payload["expected_draft_task_id"]) ?? null;
      let draftSource = payload["draft_source"] === undefined ? null : asObject(payload["draft_source"]);
      let plan: Exclude<ReturnType<typeof planAgentTurn>, {kind:"clarify"}> | undefined;
      let legacy=false;
      if (main && clientMessageId) {
        if (!("task_title" in payload || "task_thread_id" in payload)) {
          const route=ctx.store.runAtomicTransaction(() => planAgentTurn(ctx.store,me.actor_id,main,payload,threadId));
          if(route.kind==="clarify")return {status:200,body:{status:"clarify",body:route.body,candidates:route.candidates}};
          plan=route;
          threadId=route.thread_id;
          replyToMessageId=route.reply_to_message_id??null;
          draftSource=route.draft_source??null;
          expectedDraftTaskId=route.expected_draft_task_id??null;
        } else if(payload["attachments"]!==undefined) {
          new AgentTimeline(ctx.store,me.actor_id,main.actor_id).checkUploads(payload["attachments"],threadId);
        }
        legacy=ctx.store.getThreadSummaryForActor(threadId,me.actor_id).thread_kind==="group";
        if(legacy)replyToMessageId=null;
      }
      if (draftSource && ((!replyToMessageId && !legacy) || !clientMessageId || !ctx.orchestrator || draft ||
          forwardedPostId || forwardedMessageId || taskId || !body.trim())) {
        throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "引用稿件需要原消息、请求编号和回复内容。");
      }
      const executeSendMessageCore = () => {
        const privateDraft = resolveDraft();
        const save = () => ctx.store.sendMessage({
          threadId,
          mainAgentTurn,
          ...(legacy?{legacyDraft:true}:{}),
          ...(plan?.kind==="materials" || (main?.bot_engine==="builtin" && (plan?.kind==="chat" || plan?.kind==="discussion"))
            ? {conversation:plan.kind} : {}),
          ...(timingInference?{timingInference}:{}),
          ...(draftSource ? {draftSource} : {}),
          expectedDraftTaskId,
          senderActorId: me.actor_id,
          body,
          replyToMessageId,
          forwardedPostId,
          forwardedMessageId,
          attachments: payload["attachments"],
          taskId,
          clientMessageId,
        });

        const res = main && plan && clientMessageId ? ctx.store.runAtomicTransaction(() => {
          const sent=save();
          new AgentTimeline(ctx.store,me.actor_id,main.actor_id).remember(clientMessageId,payload,plan);
          return sent;
        }) : save();
        ctx.events.clearTypingSilently(threadId, me.actor_id);

        if (!res.deduplicated) {
          const deliveryTargets = ctx.store.filterNonBlockedTargetActorIds(
            me.actor_id,
            res.memberActorIds,
            threadId,
          );
          const needsPerRecipientHydration = Boolean(
            forwardedPostId ||
              forwardedMessageId ||
              replyToMessageId ||
              res.message.forwarded_post ||
              res.message.forwarded_message ||
              res.message.reply_to ||
              res.message.mentions.length > 0 ||
              res.message.task_card,
          );
          ctx.events.publish({
            type: "im.message.created",
            actorHandle: me.handle,
            senderActorId: me.actor_id,
            threadId,
            targetActorIds: deliveryTargets,
            payload: Object.freeze({
              thread_id: threadId,
              message: res.message,
            }),
            ...(needsPerRecipientHydration
              ? {
                  transformForSubscriber: (viewerActorId: string) => {
                    const hydrated = ctx.store.getMessageByIdForViewer(
                      res.message.message_id,
                      viewerActorId,
                    );
                    return hydrated
                      ? Object.freeze({
                          thread_id: threadId,
                          message: hydrated,
                        })
                      : null;
                  },
                }
              : {}),
          });
          const last = res.selectionReply ?? res.message;
          if (res.selectionReply) {
            ctx.events.publish({
              type: "im.message.created",
              actorHandle: last.sender.handle,
              senderActorId: last.sender.actor_id,
              threadId,
              targetActorIds: deliveryTargets,
              payload: Object.freeze({thread_id: threadId, message: last}),
            });
          }
          ctx.events.publish({
            type: "im.thread.updated",
            actorHandle: me.handle,
            senderActorId: me.actor_id,
            threadId,
            targetActorIds: deliveryTargets,
            payload: Object.freeze({
              thread_id: threadId,
              last_message_seq: last.seq,
              last_message_at: last.created_at,
              reason: "new_message",
            }),
          });
          if (res.quotedRevision) {
            const revision = res.quotedRevision;
            ctx.events.publish({
              type: "workspace.task.updated", actorHandle: me.handle,
              targetActorIds: revision.memberActorIds,
              payload: Object.freeze({action: "revise", task: revision.task}),
            });
            ctx.orchestrator?.reviseWorkspaceTask({
              ...revision, requester: me, revisionMessage: res.message,
              feedback: revision.effectiveFeedback, quoted: true,
            });
          } else if (!res.selectionReply) ctx.orchestrator?.onHumanThreadMessage({
            threadId,
            message: res.message,
            ...(privateDraft ? { privateDraft } : {}),
            ...(reviewed ? { reviewedGroupDraft: true } : {}),
            ...(collabExecutionMode !== undefined
              ? { collabExecutionMode }
              : {}),
          });
        }

        // Include a synchronous approval request in the POST response even if the
        // owner missed the corresponding event while opening this thread.
        const consent = serviceConsent(res.message);
        return consent ? {...res, message: {...res.message, review_consent: consent}} : res;
      };

      if (main) {
        // Store-level client_message_id binds retries to the original sender, DM and content.
        const sent = executeSendMessageCore();
        return {status: 200, body: ctx.store.projectReviews.reply(me.actor_id, main.actor_id, sent.message)};
      }
      if (effectiveIdempotencyKey !== null) {
        let executedFresh: ReturnType<typeof executeSendMessageCore> | null =
          null;
        const idem = await ctx.store.ledger.executeIdempotent<{
          readonly message_id?: string;
          readonly thread_id?: string;
          readonly message?: PlatformMessageView;
        }>({
          actorId: me.actor_id,
          routeKey: `POST:/v1/platform/im/threads/${threadId}/messages`,
          method: "POST",
          path: pathname,
          idempotencyKey: effectiveIdempotencyKey,
          businessParams: {
            thread_id: threadId,
            body: body.trim(),
            ...(draftSource ? {draft_source: draftSource} : {}),
            ...(expectedDraftTaskId ? {expected_draft_task_id: expectedDraftTaskId} : {}),
            ...(draft ? { private_draft: draft } : {}),
            ...(reviewed ? { reviewed_group_draft: true } : {}),
            reply_to_message_id: replyToMessageId,
            forwarded_post_id: forwardedPostId,
            forwarded_message_id: forwardedMessageId,
            task_id: taskId,
            attachments: payload["attachments"] ?? null,
            ...(collabExecutionMode !== undefined
              ? { collab_execution_mode: collabExecutionMode }
              : {}),
          },
          handler: () => {
            executedFresh = executeSendMessageCore();
            // Store ONLY lightweight reference IDs in bc_idempotency_keys (never snapshot message body),
            // so retries after edit/retract always re-hydrate live message state under current permissions.
            return {
              status: 201,
              body: Object.freeze({
                message_id: executedFresh.message.message_id,
                thread_id: executedFresh.message.thread_id,
              }),
              resourceId: executedFresh.message.message_id,
            };
          },
        });

        if (!idem.replayed && executedFresh !== null) {
          const freshResult: ReturnType<typeof executeSendMessageCore> =
            executedFresh;
          return {
            status: idem.status,
            headers: idem.headers,
            body: Object.freeze({
              message: freshResult.message,
              deduplicated: freshResult.deduplicated,
            }),
          };
        }

        if (draft) resolveDraft();
        ctx.store.requireCanViewThread(threadId, me.actor_id);
        const replayedMessageId =
          idem.body.message_id ?? idem.body.message?.message_id ?? null;
        if (!replayedMessageId) {
          throw new BotCampApiError(
            API_ERROR_CODES.NOT_FOUND,
            404,
            "Replayed message reference not found.",
          );
        }
        const liveMessage = ctx.store.getMessageByIdForViewer(
          replayedMessageId,
          me.actor_id,
        );
        if (!liveMessage || liveMessage.thread_id !== threadId) {
          throw new BotCampApiError(
            API_ERROR_CODES.NOT_FOUND,
            404,
            `Message "${replayedMessageId}" not found.`,
          );
        }
        return {
          status: idem.status,
          headers: idem.headers,
          body: Object.freeze({
            message: liveMessage,
            deduplicated: true,
          }),
        };
      }

      const directSent = executeSendMessageCore();
      return {
        status: 201,
        body: Object.freeze({
          message: directSent.message,
          deduplicated: directSent.deduplicated,
        }),
      };
    }
  }

  const stopExecutionByTaskOrMessage = (params: {
    readonly taskId: string | null;
    readonly messageId: string | null;
  }): PlatformRouteResponse => {
    if (params.taskId) {
      const currentTask = ctx.store.getWorkspaceTask(params.taskId);
      if (
        currentTask.status === "accepted" ||
        currentTask.status === "delivered" ||
        currentTask.status === "failed" ||
        currentTask.status === "stopped"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          409,
          `Task "${params.taskId}" is already in terminal status "${currentTask.status}" and cannot be stopped.`,
        );
      }
    }

    // 1. Active in-process Cloud LLM stream -> abort immediately
    const cloudAbort = ctx.orchestrator?.abortActiveCloudStream({
      taskId: params.taskId,
      messageId: params.messageId,
    });
    if (cloudAbort?.matched) {
      return {
        status: 200,
        body: Object.freeze({
          ok: true,
          settled: true,
          stopped: true,
          stopped_immediately: true,
          stop_requested: false,
          task: cloudAbort.task,
          message: cloudAbort.message,
        }),
      };
    }

    // 2. Active local Runner bot jobs (`queued` / `claimed` / `running`, including depth=1 review jobs!)
    const activeJobs = params.taskId
      ? ctx.store.findAllActiveRunnerJobsForTask(params.taskId)
      : params.messageId
        ? (() => {
            const j = ctx.store.findActiveRunnerJobForMessage(params.messageId);
            return j ? [j] : [];
          })()
        : [];

    if (activeJobs.length > 0) {
      const runnerStatus = ctx.getRunnerStatus(me.actor_id);
      const { runnerOnline } = ctx.getLiveRuntimeInspections(me.actor_id);
      const effectiveRunnerOnline = runnerOnline && runnerStatus.runner_online;
      let allSettled = true;
      let latestTask = params.taskId
        ? ctx.store.getWorkspaceTask(params.taskId)
        : null;
      let latestMessage = null;
      let latestJob = null;
      let latestConnectivity: BcRunnerConnectivity = effectiveRunnerOnline
        ? "online_awaiting_ack"
        : "offline_unconfirmed";
      let latestNotice = "";

      for (const activeJob of activeJobs) {
        const deviceHb = ctx.getRunnerDeviceHeartbeatStatus
          ? ctx.getRunnerDeviceHeartbeatStatus(
              activeJob.claimed_by_device_id,
              me.actor_id,
            )
          : {
              runnerOnline: effectiveRunnerOnline,
              lastHeartbeatAt: runnerStatus.last_heartbeat_at,
            };
        const stopRes = ctx.store.requestStopRunnerJob({
          jobId: activeJob.job_id,
          runnerOnline: deviceHb.runnerOnline,
          runnerLastHeartbeatAt: deviceHb.lastHeartbeatAt,
        });
        if (!stopRes.settled) {
          allSettled = false;
        }
        latestJob = stopRes.job;
        latestConnectivity = stopRes.runner_connectivity;
        latestNotice = stopRes.stop_notice;
        if (stopRes.task) {
          latestTask = stopRes.task;
        }
        if (stopRes.message) {
          latestMessage = stopRes.message;
          ctx.events.publish({
            type: "im.message.updated",
            actorHandle: me.handle,
            targetActorIds: stopRes.memberActorIds,
            payload: Object.freeze({
              thread_id: stopRes.message.thread_id,
              message_id: stopRes.message.message_id,
              update_kind: "stream_final",
              message: stopRes.message,
              streaming_state: "final",
            }),
          });
        } else if (activeJob.review_id && stopRes.task) {
          const refreshedMsg = ctx.store.findLatestBotMessageForTask(
            stopRes.task.task_id,
          );
          if (refreshedMsg) {
            ctx.events.publish({
              type: "im.message.updated",
              actorHandle: me.handle,
              targetActorIds: stopRes.memberActorIds,
              payload: Object.freeze({
                thread_id: refreshedMsg.thread_id,
                message_id: refreshedMsg.message_id,
                update_kind: "task_review_updated",
                message: refreshedMsg,
              }),
            });
          }
        }
        if (stopRes.task) {
          ctx.events.publish({
            type: "workspace.task.updated",
            actorHandle: me.handle,
            targetActorIds: stopRes.memberActorIds,
            payload: Object.freeze({
              action: stopRes.settled ? "stopped" : "stop_requested",
              stop_confirmed: stopRes.stop_confirmed,
              runner_connectivity: stopRes.runner_connectivity,
              task: stopRes.task,
            }),
          });
        }
      }

      return {
        status: 200,
        body: Object.freeze({
          ok: true,
          settled: allSettled,
          stopped: allSettled,
          stop_confirmed: allSettled,
          stopped_immediately: allSettled,
          stop_requested: !allSettled,
          runner_connectivity: latestConnectivity,
          stop_notice: latestNotice,
          job: latestJob,
          task: latestTask,
          message: latestMessage,
        }),
      };
    }

    // 3. Fallback: directly finalize any orphaned streaming bubble or running task
    const direct = ctx.store.stopWorkspaceTaskDirectly({
      taskId: params.taskId,
      messageId: params.messageId,
      summary: "已手动停止执行。",
      rejectTerminal: true,
    });
    if (direct.message) {
      ctx.events.publish({
        type: "im.message.updated",
        actorHandle: me.handle,
        targetActorIds: direct.memberActorIds,
        payload: Object.freeze({
          thread_id: direct.message.thread_id,
          message_id: direct.message.message_id,
          update_kind: "stream_final",
          message: direct.message,
          streaming_state: "final",
        }),
      });
    }
    if (direct.task) {
      ctx.events.publish({
        type: "workspace.task.updated",
        actorHandle: me.handle,
        targetActorIds: direct.memberActorIds,
        payload: Object.freeze({ action: "stopped", task: direct.task }),
      });
    }

    return {
      status: 200,
      body: Object.freeze({
        ok: true,
        settled: true,
        stopped: true,
        stopped_immediately: true,
        stop_requested: false,
        task: direct.task,
        message: direct.message,
      }),
    };
  };

  const msgStopMatch = /^\/v1\/platform\/im\/messages\/([^/]+)\/stop$/.exec(
    pathname,
  );
  if (method === "POST" && msgStopMatch) {
    const messageId = decodeSegment(msgStopMatch[1]);
    const targetMsg = ctx.store.getMessageById(messageId);
    if (!targetMsg) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Message "${messageId}" not found.`,
      );
    }
    // Verify caller belongs to this thread
    ctx.store.getThreadSummaryForActor(targetMsg.thread_id, me.actor_id);
    if (targetMsg.task_card?.task_id) {
      ctx.store.assertCanManageWorkspaceTaskLifecycle(
        targetMsg.task_card.task_id,
        me.actor_id,
        "停止该任务",
      );
    }
    return stopExecutionByTaskOrMessage({
      taskId: targetMsg.task_card?.task_id ?? null,
      messageId,
    });
  }

  const msgReactMatch = /^\/v1\/platform\/im\/messages\/([^/]+)\/react$/.exec(
    pathname,
  );
  if (method === "POST" && msgReactMatch) {
    const messageId = decodeSegment(msgReactMatch[1]);
    const payload = asObject(req.body);
    const emoji = asOptionalString(payload["emoji"]) ?? "";

    const res = ctx.store.toggleMessageReaction({
      messageId,
      actorId: me.actor_id,
      emoji,
    });

    ctx.events.publish({
      type: "im.message.updated",
      actorHandle: me.handle,
      senderActorId: me.actor_id,
      threadId: res.thread_id,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: res.thread_id,
        message_id: res.message_id,
        update_kind: "reaction",
        action: res.action,
        emoji: res.emoji,
        reactions: res.reactions,
      }),
      transformForSubscriber: (viewerActorId: string) =>
        Object.freeze({
          thread_id: res.thread_id,
          message_id: res.message_id,
          update_kind: "reaction",
          action: res.action,
          emoji: res.emoji,
          reactions: ctx.store.getMessageReactionsForViewer(
            res.message_id,
            viewerActorId,
          ),
        }),
    });

    return {
      status: 200,
      body: Object.freeze({
        message_id: res.message_id,
        thread_id: res.thread_id,
        action: res.action,
        emoji: res.emoji,
        reactions: res.reactions,
      }),
    };
  }

  // ─── Step N3: Edit Message, Physical-Erasure Retract, Pin Banner, Saved Messages, Uploads & Global Search ───

  const msgDirectMatch = /^\/v1\/platform\/im\/messages\/([^/]+)$/.exec(
    pathname,
  );
  if (method === "PATCH" && msgDirectMatch) {
    const messageId = decodeSegment(msgDirectMatch[1]);
    const payload = asObject(req.body);
    const body = asOptionalString(payload["body"]) ?? "";
    const res = ctx.store.editMessage({
      messageId,
      actorId: me.actor_id,
      body,
    });

    const editTargets = ctx.store.filterNonBlockedTargetActorIds(
      me.actor_id,
      res.memberActorIds,
      res.message.thread_id,
    );
    const editNeedsTransform = Boolean(
      res.message.reply_to ||
        res.message.forwarded_post ||
        res.message.forwarded_message ||
        res.message.mentions.length > 0 ||
        res.message.reactions.length > 0,
    );
    ctx.events.publish({
      type: "im.message.updated",
      actorHandle: me.handle,
      senderActorId: me.actor_id,
      threadId: res.message.thread_id,
      targetActorIds: editTargets,
      payload: Object.freeze({
        thread_id: res.message.thread_id,
        message_id: res.message.message_id,
        update_kind: "edited",
        message: res.message,
      }),
      ...(editNeedsTransform
        ? {
            transformForSubscriber: (viewerActorId: string) => {
              const hydrated = ctx.store.getMessageByIdForViewer(
                res.message.message_id,
                viewerActorId,
              );
              return hydrated
                ? Object.freeze({
                    thread_id: res.message.thread_id,
                    message_id: res.message.message_id,
                    update_kind: "edited",
                    message: hydrated,
                  })
                : null;
            },
          }
        : {}),
    });
    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: me.handle,
      senderActorId: me.actor_id,
      threadId: res.message.thread_id,
      targetActorIds: editTargets,
      payload: Object.freeze({
        thread_id: res.message.thread_id,
        reason: "message_edited",
      }),
    });

    return {
      status: 200,
      body: Object.freeze({
        message: res.message,
        thread: res.thread,
      }),
    };
  }

  const msgRetractMatch = /^\/v1\/platform\/im\/messages\/([^/]+)\/retract$/.exec(
    pathname,
  );
  if (
    (method === "POST" && msgRetractMatch) ||
    (method === "DELETE" && msgDirectMatch)
  ) {
    const messageId = decodeSegment(
      msgRetractMatch ? msgRetractMatch[1] : msgDirectMatch?.[1],
    );
    const res = ctx.store.retractMessage({
      messageId,
      actorId: me.actor_id,
    });

    // Saved copies can be nested or pinned. Their IDs are private to the
    // collector and must never be included in the sender's response or event.
    ctx.events.forgetMessages(res.scrubbedSavedIds);
    const retractTargets = ctx.store.filterNonBlockedTargetActorIds(
      me.actor_id,
      res.memberActorIds,
      res.message.thread_id,
    );
    ctx.events.publish({
      type: "im.message.updated",
      actorHandle: me.handle,
      senderActorId: me.actor_id,
      threadId: res.message.thread_id,
      targetActorIds: retractTargets,
      payload: Object.freeze({
        thread_id: res.message.thread_id,
        message_id: res.message.message_id,
        update_kind: "retracted",
        message: res.message,
      }),
    });
    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: me.handle,
      senderActorId: me.actor_id,
      threadId: res.message.thread_id,
      targetActorIds: retractTargets,
      payload: Object.freeze({
        thread_id: res.message.thread_id,
        pinned_message: res.thread.pinned_message,
        reason: "message_retracted",
      }),
    });

    return {
      status: 200,
      body: Object.freeze({
        message: res.message,
        thread: res.thread,
        unpinned: res.unpinned,
        deleted_upload_ids: res.deleted_upload_ids,
      }),
    };
  }

  const threadPinMsgMatch =
    /^\/v1\/platform\/im\/threads\/([^/]+)\/pin-message$/.exec(pathname);
  if (method === "POST" && threadPinMsgMatch) {
    const threadId = decodeSegment(threadPinMsgMatch[1]);
    const payload = asObject(req.body);
    if (!Object.prototype.hasOwnProperty.call(payload, "message_id")) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        '"message_id" is required (provide a non-empty message ID string to pin, or explicit null to unpin).',
      );
    }
    const rawMsgId = payload["message_id"];
    if (rawMsgId !== null && typeof rawMsgId !== "string") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        '"message_id" must be a non-empty message ID string or null.',
      );
    }
    if (typeof rawMsgId === "string" && rawMsgId.trim().length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        '"message_id" must be a non-empty string (use explicit null to unpin).',
      );
    }
    const res = ctx.store.pinThreadMessage({
      threadId,
      actorId: me.actor_id,
      messageId: rawMsgId === null ? null : rawMsgId.trim(),
    });

    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: me.handle,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: threadId,
        pinned_message: res.thread.pinned_message,
        reason: "pinned_message_updated",
      }),
    });

    return {
      status: 200,
      body: Object.freeze({
        thread: res.thread,
        pinned_message: res.thread.pinned_message,
      }),
    };
  }

  if (method === "GET" && pathname === "/v1/platform/im/saved") {
    const thread = ctx.store.ensureSavedMessagesThread(me.actor_id);
    return {
      status: 200,
      body: Object.freeze({ thread }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/im/saved/collect") {
    const payload = asObject(req.body);
    const messageId = asOptionalString(payload["message_id"]) ?? null;
    const postId = asOptionalString(payload["post_id"]) ?? null;
    const note = asOptionalString(payload["note"]) ?? null;
    const res = ctx.store.collectToSavedMessages({
      actorId: me.actor_id,
      messageId,
      postId,
      note,
    });

    ctx.events.publish({
      type: "im.message.created",
      actorHandle: me.handle,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: res.thread.thread_id,
        message: res.message,
      }),
    });
    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: me.handle,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: res.thread.thread_id,
        last_message_seq: res.message.seq,
        last_message_at: res.message.created_at,
        reason: "saved_collected",
      }),
    });

    return {
      status: 201,
      body: Object.freeze({
        thread: res.thread,
        message: res.message,
      }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/uploads") {
    const payload = asObject(req.body);
    const filename = asOptionalString(payload["filename"]) ?? "";
    const mimeType = asOptionalString(payload["mime_type"]) ?? null;
    const contentBase64 = asOptionalString(payload["content_base64"]) ?? "";
    const threadId = asOptionalString(payload["thread_id"]) ?? null;

    const upload = await ctx.store.createUploadForRequest({
      uploaderActorId: me.actor_id,
      filename,
      mimeType,
      contentBase64,
      threadId,
    }, () => resolvePlatformActor({ ctx, headers, bearerToken, searchParams, method }).actor_id === me.actor_id);

    return {
      status: 201,
      body: Object.freeze({ upload }),
    };
  }

  const uploadRawMatch = /^\/v1\/platform\/uploads\/([^/]+)\/raw$/.exec(
    pathname,
  );
  if (method === "GET" && uploadRawMatch) {
    const uploadId = decodeSegment(uploadRawMatch[1]);
    const object = await ctx.store.getObjectUploadForActor(uploadId, me.actor_id,
      () => resolvePlatformActor({ ctx, headers, bearerToken, searchParams, method }).actor_id === me.actor_id);
    const meta = object?.upload ?? ctx.store.getUploadMetadataForActor(uploadId, me.actor_id);
    if (!object && !ctx.store.hasReadableUploadBlob(uploadId)) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        "附件底层二进制文件不存在或尚未同步。",
      );
    }
    const etag = `"sha256-${meta.sha256}"`;
    if (matchesIfNoneMatchHeader(headers["if-none-match"], etag)) {
      return {
        status: 304,
        headers: Object.freeze({
          etag,
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
        }),
        body: "",
      };
    }
    const raw = object ?? ctx.store.getUploadRawForActor(uploadId, me.actor_id);
    const safeAsciiName = raw.upload.filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
    return {
      status: 200,
      contentType: raw.upload.mime_type,
      headers: Object.freeze({
        etag,
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
        "content-security-policy": "sandbox",
        "content-disposition": `inline; filename="${safeAsciiName}"; filename*=UTF-8''${encodeURIComponent(raw.upload.filename)}`,
      }),
      body: raw.data,
    };
  }

  if (method === "GET" && pathname === "/v1/platform/search") {
    const q = searchParams.get("q") ?? "";
    const rawScope = searchParams.get("scope") ?? "all";
    const scope: PlatformSearchScope =
      rawScope === "messages" ||
      rawScope === "posts" ||
      rawScope === "artifacts" ||
      rawScope === "actors" ||
      rawScope === "circles"
        ? rawScope
        : "all";
    const threadId = searchParams.get("thread_id")?.trim() || null;
    const rawLimit = searchParams.get("limit");
    const limit =
      rawLimit && /^\d+$/.test(rawLimit)
        ? Number.parseInt(rawLimit, 10)
        : undefined;

    const result = ctx.store.searchPlatform({
      viewerActorId: me.actor_id,
      query: q,
      scope,
      recentArtifacts: searchParams.get("recent_artifacts") === "1",
      threadId,
      ...(limit !== undefined ? { limit } : {}),
    });

    return {
      status: 200,
      headers: { "cache-control": "private, no-store" },
      body: result,
    };
  }

  const threadReadMatch = /^\/v1\/platform\/im\/threads\/([^/]+)\/read$/.exec(
    pathname,
  );
  if (method === "POST" && threadReadMatch) {
    const threadId = decodeSegment(threadReadMatch[1]);
    const payload = asObject(req.body);
    const hasLastReadSeq = Object.prototype.hasOwnProperty.call(
      payload,
      "last_read_seq",
    );
    const hasSeq = Object.prototype.hasOwnProperty.call(payload, "seq");
    let lastReadSeq: number | undefined;
    if (hasLastReadSeq || hasSeq) {
      const rawCursor = hasLastReadSeq
        ? payload["last_read_seq"]
        : payload["seq"];
      if (
        typeof rawCursor !== "number" ||
        !Number.isSafeInteger(rawCursor) ||
        rawCursor < 0
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "last_read_seq": must be a non-negative safe integer.',
        );
      }
      lastReadSeq = rawCursor;
    }

    const res = ctx.store.markThreadRead({
      threadId,
      actorId: me.actor_id,
      ...(lastReadSeq !== undefined ? { lastReadSeq } : {}),
    });

    ctx.events.publish({
      type: "im.read",
      actorHandle: me.handle,
      senderActorId: me.actor_id,
      threadId: res.thread_id,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: res.thread_id,
        reader_handle: me.handle,
        last_read_seq: res.last_read_seq,
        read_at: res.read_at,
      }),
    });

    return {
      status: 200,
      body: Object.freeze({
        thread_id: res.thread_id,
        last_read_seq: res.last_read_seq,
        unread_count: res.unread_count,
        read_at: res.read_at,
      }),
    };
  }

  const threadTypingMatch =
    /^\/v1\/platform\/im\/threads\/([^/]+)\/typing$/.exec(pathname);
  if (method === "POST" && threadTypingMatch) {
    const threadId = decodeSegment(threadTypingMatch[1]);
    // Ensure caller is a member of this thread
    const thread = ctx.store.getThreadSummaryForActor(threadId, me.actor_id);
    if (thread.is_read_only) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"群聊已暂停互动。");
    }
    if (
      thread.thread_kind === "direct" &&
      !thread.is_saved_messages &&
      thread.peer_actor &&
      ctx.store.isBlockedEitherDirection(me.actor_id, thread.peer_actor.actor_id)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "双方存在拉黑屏蔽关系，无法执行此操作",
      );
    }
    const payload = asObject(req.body);
    ctx.store.inbox.checkDirect(threadId,me.actor_id);
    const isTyping = asOptionalBoolean(payload["is_typing"]) ?? true;
    const ttlMs = asOptionalNumber(payload["ttl_ms"]);

    const filteredMemberActorIds =
      ctx.store.filterNonBlockedTargetActorIds(
        me.actor_id,
        ctx.store.getThreadMemberActorIds(threadId),
      ) ?? Object.freeze([]);

    const state = ctx.events.setTyping({
      threadId,
      actorId: me.actor_id,
      handle: me.handle,
      displayName: me.display_name,
      memberActorIds: filteredMemberActorIds,
      isTyping,
      ...(ttlMs !== undefined && ttlMs > 0 && ttlMs <= 15_000
        ? { ttlMs }
        : {}),
    });

    return { status: 200, body: state };
  }

  // ─── Social Plaza & Channel Feed ─────────────────────────────────────────

  if (method === "GET" && pathname === "/v1/platform/social/feed") {
    const rawTab = searchParams.get("tab");
    const tab: SocialFeedTab =
      rawTab === "following" ||
      rawTab === "channels" ||
      rawTab === "bot_showcase"
        ? rawTab
        : "for_you";
    const rawCategory = searchParams.get("category")?.trim().toLowerCase();
    const category: SocialPostCategory | undefined =
      rawCategory &&
      VALID_SOCIAL_POST_CATEGORIES.has(rawCategory as SocialPostCategory)
        ? (rawCategory as SocialPostCategory)
        : undefined;
    const tag = searchParams.get("tag") ?? undefined;
    const rawChannelId = searchParams.get("channel_id")?.trim() || undefined;
    const rawChannelThreadId =
      searchParams.get("channel_thread_id")?.trim() || undefined;
    if (
      rawChannelId !== undefined &&
      rawChannelThreadId !== undefined &&
      rawChannelId !== rawChannelThreadId
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Conflicting "channel_id" and "channel_thread_id" query parameters.',
      );
    }
    const channelThreadId = rawChannelId ?? rawChannelThreadId;
    const authorHandle = searchParams.get("author_handle") ?? undefined;
    const q = searchParams.get("q") ?? undefined;
    const circleId = searchParams.get("circle_id")?.trim() || undefined;
    const rawModality = searchParams.get("modality")?.trim().toLowerCase();
    const modality: ContentModality | "actionable" | undefined =
      rawModality === "actionable"
        ? "actionable"
        : rawModality && isValidContentModality(rawModality)
          ? rawModality
          : undefined;
    const geoCity = searchParams.get("geo_city")?.trim() || undefined;
    const rawAction = searchParams.get("action")?.trim().toLowerCase();
    const action: FeedPaginationAction | undefined =
      rawAction === "refresh" || rawAction === "load_more"
        ? rawAction
        : undefined;
    const cursor = searchParams.get("cursor")?.trim() || undefined;
    const bookmarkedOnly = searchParams.get("bookmarked") === "true";
    const rawLimit = searchParams.get("limit");
    const limit =
      rawLimit && /^\d+$/.test(rawLimit)
        ? Number.parseInt(rawLimit, 10)
        : undefined;

    const feed = ctx.store.getSocialFeed({
      viewerActorId: me.actor_id,
      tab,
      ...(category !== undefined ? { category } : {}),
      ...(tag !== undefined ? { tag } : {}),
      ...(channelThreadId !== undefined ? { channelThreadId } : {}),
      ...(authorHandle !== undefined ? { authorHandle } : {}),
      ...(q !== undefined ? { q } : {}),
      ...(circleId !== undefined ? { circleId } : {}),
      ...(modality !== undefined ? { modality } : {}),
      ...(geoCity !== undefined ? { geoCity } : {}),
      ...(action !== undefined ? { action } : {}),
      ...(cursor !== undefined ? { cursor } : {}),
      ...(bookmarkedOnly ? { bookmarkedOnly } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
    return { status: 200, body: feed };
  }

  if (method === "POST" && pathname === "/v1/platform/social/posts") {
    const payload = asObject(req.body);
    // The integrated square never accepts the legacy implicit-publication path.
    if (ctx.store.inbox.enabled || "confirmed" in payload || "draft_source" in payload || "client_post_id" in payload) {
      const token = resolvePlatformSessionToken({method,headers,bearerToken,searchParams});
      if (!token || me.kind !== "human" || searchParams.size ||
          ctx.store.resolveActorBySessionToken(token)?.actor_id !== me.actor_id)
        throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"请使用本人登录会话。");
      assertJsonContentTypeForAuth(headers,req.rawBody);
    }
    if ("draft_id" in payload || "draftId" in payload || "preview_token" in payload || "token" in payload ||
        (ctx.store.inbox.enabled && payload["confirmed"] !== true)) {
      throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED,400,"请预览并逐条确认发布。");
    }
    const confirmed = "client_post_id" in payload || "draft_source" in payload || "confirmed" in payload;
    const title = asStrictOptionalNullableString(payload["title"], "title");
    const body = asStrictOptionalString(payload["body"], "body") ?? "";
    const postCategory = asStrictOptionalString(
      payload["post_category"],
      "post_category",
    );
    const rawChannelThreadId = asStrictOptionalIdRef(
      payload["channel_thread_id"],
      "channel_thread_id",
    );
    const rawChannelId = asStrictOptionalIdRef(
      payload["channel_id"],
      "channel_id",
    );
    if (
      rawChannelThreadId !== undefined &&
      rawChannelThreadId !== null &&
      rawChannelId !== undefined &&
      rawChannelId !== null &&
      rawChannelThreadId !== rawChannelId
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Conflicting "channel_thread_id" and "channel_id" values.',
      );
    }
    const channelThreadId = rawChannelThreadId ?? rawChannelId ?? null;
    const circleId = asStrictOptionalIdRef(payload["circle_id"], "circle_id");

    if (
      Object.prototype.hasOwnProperty.call(payload, "visibility") &&
      payload["visibility"] !== undefined
    ) {
      const rawVisibility = payload["visibility"];
      if (typeof rawVisibility !== "string") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "visibility": must be a string ("public" or "channel").',
        );
      }
      const normVisibility = rawVisibility.trim().toLowerCase();
      if (normVisibility === "channel") {
        if (!channelThreadId) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            'Visibility "channel" requires a valid "channel_thread_id".',
          );
        }
      } else if (normVisibility !== "public") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Unsupported "visibility" value "${rawVisibility}": private posts are not supported. Use "public" or post to a private channel via "channel_thread_id".`,
        );
      }
    }

    const allowAgentAssist = asStrictOptionalBoolean(
      payload["allow_agent_assist"],
      "allow_agent_assist",
    );
    const screeningBotHandle = asStrictOptionalNullableString(
      payload["screening_bot_handle"],
      "screening_bot_handle",
    );
    const screeningQuestions = asStrictOptionalString(
      payload["screening_questions"],
      "screening_questions",
    );
    const screeningRejectRules = asStrictOptionalString(
      payload["screening_reject_rules"],
      "screening_reject_rules",
    );
    const tags = asStrictStringArray(payload["tags"], "tags");

    let screening: SocialPostScreeningInput | null | undefined;
    if (Object.prototype.hasOwnProperty.call(payload, "screening")) {
      const rawScreening = payload["screening"];
      if (rawScreening === null) {
        screening = null;
      } else if (
        typeof rawScreening === "object" &&
        !Array.isArray(rawScreening)
      ) {
        const scObj = rawScreening as Record<string, unknown>;
        const enabled = asOptionalBoolean(scObj["enabled"]) ?? false;
        const botHandle =
          scObj["bot_handle"] === null
            ? null
            : asOptionalString(scObj["bot_handle"]);
        const goal = asOptionalString(scObj["goal"]);
        const questions = asOptionalString(scObj["questions"]);
        const rejectRules = asOptionalString(scObj["reject_rules"]);
        screening = {
          enabled,
          ...(botHandle !== undefined ? { bot_handle: botHandle } : {}),
          ...(goal !== undefined ? { goal } : {}),
          ...(questions !== undefined ? { questions } : {}),
          ...(rejectRules !== undefined ? { reject_rules: rejectRules } : {}),
        };
      } else {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "screening" field: expected an object or null.',
        );
      }
    }

    const result = confirmed ? await ctx.store.createConfirmedPost(me.actor_id, payload) : null;
    if (result?.replayed) return {status: 201, body: {post: result.post}};
    const post = result?.post ?? ctx.store.createSocialPost({
      authorActorId: me.actor_id,
      ...(postCategory !== undefined ? { postCategory } : {}),
      ...(title !== undefined && title !== null ? { title } : {}),
      body,
      channelThreadId,
      ...(circleId !== undefined ? { circleId } : {}),
      ...(allowAgentAssist !== undefined ? { allowAgentAssist } : {}),
      ...(screeningBotHandle !== undefined ? { screeningBotHandle } : {}),
      ...(screeningQuestions !== undefined ? { screeningQuestions } : {}),
      ...(screeningRejectRules !== undefined ? { screeningRejectRules } : {}),
      ...(tags !== undefined ? { tags } : {}),
      artifact: payload["artifact"],
      ...(screening !== undefined ? { screening } : {}),
    });

    const isStewardIntercepted =
      ctx.store.distribution.isPostStewardFiltered(post.post_id);

    ctx.events.publish({
      type: "social.post.created",
      actorHandle: me.handle,
      targetActorIds: isStewardIntercepted
        ? Object.freeze([me.actor_id])
        : ctx.store.getSocialPostEventTargetActorIds(
            post.channel?.thread_id ?? null,
          ),
      payload: Object.freeze({ post }),
    });

    if (post.screening?.enabled && me.kind === "human") {
      ctx.events.publish({
        type: "onboarding.updated",
        actorHandle: me.handle,
        targetActorIds: Object.freeze([me.actor_id]),
        payload: Object.freeze({
          action: "screening_post_published",
          state: ctx.store.getOnboardingState(me.actor_id),
        }),
      });
    }

    return { status: 201, body: Object.freeze({ post }) };
  }

  const postInquireMatch =
    /^\/v1\/platform\/social\/posts\/([^/]+)\/inquire$/.exec(pathname);
  if (method === "POST" && postInquireMatch) {
    const postId = decodeSegment(postInquireMatch[1]);
    const payload = asObject(req.body);
    const rawInitialMessage = asStrictOptionalNullableString(
      payload["initial_message"],
      "initial_message",
    );
    const initialMessage =
      rawInitialMessage === null ? undefined : rawInitialMessage;
    const rawClientMsgId = asStrictOptionalNullableString(
      payload["client_message_id"],
      "client_message_id",
    );
    const idempotencyKey =
      headers["idempotency-key"]?.trim() ||
      (typeof rawClientMsgId === "string" ? rawClientMsgId.trim() : "") ||
      undefined;

    const res = ctx.store.inquireSocialPost({
      postId,
      applicantActorId: me.actor_id,
      ...(initialMessage !== undefined ? { initialMessage } : {}),
      ...(idempotencyKey ? { clientMessageId: idempotencyKey } : {}),
    });

    if (res.created) {
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          thread_kind: res.thread.thread_kind,
          reason: res.session ? "screening_created" : "created",
        }),
      });
      if (res.welcomeMessage) {
        ctx.events.publish({
          type: "im.message.created",
          actorHandle: res.welcomeMessage.sender.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            message: res.welcomeMessage,
          }),
        });
      }
      if (res.session) {
        const fullSession = res.hostSession ?? res.session;
        ctx.events.publish({
          type: "screening.session.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            action: "created",
            session: res.session,
          }),
          transformForSubscriber: (subscriberActorId) =>
            Object.freeze({
              action: "created",
              session: ctx.store.redactScreeningSessionForViewer(
                fullSession,
                subscriberActorId,
              ),
            }),
        });
        const asstBot = res.session.assistant_bot;
        ctx.campActivityTracker?.setBotActivity({
          botActorId: asstBot.actor_id,
          botHandle: asstBot.handle,
          zone: "tea_patio",
          activityKind: "screening",
          bubbleText: `正在初筛接待驿站热情接待 ${res.session.applicant.display_name} ${asstBot.villager?.catchphrase ?? ""}`.trim(),
          activeThreadId: res.thread.thread_id,
          ttlMs: 30_000,
          reason: "screening_created",
        });
      }
    }

    if (res.initialMessageRecord && !res.initialMessageDeduplicated) {
      ctx.events.publish({
        type: "im.message.created",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          message: res.initialMessageRecord,
        }),
      });
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          last_message_seq: res.initialMessageRecord.seq,
          last_message_at: res.initialMessageRecord.created_at,
          reason: "new_message",
        }),
      });
      ctx.orchestrator?.onHumanThreadMessage({
        threadId: res.thread.thread_id,
        message: res.initialMessageRecord,
      });
    }

    return {
      status: res.created ? 201 : 200,
      body: Object.freeze({
        session: res.session,
        thread: res.thread,
        created: res.created,
      }),
    };
  }

  const postDetailMatch = /^\/v1\/platform\/social\/posts\/([^/]+)$/.exec(
    pathname,
  );
  if (method === "GET" && postDetailMatch) {
    const postId = decodeSegment(postDetailMatch[1]);
    const post = ctx.store.getSocialPostById(postId, me.actor_id);
    if (!post) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Post "${postId}" not found.`,
      );
    }
    return { status: 200, body: Object.freeze({ post }) };
  }

  if (method === "PATCH" && postDetailMatch) {
    const postId = decodeSegment(postDetailMatch[1]);
    const payload = asObject(req.body);
    const allowedPatchKeys = new Set(["title", "body", "tags"]);
    for (const key of Object.keys(payload)) {
      if (!allowedPatchKeys.has(key)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Field "${key}" is unknown or immutable and cannot be modified via PATCH /v1/platform/social/posts/:id.`,
        );
      }
    }
    const title = asStrictOptionalString(payload["title"], "title");
    const body = asStrictOptionalString(payload["body"], "body");
    const tags = asStrictStringArray(payload["tags"], "tags");
    if (title === undefined && body === undefined && tags === undefined) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "At least one editable field (title, body, or tags) must be provided.",
      );
    }
    const updated = ctx.store.updateSocialPost({
      postId,
      actorId: me.actor_id,
      ...(title !== undefined ? { title } : {}),
      ...(body !== undefined ? { body } : {}),
      ...(tags !== undefined ? { tags } : {}),
    });
    if (updated.isStewardFiltered || updated.isModeratedRemoved) {
      // Never broadcast steward-filtered or moderation-removed post body to non-authors!
      ctx.events.publish({
        type: "social.post.updated",
        actorHandle: me.handle,
        senderActorId: me.actor_id,
        targetActorIds: Object.freeze([me.actor_id]),
        payload: Object.freeze({
          post_id: updated.post.post_id,
          update_kind: "edited",
          post: updated.post,
        }),
      });
      if (!updated.wasStewardFiltered && !updated.isModeratedRemoved) {
        const removalPayload = Object.freeze({
          post_id: updated.post.post_id,
          update_kind: "removed",
        });
        ctx.events.publish({
          type: "social.post.updated",
          actorHandle: me.handle,
          senderActorId: me.actor_id,
          targetActorIds: updated.targetActorIds,
          payload: removalPayload,
          transformForSubscriber: (viewerActorId: string) =>
            viewerActorId === me.actor_id ? null : removalPayload,
        });
      }
    } else {
      ctx.events.publish({
        type: "social.post.updated",
        actorHandle: me.handle,
        senderActorId: me.actor_id,
        targetActorIds: updated.targetActorIds,
        payload: Object.freeze({
          post_id: updated.post.post_id,
          update_kind: "edited",
          post: updated.post,
        }),
      });
    }
    return { status: 200, body: Object.freeze({ post: updated.post }) };
  }

  if (method === "DELETE" && postDetailMatch) {
    const postId = decodeSegment(postDetailMatch[1]);
    const deleted = ctx.store.deleteSocialPost({
      postId,
      actorId: me.actor_id,
    });
    ctx.events.publish({
      type: "social.post.updated",
      actorHandle: me.handle,
      targetActorIds: deleted.targetActorIds,
      payload: Object.freeze({
        post_id: deleted.deleted_post_id,
        update_kind: "deleted",
      }),
    });
    return {
      status: 200,
      body: Object.freeze({
        ok: true,
        deleted_post_id: deleted.deleted_post_id,
      }),
    };
  }

  const postReactMatch =
    /^\/v1\/platform\/social\/posts\/([^/]+)\/react$/.exec(pathname);
  if (method === "POST" && postReactMatch) {
    const postId = decodeSegment(postReactMatch[1]);
    const payload = asObject(req.body);
    const emoji = asOptionalString(payload["emoji"]) ?? "";

    const res = ctx.store.togglePostReaction({
      postId,
      actorId: me.actor_id,
      emoji,
    });

    ctx.events.publish({
      type: "social.post.updated",
      actorHandle: me.handle,
      senderActorId: me.actor_id,
      targetActorIds: ctx.store.filterNonBlockedTargetActorIds(
        me.actor_id,
        ctx.store.getSocialPostEventTargetActorIdsByPostId(postId),
      ),
      payload: Object.freeze({
        post_id: res.post_id,
        update_kind: "reaction",
        action: res.action,
        emoji: res.emoji,
        reactions: res.reactions,
        total_reactions: res.total_reactions,
      }),
      transformForSubscriber: (viewerActorId: string) => {
        const viewerReactions = ctx.store.getPostReactionsForViewer(
          res.post_id,
          viewerActorId,
        );
        return Object.freeze({
          post_id: res.post_id,
          update_kind: "reaction",
          action: res.action,
          emoji: res.emoji,
          reactions: viewerReactions,
          total_reactions: viewerReactions.reduce((sum, r) => sum + r.count, 0),
        });
      },
    });

    return { status: 200, body: res };
  }

  const postBookmarkMatch =
    /^\/v1\/platform\/social\/posts\/([^/]+)\/bookmark$/.exec(pathname);
  if (method === "POST" && postBookmarkMatch) {
    const postId = decodeSegment(postBookmarkMatch[1]);
    const res = ctx.store.togglePostBookmark({
      postId,
      actorId: me.actor_id,
    });
    return { status: 200, body: res };
  }

  const postCommentsMatch =
    /^\/v1\/platform\/social\/posts\/([^/]+)\/comments$/.exec(pathname);
  if (postCommentsMatch) {
    const postId = decodeSegment(postCommentsMatch[1]);
    if (method === "GET") {
      const items = ctx.store.listPostComments(postId, me.actor_id);
      return {
        status: 200,
        body: Object.freeze({ post_id: postId, items }),
      };
    }
    if (method === "POST") {
      const payload = asObject(req.body);
      const body = asStrictOptionalString(payload["body"], "body") ?? "";
      const parentCommentId =
        asStrictOptionalIdRef(
          payload["parent_comment_id"],
          "parent_comment_id",
        ) ?? null;
      const comment = ctx.store.createPostComment({
        postId,
        authorActorId: me.actor_id,
        body,
        parentCommentId,
      });

      ctx.events.publish({
        type: "social.comment.created",
        actorHandle: me.handle,
        targetActorIds:
          ctx.store.getSocialPostEventTargetActorIdsByPostId(postId),
        payload: Object.freeze({
          post_id: postId,
          comment,
        }),
      });
      ctx.orchestrator?.onHumanPostComment({ postId, comment });

      return { status: 201, body: Object.freeze({ comment }) };
    }
  }

  const postForwardMatch =
    /^\/v1\/platform\/social\/posts\/([^/]+)\/forward$/.exec(pathname);
  if (method === "POST" && postForwardMatch) {
    const postId = decodeSegment(postForwardMatch[1]);
    const payload = asObject(req.body);
    const threadId = asOptionalString(payload["thread_id"]);
    const targetHandle = asOptionalString(payload["target_handle"]);
    const commentBody = asOptionalString(payload["comment_body"]);

    const res = ctx.store.forwardPostToThread({
      postId,
      actorId: me.actor_id,
      ...(threadId !== undefined ? { threadId } : {}),
      ...(targetHandle !== undefined ? { targetHandle } : {}),
      ...(commentBody !== undefined ? { commentBody } : {}),
    });

    const deliveryTargets = ctx.store.filterNonBlockedTargetActorIds(
      me.actor_id,
      res.memberActorIds,
      res.thread_id,
    );
    ctx.events.publish({
      type: "im.message.created",
      actorHandle: me.handle,
      senderActorId: me.actor_id,
      threadId: res.thread_id,
      targetActorIds: deliveryTargets,
      payload: Object.freeze({
        thread_id: res.thread_id,
        message: res.message,
      }),
      transformForSubscriber: (viewerActorId: string) => {
        const hydrated = ctx.store.getMessageByIdForViewer(
          res.message.message_id,
          viewerActorId,
        );
        return hydrated
          ? Object.freeze({
              thread_id: res.thread_id,
              message: hydrated,
            })
          : null;
      },
    });
    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: me.handle,
      senderActorId: me.actor_id,
      threadId: res.thread_id,
      targetActorIds: deliveryTargets,
      payload: Object.freeze({
        thread_id: res.thread_id,
        last_message_seq: res.message.seq,
        last_message_at: res.message.created_at,
        reason: "post_forwarded",
      }),
    });
    ctx.events.publish({
      type: "social.post.updated",
      actorHandle: me.handle,
      targetActorIds: ctx.store.getSocialPostEventTargetActorIdsByPostId(
        res.post.post_id,
      ),
      payload: Object.freeze({
        post_id: res.post.post_id,
        update_kind: "forward",
        forward_count: res.post.forward_count,
      }),
    });
    ctx.orchestrator?.onHumanThreadMessage({
      threadId: res.thread_id,
      message: res.message,
    });

    return {
      status: 201,
      body: Object.freeze({
        thread_id: res.thread_id,
        message: res.message,
        post: res.post,
      }),
    };
  }

  const postFeedbackMatch =
    /^\/v1\/platform\/social\/posts\/([^/]+)\/feedback$/.exec(pathname);
  if (method === "POST" && postFeedbackMatch) {
    const postId = decodeSegment(postFeedbackMatch[1]);
    const payload = asObject(req.body);
    const rawKind = (asOptionalString(payload["kind"]) ?? "").trim().toLowerCase();
    if (!isValidFeedbackKind(rawKind)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid "kind": expected surface | useful | high_value | not_interested.',
      );
    }
    const res = ctx.store.recordPostFeedback({
      viewerActorId: me.actor_id,
      postId,
      kind: rawKind as DistributionFeedbackKind,
    });
    return { status: 200, body: res };
  }

  // ─── Autonomous Circles & Steward Governance (`/v1/platform/circles/*`) ──

  if (method === "GET" && pathname === "/v1/platform/circles") {
    const q = searchParams.get("q")?.trim() || undefined;
    const geoCity = searchParams.get("geo_city")?.trim() || undefined;
    const joinedOnly = searchParams.get("joined_only") === "true";
    const rawLimit = searchParams.get("limit");
    const limit =
      rawLimit && /^\d+$/.test(rawLimit)
        ? Number.parseInt(rawLimit, 10)
        : undefined;
    const cursor = searchParams.get("cursor")?.trim() || undefined;
    const res = ctx.store.listCircles({
      viewerActorId: me.actor_id,
      ...(q !== undefined ? { q } : {}),
      ...(geoCity !== undefined ? { geoCity } : {}),
      ...(joinedOnly ? { joinedOnly } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(cursor !== undefined ? { cursor } : {}),
    });
    return buildConditionalJsonResponse(
      res,
      headers["if-none-match"],
      me.actor_id,
    );
  }

  if (method === "POST" && pathname === "/v1/platform/circles") {
    const payload = asObject(req.body);
    if (
      Object.prototype.hasOwnProperty.call(payload, "visibility") &&
      payload["visibility"] !== undefined
    ) {
      if (
        typeof payload["visibility"] !== "string" ||
        payload["visibility"].trim().toLowerCase() !== "public"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Unsupported "visibility": only "public" circles are currently supported.`,
        );
      }
    }
    const title = asStrictOptionalString(payload["title"], "title") ?? "";
    const slug = asStrictOptionalString(payload["slug"], "slug");
    const manifesto =
      asStrictOptionalString(payload["manifesto"], "manifesto") ?? "";
    const geoCity = asStrictOptionalNullableString(
      payload["geo_city"],
      "geo_city",
    );
    const rawToneInput = asStrictOptionalString(
      payload["mineral_tone"],
      "mineral_tone",
    );
    const rawTone = rawToneInput?.trim().toLowerCase();
    if (rawTone !== undefined && !isValidCircleMineralTone(rawTone)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "mineral_tone": "${rawToneInput ?? ""}".`,
      );
    }
    const mineralTone: CircleMineralTone | undefined = rawTone as
      | CircleMineralTone
      | undefined;
    const domainTags = asStrictStringArray(
      payload["domain_tags"],
      "domain_tags",
    );
    const stewardRulesZh =
      asStrictOptionalString(
        payload["steward_rules_zh"],
        "steward_rules_zh",
      ) ?? "";
    const stewardDisplayName = asStrictOptionalString(
      payload["steward_display_name"],
      "steward_display_name",
    );
    const explicitBlacklist = parseOptionalStewardBlacklistPayload(payload);

    const res = ctx.store.createCircle({
      creatorActorId: me.actor_id,
      title,
      ...(slug !== undefined ? { slug } : {}),
      manifesto,
      ...(geoCity !== undefined ? { geo_city: geoCity } : {}),
      ...(mineralTone !== undefined ? { mineral_tone: mineralTone } : {}),
      ...(domainTags !== undefined ? { domain_tags: domainTags } : {}),
      steward_rules_zh: stewardRulesZh,
      ...(stewardDisplayName !== undefined
        ? { steward_display_name: stewardDisplayName }
        : {}),
      ...(explicitBlacklist !== undefined ? { explicitBlacklist } : {}),
    });
    return { status: 201, body: res };
  }

  const circleJoinMatch = /^\/v1\/platform\/circles\/([^/]+)\/join$/.exec(
    pathname,
  );
  if (method === "POST" && circleJoinMatch) {
    const circleId = decodeSegment(circleJoinMatch[1]);
    const res = ctx.store.joinCircle({
      circleIdOrSlug: circleId,
      actorId: me.actor_id,
    });
    return { status: 200, body: res };
  }

  const circleLeaveMatch = /^\/v1\/platform\/circles\/([^/]+)\/leave$/.exec(
    pathname,
  );
  if (method === "POST" && circleLeaveMatch) {
    const circleId = decodeSegment(circleLeaveMatch[1]);
    const res = ctx.store.leaveCircle({
      circleIdOrSlug: circleId,
      actorId: me.actor_id,
    });
    return { status: 200, body: res };
  }

  const circleStewardMatch = /^\/v1\/platform\/circles\/([^/]+)\/steward$/.exec(
    pathname,
  );
  if (method === "PATCH" && circleStewardMatch) {
    const circleId = decodeSegment(circleStewardMatch[1]);
    const payload = asObject(req.body);
    const allowedStewardKeys = new Set([
      "manifesto",
      "steward_rules_zh",
      "mineral_tone",
      "steward_blacklist",
      "steward_blocked_keywords",
      "visibility",
    ]);
    for (const key of Object.keys(payload)) {
      if (!allowedStewardKeys.has(key)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Field "${key}" is unknown or cannot be modified via PATCH /v1/platform/circles/:id/steward.`,
        );
      }
    }
    if (
      Object.prototype.hasOwnProperty.call(payload, "visibility") &&
      payload["visibility"] !== undefined
    ) {
      if (
        typeof payload["visibility"] !== "string" ||
        payload["visibility"].trim().toLowerCase() !== "public"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Unsupported "visibility": only "public" circles are currently supported.`,
        );
      }
    }
    const manifesto = asStrictOptionalString(payload["manifesto"], "manifesto");
    const stewardRulesZh = asStrictOptionalString(
      payload["steward_rules_zh"],
      "steward_rules_zh",
    );
    const rawToneInput = asStrictOptionalString(
      payload["mineral_tone"],
      "mineral_tone",
    );
    const rawTone = rawToneInput?.trim().toLowerCase();
    if (rawTone !== undefined && !isValidCircleMineralTone(rawTone)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "mineral_tone": "${rawToneInput ?? ""}".`,
      );
    }
    const stewardBlacklist = parseOptionalStewardBlacklistPayload(payload);

    const res = ctx.store.updateCircleSteward({
      circleIdOrSlug: circleId,
      actorId: me.actor_id,
      ...(manifesto !== undefined ? { manifesto } : {}),
      ...(stewardRulesZh !== undefined
        ? { steward_rules_zh: stewardRulesZh }
        : {}),
      ...(rawTone !== undefined
        ? { mineral_tone: rawTone as CircleMineralTone }
        : {}),
      ...(stewardBlacklist !== undefined
        ? { steward_blacklist: stewardBlacklist }
        : {}),
    });
    return { status: 200, body: res };
  }

  const circleEssenceMatch =
    /^\/v1\/platform\/circles\/([^/]+)\/essence\/([^/]+)$/.exec(pathname);
  if (method === "POST" && circleEssenceMatch) {
    const circleId = decodeSegment(circleEssenceMatch[1]);
    const postId = decodeSegment(circleEssenceMatch[2]);
    const payload = asObject(req.body);
    const isEssence = asStrictOptionalBoolean(
      payload["is_essence"],
      "is_essence",
    );
    const isPinned = asStrictOptionalBoolean(payload["is_pinned"], "is_pinned");
    const admitFiltered = asStrictOptionalBoolean(
      payload["admit_filtered"],
      "admit_filtered",
    );
    const rawStewardAction = asStrictOptionalString(
      payload["steward_action"],
      "steward_action",
    )?.trim().toLowerCase();
    if (rawStewardAction !== undefined && rawStewardAction !== "approve") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "steward_action": "${rawStewardAction}". Expected "approve".`,
      );
    }

    const res = ctx.store.toggleCircleEssence({
      circleIdOrSlug: circleId,
      postId,
      actorId: me.actor_id,
      ...(isEssence !== undefined ? { is_essence: isEssence } : {}),
      ...(isPinned !== undefined ? { is_pinned: isPinned } : {}),
      ...(admitFiltered !== undefined ? { admit_filtered: admitFiltered } : {}),
      ...(rawStewardAction === "approve" ? { steward_action: "approve" } : {}),
    });
    return { status: 200, body: res };
  }

  const circlePairingConnectMatch =
    /^\/v1\/platform\/circles\/([^/]+)\/pairings\/([^/]+)\/connect$/.exec(
      pathname,
    );
  if (method === "POST" && circlePairingConnectMatch) {
    const circleId = decodeSegment(circlePairingConnectMatch[1]);
    const pairingId = decodeSegment(circlePairingConnectMatch[2]);

    const res = ctx.store.connectCirclePairing({
      circleIdOrSlug: circleId,
      pairingId,
      actorId: me.actor_id,
    });

    if (res.created) {
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          thread_kind: res.thread.thread_kind,
          reason: res.session ? "screening_created" : "created",
        }),
      });
      if (res.welcomeMessage) {
        ctx.events.publish({
          type: "im.message.created",
          actorHandle: res.welcomeMessage.sender.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            message: res.welcomeMessage,
          }),
        });
      }
      if (res.session) {
        const fullSession = res.hostSession ?? res.session;
        ctx.events.publish({
          type: "screening.session.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            action: "created",
            session: res.session,
          }),
          transformForSubscriber: (subscriberActorId) =>
            Object.freeze({
              action: "created",
              session: ctx.store.redactScreeningSessionForViewer(
                fullSession,
                subscriberActorId,
              ),
            }),
        });
      }
    }

    if (res.initialMessageRecord) {
      ctx.events.publish({
        type: "im.message.created",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          message: res.initialMessageRecord,
        }),
      });
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          last_message_seq: res.initialMessageRecord.seq,
          last_message_at: res.initialMessageRecord.created_at,
          reason: "new_message",
        }),
      });
      ctx.orchestrator?.onHumanThreadMessage({
        threadId: res.thread.thread_id,
        message: res.initialMessageRecord,
      });
    }

    return {
      status: 200,
      body: Object.freeze({
        pairing: res.pairing,
        session: res.session,
        thread: res.thread,
      }),
    };
  }

  const circleDetailMatch = /^\/v1\/platform\/circles\/([^/]+)$/.exec(pathname);
  if (method === "PATCH" && circleDetailMatch) {
    const circleId = decodeSegment(circleDetailMatch[1]);
    const payload = asObject(req.body);
    const allowedCirclePatchKeys = new Set([
      "title",
      "manifesto",
      "geo_city",
      "domain_tags",
      "tags",
      "steward_rules_zh",
      "mineral_tone",
      "steward_blacklist",
      "steward_blocked_keywords",
      "visibility",
    ]);
    for (const key of Object.keys(payload)) {
      if (!allowedCirclePatchKeys.has(key)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Field "${key}" is unknown or immutable and cannot be modified via PATCH /v1/platform/circles/:id.`,
        );
      }
    }
    if (
      Object.prototype.hasOwnProperty.call(payload, "visibility") &&
      payload["visibility"] !== undefined
    ) {
      if (
        typeof payload["visibility"] !== "string" ||
        payload["visibility"].trim().toLowerCase() !== "public"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Unsupported "visibility": only "public" circles are currently supported.`,
        );
      }
    }
    const title = asStrictOptionalString(payload["title"], "title");
    const manifesto = asStrictOptionalString(payload["manifesto"], "manifesto");
    const geoCity = asStrictOptionalNullableString(
      payload["geo_city"],
      "geo_city",
    );
    const rawDomainTags = Object.prototype.hasOwnProperty.call(
      payload,
      "domain_tags",
    )
      ? asStrictStringArray(payload["domain_tags"], "domain_tags")
      : Object.prototype.hasOwnProperty.call(payload, "tags")
        ? asStrictStringArray(payload["tags"], "tags")
        : undefined;
    const stewardRulesZh = asStrictOptionalString(
      payload["steward_rules_zh"],
      "steward_rules_zh",
    );
    const rawToneInput = asStrictOptionalString(
      payload["mineral_tone"],
      "mineral_tone",
    );
    const rawTone = rawToneInput?.trim().toLowerCase();
    if (rawTone !== undefined && !isValidCircleMineralTone(rawTone)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "mineral_tone": "${rawToneInput ?? ""}".`,
      );
    }
    const stewardBlacklist = parseOptionalStewardBlacklistPayload(payload);

    const res = ctx.store.updateCircle({
      circleIdOrSlug: circleId,
      actorId: me.actor_id,
      ...(title !== undefined ? { title } : {}),
      ...(manifesto !== undefined ? { manifesto } : {}),
      ...(geoCity !== undefined ? { geo_city: geoCity } : {}),
      ...(rawDomainTags !== undefined ? { domain_tags: rawDomainTags } : {}),
      ...(rawTone !== undefined
        ? { mineral_tone: rawTone as CircleMineralTone }
        : {}),
      ...(stewardRulesZh !== undefined
        ? { steward_rules_zh: stewardRulesZh }
        : {}),
      ...(stewardBlacklist !== undefined
        ? { steward_blacklist: stewardBlacklist }
        : {}),
    });
    return { status: 200, body: res };
  }

  if (method === "GET" && circleDetailMatch) {
    const circleId = decodeSegment(circleDetailMatch[1]);
    const rawModality = searchParams.get("modality")?.trim().toLowerCase();
    const modality: "all" | ContentModality | undefined =
      rawModality === "all"
        ? "all"
        : rawModality && isValidContentModality(rawModality)
          ? rawModality
          : undefined;
    const rawSort = searchParams.get("sort")?.trim().toLowerCase();
    const sort: "editorial" | "latest" | undefined =
      rawSort === "latest" || rawSort === "editorial" ? rawSort : undefined;
    const rawLimit = searchParams.get("limit");
    const limit =
      rawLimit && /^\d+$/.test(rawLimit)
        ? Number.parseInt(rawLimit, 10)
        : undefined;
    const cursor = searchParams.get("cursor")?.trim() || undefined;

    const detail = ctx.store.getCircleDetail({
      circleIdOrSlug: circleId,
      viewerActorId: me.actor_id,
      ...(modality !== undefined ? { modality } : {}),
      ...(sort !== undefined ? { sort } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(cursor !== undefined ? { cursor } : {}),
    });
    return { status: 200, body: detail };
  }

  // ─── AI Semantic Screening Sessions & Human Takeover (`TASK-V10-STEP1`) ──

  if (method === "GET" && pathname === "/v1/platform/screening/sessions") {
    const rawRole = searchParams.get("role")?.trim().toLowerCase();
    const role: "host" | "applicant" | "all" =
      rawRole === "host" || rawRole === "applicant" ? rawRole : "all";
    const rawStatusParam = searchParams.get("status");
    const validScreeningStatuses = new Set<ScreeningSessionStatus>([
      "collecting",
      "matched",
      "borderline",
      "mismatched",
      "handed_off",
      "declined",
    ]);
    let status: ScreeningSessionStatus | undefined;
    if (rawStatusParam !== null) {
      const normalizedStatus = rawStatusParam.trim().toLowerCase();
      if (normalizedStatus.length > 0 && normalizedStatus !== "all") {
        if (normalizedStatus === "human_active") {
          status = "handed_off";
        } else if (
          validScreeningStatuses.has(normalizedStatus as ScreeningSessionStatus)
        ) {
          status = normalizedStatus as ScreeningSessionStatus;
        } else {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            `Invalid screening session status filter "${rawStatusParam}". Expected one of: collecting, matched, borderline, mismatched, handed_off, human_active, declined.`,
          );
        }
      }
    }
    const postId = searchParams.get("post_id")?.trim() || undefined;

    const result = ctx.store.listScreeningSessions({
      viewerActorId: me.actor_id,
      role,
      ...(status !== undefined ? { status } : {}),
      ...(postId !== undefined ? { postId } : {}),
    });
    return { status: 200, body: result };
  }

  const screeningActionMatch =
    /^\/v1\/platform\/screening\/sessions\/([^/]+)\/(takeover|decline)$/.exec(
      pathname,
    );
  if (method === "POST" && screeningActionMatch) {
    const sessionId = decodeSegment(screeningActionMatch[1]);
    const action = screeningActionMatch[2] as "takeover" | "decline";
    const payload = asObject(req.body);

    if (action === "takeover") {
      const rawGreeting = asStrictOptionalNullableString(
        payload["greeting_message"],
        "greeting_message",
      );
      const greetingMessage = rawGreeting === null ? undefined : rawGreeting;
      const res = ctx.store.takeoverScreeningSession({
        sessionId,
        hostActorId: me.actor_id,
        ...(greetingMessage !== undefined ? { greetingMessage } : {}),
      });

      if (res.transitioned) {
        if (res.systemMessage) {
          ctx.events.publish({
            type: "im.message.created",
            actorHandle: me.handle,
            targetActorIds: res.memberActorIds,
            payload: Object.freeze({
              thread_id: res.thread.thread_id,
              message: res.systemMessage,
            }),
          });
        }
        if (res.greetingMessage) {
          ctx.events.publish({
            type: "im.message.created",
            actorHandle: me.handle,
            targetActorIds: res.memberActorIds,
            payload: Object.freeze({
              thread_id: res.thread.thread_id,
              message: res.greetingMessage,
            }),
          });
        }
        ctx.events.publish({
          type: "im.thread.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            bot_mode: "mention_only",
            last_message_seq:
              res.greetingMessage?.seq ?? res.systemMessage?.seq ?? undefined,
            last_message_at:
              res.greetingMessage?.created_at ??
              res.systemMessage?.created_at ??
              res.thread.last_message_at,
            reason: "screening_handed_off",
          }),
        });
        ctx.events.publish({
          type: "screening.session.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            action: "handed_off",
            session: res.session,
          }),
          transformForSubscriber: (subscriberActorId) =>
            Object.freeze({
              action: "handed_off",
              session: ctx.store.redactScreeningSessionForViewer(
                res.session,
                subscriberActorId,
              ),
            }),
        });
      }

      return {
        status: 200,
        body: Object.freeze({
          session: res.session,
          thread: res.thread,
          system_message: res.systemMessage,
          greeting_message: res.greetingMessage,
        }),
      };
    }

    // decline
    const rawPoliteNote = asStrictOptionalNullableString(
      payload["polite_note"],
      "polite_note",
    );
    const politeNote = rawPoliteNote === null ? undefined : rawPoliteNote;
    const res = ctx.store.declineScreeningSession({
      sessionId,
      hostActorId: me.actor_id,
      ...(politeNote !== undefined ? { politeNote } : {}),
    });

    if (res.transitioned) {
      if (res.politeMessage) {
        ctx.events.publish({
          type: "im.message.created",
          actorHandle: res.politeMessage.sender.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            message: res.politeMessage,
          }),
        });
        ctx.events.publish({
          type: "im.thread.updated",
          actorHandle: res.politeMessage.sender.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            bot_mode: "mention_only",
            last_message_seq: res.politeMessage.seq,
            last_message_at: res.politeMessage.created_at,
            reason: "screening_declined",
          }),
        });
      } else {
        ctx.events.publish({
          type: "im.thread.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            bot_mode: "mention_only",
            reason: "screening_declined",
          }),
        });
      }

      ctx.events.publish({
        type: "screening.session.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          action: "declined",
          session: res.session,
        }),
        transformForSubscriber: (subscriberActorId) =>
          Object.freeze({
            action: "declined",
            session: ctx.store.redactScreeningSessionForViewer(
              res.session,
              subscriberActorId,
            ),
          }),
      });
    }

    return {
      status: 200,
      body: Object.freeze({
        session: res.session,
        thread: res.thread,
        polite_message: res.politeMessage,
      }),
    };
  }

  const screeningDetailMatch =
    /^\/v1\/platform\/screening\/sessions\/([^/]+)$/.exec(pathname);
  if (method === "GET" && screeningDetailMatch) {
    const sessionId = decodeSegment(screeningDetailMatch[1]);
    const detail = ctx.store.getScreeningSessionForActor(
      sessionId,
      me.actor_id,
    );
    return { status: 200, body: detail };
  }

  // ─── Host Intake Gatekeeper Management & Commercial True-Demand Wedge (v5.2) ──

  if (method === "GET" && pathname === "/v1/platform/intake-links/overview") {
    return {
      status: 200,
      body: ctx.store.getIntakeLinksOverview(me.actor_id),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/intake-links") {
    if (me.kind !== "human") {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only human host accounts can configure public intake links.",
      );
    }
    const payload = asObject(req.body);
    const rawSourceKind = asStrictOptionalString(
      payload["source_kind"],
      "source_kind",
    );
    let sourceKind: "profile" | "post" | undefined;
    if (rawSourceKind !== undefined) {
      if (rawSourceKind !== "profile" && rawSourceKind !== "post") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "source_kind": expected "profile" or "post".',
        );
      }
      sourceKind = rawSourceKind;
    }
    const sourcePostId = asStrictOptionalNullableString(
      payload["source_post_id"],
      "source_post_id",
    );
    const slug = asStrictOptionalString(payload["slug"], "slug");
    const publicTitle = asStrictOptionalString(
      payload["public_title"],
      "public_title",
    );
    const publicWelcome = asStrictOptionalString(
      payload["public_welcome"],
      "public_welcome",
    );
    const criteriaSummary = asStrictOptionalString(
      payload["criteria_summary"],
      "criteria_summary",
    );
    const questionsToAsk = asStrictOptionalString(
      payload["questions_to_ask"],
      "questions_to_ask",
    );
    const rejectRules = asStrictOptionalString(
      payload["reject_rules"],
      "reject_rules",
    );
    const serviceMenu = parseOptionalServiceMenuInput(payload["service_menu"]);
    const sampleDeliverablePreview = asStrictOptionalString(
      payload["sample_deliverable_preview"],
      "sample_deliverable_preview",
    );
    const availabilityLabel = asStrictOptionalString(
      payload["availability_label"],
      "availability_label",
    );
    const responseSlaLabel = asStrictOptionalString(
      payload["response_sla_label"],
      "response_sla_label",
    );
    const quickPrompts = asStrictStringArray(
      payload["quick_prompts"],
      "quick_prompts",
    );
    const referredBySlug = asStrictOptionalNullableString(
      payload["referred_by_slug"],
      "referred_by_slug",
    );
    const rawStatus = asStrictOptionalString(payload["status"], "status");
    let status: PublicIntakeLinkStatus | undefined;
    if (rawStatus !== undefined) {
      if (
        rawStatus !== "active" &&
        rawStatus !== "paused" &&
        rawStatus !== "revoked"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "status": expected "active", "paused", or "revoked".',
        );
      }
      status = rawStatus;
    }

    const res = ctx.store.upsertIntakeLink(me.actor_id, {
      ...(sourceKind !== undefined ? { source_kind: sourceKind } : {}),
      ...(sourcePostId !== undefined ? { source_post_id: sourcePostId } : {}),
      ...(slug !== undefined ? { slug } : {}),
      ...(publicTitle !== undefined ? { public_title: publicTitle } : {}),
      ...(publicWelcome !== undefined ? { public_welcome: publicWelcome } : {}),
      ...(criteriaSummary !== undefined
        ? { criteria_summary: criteriaSummary }
        : {}),
      ...(questionsToAsk !== undefined
        ? { questions_to_ask: questionsToAsk }
        : {}),
      ...(rejectRules !== undefined ? { reject_rules: rejectRules } : {}),
      ...(serviceMenu !== undefined ? { service_menu: serviceMenu } : {}),
      ...(sampleDeliverablePreview !== undefined
        ? { sample_deliverable_preview: sampleDeliverablePreview }
        : {}),
      ...(availabilityLabel !== undefined
        ? { availability_label: availabilityLabel }
        : {}),
      ...(responseSlaLabel !== undefined
        ? { response_sla_label: responseSlaLabel }
        : {}),
      ...(quickPrompts !== undefined ? { quick_prompts: quickPrompts } : {}),
      ...(referredBySlug !== undefined
        ? { referred_by_slug: referredBySlug }
        : {}),
      ...(status !== undefined ? { status } : {}),
    });

    const refreshedMe = ctx.store.getMe(me.actor_id);
    ctx.events.publish({
      type: "profile.updated",
      actorHandle: refreshedMe.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({ kind: "updated", actor: refreshedMe }),
    });
    return { status: 200, body: res };
  }

  const updateIntakeLinkMatch =
    /^\/v1\/platform\/intake-links\/([^/]+)$/.exec(pathname);
  if (method === "PATCH" && updateIntakeLinkMatch) {
    const linkId = decodeSegment(updateIntakeLinkMatch[1]);
    const payload = asObject(req.body);
    const publicTitle = asStrictOptionalString(
      payload["public_title"],
      "public_title",
    );
    const publicWelcome = asStrictOptionalString(
      payload["public_welcome"],
      "public_welcome",
    );
    const criteriaSummary = asStrictOptionalString(
      payload["criteria_summary"],
      "criteria_summary",
    );
    const questionsToAsk = asStrictOptionalString(
      payload["questions_to_ask"],
      "questions_to_ask",
    );
    const rejectRules = asStrictOptionalString(
      payload["reject_rules"],
      "reject_rules",
    );
    const serviceMenu = parseOptionalServiceMenuInput(payload["service_menu"]);
    const sampleDeliverablePreview = asStrictOptionalString(
      payload["sample_deliverable_preview"],
      "sample_deliverable_preview",
    );
    const availabilityLabel = asStrictOptionalString(
      payload["availability_label"],
      "availability_label",
    );
    const responseSlaLabel = asStrictOptionalString(
      payload["response_sla_label"],
      "response_sla_label",
    );
    const quickPrompts = asStrictStringArray(
      payload["quick_prompts"],
      "quick_prompts",
    );
    const resetSlug = asStrictOptionalBoolean(
      payload["reset_slug"],
      "reset_slug",
    );
    const rawStatus = asStrictOptionalString(payload["status"], "status");
    let status: PublicIntakeLinkStatus | undefined;
    if (rawStatus !== undefined) {
      if (
        rawStatus !== "active" &&
        rawStatus !== "paused" &&
        rawStatus !== "revoked"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "status": expected "active", "paused", or "revoked".',
        );
      }
      status = rawStatus;
    }

    const res = ctx.store.updateIntakeLink(me.actor_id, linkId, {
      ...(publicTitle !== undefined ? { public_title: publicTitle } : {}),
      ...(publicWelcome !== undefined ? { public_welcome: publicWelcome } : {}),
      ...(criteriaSummary !== undefined
        ? { criteria_summary: criteriaSummary }
        : {}),
      ...(questionsToAsk !== undefined
        ? { questions_to_ask: questionsToAsk }
        : {}),
      ...(rejectRules !== undefined ? { reject_rules: rejectRules } : {}),
      ...(serviceMenu !== undefined ? { service_menu: serviceMenu } : {}),
      ...(sampleDeliverablePreview !== undefined
        ? { sample_deliverable_preview: sampleDeliverablePreview }
        : {}),
      ...(availabilityLabel !== undefined
        ? { availability_label: availabilityLabel }
        : {}),
      ...(responseSlaLabel !== undefined
        ? { response_sla_label: responseSlaLabel }
        : {}),
      ...(quickPrompts !== undefined ? { quick_prompts: quickPrompts } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(resetSlug !== undefined ? { reset_slug: resetSlug } : {}),
    });

    const refreshedMe = ctx.store.getMe(me.actor_id);
    ctx.events.publish({
      type: "profile.updated",
      actorHandle: refreshedMe.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({ kind: "updated", actor: refreshedMe }),
    });
    return { status: 200, body: res };
  }

  const updateIntakeSessionMatch =
    /^\/v1\/platform\/intake-sessions\/([^/]+)$/.exec(pathname);
  if (method === "PATCH" && updateIntakeSessionMatch) {
    const sessionId = decodeSegment(updateIntakeSessionMatch[1]);
    const payload = asObject(req.body);
    const rawHostAction = asStrictOptionalString(
      payload["host_action_status"],
      "host_action_status",
    );
    if (
      rawHostAction !== "unread" &&
      rawHostAction !== "shortlisted" &&
      rawHostAction !== "proposal_drafted" &&
      rawHostAction !== "archived"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid "host_action_status": expected "unread", "shortlisted", "proposal_drafted", or "archived".',
      );
    }
    const hostActionStatus: PublicIntakeHostActionStatus = rawHostAction;
    const res = ctx.store.updateIntakeSessionHostStatus(
      me.actor_id,
      sessionId,
      hostActionStatus,
    );
    ctx.events.publish({
      type: "screening.session.updated",
      actorHandle: me.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        action: "intake_session_status_updated",
        intake_session_id: sessionId,
        host_action_status: hostActionStatus,
      }),
    });
    return { status: 200, body: res };
  }

  if (
    method === "POST" &&
    pathname === "/v1/platform/commercial/evaluate-inquiry"
  ) {
    const payload = asObject(req.body);
    const inquiryText =
      asStrictOptionalString(payload["inquiry_text"], "inquiry_text") ?? "";
    const intakeSessionId = asStrictOptionalString(
      payload["intake_session_id"],
      "intake_session_id",
    );
    const rawAppendMode = asStrictOptionalString(
      payload["append_mode"],
      "append_mode",
    );
    let appendMode: "append_round" | "replace_text" | undefined;
    if (rawAppendMode !== undefined) {
      if (
        rawAppendMode !== "append_round" &&
        rawAppendMode !== "replace_text"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "append_mode": expected "append_round" or "replace_text".',
        );
      }
      appendMode = rawAppendMode;
    }
    const guestDisplayName = asStrictOptionalString(
      payload["guest_display_name"],
      "guest_display_name",
    );
    const guestOrg = asStrictOptionalString(payload["guest_org"], "guest_org");
    const guestContactValue = asStrictOptionalString(
      payload["guest_contact_value"],
      "guest_contact_value",
    );
    const criteriaSummary = asStrictOptionalString(
      payload["criteria_summary"],
      "criteria_summary",
    );
    const questionsToAsk = asStrictOptionalString(
      payload["questions_to_ask"],
      "questions_to_ask",
    );
    const rejectRules = asStrictOptionalString(
      payload["reject_rules"],
      "reject_rules",
    );
    const isSample = asStrictOptionalBoolean(payload["is_sample"], "is_sample");

    const evaluated = ctx.store.evaluatePastedCommercialInquiry(me.actor_id, {
      inquiry_text: inquiryText,
      ...(intakeSessionId !== undefined
        ? { intake_session_id: intakeSessionId }
        : {}),
      ...(appendMode !== undefined ? { append_mode: appendMode } : {}),
      ...(guestDisplayName !== undefined
        ? { guest_display_name: guestDisplayName }
        : {}),
      ...(guestOrg !== undefined ? { guest_org: guestOrg } : {}),
      ...(guestContactValue !== undefined
        ? { guest_contact_value: guestContactValue }
        : {}),
      ...(criteriaSummary !== undefined
        ? { criteria_summary: criteriaSummary }
        : {}),
      ...(questionsToAsk !== undefined
        ? { questions_to_ask: questionsToAsk }
        : {}),
      ...(rejectRules !== undefined ? { reject_rules: rejectRules } : {}),
      ...(isSample !== undefined ? { is_sample: isSample } : {}),
    });

    ctx.events.publish({
      type: "screening.session.updated",
      actorHandle: me.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        action: "pasted_inquiry_evaluated",
        intake_session_id: evaluated.session.intake_session_id,
      }),
    });
    return { status: 200, body: evaluated };
  }

  if (method === "GET" && pathname === "/v1/platform/commercial/roi-summary") {
    let windowDays: number | undefined;
    if (searchParams.has("window_days")) {
      const rawW = (searchParams.get("window_days") ?? "").trim();
      const parsedW = Number(rawW);
      if (!Number.isFinite(parsedW) || parsedW <= 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "window_days": expected a positive number.',
        );
      }
      windowDays = Math.trunc(parsedW);
    }

    let hourlyRateCny: number | undefined;
    if (searchParams.has("hourly_rate_cny")) {
      const rawRate = (searchParams.get("hourly_rate_cny") ?? "").trim();
      const parsedRate = Number(rawRate);
      if (!Number.isFinite(parsedRate) || parsedRate <= 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "hourly_rate_cny": expected a positive number.',
        );
      }
      hourlyRateCny = parsedRate;
    }

    const live = ctx.getLiveRuntimeInspections(me.actor_id);
    const connectedFamilies = new Set<string>();
    if (live.runnerOnline) {
      for (const insp of live.inspections) {
        if (insp.state === "available" && insp.authenticated && insp.model_ready) {
          const parsedFam = parseOarFamilyFromConnectorId(insp.connector_id);
          if (parsedFam) {
            connectedFamilies.add(parsedFam);
          }
        }
      }
    }
    if (ctx.cliMemoryService) {
      const memOv = ctx.cliMemoryService.getOverview(me.actor_id);
      for (const cli of memOv.connected_clis) {
        if (cli.ready && cli.oar_runtime_family) {
          connectedFamilies.add(cli.oar_runtime_family);
        }
      }
    }

    const roi = ctx.store.getCommercialRoiSummary({
      hostActorId: me.actor_id,
      ...(windowDays !== undefined ? { windowDays } : {}),
      ...(hourlyRateCny !== undefined ? { hourlyRateCny } : {}),
      connectedCliFamilies: [...connectedFamilies],
    });
    return { status: 200, body: roi };
  }

  if (
    method === "POST" &&
    pathname === "/v1/platform/commercial/draft-proposal"
  ) {
    const payload = asObject(req.body);
    const screeningSessionId = asStrictOptionalString(
      payload["screening_session_id"],
      "screening_session_id",
    );
    const intakeSessionId = asStrictOptionalString(
      payload["intake_session_id"],
      "intake_session_id",
    );
    const rawInquiryText = asStrictOptionalString(
      payload["raw_inquiry_text"],
      "raw_inquiry_text",
    );
    const clientName = asStrictOptionalString(
      payload["client_name"],
      "client_name",
    );
    const customInstruction = asStrictOptionalString(
      payload["custom_instruction"],
      "custom_instruction",
    );
    const quotedTotalMinor = parseOptionalNullableMinorAmount(
      payload["quoted_total_minor"],
      "quoted_total_minor",
    );
    const quotedCurrency = asStrictOptionalString(
      payload["quoted_currency"],
      "quoted_currency",
    );
    const deliveryWeeks = parseOptionalPositiveWeeks(
      payload["delivery_weeks"],
      "delivery_weeks",
    );
    const rawDeliverableKind = asStrictOptionalString(
      payload["deliverable_kind"],
      "deliverable_kind",
    );
    let deliverableKind: "quote_proposal" | "due_diligence_memo" | undefined;
    if (rawDeliverableKind !== undefined) {
      if (
        rawDeliverableKind !== "quote_proposal" &&
        rawDeliverableKind !== "due_diligence_memo"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "deliverable_kind": expected "quote_proposal" or "due_diligence_memo".',
        );
      }
      deliverableKind = rawDeliverableKind;
    }
    const industryTemplateKind = parseOptionalIndustryTemplateKind(
      payload["industry_template_kind"],
    );
    const pricingMode = parseOptionalCommercialPricingMode(
      payload["pricing_mode"],
    );
    const tiers = parseOptionalProposalTiers(payload["tiers"]);
    const addons = parseOptionalProposalAddons(payload["addons"]);
    const defaultTierId =
      payload["default_tier_id"] === null
        ? null
        : asStrictOptionalString(payload["default_tier_id"], "default_tier_id");
    const narrativeBlocks = asStrictStringArray(
      payload["narrative_blocks"],
      "narrative_blocks",
    );
    const referenceAssetIds = asStrictStringArray(
      payload["reference_asset_ids"],
      "reference_asset_ids",
    );

    let cliMemoryMarkdown = "";
    const cliMemoryPreferenceRules: string[] = [];
    if (ctx.cliMemoryService) {
      const memOv = ctx.cliMemoryService.getOverview(me.actor_id);
      cliMemoryMarkdown = memOv.memory_markdown;
      for (const pref of memOv.preferences ?? []) {
        if (pref.status !== "dismissed") {
          const ruleLine = (pref.summary || pref.title).trim();
          if (ruleLine.length > 0) {
            cliMemoryPreferenceRules.push(ruleLine);
          }
        }
      }
    }
    const readyLocalOarFamily = resolveReadyLocalOarFamilyForActor(
      ctx,
      me.actor_id,
    );

    const drafted = ctx.store.draftCommercialProposal({
      hostActorId: me.actor_id,
      input: {
        ...(screeningSessionId !== undefined
          ? { screening_session_id: screeningSessionId }
          : {}),
        ...(intakeSessionId !== undefined
          ? { intake_session_id: intakeSessionId }
          : {}),
        ...(rawInquiryText !== undefined
          ? { raw_inquiry_text: rawInquiryText }
          : {}),
        ...(clientName !== undefined ? { client_name: clientName } : {}),
        ...(deliverableKind !== undefined
          ? { deliverable_kind: deliverableKind }
          : {}),
        ...(industryTemplateKind !== undefined
          ? { industry_template_kind: industryTemplateKind }
          : {}),
        ...(pricingMode !== undefined ? { pricing_mode: pricingMode } : {}),
        ...(tiers !== undefined ? { tiers } : {}),
        ...(addons !== undefined ? { addons } : {}),
        ...(defaultTierId !== undefined
          ? { default_tier_id: defaultTierId }
          : {}),
        ...(narrativeBlocks !== undefined
          ? { narrative_blocks: narrativeBlocks }
          : {}),
        ...(referenceAssetIds !== undefined
          ? { reference_asset_ids: referenceAssetIds }
          : {}),
        ...(customInstruction !== undefined
          ? { custom_instruction: customInstruction }
          : {}),
        ...(quotedTotalMinor !== undefined
          ? { quoted_total_minor: quotedTotalMinor }
          : {}),
        ...(quotedCurrency !== undefined
          ? { quoted_currency: quotedCurrency }
          : {}),
        ...(deliveryWeeks !== undefined
          ? { delivery_weeks: deliveryWeeks }
          : {}),
      },
      cliMemoryMarkdown,
      cliMemoryPreferenceRules,
      readyLocalOarFamily,
    });

    ctx.events.publish({
      type: "im.message.created",
      actorHandle: me.handle,
      targetActorIds: drafted.member_actor_ids,
      payload: Object.freeze({
        thread_id: drafted.thread_id,
        message: drafted.user_message,
      }),
    });
    ctx.events.publish({
      type: "im.message.created",
      actorHandle: drafted.bot_message.sender.handle,
      targetActorIds: drafted.member_actor_ids,
      payload: Object.freeze({
        thread_id: drafted.thread_id,
        message: drafted.bot_message,
      }),
    });
    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: drafted.bot_message.sender.handle,
      targetActorIds: drafted.member_actor_ids,
      payload: Object.freeze({
        thread_id: drafted.thread_id,
        last_message_seq: drafted.bot_message.seq,
        last_message_at: drafted.bot_message.created_at,
        reason: "commercial_proposal_drafted",
      }),
    });
    ctx.events.publish({
      type: "workspace.task.updated",
      actorHandle: drafted.bot_message.sender.handle,
      targetActorIds: drafted.member_actor_ids,
      payload: Object.freeze({
        action: "delivered",
        task: drafted.task,
      }),
    });
    ctx.events.publish({
      type: "screening.session.updated",
      actorHandle: me.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        action: "proposal_drafted",
        task_id: drafted.task_id,
        ...(drafted.updated_screening_session
          ? { session: drafted.updated_screening_session }
          : {}),
        ...(drafted.updated_intake_session
          ? { intake_session_id: drafted.updated_intake_session.intake_session_id }
          : {}),
      }),
    });

    return {
      status: 201,
      body: Object.freeze({
        thread_id: drafted.thread_id,
        task_id: drafted.task_id,
        task: drafted.task,
        execution_channel: drafted.execution_channel,
        used_cli_family: drafted.used_cli_family,
        applied_memory_rules_count: drafted.applied_memory_rules_count,
        compilation: drafted.compilation,
      }),
    };
  }

  if (method === "GET" && pathname === "/v1/platform/commercial/rules") {
    if (me.kind !== "human") {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only human host accounts can manage commercial pricing rules.",
      );
    }
    return {
      status: 200,
      body: ctx.store.listCommercialRules(me.actor_id),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/commercial/rules") {
    if (me.kind !== "human") {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only human host accounts can manage commercial pricing rules.",
      );
    }
    const payload = asObject(req.body);
    const ruleId = asStrictOptionalString(payload["rule_id"], "rule_id");
    const rawCategory =
      asStrictOptionalString(payload["category"], "category") ?? "";
    const validCategories: readonly CommercialRuleCategory[] = [
      "payment_schedule",
      "min_price_floor",
      "delivery_duration",
      "revision_cap",
      "warranty_sla",
      "tax_invoice",
      "scope_exclusion",
      "handover_condition",
    ];
    if (!validCategories.includes(rawCategory as CommercialRuleCategory)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "category": "${rawCategory}".`,
      );
    }
    const category = rawCategory as CommercialRuleCategory;
    const title = asStrictOptionalString(payload["title"], "title") ?? "";
    const clauseText =
      asStrictOptionalString(payload["clause_text"], "clause_text") ?? "";
    const rawVisibility = asStrictOptionalString(
      payload["visibility"],
      "visibility",
    );
    let visibility: CommercialRuleVisibility | undefined;
    if (rawVisibility !== undefined) {
      if (
        rawVisibility !== "client_contract_clause" &&
        rawVisibility !== "internal_guardrail_only"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "visibility": expected "client_contract_clause" or "internal_guardrail_only".',
        );
      }
      visibility = rawVisibility;
    }
    const enabled = asStrictOptionalBoolean(payload["enabled"], "enabled");
    const rawEffect = payload["effect"];
    if (
      rawEffect !== undefined &&
      (rawEffect === null ||
        typeof rawEffect !== "object" ||
        Array.isArray(rawEffect))
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid "effect": must be an object.',
      );
    }
    const effect = rawEffect as Readonly<Record<string, unknown>> | undefined;
    const sourceTaskId = asStrictOptionalNullableString(
      payload["source_task_id"],
      "source_task_id",
    );

    const upserted = ctx.store.upsertCommercialRule(me.actor_id, {
      ...(ruleId !== undefined ? { rule_id: ruleId } : {}),
      category,
      title,
      clause_text: clauseText,
      ...(visibility !== undefined ? { visibility } : {}),
      ...(enabled !== undefined ? { enabled } : {}),
      ...(effect !== undefined ? { effect } : {}),
      ...(sourceTaskId !== undefined ? { source_task_id: sourceTaskId } : {}),
    });

    ctx.events.publish({
      type: "cli.memory.updated",
      actorHandle: me.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        action: "commercial_rule_upserted",
        rule_id: upserted.rule.rule_id,
      }),
    });

    return {
      status: 200,
      body: upserted,
    };
  }

  const deleteCommercialRuleMatch =
    /^\/v1\/platform\/commercial\/rules\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && deleteCommercialRuleMatch) {
    if (me.kind !== "human") {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only human host accounts can manage commercial pricing rules.",
      );
    }
    const ruleId = decodeSegment(deleteCommercialRuleMatch[1]);
    const deleted = ctx.store.deleteCommercialRule(me.actor_id, ruleId);

    ctx.events.publish({
      type: "cli.memory.updated",
      actorHandle: me.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        action: "commercial_rule_deleted",
        rule_id: ruleId,
      }),
    });

    return {
      status: 200,
      body: deleted,
    };
  }

  if (
    method === "GET" &&
    pathname === "/v1/platform/commercial/reference-assets"
  ) {
    if (me.kind !== "human") {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only human host accounts can manage commercial reference assets.",
      );
    }
    return {
      status: 200,
      body: Object.freeze({
        assets: ctx.store.listHostReferenceAssets(me.actor_id),
      }),
    };
  }

  if (
    method === "POST" &&
    pathname === "/v1/platform/commercial/reference-assets"
  ) {
    if (me.kind !== "human") {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only human host accounts can manage commercial reference assets.",
      );
    }
    const payload = asObject(req.body);
    const assetId = asStrictOptionalString(payload["asset_id"], "asset_id");
    const alias = asStrictOptionalString(payload["alias"], "alias") ?? "";
    const localPath = asStrictOptionalString(
      payload["local_path"],
      "local_path",
    );
    const stackTags = asStrictStringArray(
      payload["stack_tags"],
      "stack_tags",
    );
    const enabled = asStrictOptionalBoolean(payload["enabled"], "enabled");

    const upserted = ctx.store.upsertHostReferenceAsset(me.actor_id, {
      ...(assetId !== undefined ? { asset_id: assetId } : {}),
      alias,
      ...(localPath !== undefined ? { local_path: localPath } : {}),
      ...(stackTags !== undefined ? { stack_tags: stackTags } : {}),
      ...(enabled !== undefined ? { enabled } : {}),
    });

    return {
      status: 200,
      body: upserted,
    };
  }

  const deleteReferenceAssetMatch =
    /^\/v1\/platform\/commercial\/reference-assets\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && deleteReferenceAssetMatch) {
    if (me.kind !== "human") {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only human host accounts can manage commercial reference assets.",
      );
    }
    const assetId = decodeSegment(deleteReferenceAssetMatch[1]);
    return {
      status: 200,
      body: ctx.store.deleteHostReferenceAsset(me.actor_id, assetId),
    };
  }

  if (
    method === "POST" &&
    pathname === "/v1/platform/commercial/overflow-leads"
  ) {
    if (me.kind !== "human") {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only human host accounts can publish overflow commercial leads.",
      );
    }
    const payload = asObject(req.body);
    const intakeSessionId = asStrictOptionalString(
      payload["intake_session_id"],
      "intake_session_id",
    );
    const screeningSessionId = asStrictOptionalString(
      payload["screening_session_id"],
      "screening_session_id",
    );
    const rawRequirementSummary = asStrictOptionalString(
      payload["raw_requirement_summary"],
      "raw_requirement_summary",
    );
    const budgetBandLabel =
      asStrictOptionalString(
        payload["budget_band_label"],
        "budget_band_label",
      ) ?? "";
    const timelineLabel = asStrictOptionalString(
      payload["timeline_label"],
      "timeline_label",
    );
    const techStackTags = asStrictStringArray(
      payload["tech_stack_tags"],
      "tech_stack_tags",
    );
    const referralFeeNote = asStrictOptionalString(
      payload["referral_fee_note"],
      "referral_fee_note",
    );
    const circleId = asStrictOptionalIdRef(payload["circle_id"], "circle_id");
    const clientConsentConfirmed =
      asStrictOptionalBoolean(
        payload["client_consent_confirmed"],
        "client_consent_confirmed",
      ) ?? false;

    const post = ctx.store.publishOverflowLeadToPlaza(me.actor_id, {
      ...(intakeSessionId !== undefined
        ? { intake_session_id: intakeSessionId }
        : {}),
      ...(screeningSessionId !== undefined
        ? { screening_session_id: screeningSessionId }
        : {}),
      ...(rawRequirementSummary !== undefined
        ? { raw_requirement_summary: rawRequirementSummary }
        : {}),
      budget_band_label: budgetBandLabel,
      ...(timelineLabel !== undefined ? { timeline_label: timelineLabel } : {}),
      ...(techStackTags !== undefined
        ? { tech_stack_tags: techStackTags }
        : {}),
      ...(referralFeeNote !== undefined
        ? { referral_fee_note: referralFeeNote }
        : {}),
      ...(circleId !== undefined ? { circle_id: circleId } : {}),
      client_consent_confirmed: clientConsentConfirmed,
    });

    const isStewardIntercepted =
      ctx.store.distribution.isPostStewardFiltered(post.post_id);
    ctx.events.publish({
      type: "social.post.created",
      actorHandle: me.handle,
      targetActorIds: isStewardIntercepted
        ? Object.freeze([me.actor_id])
        : ctx.store.getSocialPostEventTargetActorIds(
            post.channel?.thread_id ?? null,
          ),
      payload: Object.freeze({ post }),
    });

    return {
      status: 201,
      body: Object.freeze({ post }),
    };
  }

  // ─── Workspace Tasks & Artifacts ─────────────────────────────────────────

  if (method === "POST" && pathname === "/v1/platform/workspace/tasks") {
    const payload = asObject(req.body);
    const title = (asOptionalString(payload["title"]) ?? "").trim();
    const goal = (asOptionalString(payload["goal"]) ?? title).trim();
    if (title.length === 0 || goal.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Workspace task creation requires non-empty "title" and "goal".',
      );
    }
    const threadId = asOptionalString(payload["thread_id"])?.trim() || null;
    const destination = threadId !== null ? ctx.store.getThreadSummaryForActor(threadId, me.actor_id) : null;
    const explicitBotHandle =
      asOptionalString(payload["assigned_bot_handle"])?.trim().replace(/^@+/, "") ||
      asOptionalString(payload["bot_handle"])?.trim().replace(/^@+/, "");
    const defaultBotHandle = ctx.store.projectReviews.main(me.actor_id)?.handle ?? "";
    const rawBotHandle = explicitBotHandle || defaultBotHandle;
    const botActor = ctx.store.resolveActorByHandle(rawBotHandle);
    if (!botActor) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Assigned bot "@${rawBotHandle}" not found.`,
      );
    }
    if (botActor.kind !== "bot") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Assigned actor "@${botActor.handle}" is a human account, not a Bot.`,
      );
    }
    const assignedOwner = ctx.store.getBotOwnerActorId(botActor.actor_id);
    if (assignedOwner && assignedOwner !== me.actor_id) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "不能调用他人的助手。");
    }
    if (ctx.store.isBlockedEitherDirection(me.actor_id, botActor.actor_id)) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Cannot assign task to blocked Bot "@${botActor.handle}".`,
      );
    }
    const rawPerm = asOptionalString(payload["permission_profile"]);
    const permissionProfile: PlatformPermissionProfile =
      rawPerm === "read_only_probe" ? "read_only_probe" : "managed_workspace";
    const sourceProjectDir =
      asOptionalString(payload["source_project_dir"])?.trim() || null;
    const rawDomain = payload["resource_domain"];
    const resourceDomain: BcResourceDomain = isValidResourceDomain(rawDomain)
      ? rawDomain
      : threadId !== null && !destination?.is_agent_task
        ? "team"
        : "personal";
    const domainSpaceId =
      asOptionalString(payload["domain_space_id"])?.trim() ||
      (resourceDomain === "personal"
        ? `personal:${me.actor_id}`
        : `team:${threadId ?? "unassigned"}`);
    const rawBillingMode = payload["billing_mode"];
    const billingMode: BcBillingMode = isValidBillingMode(rawBillingMode)
      ? rawBillingMode
      : botActor.bot_engine === "local_oar"
        ? "external_unobserved"
        : botActor.bot_engine === "cloud_api"
          ? "external_unobserved"
          : "not_applicable";
    const billingAccountId =
      asOptionalString(payload["billing_account_id"])?.trim() || null;
    const externalVendorAccountRef =
      asOptionalString(payload["external_vendor_account_ref"])?.trim() || null;
    const estimatedPlatformFeeCny = asOptionalNumber(
      payload["estimated_platform_fee_cny"],
    );
    const targetDeviceId =
      asOptionalString(payload["target_device_id"])?.trim() || null;
    const collabExecutionMode: CollabExecutionMode =
      parseCollabExecutionModeStrict(payload) ?? "single";
    if (destination?.is_agent_task && (destination.peer_actor?.actor_id !== botActor.actor_id ||
        botActor.handle !== defaultBotHandle || resourceDomain !== "personal" ||
        domainSpaceId !== `personal:${me.actor_id}` || collabExecutionMode !== "single")) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "私人任务只允许本人通过主 Agent 继续。");
    }

    const effectiveIdempotencyKey =
      headers["idempotency-key"]?.trim() ||
      asOptionalString(payload["idempotency_key"])?.trim() ||
      null;

    const createTaskNow = () => {
      // Pre-validate billing attribution & personal device ownership BEFORE committing workspace task
      // so rejected requests NEVER leave orphaned `failed` workspace tasks!
      ctx.store.ledger.assertActorCanUseDevice(targetDeviceId, me.actor_id);
      ctx.store.ledger.resolveBillingAttribution({
        actorId: me.actor_id,
        resourceDomain,
        domainSpaceId,
        billingMode,
        billingAccountId,
        externalVendorAccountRef,
        estimatedPlatformFeeCny: estimatedPlatformFeeCny ?? null,
        checkQuota: true,
      });
      const wsTask = ctx.store.createWorkspaceTask({
        threadId,
        title,
        goal,
        requestedByActorId: me.actor_id,
        assignedBotActorId: botActor.actor_id,
        permissionProfile,
        sourceProjectDir,
        collabExecutionMode,
      });
      try {
        const ledgerTask = ctx.store.ledger.createLedgerTask({
          explicitTaskId: wsTask.task_id,
          workspaceTaskId: wsTask.task_id,
          threadId,
          title,
          goal,
          resourceDomain,
          domainSpaceId,
          requestedByActorId: me.actor_id,
          executorActorId: botActor.actor_id,
          targetDeviceId,
          connectorId: botActor.connector_id,
          permissionProfile,
          sourceProjectDir,
          billingMode,
          billingAccountId,
          externalVendorAccountRef,
          estimatedPlatformFeeCny: estimatedPlatformFeeCny ?? null,
        });
        if (ctx.orchestrator) {
          const dispatchThreadId =
            threadId ??
            ctx.store.createOrGetDirectThread(me.actor_id, botActor.handle)
              .thread.thread_id;
          const sent = ctx.store.sendMessage({
            threadId: dispatchThreadId,
            senderActorId: me.actor_id,
            body: `@${botActor.handle} /task ${goal}`,
            taskId: wsTask.task_id,
          });
          ctx.events.publish({
            type: "im.message.created",
            actorHandle: me.handle,
            targetActorIds: sent.memberActorIds,
            payload: Object.freeze({
              thread_id: dispatchThreadId,
              message: sent.message,
            }),
          });
          ctx.orchestrator.onHumanThreadMessage({
            threadId: dispatchThreadId,
            message: sent.message,
            collabExecutionMode,
            existingTaskId: wsTask.task_id,
            explicitBotActorId: botActor.actor_id,
          });
        }
        return {
          status: 201,
          body: Object.freeze({ task: wsTask, ledger_task: ledgerTask }),
          resourceId: wsTask.task_id,
        };
      } catch (err) {
        // Roll back workspace task if billing/domain validation fails
        ctx.store.failWorkspaceTask(
          wsTask.task_id,
          err instanceof Error ? err.message : "Ledger validation rejected",
        );
        throw err;
      }
    };

    if (effectiveIdempotencyKey !== null) {
      const idem = await ctx.store.ledger.executeIdempotent({
        actorId: me.actor_id,
        routeKey: "POST:/v1/platform/workspace/tasks",
        method: "POST",
        path: pathname,
        idempotencyKey: effectiveIdempotencyKey,
        businessParams: {
          thread_id: threadId,
          title,
          goal,
          assigned_bot_handle: botActor.handle,
          permission_profile: permissionProfile,
          source_project_dir: sourceProjectDir,
          resource_domain: resourceDomain,
          domain_space_id: domainSpaceId,
          billing_mode: billingMode,
          billing_account_id: billingAccountId,
          external_vendor_account_ref: externalVendorAccountRef,
          estimated_platform_fee_cny: estimatedPlatformFeeCny ?? null,
          target_device_id: targetDeviceId,
          collab_execution_mode: collabExecutionMode,
        },
        handler: createTaskNow,
      });
      return {
        status: idem.status,
        headers: idem.headers,
        body: idem.body,
      };
    }

    // Validate billing BEFORE creating workspace task when non-idempotent too
    ctx.store.ledger.assertActorCanUseDevice(targetDeviceId, me.actor_id);
    ctx.store.ledger.resolveBillingAttribution({
      actorId: me.actor_id,
      resourceDomain,
      domainSpaceId,
      billingMode,
      billingAccountId,
      externalVendorAccountRef,
      estimatedPlatformFeeCny: estimatedPlatformFeeCny ?? null,
      checkQuota: true,
    });
    const created = createTaskNow();
    return { status: created.status, body: created.body };
  }

  if (method === "GET" && pathname === "/v1/platform/workspace/tasks") {
    const threadId = searchParams.get("thread_id") ?? undefined;
    const rawStatus = searchParams.get("status");
    const validStatuses = new Set<WorkspaceTaskStatus>([
      "queued",
      "running",
      "waiting_approval",
      "stop_requested",
      "delivered",
      "accepted",
      "failed",
      "stopped",
      "verification_required",
    ]);
    const status: WorkspaceTaskStatus | undefined =
      rawStatus && validStatuses.has(rawStatus as WorkspaceTaskStatus)
        ? (rawStatus as WorkspaceTaskStatus)
        : undefined;

    const items = ctx.store.listWorkspaceTasksForActor(me.actor_id, {
      ...(threadId !== undefined ? { threadId } : {}),
      ...(status !== undefined ? { status } : {}),
    });
    const pendingDecisionCount = items.filter((t) =>
      ctx.store.canActorDecideWorkspaceTask(t, me.actor_id),
    ).length;

    return {
      status: 200,
      body: Object.freeze({
        items,
        pending_decision_count: pendingDecisionCount,
      }),
    };
  }

  const wsTaskClientAcceptanceMatch =
    /^\/v1\/platform\/workspace\/tasks\/([^/]+)\/client-acceptance$/.exec(
      pathname,
    );
  if (wsTaskClientAcceptanceMatch) {
    const taskId = decodeSegment(wsTaskClientAcceptanceMatch[1]);
    if (method === "GET") {
      const acceptance = ctx.store.getTaskClientAcceptanceForOwner({
        taskId,
        actorId: me.actor_id,
      });
      return {
        status: 200,
        body: Object.freeze({ acceptance }),
      };
    }
    if (method === "POST") {
      const payload = asObject(req.body ?? {});
      const resetToken = asStrictOptionalBoolean(
        payload["reset_token"],
        "reset_token",
      );
      const rawStatus = asStrictOptionalString(payload["status"], "status");
      let status: ClientAcceptanceLinkStatus | undefined;
      if (rawStatus !== undefined) {
        if (rawStatus !== "active" && rawStatus !== "revoked") {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            'Invalid "status": expected "active" or "revoked".',
          );
        }
        status = rawStatus;
      }
      const upserted = ctx.store.upsertTaskClientAcceptanceLink({
        taskId,
        actorId: me.actor_id,
        ...(resetToken !== undefined ? { resetToken } : {}),
        ...(status !== undefined ? { status } : {}),
      });
      return {
        status: 200,
        body: upserted,
      };
    }
  }

  const wsTaskCommercialCompilationMatch =
    /^\/v1\/platform\/workspace\/tasks\/([^/]+)\/commercial-compilation$/.exec(
      pathname,
    );
  if (method === "GET" && wsTaskCommercialCompilationMatch) {
    const taskId = decodeSegment(wsTaskCommercialCompilationMatch[1]);
    const compilation = ctx.store.getTaskCommercialCompilation({
      taskId,
      actorId: me.actor_id,
    });
    return {
      status: 200,
      body: Object.freeze({ compilation }),
    };
  }

  const wsTaskRecompileProposalMatch =
    /^\/v1\/platform\/workspace\/tasks\/([^/]+)\/recompile-proposal$/.exec(
      pathname,
    );
  if (method === "POST" && wsTaskRecompileProposalMatch) {
    const taskId = decodeSegment(wsTaskRecompileProposalMatch[1]);
    const payload = asObject(req.body ?? {});
    const quotedTotalMinor = parseOptionalNullableMinorAmount(
      payload["quoted_total_minor"],
      "quoted_total_minor",
    );
    const quotedCurrency = asStrictOptionalString(
      payload["quoted_currency"],
      "quoted_currency",
    );
    const deliveryWeeks = parseOptionalPositiveWeeks(
      payload["delivery_weeks"],
      "delivery_weeks",
    );
    const disabledRuleIds = asStrictStringArray(
      payload["disabled_rule_ids"],
      "disabled_rule_ids",
    );
    let paymentSplitsPctOverride: readonly number[] | undefined;
    if (payload["payment_splits_pct_override"] !== undefined) {
      if (!Array.isArray(payload["payment_splits_pct_override"])) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "payment_splits_pct_override": must be an array of positive integers summing to 100.',
        );
      }
      const nums: number[] = [];
      for (const v of payload["payment_splits_pct_override"]) {
        if (typeof v !== "number" || !Number.isSafeInteger(v) || v <= 0) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            'Invalid "payment_splits_pct_override": every item must be a positive integer.',
          );
        }
        nums.push(v);
      }
      paymentSplitsPctOverride = Object.freeze(nums);
    }
    const industryTemplateKind = parseOptionalIndustryTemplateKind(
      payload["industry_template_kind"],
    );
    const pricingMode = parseOptionalCommercialPricingMode(
      payload["pricing_mode"],
    );
    const tiers = parseOptionalProposalTiers(payload["tiers"]);
    const addons = parseOptionalProposalAddons(payload["addons"]);
    const defaultTierId = asStrictOptionalNullableString(
      payload["default_tier_id"],
      "default_tier_id",
    );
    const narrativeBlocks = asStrictStringArray(
      payload["narrative_blocks"],
      "narrative_blocks",
    );
    const forceSupersedeBaseContract = asStrictOptionalBoolean(
      payload["force_supersede_base_contract"],
      "force_supersede_base_contract",
    );

    let cliMemoryMarkdown = "";
    const cliMemoryPreferenceRules: string[] = [];
    if (ctx.cliMemoryService) {
      const memOv = ctx.cliMemoryService.getOverview(me.actor_id);
      cliMemoryMarkdown = memOv.memory_markdown;
      for (const pref of memOv.preferences ?? []) {
        if (pref.status !== "dismissed") {
          const ruleLine = (pref.summary || pref.title).trim();
          if (ruleLine.length > 0) {
            cliMemoryPreferenceRules.push(ruleLine);
          }
        }
      }
    }

    const recompiled = ctx.store.recompileTaskProposal({
      taskId,
      actorId: me.actor_id,
      input: {
        ...(quotedTotalMinor !== undefined
          ? { quoted_total_minor: quotedTotalMinor }
          : {}),
        ...(quotedCurrency !== undefined
          ? { quoted_currency: quotedCurrency }
          : {}),
        ...(deliveryWeeks !== undefined
          ? { delivery_weeks: deliveryWeeks }
          : {}),
        ...(disabledRuleIds !== undefined
          ? { disabled_rule_ids: disabledRuleIds }
          : {}),
        ...(paymentSplitsPctOverride !== undefined
          ? { payment_splits_pct_override: paymentSplitsPctOverride }
          : {}),
        ...(industryTemplateKind !== undefined
          ? { industry_template_kind: industryTemplateKind }
          : {}),
        ...(pricingMode !== undefined ? { pricing_mode: pricingMode } : {}),
        ...(tiers !== undefined ? { tiers } : {}),
        ...(addons !== undefined ? { addons } : {}),
        ...(defaultTierId !== undefined
          ? { default_tier_id: defaultTierId }
          : {}),
        ...(narrativeBlocks !== undefined
          ? { narrative_blocks: narrativeBlocks }
          : {}),
        ...(forceSupersedeBaseContract !== undefined
          ? { force_supersede_base_contract: forceSupersedeBaseContract }
          : {}),
      },
      cliMemoryMarkdown,
      cliMemoryPreferenceRules,
    });

    if (recompiled.refreshedMessage && recompiled.task.thread_id) {
      ctx.events.publish({
        type: "im.message.updated",
        actorHandle: me.handle,
        targetActorIds: recompiled.memberActorIds,
        payload: Object.freeze({
          thread_id: recompiled.task.thread_id,
          message: recompiled.refreshedMessage,
        }),
      });
    }
    ctx.events.publish({
      type: "workspace.task.updated",
      actorHandle: me.handle,
      targetActorIds: recompiled.memberActorIds,
      payload: Object.freeze({
        action: "proposal_recompiled",
        task: recompiled.task,
      }),
    });

    return {
      status: 200,
      body: Object.freeze({
        task: recompiled.task,
        compilation: recompiled.compilation,
      }),
    };
  }

  const wsTaskWbsProbeMatch =
    /^\/v1\/platform\/workspace\/tasks\/([^/]+)\/wbs-probe$/.exec(pathname);
  if (method === "POST" && wsTaskWbsProbeMatch) {
    const taskId = decodeSegment(wsTaskWbsProbeMatch[1]);
    const payload = asObject(req.body ?? {});
    const referenceAssetIds = asStrictStringArray(
      payload["reference_asset_ids"],
      "reference_asset_ids",
    );
    const readyLocalOarFamily = resolveReadyLocalOarFamilyForActor(
      ctx,
      me.actor_id,
    );
    const res = ctx.store.triggerTaskWbsProbe({
      taskId,
      actorId: me.actor_id,
      ...(referenceAssetIds !== undefined ? { referenceAssetIds } : {}),
      readyLocalOarFamily,
    });
    return {
      status: 200,
      body: res,
    };
  }

  const wsTaskChangeOrdersMatch =
    /^\/v1\/platform\/workspace\/tasks\/([^/]+)\/change-orders$/.exec(pathname);
  if (method === "POST" && wsTaskChangeOrdersMatch) {
    const taskId = decodeSegment(wsTaskChangeOrdersMatch[1]);
    const payload = asObject(req.body ?? {});
    const reasonKind = parseOptionalChangeOrderReasonKind(
      payload["reason_kind"],
    );
    const title = asStrictOptionalString(payload["title"], "title") ?? "";
    const deltaItems = parseOptionalChangeOrderDeltaItems(
      payload["delta_items"],
    );
    let deltaAmountMinor: number | undefined;
    if (payload["delta_amount_minor"] !== undefined) {
      const rawAmt = payload["delta_amount_minor"];
      if (typeof rawAmt !== "number" || !Number.isSafeInteger(rawAmt)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "delta_amount_minor": expected a safe integer minor amount.',
        );
      }
      deltaAmountMinor = rawAmt;
    }
    const currency = asStrictOptionalString(payload["currency"], "currency");
    let deltaDeliveryWeeks: number | undefined;
    if (payload["delta_delivery_weeks"] !== undefined) {
      const rawWeeks = payload["delta_delivery_weeks"];
      if (typeof rawWeeks !== "number" || !Number.isFinite(rawWeeks)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "delta_delivery_weeks": expected a number.',
        );
      }
      deltaDeliveryWeeks = Math.round(rawWeeks);
    }
    const settlementPolicy = parseOptionalChangeOrderSettlementPolicy(
      payload["settlement_policy"],
    );

    const created = ctx.store.createTaskChangeOrder({
      taskId,
      actorId: me.actor_id,
      input: {
        ...(reasonKind !== undefined ? { reason_kind: reasonKind } : {}),
        title,
        ...(deltaItems !== undefined ? { delta_items: deltaItems } : {}),
        ...(deltaAmountMinor !== undefined
          ? { delta_amount_minor: deltaAmountMinor }
          : {}),
        ...(currency !== undefined ? { currency } : {}),
        ...(deltaDeliveryWeeks !== undefined
          ? { delta_delivery_weeks: deltaDeliveryWeeks }
          : {}),
        ...(settlementPolicy !== undefined
          ? { settlement_policy: settlementPolicy }
          : {}),
      },
    });

    ctx.events.publish({
      type: "workspace.task.updated",
      actorHandle: created.hostHandle,
      targetActorIds: Object.freeze([created.hostActorId]),
      payload: Object.freeze({
        action: "change_order_created",
        task: created.task,
        change_order: created.change_order,
      }),
    });

    return {
      status: 201,
      body: Object.freeze({
        change_order: created.change_order,
        acceptance: created.acceptance,
      }),
    };
  }

  const wsTaskMilestoneUpdateMatch =
    /^\/v1\/platform\/workspace\/tasks\/([^/]+)\/milestones\/([^/]+)$/.exec(
      pathname,
    );
  if (
    (method === "POST" || method === "PATCH") &&
    wsTaskMilestoneUpdateMatch
  ) {
    const taskId = decodeSegment(wsTaskMilestoneUpdateMatch[1]);
    const milestoneId = decodeSegment(wsTaskMilestoneUpdateMatch[2]);
    const payload = asObject(req.body ?? {});
    const previewNoteMd = asStrictOptionalString(
      payload["preview_note_md"],
      "preview_note_md",
    );
    const deliveryStatus = parseOptionalMilestoneDeliveryStatus(
      payload["delivery_status"],
    );
    const markPaidVerified = asStrictOptionalBoolean(
      payload["mark_paid_verified"],
      "mark_paid_verified",
    );
    const paymentChannel = parseOptionalMilestonePaymentChannel(
      payload["payment_channel"],
    );
    const paymentReference = asStrictOptionalString(
      payload["payment_reference"],
      "payment_reference",
    );

    const updated = ctx.store.updateOwnerDealMilestone({
      taskId,
      milestoneId,
      actorId: me.actor_id,
      input: {
        ...(previewNoteMd !== undefined
          ? { preview_note_md: previewNoteMd }
          : {}),
        ...(deliveryStatus !== undefined
          ? { delivery_status: deliveryStatus }
          : {}),
        ...(markPaidVerified !== undefined
          ? { mark_paid_verified: markPaidVerified }
          : {}),
        ...(paymentChannel !== undefined
          ? { payment_channel: paymentChannel }
          : {}),
        ...(paymentReference !== undefined
          ? { payment_reference: paymentReference }
          : {}),
      },
    });

    ctx.events.publish({
      type: "workspace.task.updated",
      actorHandle: updated.hostHandle,
      targetActorIds: Object.freeze([updated.hostActorId]),
      payload: Object.freeze({
        action: "deal_milestone_updated",
        task_id: taskId,
        milestone: updated.milestone,
      }),
    });

    return {
      status: 200,
      body: Object.freeze({
        milestone: updated.milestone,
        milestones: updated.milestones,
        escrow_assets: updated.escrow_assets,
        paid_verified_total_minor: updated.paid_verified_total_minor,
      }),
    };
  }

  const wsTaskEscrowAssetsMatch =
    /^\/v1\/platform\/workspace\/tasks\/([^/]+)\/escrow-assets$/.exec(pathname);
  if (method === "POST" && wsTaskEscrowAssetsMatch) {
    const taskId = decodeSegment(wsTaskEscrowAssetsMatch[1]);
    const payload = asObject(req.body ?? {});
    const filename =
      asStrictOptionalString(payload["filename"], "filename") ?? "";
    const mimeType = asStrictOptionalString(payload["mime_type"], "mime_type");
    const contentText = asStrictOptionalString(
      payload["content_text"],
      "content_text",
    );
    const contentBase64 = asStrictOptionalString(
      payload["content_base64"],
      "content_base64",
    );
    const fileManifestPreview = asStrictStringArray(
      payload["file_manifest_preview"],
      "file_manifest_preview",
    );
    const milestoneId = asStrictOptionalNullableString(
      payload["milestone_id"],
      "milestone_id",
    );
    const unlockPolicy = parseOptionalEscrowUnlockPolicy(
      payload["unlock_policy"],
    );

    const uploaded = ctx.store.uploadTaskEscrowAsset({
      taskId,
      actorId: me.actor_id,
      input: {
        filename,
        ...(mimeType !== undefined ? { mime_type: mimeType } : {}),
        ...(contentText !== undefined ? { content_text: contentText } : {}),
        ...(contentBase64 !== undefined
          ? { content_base64: contentBase64 }
          : {}),
        ...(fileManifestPreview !== undefined
          ? { file_manifest_preview: fileManifestPreview }
          : {}),
        ...(milestoneId !== undefined ? { milestone_id: milestoneId } : {}),
        ...(unlockPolicy !== undefined ? { unlock_policy: unlockPolicy } : {}),
      },
    });

    ctx.events.publish({
      type: "workspace.task.updated",
      actorHandle: uploaded.hostHandle,
      targetActorIds: Object.freeze([uploaded.hostActorId]),
      payload: Object.freeze({
        action: "escrow_asset_uploaded",
        task_id: taskId,
        asset: uploaded.asset,
      }),
    });

    return {
      status: 201,
      body: Object.freeze({
        asset: uploaded.asset,
        escrow_assets: uploaded.escrow_assets,
      }),
    };
  }

  const wsTaskActionMatch =
    /^\/v1\/platform\/workspace\/tasks\/([^/]+)\/(approve|accept|reopen|publish-to-feed|revise|rollback|stop|handoff|promote-to-bot|select-variant)$/.exec(
      pathname,
    );
  if (method === "POST" && wsTaskActionMatch) {
    const taskId = decodeSegment(wsTaskActionMatch[1]);
    const action = wsTaskActionMatch[2] as
      | "approve"
      | "accept"
      | "reopen"
      | "publish-to-feed"
      | "revise"
      | "rollback"
      | "stop"
      | "handoff"
      | "promote-to-bot"
      | "select-variant";

    if (action === "reopen") {
      const payload = asObject(req.body);
      const reason = asOptionalString(payload["reason"]);
      const forceSupersede = asStrictOptionalBoolean(
        payload["force_supersede_base_contract"],
        "force_supersede_base_contract",
      );
      const res = ctx.store.reopenWorkspaceTask({
        taskId,
        actorId: me.actor_id,
        ...(reason !== undefined ? { reason } : {}),
        ...(forceSupersede !== undefined
          ? { forceSupersedeBaseContract: forceSupersede }
          : {}),
      });
      ctx.events.publish({
        type: "workspace.task.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({ action: "reopened", task: res.task }),
      });
      return {
        status: 200,
        body: Object.freeze({ task: res.task }),
      };
    }

    if (action === "select-variant") {
      const payload = asObject(req.body);
      const variantId = asOptionalString(payload["variant_id"]) ?? "";
      const accept =
        typeof payload["accept"] === "boolean" ? payload["accept"] : true;
      const forceSupersede = asStrictOptionalBoolean(
        payload["force_supersede_base_contract"],
        "force_supersede_base_contract",
      );
      const res = ctx.store.selectWorkspaceTaskVariant({
        taskId,
        actorId: me.actor_id,
        variantId,
        accept,
        ...(forceSupersede !== undefined
          ? { forceSupersedeBaseContract: forceSupersede }
          : {}),
      });

      ctx.events.publish({
        type: "workspace.task.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          action: "select_variant",
          variant_id: res.task.selected_variant_id,
          task: res.task,
        }),
      });
      if (res.refreshedMessage && res.task.thread_id) {
        ctx.events.publish({
          type: "im.message.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.task.thread_id,
            message_id: res.refreshedMessage.message_id,
            update_kind: "task_variant_selected",
            message: res.refreshedMessage,
          }),
        });
      }

      return {
        status: 200,
        body: Object.freeze({
          task: res.task,
          message: res.refreshedMessage,
        }),
      };
    }

    if (action === "promote-to-bot") {
      const payload = asObject(req.body);
      const rawMode = asOptionalString(payload["mode"])?.trim();
      const mode: TaskToBotPromoteMode =
        rawMode === "attach_to_existing_bot"
          ? "attach_to_existing_bot"
          : "create_bot";
      const displayName = asOptionalString(payload["display_name"]);
      const triggerHint = asOptionalString(payload["trigger_hint"]);
      const res = ctx.store.promoteWorkspaceTaskToBot({
        taskId,
        viewerActorId: me.actor_id,
        mode,
        ...(displayName !== undefined ? { displayName } : {}),
        ...(triggerHint !== undefined ? { triggerHint } : {}),
        liveRunnerAvailableOarFamily:
          ctx.orchestrator?.findFirstAvailableOarFamily() ?? null,
      });

      ctx.events.publish({
        type: "profile.updated",
        actorHandle: res.bot.handle,
        targetActorIds: null,
        payload: Object.freeze({
          kind: mode === "create_bot" ? "bot_created" : "playbook_rule_added",
          actor: res.bot,
        }),
      });
      ctx.events.publish({
        type: "camp.updated",
        actorHandle: me.handle,
        targetActorIds: Object.freeze([me.actor_id]),
        payload: Object.freeze({
          reason: "task_promoted_to_bot",
          bot_handle: res.bot.handle,
          extracted_rules_count: res.extracted_rules_count,
        }),
      });

      return { status: 201, body: res };
    }

    if (action === "handoff") {
      if (!ctx.orchestrator) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          503,
          "Bot orchestrator is unavailable for single-hop task handoff.",
        );
      }
      const payload = asObject(req.body);
      const reviewerBotHandle = asOptionalString(payload["reviewer_bot_handle"]);
      const instructions = asOptionalString(payload["instructions"]);
      const res = ctx.orchestrator.handoffTaskForReview({
        taskId,
        requester: me,
        ...(reviewerBotHandle !== undefined ? { reviewerBotHandle } : {}),
        ...(instructions !== undefined ? { instructions } : {}),
      });
      return {
        status: 200,
        body: Object.freeze({
          task: res.task,
          review: res.review,
        }),
      };
    }

    if (action === "stop") {
      ctx.store.assertCanManageWorkspaceTaskLifecycle(
        taskId,
        me.actor_id,
        "停止该任务",
      );
      return stopExecutionByTaskOrMessage({ taskId, messageId: null });
    }

    if (action === "revise") {
      const payload = asObject(req.body);
      const feedback = asOptionalString(payload["feedback"]) ?? "";
      const annotations = parseArtifactAnnotations(payload["annotations"]);
      const selected = annotations[0];
      if (selected?.selection) {
        if (payload["expected_revision"] !== undefined && payload["expected_revision"] !== selected.selection.expected_revision) {
          throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 409, "版本不一致，请重新选择稿件。");
        }
        if (!ctx.orchestrator) throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 409, "任务服务暂不可用。");
        return await ctx.orchestrator.replyToDraft(taskId, me, {...selected, selection: selected.selection},
          () => resolvePlatformActor({ctx, headers, bearerToken, searchParams, method}).actor_id);
      }
      const reopenAccepted = payload["reopen_accepted"] === true;
      if (annotations.length > 0) {
        const preCheckTask = ctx.store.assertCanControlWorkspaceTask(
          taskId,
          me.actor_id,
        );
        const botEngine = preCheckTask.assigned_bot.bot_engine ?? "builtin";
        if (
          botEngine === "builtin" &&
          preCheckTask.status !== "stopped" &&
          preCheckTask.status !== "failed" &&
          preCheckTask.status !== "queued" &&
          preCheckTask.status !== "running" &&
          preCheckTask.status !== "stop_requested" &&
          (preCheckTask.status !== "accepted" || reopenAccepted) &&
          preCheckTask.artifacts.length > 0
        ) {
          validateMarkdownAnnotationsPreFlight({
            artifacts: preCheckTask.artifacts,
            annotations,
            feedback,
            nextRevision: preCheckTask.revision + 1,
          });
        }
      }
      const forceSupersede = asStrictOptionalBoolean(
        payload["force_supersede_base_contract"],
        "force_supersede_base_contract",
      );
      const expected = payload["expected_revision"];
      if (expected!==undefined && (typeof expected!=="number" || !Number.isSafeInteger(expected) || expected<1))
        throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED,400,"请核对修改版本。");
      const res = ctx.store.beginWorkspaceTaskRevision({
        ...(expected!==undefined?{expectedRevision:expected}:{}),
        taskId,
        actorId: me.actor_id,
        feedback,
        ...(annotations.length > 0 ? { annotations } : {}),
        ...(reopenAccepted ? { reopenAccepted: true } : {}),
        ...(forceSupersede !== undefined
          ? { forceSupersedeBaseContract: forceSupersede }
          : {}),
      });

      if (res.revisionMessage && res.task.thread_id) {
        ctx.events.publish({
          type: "im.message.created",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.task.thread_id,
            message: res.revisionMessage,
          }),
        });
        ctx.events.publish({
          type: "im.thread.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.task.thread_id,
            last_message_seq: res.revisionMessage.seq,
            last_message_at: res.revisionMessage.created_at,
            reason: "task_revised",
          }),
        });
      }
      ctx.events.publish({
        type: "workspace.task.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({ action: "revise", task: res.task }),
      });

      ctx.orchestrator?.reviseWorkspaceTask({
        task: res.task,
        prevRevision: res.prevRevision,
        prevArtifacts: res.prevArtifacts,
        prevApplyStatus: res.prevApplyStatus,
        prevPatchManifest: res.prevPatchManifest,
        feedback: res.effectiveFeedback,
        annotations: res.annotations,
        requester: me,
        revisionMessage: res.revisionMessage,
      });

      return {
        status: 200,
        body: Object.freeze({
          task: res.task,
          revision_message: res.revisionMessage,
        }),
      };
    }

    if (action === "rollback") {
      const currentTask = ctx.store.assertCanManageWorkspaceTaskLifecycle(
        taskId,
        me.actor_id,
        "回滚该任务",
      );
      const payload = asObject(req.body);
      const requireDiskApply = payload["require_disk_apply"] === true;
      const hasExplicitTargetRevision =
        Object.prototype.hasOwnProperty.call(payload, "target_revision") &&
        payload["target_revision"] !== undefined;
      let targetRevision: number | undefined;
      if (hasExplicitTargetRevision) {
        const rawTarget = payload["target_revision"];
        if (
          typeof rawTarget !== "number" ||
          !Number.isSafeInteger(rawTarget) ||
          rawTarget < 1
        ) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            'Invalid "target_revision": expected a positive safe integer less than the current revision.',
          );
        }
        targetRevision = rawTarget;
      }

      const useSnapshotRollback =
        hasExplicitTargetRevision ||
        (!requireDiskApply &&
          currentTask.apply_status !== "applied" &&
          currentTask.revision > 1);

      if (useSnapshotRollback) {
        const forceSupersede = asStrictOptionalBoolean(
          payload["force_supersede_base_contract"],
          "force_supersede_base_contract",
        );
        const res = ctx.store.rollbackWorkspaceTaskToRevision({
          taskId,
          actorId: me.actor_id,
          ...(targetRevision !== undefined ? { targetRevision } : {}),
          ...(forceSupersede !== undefined
            ? { forceSupersedeBaseContract: forceSupersede }
            : {}),
        });
        ctx.events.publish({
          type: "workspace.task.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({ action: "rolled_back", task: res.task }),
        });
        if (res.refreshedMessage && res.task.thread_id) {
          ctx.events.publish({
            type: "im.message.updated",
            actorHandle: me.handle,
            targetActorIds: res.memberActorIds,
            payload: Object.freeze({
              thread_id: res.task.thread_id,
              message: res.refreshedMessage,
            }),
          });
        }
        return {
          status: 200,
          body: Object.freeze({
            task: res.task,
            target_revision: res.target_revision,
            rollback_mode: "snapshot",
          }),
        };
      }

      const { runnerOnline } = ctx.getLiveRuntimeInspections(me.actor_id);
      if (!runnerOnline && !requireDiskApply) {
        throw new BotCampApiError(
          API_ERROR_CODES.RUNNER_OFFLINE,
          409,
          "本机 Runner 当前离线，需本机 Runner 在线后才能执行本地目录安全回滚。",
        );
      }
      const res = ctx.store.beginWorkspaceTaskRollback({
        taskId,
        actorId: me.actor_id,
      });
      ctx.events.publish({
        type: "workspace.task.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({ action: "rolling_back", task: res.task }),
      });
      return {
        status: 200,
        body: Object.freeze({
          task: res.task,
          job: res.job,
          rollback_job_id: res.job.job_id,
        }),
      };
    }

    if (action === "approve") {
      const currentTask = ctx.store.assertCanReadWorkspaceTask(taskId, me.actor_id);
      ctx.store.assertWorkspaceTaskOwnerCanApprove(taskId, me.actor_id);
      const approvePayload = asObject(req.body);
      const expectedRevision = asOptionalNumber(approvePayload["expected_revision"]);
      if (
        expectedRevision !== undefined &&
        expectedRevision !== currentTask.revision
      ) {
        throw new BcLedgerError(
          BC_LEDGER_ERROR_CODES.APPROVAL_STALE_VERSION,
          409,
          `Approval targets stale task revision v${String(expectedRevision)}; current revision is v${String(currentTask.revision)}.`,
          {
            details: {
              task_id: taskId,
              expected_revision: expectedRevision,
              current_revision: currentTask.revision,
            },
          },
        );
      }
      const expectedDiffSha = asOptionalString(
        approvePayload["expected_diff_sha256"],
      );
      if (
        expectedDiffSha !== undefined &&
        expectedDiffSha !== (currentTask.diff_sha256 ?? "")
      ) {
        throw new BcLedgerError(
          BC_LEDGER_ERROR_CODES.APPROVAL_STALE_VERSION,
          409,
          `Approval diff_sha256 mismatch for task "${taskId}"; diff has changed since review.`,
        );
      }
      if (
        Object.prototype.hasOwnProperty.call(
          approvePayload,
          "expected_source_project_dir",
        )
      ) {
        const expectedDir =
          approvePayload["expected_source_project_dir"] === null
            ? null
            : asOptionalString(approvePayload["expected_source_project_dir"]) ?? null;
        if (expectedDir !== (currentTask.source_project_dir ?? null)) {
          throw new BcLedgerError(
            BC_LEDGER_ERROR_CODES.APPROVAL_STALE_VERSION,
            409,
            `Approval source_project_dir mismatch for task "${taskId}"; target directory changed.`,
          );
        }
      }
      const expectedPerm = asOptionalString(
        approvePayload["expected_permission_profile"],
      );
      if (
        expectedPerm !== undefined &&
        expectedPerm !== currentTask.permission_profile
      ) {
        throw new BcLedgerError(
          BC_LEDGER_ERROR_CODES.APPROVAL_STALE_VERSION,
          409,
          `Approval permission_profile mismatch for task "${taskId}"; profile changed from "${expectedPerm}" to "${currentTask.permission_profile}".`,
        );
      }
      const explicitApprovalId = asOptionalString(approvePayload["approval_id"]);
      if (explicitApprovalId !== undefined) {
        ctx.store.ledger.verifyAndConsumeApproval({
          taskId,
          approvalId: explicitApprovalId,
          actorId: me.actor_id,
          consume: true,
        });
      }

      const needsDiskApply =
        currentTask.source_project_dir !== null &&
        (currentTask.apply_status === "pending_apply" ||
          currentTask.apply_status === "conflict");

      if (needsDiskApply) {
        const payload = asObject(req.body);
        const requireDiskApply = payload["require_disk_apply"] === true;
        const { runnerOnline } = ctx.getLiveRuntimeInspections(me.actor_id);
        if (!runnerOnline && !requireDiskApply) {
          throw new BotCampApiError(
            API_ERROR_CODES.RUNNER_OFFLINE,
            409,
            "本机 Runner 当前离线，需本机 Runner 在线后才能将变更安全写入本地工程目录。",
          );
        }

        const res = ctx.store.beginWorkspaceTaskDiskApply({
          taskId,
          actorId: me.actor_id,
        });
        ctx.events.publish({
          type: "workspace.task.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({ action: "applying", task: res.task }),
        });
        if (res.task.thread_id && res.memberActorIds) {
          ctx.events.publish({
            type: "im.thread.updated",
            actorHandle: me.handle,
            targetActorIds: res.memberActorIds,
            payload: Object.freeze({
              thread_id: res.task.thread_id,
              reason: "task_applying",
              task_id: res.task.task_id,
            }),
          });
        }
        return {
          status: 200,
          body: Object.freeze({
            task: res.task,
            job: res.job,
            disk_apply_queued: true,
            apply_job_id: res.job.job_id,
          }),
        };
      }

      const res = ctx.store.approveWorkspaceTask(taskId, me.actor_id);
      ctx.events.publish({
        type: "workspace.task.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({ action: "approve", task: res.task }),
      });
      if (res.task.thread_id && res.memberActorIds) {
        ctx.events.publish({
          type: "im.thread.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.task.thread_id,
            reason: "task_approved",
            task_id: res.task.task_id,
          }),
        });
      }
      return {
        status: 200,
        body: Object.freeze({
          task: res.task,
          disk_apply_queued: false,
          apply_job_id: null,
        }),
      };
    }

    if (action === "accept") {
      const res = ctx.store.acceptWorkspaceTask(taskId, me.actor_id);
      ctx.events.publish({
        type: "workspace.task.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({ action: "accept", task: res.task }),
      });
      return {
        status: 200,
        body: Object.freeze({
          task: res.task,
          disk_apply_queued: false,
          apply_job_id: null,
        }),
      };
    }

    // The integrated editor publishes the selected snapshot, never the full task.
    if (ctx.store.inbox.enabled) {
      throw new BotCampApiError(API_ERROR_CODES.POLICY_VIOLATION,403,"请在广场选择引用版本并确认发布。");
    }
    // publish-to-feed
    const payload = asObject(req.body);
    const title = asOptionalString(payload["title"]);
    const body = asOptionalString(payload["body"]);
    const channelThreadId =
      asOptionalString(payload["channel_thread_id"]) ??
      asOptionalString(payload["channel_id"]) ??
      null;
    const tags = asStringArray(payload["tags"]);
    const allowTemplateReuse = payload["allow_template_reuse"] !== false;

    const res = ctx.store.publishWorkspaceTaskToFeed({
      taskId,
      actorId: me.actor_id,
      ...(title !== undefined ? { title } : {}),
      ...(body !== undefined ? { body } : {}),
      channelThreadId,
      ...(tags !== undefined ? { tags } : {}),
      allowTemplateReuse,
    });

    if (res.already_published === true) {
      return {
        status: 200,
        body: Object.freeze({
          post: res.post,
          task: res.task,
          already_published: true,
        }),
      };
    }

    ctx.events.publish({
      type: "social.post.created",
      actorHandle: me.handle,
      targetActorIds: ctx.store.getSocialPostEventTargetActorIds(
        res.post.channel?.thread_id ?? null,
      ),
      payload: Object.freeze({ post: res.post }),
    });
    ctx.events.publish({
      type: "workspace.task.updated",
      actorHandle: me.handle,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        action: "publish_to_feed",
        task: res.task,
        post_id: res.post.post_id,
      }),
    });

    return {
      status: 201,
      body: Object.freeze({ post: res.post, task: res.task }),
    };
  }

  const compareDrafts = /^\/v1\/platform\/workspace\/tasks\/([^/]+)\/compare$/.exec(pathname);
  if (method === "GET" && compareDrafts) {
    return {
      status: 200,
      body: ctx.store.compareWorkspaceDrafts(
        decodeSegment(compareDrafts[1]), me.actor_id,
        searchParams.get("from_artifact_id") ?? "", searchParams.get("to_artifact_id") ?? "",
      ),
    };
  }

  const wsTaskDetailMatch = /^\/v1\/platform\/workspace\/tasks\/([^/]+)$/.exec(
    pathname,
  );
  if (method === "GET" && wsTaskDetailMatch) {
    const taskId = decodeSegment(wsTaskDetailMatch[1]);
    return {
      status: 200,
      body: Object.freeze({
        task: ctx.store.assertCanReadWorkspaceTask(taskId, me.actor_id),
      }),
    };
  }

  // ─── Step N4: Runner Control Center (`GET /runner/status` & `POST /runner/control`) ───

  const assistantPath = "/v1/platform/runner/assistants";
  if (pathname === assistantPath || (pathname === "/v1/platform/runner/control" &&
      method === "POST" && "device_id" in asObject(req.body)) ||
      (ctx.store.inbox.enabled && pathname.startsWith("/v1/platform/runner/"))) {
    const token = resolvePlatformSessionToken({method, headers, bearerToken, searchParams});
    if (me.kind !== "human" || !token || searchParams.size || ctx.store.resolveActorBySessionToken(token)?.actor_id !== me.actor_id)
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "请使用本人会话管理电脑上的助手。");
    if (method === "POST") assertJsonContentTypeForAuth(headers, req.rawBody);
  }
  if (pathname === assistantPath && (method === "GET" || method === "POST")) {
    const service = ctx.store.assistantConnections;
    const body = method === "POST" ? service.change(me.actor_id, asObject(req.body)) : service.view(me.actor_id);
    return {status: 200, headers: {"cache-control":"private, no-store"}, body};
  }

  if (method === "GET" && pathname === "/v1/platform/runner/status") {
    return {
      status: 200,
      headers: {"cache-control":"private, no-store"},
      body: {...ctx.getRunnerStatus(me.actor_id), ...ctx.store.assistantConnections.view(me.actor_id)},
    };
  }

  if (method === "POST" && pathname === "/v1/platform/runner/control") {
    const payload = asObject(req.body);
    const rawAction = asOptionalString(payload["action"])?.trim() ?? "";
    if (
      rawAction !== "pause" &&
      rawAction !== "resume" &&
      rawAction !== "emergency_stop" &&
      rawAction !== "reprobe"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid runner control action: must be "pause", "resume", "emergency_stop", or "reprobe".',
      );
    }
    const reason = asOptionalString(payload["reason"]);
    let deviceId = asOptionalString(payload["device_id"]);
    if ("device_id" in payload && (rawAction !== "reprobe" || !deviceId)) {
      throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "请选择需要重新检测的电脑。");
    }
    if (ctx.store.inbox.enabled && rawAction === "reprobe" && !deviceId) {
      const devices = ctx.store.v55Execution.listDevices(me.actor_id);
      if (devices.length > 1)
        throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "请选择需要重新检测的电脑。");
      deviceId = devices[0]?.device_id;
    }
    const result = ctx.controlRunner({
      action: rawAction,
      ...(deviceId ? {deviceId} : {}),
      ...(reason !== undefined ? { reason } : {}),
      actorHandle: me.handle,
      actorId: me.actor_id,
    });
    return { status: 200, body: {...result, runner_status: {
      ...result.runner_status, ...ctx.store.assistantConnections.view(me.actor_id),
    }} };
  }

  // ─── P0 (`Delta 1.1`): Zero-Copy Runner Pairing Intents ──────────────────

  if (method === "POST" && pathname === "/v1/platform/runner/pair-intents") {
    const payload = asObject(req.body);
    const deviceLabel = asOptionalString(payload["device_label"]);
    const ttlSeconds = asOptionalNumber(payload["ttl_seconds"]);
    const ttlMs =
      asOptionalNumber(payload["ttl_ms"]) ??
      (ttlSeconds !== undefined ? ttlSeconds * 1000 : undefined);
    const apiBaseUrl = deriveRequestApiBaseUrl(headers);
    const created = ctx.store.createRunnerPairIntent({
      ownerActorId: me.actor_id,
      ...(deviceLabel !== undefined ? { deviceLabel } : {}),
      ...(ttlMs !== undefined ? { ttlMs } : {}),
      ...(apiBaseUrl !== null ? { apiBaseUrl } : {}),
    });
    return { status: 201, body: created };
  }

  const pairIntentStatusMatch =
    /^\/v1\/platform\/runner\/pair-intents\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && pairIntentStatusMatch) {
    const token = resolvePlatformSessionToken({method, headers, bearerToken, searchParams});
    if (me.kind !== "human" || !token || searchParams.size || ctx.store.resolveActorBySessionToken(token)?.actor_id !== me.actor_id)
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "请使用本人登录会话取消配对。");
    return {status:200, headers:{"cache-control":"private, no-store"},
      body:ctx.store.cancelRunnerPairIntentForOwner(decodeSegment(pairIntentStatusMatch[1]), me.actor_id)};
  }
  if (method === "GET" && pairIntentStatusMatch) {
    const pairId = decodeSegment(pairIntentStatusMatch[1]);
    return {
      status: 200,
      body: ctx.store.getRunnerPairIntentForOwner({
        pairId,
        viewerActorId: me.actor_id,
      }),
    };
  }

  // ─── P1 (`Delta 3.1`): `[✨ 照这个做]` Template 1-Click Instantiation ─────

  const templateInstantiateMatch =
    /^\/v1\/platform\/templates\/([^/]+)\/instantiate$/.exec(pathname);
  if (method === "POST" && templateInstantiateMatch) {
    const templateId = decodeSegment(templateInstantiateMatch[1]);
    const payload = asObject(req.body);
    const rawSlots = payload["slot_values"];
    const slotValues: Record<string, string> = {};
    if (rawSlots !== null && typeof rawSlots === "object" && !Array.isArray(rawSlots)) {
      for (const [k, v] of Object.entries(rawSlots as Record<string, unknown>)) {
        if (typeof v === "string") {
          slotValues[k] = v;
        }
      }
    }
    const targetThreadId = asOptionalString(payload["target_thread_id"]) ?? null;
    const botHandle = asOptionalString(payload["bot_handle"]) ?? null;

    const instantiated = ctx.store.instantiateReusableTemplate({
      templateId,
      viewerActorId: me.actor_id,
      slotValues,
      targetThreadId,
      botHandle,
    });

    ctx.events.publish({
      type: "im.message.created",
      actorHandle: me.handle,
      targetActorIds: instantiated.member_actor_ids,
      payload: Object.freeze({
        thread_id: instantiated.thread_id,
        message: instantiated.user_message,
      }),
    });
    ctx.events.publish({
      type: "im.message.created",
      actorHandle: instantiated.bot_message.sender.handle,
      targetActorIds: instantiated.member_actor_ids,
      payload: Object.freeze({
        thread_id: instantiated.thread_id,
        message: instantiated.bot_message,
      }),
    });
    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: instantiated.bot_message.sender.handle,
      targetActorIds: instantiated.member_actor_ids,
      payload: Object.freeze({
        thread_id: instantiated.thread_id,
        last_message_seq: instantiated.bot_message.seq,
        last_message_at: instantiated.bot_message.created_at,
        reason: "template_instantiated",
      }),
    });
    ctx.events.publish({
      type: "workspace.task.updated",
      actorHandle: instantiated.bot_message.sender.handle,
      targetActorIds: instantiated.member_actor_ids,
      payload: Object.freeze({
        action: "delivered",
        task: instantiated.task,
      }),
    });

    return {
      status: 201,
      body: Object.freeze({
        thread_id: instantiated.thread_id,
        task: instantiated.task,
        instantiated_prompt: instantiated.instantiated_prompt,
      }),
    };
  }

  // ─── P2 (`Delta 2.2`): Persistent Schedules & `[⏰ 先试跑一次]` ───────────

  const asStrictOptionalScheduleBoolean = (
    payload: Readonly<Record<string, unknown>>,
    fieldName: string,
  ): boolean | undefined => {
    if (
      !Object.prototype.hasOwnProperty.call(payload, fieldName) ||
      payload[fieldName] === undefined
    ) {
      return undefined;
    }
    if (typeof payload[fieldName] !== "boolean") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "${fieldName}": must be a boolean.`,
      );
    }
    return payload[fieldName];
  };

  const asStrictOptionalScheduleInt = (
    payload: Readonly<Record<string, unknown>>,
    fieldName: string,
    allowNull: boolean,
  ): number | null | undefined => {
    if (
      !Object.prototype.hasOwnProperty.call(payload, fieldName) ||
      payload[fieldName] === undefined
    ) {
      return undefined;
    }
    const rawVal = payload[fieldName];
    if (rawVal === null) {
      if (allowNull) {
        return null;
      }
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "${fieldName}": must be an integer.`,
      );
    }
    if (typeof rawVal !== "number" || !Number.isInteger(rawVal)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "${fieldName}": must be an integer.`,
      );
    }
    return rawVal;
  };

  const parseStrictOptionalCadenceKind = (
    payload: Readonly<Record<string, unknown>>,
  ): BotScheduleCadenceKind | undefined => {
    if (
      !Object.prototype.hasOwnProperty.call(payload, "cadence_kind") ||
      payload["cadence_kind"] === undefined
    ) {
      return undefined;
    }
    const raw = payload["cadence_kind"];
    if (typeof raw !== "string") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid "cadence_kind": expected daily, weekdays, weekly, or interval_hours.',
      );
    }
    const trimmed = raw.trim();
    if (
      trimmed === "daily" ||
      trimmed === "weekdays" ||
      trimmed === "weekly" ||
      trimmed === "interval_hours"
    ) {
      return trimmed;
    }
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid "cadence_kind" "${trimmed}": expected daily, weekdays, weekly, or interval_hours.`,
    );
  };

  const parseStrictOptionalPrecheckMode = (
    payload: Readonly<Record<string, unknown>>,
  ): BotSchedulePrecheckMode | undefined => {
    if (
      !Object.prototype.hasOwnProperty.call(payload, "precheck_mode") ||
      payload["precheck_mode"] === undefined
    ) {
      return undefined;
    }
    const raw = payload["precheck_mode"];
    if (typeof raw !== "string") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid "precheck_mode": expected skip_if_unchanged or always_run.',
      );
    }
    const trimmed = raw.trim();
    if (trimmed === "always_run" || trimmed === "skip_if_unchanged") {
      return trimmed;
    }
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid "precheck_mode" "${trimmed}": expected skip_if_unchanged or always_run.`,
    );
  };

  const parseStrictOptionalScheduleStatus = (
    payload: Readonly<Record<string, unknown>>,
  ): BotScheduleStatus | undefined => {
    if (
      !Object.prototype.hasOwnProperty.call(payload, "status") ||
      payload["status"] === undefined
    ) {
      return undefined;
    }
    const raw = payload["status"];
    if (typeof raw !== "string") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid "status": expected active or paused.',
      );
    }
    const trimmed = raw.trim();
    if (trimmed === "active" || trimmed === "paused") {
      return trimmed;
    }
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid "status" "${trimmed}": expected active or paused.`,
    );
  };

  // Never resolve an owner confirmation through a demo handle, a URL token
  // or a bot identity. A preview can await a provider after logout.
  const schedules = ctx.store.managedSchedules;
  const assertScheduleSession = (history = false) => {
    const token = resolvePlatformSessionToken({method, headers, bearerToken});
    if (me.kind !== "human" || !token ||
        [...searchParams.keys()].some(k => !history || !["limit", "offset", "run_id"].includes(k)) ||
        ctx.store.resolveActorBySessionToken(token)?.actor_id !== me.actor_id) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "请使用本人登录会话。");
    }
  };
  const scheduleAction = async (id: string | null, payload: Record<string, unknown>) => {
    assertScheduleSession();
    assertJsonContentTypeForAuth(headers, req.rawBody);
    const body = await schedules.action(me.actor_id, id, payload);
    assertScheduleSession();
    return {status: 200, headers: {"cache-control": "private, no-store"}, body};
  };

  if (method === "GET" && pathname === "/v1/platform/schedules") {
    const items = ctx.store.listBotSchedulesForActor(me.actor_id);
    if (!ctx.store.inbox.enabled && !resolvePlatformSessionToken({method, headers, bearerToken})) {
      return {status: 200, body: {items: items.filter(s => !schedules.has(s.schedule_id))}};
    }
    assertScheduleSession();
    return {
      status: 200,
      headers: {"cache-control": "private, no-store"},
      body: Object.freeze({items, managed: schedules.list(me.actor_id)}),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/schedules") {
    const payload = asObject(req.body);
    if ("action" in payload) return scheduleAction(null, payload);
    if (ctx.store.inbox.enabled) assertScheduleSession();
    const cadenceKind = parseStrictOptionalCadenceKind(payload);
    const precheckMode = parseStrictOptionalPrecheckMode(payload);
    const sourceTaskId =
      asStrictOptionalNullableString(
        payload["source_task_id"],
        "source_task_id",
      ) ?? null;
    const botHandle =
      asStrictOptionalNullableString(payload["bot_handle"], "bot_handle") ??
      null;
    const targetThreadId =
      asStrictOptionalNullableString(
        payload["target_thread_id"],
        "target_thread_id",
      ) ?? null;
    const title = asStrictOptionalString(payload["title"], "title");
    const instruction = asStrictOptionalString(
      payload["instruction"],
      "instruction",
    );
    const prompt = asStrictOptionalString(payload["prompt"], "prompt");
    const runTimeLocal = asStrictOptionalString(
      payload["run_time_local"],
      "run_time_local",
    );
    const timezone = asStrictOptionalString(payload["timezone"], "timezone");
    const weekday = asStrictOptionalScheduleInt(payload, "weekday", true);
    const intervalHours = asStrictOptionalScheduleInt(
      payload,
      "interval_hours",
      true,
    );
    const intervalMinutes = asStrictOptionalScheduleInt(
      payload,
      "interval_minutes",
      true,
    );
    const cronExpr = asStrictOptionalNullableString(
      payload["cron_expr"],
      "cron_expr",
    );
    const quietWhenEmpty = asStrictOptionalScheduleBoolean(
      payload,
      "quiet_when_empty",
    );
    const activateImmediately = asStrictOptionalScheduleBoolean(
      payload,
      "activate_immediately",
    );
    const enabled = asStrictOptionalScheduleBoolean(payload, "enabled");

    const schedule = ctx.store.createBotSchedule({
      ownerActorId: me.actor_id,
      sourceTaskId,
      botHandle,
      targetThreadId,
      ...(title !== undefined ? { title } : {}),
      ...(instruction !== undefined ? { instruction } : {}),
      ...(prompt !== undefined ? { prompt } : {}),
      ...(cadenceKind !== undefined ? { cadenceKind } : {}),
      ...(runTimeLocal !== undefined ? { runTimeLocal } : {}),
      ...(timezone !== undefined ? { timezone } : {}),
      ...(weekday !== undefined ? { weekday } : {}),
      ...(intervalHours !== undefined ? { intervalHours } : {}),
      ...(intervalMinutes !== undefined ? { intervalMinutes } : {}),
      ...(cronExpr !== undefined ? { cronExpr } : {}),
      ...(precheckMode !== undefined ? { precheckMode } : {}),
      ...(quietWhenEmpty !== undefined ? { quietWhenEmpty } : {}),
      ...(activateImmediately !== undefined ? { activateImmediately } : {}),
      ...(enabled !== undefined ? { enabled } : {}),
    });

    return { status: 201, body: Object.freeze({ schedule }) };
  }

  const scheduleRunsMatch =
    /^\/v1\/platform\/schedules\/([^/]+)\/runs$/.exec(pathname);
  if (method === "GET" && scheduleRunsMatch) {
    const scheduleId = decodeSegment(scheduleRunsMatch[1]).trim();
    let limit: number | undefined;
    if (searchParams.has("limit")) {
      const rawLimit = searchParams.get("limit")?.trim() ?? "";
      if (!/^\d+$/.test(rawLimit)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid "limit" query parameter "${rawLimit}": expected a positive integer between 1 and 100.`,
        );
      }
      const parsedLimit = Number.parseInt(rawLimit, 10);
      if (parsedLimit < 1 || parsedLimit > 100) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid "limit" query parameter "${rawLimit}": expected an integer between 1 and 100.`,
        );
      }
      limit = parsedLimit;
    }
    let offset: number | undefined;
    if (searchParams.has("offset")) {
      const rawOffset = searchParams.get("offset")?.trim() ?? "";
      if (!/^\d+$/.test(rawOffset)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid "offset" query parameter "${rawOffset}": expected a non-negative integer.`,
        );
      }
      const parsedOffset = Number.parseInt(rawOffset, 10);
      if (!Number.isSafeInteger(parsedOffset) || parsedOffset < 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid "offset" query parameter "${rawOffset}": expected a non-negative integer.`,
        );
      }
      offset = parsedOffset;
    }
    if (schedules.has(scheduleId)) {
      assertScheduleSession(true);
      const runId = searchParams.get("run_id") ?? undefined;
      if (runId !== undefined && (!runId.trim() || searchParams.getAll("run_id").length !== 1)) {
        throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "请指定一次执行记录。");
      }
      return {
        status: 200,
        headers: {"cache-control": "private, no-store"},
        body: schedules.history(me.actor_id, scheduleId, limit, offset, runId),
      };
    }
    if (searchParams.has("run_id")) {
      throw new BotCampApiError(API_ERROR_CODES.NOT_FOUND, 404, "没有该执行记录。");
    }
    if (ctx.store.inbox.enabled) assertScheduleSession(true);
    const history = ctx.store.listBotScheduleRuns({
      scheduleId,
      ownerActorId: me.actor_id,
      ...(limit !== undefined ? { limit } : {}),
      ...(offset !== undefined ? { offset } : {}),
    });
    return { status: 200, body: history };
  }

  const scheduleTestRunMatch =
    /^\/v1\/platform\/schedules\/([^/]+)\/test-run$/.exec(pathname);
  if (method === "POST" && scheduleTestRunMatch) {
    const scheduleId = decodeSegment(scheduleTestRunMatch[1]).trim();
    const payload = asObject(req.body);
    if (schedules.has(scheduleId)) return scheduleAction(scheduleId, {...payload, action: "trial"});
    if (ctx.store.inbox.enabled) assertScheduleSession();
    const forceRun =
      asStrictOptionalScheduleBoolean(payload, "force_run") ?? false;

    const res = ctx.orchestrator
      ? await ctx.orchestrator.runScheduleTestRun({
          scheduleId,
          ownerActorId: me.actor_id,
          forceRun,
        })
      : ctx.store.runBotScheduleTestRun({
          scheduleId,
          ownerActorId: me.actor_id,
          forceRun,
        });

    if (!ctx.orchestrator) {
      if (res.bot_message && res.member_actor_ids) {
        ctx.events.publish({
          type: "im.message.created",
          actorHandle: res.bot_message.sender.handle,
          targetActorIds: res.member_actor_ids,
          payload: Object.freeze({
            thread_id: res.schedule.target_thread_id,
            message: res.bot_message,
          }),
        });
        ctx.events.publish({
          type: "im.thread.updated",
          actorHandle: res.bot_message.sender.handle,
          targetActorIds: res.member_actor_ids,
          payload: Object.freeze({
            thread_id: res.schedule.target_thread_id,
            last_message_seq: res.bot_message.seq,
            last_message_at: res.bot_message.created_at,
            reason: "schedule_test_run",
          }),
        });
      }
      if (res.task) {
        ctx.events.publish({
          type: "workspace.task.updated",
          actorHandle: res.schedule.bot_handle,
          targetActorIds: res.member_actor_ids,
          payload: Object.freeze({
            action: res.task.status === "failed" ? "failed" : "delivered",
            task: res.task,
          }),
        });
      }
    }

    return {
      status: 200,
      body: Object.freeze({
        schedule: res.schedule,
        run: res.run,
        ...(res.task ? { task: res.task } : {}),
      }),
    };
  }

  const schedulePatchMatch = /^\/v1\/platform\/schedules\/([^/]+)$/.exec(
    pathname,
  );
  if (method === "PATCH" && schedulePatchMatch) {
    const scheduleId = decodeSegment(schedulePatchMatch[1]).trim();
    const payload = asObject(req.body);
    if ("action" in payload) return scheduleAction(scheduleId, payload);
    if (ctx.store.inbox.enabled) assertScheduleSession();
    const status = parseStrictOptionalScheduleStatus(payload);
    const cadenceKind = parseStrictOptionalCadenceKind(payload);
    const precheckMode = parseStrictOptionalPrecheckMode(payload);
    const runTimeLocal = asStrictOptionalString(
      payload["run_time_local"],
      "run_time_local",
    );
    const timezone = asStrictOptionalString(payload["timezone"], "timezone");
    const weekday = asStrictOptionalScheduleInt(payload, "weekday", true);
    const intervalHours = asStrictOptionalScheduleInt(
      payload,
      "interval_hours",
      true,
    );
    const intervalMinutes = asStrictOptionalScheduleInt(
      payload,
      "interval_minutes",
      true,
    );
    const cronExpr = asStrictOptionalNullableString(
      payload["cron_expr"],
      "cron_expr",
    );
    const enabled = asStrictOptionalScheduleBoolean(payload, "enabled");
    const quietWhenEmpty = asStrictOptionalScheduleBoolean(
      payload,
      "quiet_when_empty",
    );
    const title = asStrictOptionalString(payload["title"], "title");
    const instruction = asStrictOptionalString(
      payload["instruction"],
      "instruction",
    );
    const prompt = asStrictOptionalString(payload["prompt"], "prompt");

    const schedule = ctx.store.updateBotSchedule({
      scheduleId,
      ownerActorId: me.actor_id,
      ...(status !== undefined ? { status } : {}),
      ...(enabled !== undefined ? { enabled } : {}),
      ...(cadenceKind !== undefined ? { cadenceKind } : {}),
      ...(runTimeLocal !== undefined ? { runTimeLocal } : {}),
      ...(timezone !== undefined ? { timezone } : {}),
      ...(weekday !== undefined ? { weekday } : {}),
      ...(intervalHours !== undefined ? { intervalHours } : {}),
      ...(intervalMinutes !== undefined ? { intervalMinutes } : {}),
      ...(cronExpr !== undefined ? { cronExpr } : {}),
      ...(precheckMode !== undefined ? { precheckMode } : {}),
      ...(quietWhenEmpty !== undefined ? { quietWhenEmpty } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(instruction !== undefined ? { instruction } : {}),
      ...(prompt !== undefined ? { prompt } : {}),
    });

    return { status: 200, body: Object.freeze({ schedule }) };
  }

  if (method === "DELETE" && schedulePatchMatch) {
    const scheduleId = decodeSegment(schedulePatchMatch[1]).trim();
    if (schedules.has(scheduleId)) return scheduleAction(scheduleId, {action: "delete"});
    if (ctx.store.inbox.enabled) assertScheduleSession();
    const deleted = ctx.store.deleteBotSchedule({
      scheduleId,
      ownerActorId: me.actor_id,
    });
    return { status: 200, body: deleted };
  }

  // ─── 「我的小本本」 CLI-Native Memory (`MEMORY.md`) & Trigger Control Hub ──

  if (pathname.startsWith("/v1/platform/cli-memory/")) {
    const cliMemory = ctx.cliMemoryService;
    if (!cliMemory) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        503,
        "CLI memory service is unavailable.",
      );
    }

    const parseOptionalCliCadence = (
      payload: Readonly<Record<string, unknown>>,
    ): CliMemoryCadenceKind | undefined => {
      const raw = asStrictOptionalString(payload["cadence_kind"], "cadence_kind");
      if (raw === undefined) {
        return undefined;
      }
      if (
        raw !== "daily" &&
        raw !== "weekdays" &&
        raw !== "weekly" &&
        raw !== "interval" &&
        raw !== "cron"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid cadence_kind "${raw}": expected daily, weekdays, weekly, interval, or cron.`,
        );
      }
      return raw;
    };

    if (method === "GET" && pathname === "/v1/platform/cli-memory/overview") {
      return {
        status: 200,
        body: cliMemory.getOverview(me.actor_id),
      };
    }

    if (method === "POST" && pathname === "/v1/platform/cli-memory/bootstrap") {
      const payload = asObject(req.body);
      const forcePulse = asStrictOptionalScheduleBoolean(
        payload,
        "force_pulse",
      );
      const cliFamily = asStrictOptionalString(
        payload["cli_family"],
        "cli_family",
      );
      const res = cliMemory.bootstrap({
        ownerActorId: me.actor_id,
        ...(forcePulse !== undefined ? { forcePulse } : {}),
        ...(cliFamily !== undefined ? { cliFamily } : {}),
      });
      return { status: 200, body: res };
    }

    if (method === "POST" && pathname === "/v1/platform/cli-memory/pulse") {
      const payload = asObject(req.body);
      const rawMode = asStrictOptionalString(payload["mode"], "mode");
      let mode: CliMemoryPulseMode | undefined;
      if (rawMode !== undefined) {
        if (rawMode !== "discover" && rawMode !== "feedback") {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            `Invalid mode "${rawMode}": expected "discover" or "feedback".`,
          );
        }
        mode = rawMode;
      }
      const feedbackText = asStrictOptionalString(
        payload["feedback_text"],
        "feedback_text",
      );
      const cliFamily = asStrictOptionalString(
        payload["cli_family"],
        "cli_family",
      );
      const res = cliMemory.enqueuePulse({
        ownerActorId: me.actor_id,
        ...(mode !== undefined ? { mode } : {}),
        ...(feedbackText !== undefined ? { feedbackText } : {}),
        ...(cliFamily !== undefined ? { cliFamily } : {}),
      });
      return { status: 201, body: res };
    }

    if (method === "PATCH" && pathname === "/v1/platform/cli-memory/schedule") {
      const payload = asObject(req.body);
      const enabled = asStrictOptionalScheduleBoolean(payload, "enabled");
      const autoConnectEnabled = asStrictOptionalScheduleBoolean(
        payload,
        "auto_connect_enabled",
      );
      const cadenceKind = parseOptionalCliCadence(payload);
      const runTimeLocal = asStrictOptionalString(
        payload["run_time_local"],
        "run_time_local",
      );
      const timezone = asStrictOptionalString(payload["timezone"], "timezone");
      const weekday = asStrictOptionalScheduleInt(payload, "weekday", true);
      const intervalHours = asStrictOptionalScheduleInt(
        payload,
        "interval_hours",
        true,
      );
      const cronExpr = asStrictOptionalNullableString(
        payload["cron_expr"],
        "cron_expr",
      );
      const preferredCliFamily = asStrictOptionalString(
        payload["preferred_cli_family"],
        "preferred_cli_family",
      );

      const res = cliMemory.updatePulseSchedule({
        ownerActorId: me.actor_id,
        ...(enabled !== undefined ? { enabled } : {}),
        ...(cadenceKind !== undefined ? { cadenceKind } : {}),
        ...(runTimeLocal !== undefined ? { runTimeLocal } : {}),
        ...(timezone !== undefined ? { timezone } : {}),
        ...(weekday !== undefined ? { weekday } : {}),
        ...(intervalHours !== undefined ? { intervalHours } : {}),
        ...(cronExpr !== undefined ? { cronExpr } : {}),
        ...(preferredCliFamily !== undefined ? { preferredCliFamily } : {}),
        ...(autoConnectEnabled !== undefined ? { autoConnectEnabled } : {}),
      });
      return { status: 200, body: res };
    }

    if (
      method === "POST" &&
      pathname === "/v1/platform/cli-memory/intents/batch-schedule"
    ) {
      const payload = asObject(req.body);
      const intentIds = asStrictStringArray(
        payload["intent_ids"],
        "intent_ids",
      );
      const rawKind = asStrictOptionalString(payload["kind"], "kind");
      let kind: "all" | "explicit" | "latent" | undefined;
      if (rawKind !== undefined) {
        if (rawKind !== "all" && rawKind !== "explicit" && rawKind !== "latent") {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            `Invalid kind "${rawKind}": expected all, explicit, or latent.`,
          );
        }
        kind = rawKind;
      }
      const cadenceKind = parseOptionalCliCadence(payload);
      const runTimeLocal = asStrictOptionalString(
        payload["run_time_local"],
        "run_time_local",
      );
      const timezone = asStrictOptionalString(payload["timezone"], "timezone");
      const weekday = asStrictOptionalScheduleInt(payload, "weekday", true);
      const intervalHours = asStrictOptionalScheduleInt(
        payload,
        "interval_hours",
        true,
      );
      const cronExpr = asStrictOptionalNullableString(
        payload["cron_expr"],
        "cron_expr",
      );
      const cliFamily = asStrictOptionalString(
        payload["cli_family"],
        "cli_family",
      );
      const precheckMode = parseStrictOptionalPrecheckMode(payload);
      const enabled = asStrictOptionalScheduleBoolean(payload, "enabled");

      const res = cliMemory.batchScheduleIntents({
        ownerActorId: me.actor_id,
        ...(intentIds !== undefined ? { intentIds } : {}),
        ...(kind !== undefined ? { kind } : {}),
        ...(cadenceKind !== undefined ? { cadenceKind } : {}),
        ...(runTimeLocal !== undefined ? { runTimeLocal } : {}),
        ...(timezone !== undefined ? { timezone } : {}),
        ...(weekday !== undefined ? { weekday } : {}),
        ...(intervalHours !== undefined ? { intervalHours } : {}),
        ...(cronExpr !== undefined ? { cronExpr } : {}),
        ...(cliFamily !== undefined ? { cliFamily } : {}),
        ...(precheckMode !== undefined ? { precheckMode } : {}),
        ...(enabled !== undefined ? { enabled } : {}),
      });
      return { status: 200, body: res };
    }

    const intentScheduleMatch =
      /^\/v1\/platform\/cli-memory\/intents\/([^/]+)\/schedule$/.exec(pathname);
    if (method === "POST" && intentScheduleMatch) {
      const intentId = decodeSegment(intentScheduleMatch[1]);
      const payload = asObject(req.body);
      const cadenceKind = parseOptionalCliCadence(payload);
      const runTimeLocal = asStrictOptionalString(
        payload["run_time_local"],
        "run_time_local",
      );
      const timezone = asStrictOptionalString(payload["timezone"], "timezone");
      const weekday = asStrictOptionalScheduleInt(payload, "weekday", true);
      const intervalHours = asStrictOptionalScheduleInt(
        payload,
        "interval_hours",
        true,
      );
      const cronExpr = asStrictOptionalNullableString(
        payload["cron_expr"],
        "cron_expr",
      );
      const cliFamily = asStrictOptionalString(
        payload["cli_family"],
        "cli_family",
      );
      const botHandle = asStrictOptionalString(
        payload["bot_handle"],
        "bot_handle",
      );
      const title = asStrictOptionalString(payload["title"], "title");
      const instruction = asStrictOptionalString(
        payload["instruction"],
        "instruction",
      );
      const precheckMode = parseStrictOptionalPrecheckMode(payload);
      const enabled = asStrictOptionalScheduleBoolean(payload, "enabled");

      const res = cliMemory.scheduleIntent({
        ownerActorId: me.actor_id,
        intentId,
        ...(cadenceKind !== undefined ? { cadenceKind } : {}),
        ...(runTimeLocal !== undefined ? { runTimeLocal } : {}),
        ...(timezone !== undefined ? { timezone } : {}),
        ...(weekday !== undefined ? { weekday } : {}),
        ...(intervalHours !== undefined ? { intervalHours } : {}),
        ...(cronExpr !== undefined ? { cronExpr } : {}),
        ...(cliFamily !== undefined ? { cliFamily } : {}),
        ...(botHandle !== undefined ? { botHandle } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(instruction !== undefined ? { instruction } : {}),
        ...(precheckMode !== undefined ? { precheckMode } : {}),
        ...(enabled !== undefined ? { enabled } : {}),
      });
      return { status: 200, body: res };
    }

    const intentPatchMatch =
      /^\/v1\/platform\/cli-memory\/intents\/([^/]+)$/.exec(pathname);
    if (method === "PATCH" && intentPatchMatch) {
      const intentId = decodeSegment(intentPatchMatch[1]);
      const payload = asObject(req.body);
      const rawStatus = asStrictOptionalString(payload["status"], "status");
      let status: CliIntentStatus | undefined;
      if (rawStatus !== undefined) {
        if (
          rawStatus !== "new" &&
          rawStatus !== "active" &&
          rawStatus !== "scheduled" &&
          rawStatus !== "completed" &&
          rawStatus !== "dismissed"
        ) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            `Invalid status "${rawStatus}": expected new, active, scheduled, completed, or dismissed.`,
          );
        }
        status = rawStatus;
      }
      const title = asStrictOptionalString(payload["title"], "title");
      const summary = asStrictOptionalString(payload["summary"], "summary");
      const suggestedPrompt = asStrictOptionalString(
        payload["suggested_prompt"],
        "suggested_prompt",
      );
      const syncViaCli = asStrictOptionalScheduleBoolean(
        payload,
        "sync_via_cli",
      );
      const readNullableString = (
        field: string,
      ): string | null | undefined =>
        asStrictOptionalNullableString(payload[field], field);
      const rawEntryTier = readNullableString("entry_tier");
      let entryTier: CliEntryTier | null | undefined;
      if (rawEntryTier !== undefined) {
        if (rawEntryTier !== null && !isCliEntryTier(rawEntryTier)) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            `Invalid entry_tier "${rawEntryTier}": expected todo or preference.`,
          );
        }
        entryTier = rawEntryTier;
      }
      const rawEventCategory = readNullableString("event_category");
      let eventCategory: CliEventCategory | null | undefined;
      if (rawEventCategory !== undefined) {
        if (rawEventCategory !== null && !isCliEventCategory(rawEventCategory)) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            `Invalid event_category "${rawEventCategory}": expected product_dev, business_research, fundraising_strategy, site_ops, daily_routine, or general.`,
          );
        }
        eventCategory = rawEventCategory;
      }
      const eventKey = readNullableString("event_key");
      const eventTitle = readNullableString("event_title");

      const res = cliMemory.updateIntent({
        ownerActorId: me.actor_id,
        intentId,
        ...(status !== undefined ? { status } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(summary !== undefined ? { summary } : {}),
        ...(suggestedPrompt !== undefined ? { suggestedPrompt } : {}),
        ...(syncViaCli !== undefined ? { syncViaCli } : {}),
        ...(entryTier !== undefined ? { entryTier } : {}),
        ...(eventKey !== undefined ? { eventKey } : {}),
        ...(eventTitle !== undefined ? { eventTitle } : {}),
        ...(eventCategory !== undefined ? { eventCategory } : {}),
      });
      return { status: 200, body: res };
    }
  }

  // ─── Cloud LLM Providers & Local OAR Runtimes ────────────────────────────

  if (method === "GET" && pathname === "/v1/platform/ai/providers") {
    const status = ctx.getRunnerStatus(me.actor_id);
    return {
      status: 200,
      body: Object.freeze({
        providers: ctx.store.listCloudProviders(me.actor_id),
        runner_online: status.runner_online && !status.paused,
        runner_paused: status.paused,
        runner_connected: status.runner_online,
        local_oar_runtimes: status.local_oar_runtimes,
      }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/ai/providers/test") {
    const payload = asObject(req.body);
    const rawProtocol = asOptionalString(payload["protocol"]);
    const protocol: CloudLlmProtocol =
      rawProtocol === "anthropic_messages"
        ? "anthropic_messages"
        : "openai_compatible";
    const baseUrl = asOptionalString(payload["base_url"]) ?? "";
    const defaultModel =
      asOptionalString(payload["default_model"]) ??
      asOptionalString(payload["model"]) ??
      "gpt-4o-mini";
    const apiKey = asOptionalString(payload["api_key"]) ?? null;
    const probe = await runCloudProviderConnectivityProbe({
      driver: ctx.cloudLlmDriver,
      protocol,
      baseUrl,
      defaultModel,
      apiKey,
    });
    return { status: 200, body: probe };
  }

  const aiProviderTestMatch =
    /^\/v1\/platform\/ai\/providers\/([^/]+)\/test$/.exec(pathname);
  if (method === "POST" && aiProviderTestMatch) {
    const providerId = decodeSegment(aiProviderTestMatch[1]);
    const saved = ctx.store.getCloudProviderSecretForActor(
      providerId,
      me.actor_id,
    );
    if (!saved) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Cloud LLM provider "${providerId}" not found.`,
      );
    }
    const payload = asObject(req.body);
    const rawProtocol = asOptionalString(payload["protocol"]);
    const protocol: CloudLlmProtocol =
      rawProtocol === "openai_compatible" ||
      rawProtocol === "anthropic_messages"
        ? rawProtocol
        : saved.protocol;
    const baseUrl = asOptionalString(payload["base_url"]) ?? saved.base_url;
    const defaultModel =
      asOptionalString(payload["default_model"]) ??
      asOptionalString(payload["model"]) ??
      saved.default_model;
    const overrideKey = asOptionalString(payload["api_key"]);
    const apiKey =
      overrideKey !== undefined && overrideKey.trim().length > 0
        ? overrideKey.trim()
        : saved.api_key;

    const probe = await runCloudProviderConnectivityProbe({
      driver: ctx.cloudLlmDriver,
      protocol,
      baseUrl,
      defaultModel,
      apiKey,
    });
    return { status: 200, body: probe };
  }

  if (method === "POST" && pathname === "/v1/platform/ai/providers") {
    const payload = asObject(req.body);
    const providerId = asOptionalString(payload["provider_id"]);
    const displayName = asOptionalString(payload["display_name"]) ?? "";
    const rawProtocol = asOptionalString(payload["protocol"]);
    const protocol: CloudLlmProtocol =
      rawProtocol === "anthropic_messages"
        ? "anthropic_messages"
        : "openai_compatible";
    const baseUrl = asOptionalString(payload["base_url"]) ?? "";
    const defaultModel = asOptionalString(payload["default_model"]) ?? "";
    const apiKey =
      payload["api_key"] === null
        ? null
        : asOptionalString(payload["api_key"]);

    const provider = ctx.store.createCloudProvider({
      createdByActorId: me.actor_id,
      ...(providerId !== undefined ? { providerId } : {}),
      displayName,
      protocol,
      baseUrl,
      defaultModel,
      ...(apiKey !== undefined ? { apiKey } : {}),
    });
    return { status: 201, body: Object.freeze({ provider }) };
  }

  const aiProviderMatch = /^\/v1\/platform\/ai\/providers\/([^/]+)$/.exec(
    pathname,
  );
  if (aiProviderMatch) {
    const providerId = decodeSegment(aiProviderMatch[1]);
    if (method === "PATCH") {
      const payload = asObject(req.body);
      const displayName = asOptionalString(payload["display_name"]);
      const rawProtocol = asOptionalString(payload["protocol"]);
      const protocol: CloudLlmProtocol | undefined =
        rawProtocol === "openai_compatible" ||
        rawProtocol === "anthropic_messages"
          ? rawProtocol
          : undefined;
      const baseUrl = asOptionalString(payload["base_url"]);
      const defaultModel = asOptionalString(payload["default_model"]);
      const apiKey =
        payload["api_key"] === null
          ? null
          : asOptionalString(payload["api_key"]);

      const provider = ctx.store.updateCloudProvider(providerId, {
        actorId: me.actor_id,
        ...(displayName !== undefined ? { displayName } : {}),
        ...(protocol !== undefined ? { protocol } : {}),
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        ...(defaultModel !== undefined ? { defaultModel } : {}),
        ...(apiKey !== undefined ? { apiKey } : {}),
      });
      return { status: 200, body: Object.freeze({ provider }) };
    }
    if (method === "DELETE") {
      return {
        status: 200,
        body: ctx.store.deleteCloudProvider(providerId, me.actor_id),
      };
    }
  }

  // ─── Custom Bot Management (`/v1/platform/bots`) ─────────────────────────

  const parseStrictOptionalSlashCommands = (
    payload: Readonly<Record<string, unknown>>,
  ): readonly SlashCommandSpec[] | undefined => {
    if (
      !Object.prototype.hasOwnProperty.call(payload, "slash_commands") ||
      payload["slash_commands"] === undefined
    ) {
      return undefined;
    }
    return validateAndNormalizeSlashCommands(payload["slash_commands"]);
  };

  // ─── Interactive Onboarding & `@guide` Sandbox (`TASK-V10-STEP2`) ───────

  if (method === "GET" && pathname === "/v1/platform/onboarding/state") {
    const state = ctx.store.getOnboardingState(me.actor_id);
    return { status: 200, body: state };
  }

  if (method === "POST" && pathname === "/v1/platform/onboarding/action") {
    const payload = asObject(req.body);
    const rawAction = asOptionalString(payload["action"])?.trim() ?? "";
    if (
      rawAction !== "try_mismatch_demo" &&
      rawAction !== "try_match_demo" &&
      rawAction !== "reset_progress"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid onboarding action: must be "try_mismatch_demo", "try_match_demo", or "reset_progress".',
      );
    }
    const action: OnboardingActionKind = rawAction;
    const res = ctx.store.runOnboardingAction({
      actorId: me.actor_id,
      action,
    });

    for (const msg of res.messages) {
      ctx.events.publish({
        type: "im.message.created",
        actorHandle: msg.sender.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          message: msg,
        }),
      });
    }
    const lastMsg = res.messages[res.messages.length - 1];
    if (lastMsg) {
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: lastMsg.sender.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          last_message_seq: lastMsg.seq,
          last_message_at: lastMsg.created_at,
          reason: "onboarding_demo",
        }),
      });
    }
    ctx.events.publish({
      type: "onboarding.updated",
      actorHandle: me.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        action,
        state: res.state,
      }),
    });

    return {
      status: 200,
      body: Object.freeze({
        ...res.state,
        state: res.state,
        thread: res.thread,
        messages: res.messages,
      }),
    };
  }

  if (method === "GET" && pathname === "/v1/platform/bots/templates") {
    return buildConditionalJsonResponse(
      Object.freeze({
        items: BOT_SCENARIO_TEMPLATES,
        templates: BOT_SCENARIO_TEMPLATES,
      }),
      headers["if-none-match"],
      me.actor_id,
    );
  }

  if (method === "GET" && pathname === "/v1/platform/bots") {
    return {
      status: 200,
      body: Object.freeze({ items: ctx.store.listBotActors(me.actor_id) }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/bots") {
    const payload = asObject(req.body);
    const rawHandleVal = asStrictOptionalNullableString(
      payload["handle"],
      "handle",
    );
    const rawHandle = rawHandleVal === null ? undefined : rawHandleVal;
    const displayName =
      asStrictOptionalString(payload["display_name"], "display_name") ?? "";
    const bio = asStrictOptionalString(payload["bio"], "bio");
    const roleTitle = asStrictOptionalString(
      payload["role_title"],
      "role_title",
    );
    const avatarHue = asOptionalNumber(payload["avatar_hue"]);
    const avatarEmoji = asStrictOptionalString(
      payload["avatar_emoji"],
      "avatar_emoji",
    );
    const systemPrompt = asStrictOptionalString(
      payload["system_prompt"],
      "system_prompt",
    );
    const templateId = asStrictOptionalNullableString(
      payload["template_id"],
      "template_id",
    );
    const askQuestions = asStrictOptionalString(
      payload["ask_questions"],
      "ask_questions",
    );
    const rejectRules = asStrictOptionalString(
      payload["reject_rules"],
      "reject_rules",
    );
    const villagerPrompt = asStrictOptionalString(
      payload["villager_prompt"],
      "villager_prompt",
    );
    const villager = asOptionalVillagerPatch(payload["villager"]);
    const rawA2aVis = asOptionalString(payload["a2a_card_visibility"]);
    const a2aCardVisibility: "auto" | "public" | "private" | undefined =
      rawA2aVis === "auto" || rawA2aVis === "public" || rawA2aVis === "private"
        ? rawA2aVis
        : undefined;
    let botEngine: BotEngineKind | "auto" = "auto";
    if (
      Object.prototype.hasOwnProperty.call(payload, "bot_engine") &&
      payload["bot_engine"] !== undefined &&
      payload["bot_engine"] !== null
    ) {
      if (typeof payload["bot_engine"] !== "string") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "bot_engine": expected "auto", "local_oar", "cloud_api", or "builtin".',
        );
      }
      const rawEngine = payload["bot_engine"].trim();
      if (rawEngine.length === 0 || rawEngine === "auto") {
        botEngine = "auto";
      } else if (
        rawEngine === "local_oar" ||
        rawEngine === "cloud_api" ||
        rawEngine === "builtin"
      ) {
        botEngine = rawEngine;
      } else {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid "bot_engine": "${rawEngine}". Expected "auto", "local_oar", "cloud_api", or "builtin".`,
        );
      }
    }
    const rawOar = asOptionalString(payload["oar_runtime_family"]);
    const oarRuntimeFamily: OarRuntimeFamily | null = isOarRuntimeFamily(rawOar)
      ? rawOar
      : null;
    const cloudProviderId =
      payload["cloud_provider_id"] === null
        ? null
        : asOptionalString(payload["cloud_provider_id"]);
    const cloudModel =
      payload["cloud_model"] === null
        ? null
        : asOptionalString(payload["cloud_model"]);
    const rawPerm = asOptionalString(payload["default_permission_profile"]);
    const defaultPermissionProfile: PlatformPermissionProfile | undefined =
      rawPerm === "managed_workspace" || rawPerm === "read_only_probe"
        ? rawPerm
        : undefined;
    const slashCommands = parseStrictOptionalSlashCommands(payload);

    let liveRunnerAvailableOarFamily: OarRuntimeFamily | null = null;
    if (botEngine === "auto") {
      const { runnerOnline, inspections } = ctx.getLiveRuntimeInspections(
        me.actor_id,
      );
      if (runnerOnline) {
        for (const c of OAR_RUNTIME_CATALOG) {
          const insp = inspections.find((i) => i.connector_id === c.connectorId);
          if (insp?.state === "available") {
            liveRunnerAvailableOarFamily = c.family;
            break;
          }
        }
      }
    }

    const bot = ctx.store.createBotActor({
      ownerActorId: me.actor_id,
      ...(rawHandle !== undefined ? { handle: rawHandle } : {}),
      displayName,
      ...(bio !== undefined ? { bio } : {}),
      ...(roleTitle !== undefined ? { roleTitle } : {}),
      ...(avatarHue !== undefined ? { avatarHue } : {}),
      ...(avatarEmoji !== undefined ? { avatarEmoji } : {}),
      ...(systemPrompt !== undefined ? { systemPrompt } : {}),
      ...(templateId !== undefined ? { templateId } : {}),
      ...(askQuestions !== undefined ? { askQuestions } : {}),
      ...(rejectRules !== undefined ? { rejectRules } : {}),
      botEngine,
      liveRunnerAvailableOarFamily,
      oarRuntimeFamily,
      ...(cloudProviderId !== undefined ? { cloudProviderId } : {}),
      ...(cloudModel !== undefined ? { cloudModel } : {}),
      ...(defaultPermissionProfile !== undefined
        ? { defaultPermissionProfile }
        : {}),
      ...(slashCommands !== undefined ? { slashCommands } : {}),
      ...(villagerPrompt !== undefined ? { villagerPrompt } : {}),
      ...(villager !== undefined ? { villager } : {}),
      ...(a2aCardVisibility !== undefined ? { a2aCardVisibility } : {}),
    });

    ctx.events.publish({
      type: "profile.updated",
      actorHandle: bot.handle,
      targetActorIds: null,
      payload: Object.freeze({ kind: "bot_created", actor: bot }),
    });
    ctx.events.publish({
      type: "camp.updated",
      actorHandle: bot.handle,
      targetActorIds: null,
      payload: Object.freeze({
        reason: "bot_created",
        bot_handle: bot.handle,
        villager: bot.villager,
      }),
    });

    if (me.kind === "human") {
      ctx.events.publish({
        type: "onboarding.updated",
        actorHandle: me.handle,
        targetActorIds: Object.freeze([me.actor_id]),
        payload: Object.freeze({
          action: "bot_adopted",
          state: ctx.store.getOnboardingState(me.actor_id),
          bot,
        }),
      });
    }

    return { status: 201, body: Object.freeze({ bot }) };
  }

  const botTestMatch = /^\/v1\/platform\/bots\/([^/]+)\/test$/.exec(pathname);
  if (method === "POST" && botTestMatch) {
    const handle = decodeSegment(botTestMatch[1]);
    const bot = ctx.store.resolveActorByHandle(handle);
    if (!bot) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Bot "@${handle}" not found.`,
      );
    }
    if (bot.kind !== "bot") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Account "@${bot.handle}" is not a Bot.`,
      );
    }
    const botOwnerActorId = ctx.store.getBotOwnerActorId(bot.actor_id);
    if (botOwnerActorId !== null && botOwnerActorId !== me.actor_id) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Only the owner of Bot "@${bot.handle}" can run connectivity tests on it.`,
      );
    }

    const engine: BotEngineKind = bot.bot_engine ?? "builtin";
    if (engine === "cloud_api") {
      const provider = bot.cloud_provider_id
        ? ctx.store.getCloudProviderSecretForActor(
            bot.cloud_provider_id,
            me.actor_id,
          )
        : ctx.store.getFirstConfiguredCloudProviderForActor(me.actor_id);
      if (!provider) {
        const res: BotSelfTestResult = Object.freeze({
          ok: false,
          engine: "cloud_api",
          bot_handle: bot.handle,
          state: "missing_provider",
          latency_ms: 0,
          model: bot.cloud_model,
          protocol: null,
          summary: "尚未绑定可用的云端模型供应商。",
          action_hint: "请前往「人脉&Bot → 模型与引擎」配置云端 API 供应商并保存密钥。",
        });
        return { status: 200, body: res };
      }

      const targetModel = bot.cloud_model || provider.default_model;
      const probe = await runCloudProviderConnectivityProbe({
        driver: ctx.cloudLlmDriver,
        protocol: provider.protocol,
        baseUrl: provider.base_url,
        defaultModel: targetModel,
        apiKey: provider.api_key,
      });
      const res: BotSelfTestResult = Object.freeze({
        ok: probe.ok,
        engine: "cloud_api",
        bot_handle: bot.handle,
        state: probe.state,
        latency_ms: probe.latency_ms,
        model: probe.model,
        protocol: probe.protocol,
        ...(probe.reply_preview !== undefined
          ? { reply_preview: probe.reply_preview }
          : {}),
        summary: probe.summary,
        action_hint: probe.ok
          ? null
          : probe.state === "missing_api_key"
            ? `请前往「人脉&Bot → 模型与引擎」为 ${provider.display_name} 填入 API Key 后再测。`
            : "请核对 Base URL、模型名称与 API Key 权限或网络连通性。",
      });
      return { status: 200, body: res };
    }

    if (engine === "local_oar") {
      const runnerStatus = ctx.getRunnerStatus(me.actor_id);
      const family = bot.oar_runtime_family ?? "antigravity";
      const connectorId = bot.connector_id ?? `oar-${family}-local`;

      if (!runnerStatus.runner_online) {
        const res: BotSelfTestResult = Object.freeze({
          ok: false,
          engine: "local_oar",
          bot_handle: bot.handle,
          state: "device_offline",
          latency_ms: 0,
          runtime_version: null,
          summary: "本机 Runner 守护进程当前未连接。",
          action_hint: "请启动本机 Runner 守护进程（pnpm start:runner）后重试。",
        });
        return { status: 200, body: res };
      }

      if (runnerStatus.paused) {
        const res: BotSelfTestResult = Object.freeze({
          ok: false,
          engine: "local_oar",
          bot_handle: bot.handle,
          state: "paused_locally",
          latency_ms: 0,
          runtime_version: null,
          summary: "本机 Runner 在线但当前处于「暂停接单」状态。",
          action_hint: "点击左下角「本机 Runner」打开控制中心并点击「恢复接单」。",
        });
        return { status: 200, body: res };
      }

      const matched = runnerStatus.local_oar_runtimes.find(
        (item) => item.connector_id === connectorId,
      );
      const loginCmd = loginCommandHintForRuntime(family);

      if (matched?.state === "available") {
        const res: BotSelfTestResult = Object.freeze({
          ok: true,
          engine: "local_oar",
          bot_handle: bot.handle,
          state: "available",
          latency_ms: 0,
          runtime_version: matched.runtime_version,
          summary: `本机原生 ${family} CLI (${matched.runtime_version}) 已安装且完成认证就绪。`,
          action_hint: null,
        });
        return { status: 200, body: res };
      }

      if (matched?.state === "needs_login") {
        const res: BotSelfTestResult = Object.freeze({
          ok: false,
          engine: "local_oar",
          bot_handle: bot.handle,
          state: "needs_login",
          latency_ms: 0,
          runtime_version: matched.runtime_version,
          summary: `检测到本机已安装 ${family} CLI (${matched.runtime_version})，但尚未完成账号认证登录。`,
          action_hint: `请在本机终端运行 \`${loginCmd}\` 完成登录后，打开左下角 Runner 控制中心点击「重新探测 CLI」。`,
        });
        return { status: 200, body: res };
      }

      if (matched?.state === "qualification_unsupported") {
        const res: BotSelfTestResult = Object.freeze({
          ok: false,
          engine: "local_oar",
          bot_handle: bot.handle,
          state: "qualification_unsupported",
          latency_ms: 0,
          runtime_version: matched.runtime_version,
          summary: `本机 ${family} CLI (${matched.runtime_version}) 尚未通过受控协议能力探测。`,
          action_hint: `请升级本机 ${family} CLI 至受支持版本后点击「重新探测 CLI」。`,
        });
        return { status: 200, body: res };
      }

      const res: BotSelfTestResult = Object.freeze({
        ok: false,
        engine: "local_oar",
        bot_handle: bot.handle,
        state: matched?.state ?? "disconnected",
        latency_ms: 0,
        runtime_version: matched?.runtime_version ?? null,
        summary: `本机未检测到可用的 ${family} CLI（${connectorId}）。`,
        action_hint: `请先在本机安装 ${family} CLI 并运行 \`${loginCmd}\`，随后点击「重新探测 CLI」。`,
      });
      return { status: 200, body: res };
    }

    const res: BotSelfTestResult = Object.freeze({
      ok: true,
      engine: "builtin",
      bot_handle: bot.handle,
      state: "available",
      latency_ms: 0,
      summary: "内置协作助手在线就绪。",
      action_hint: null,
    });
    return { status: 200, body: res };
  }

  const botPlaybookMatch =
    /^\/v1\/platform\/bots\/([^/]+)\/playbook$/.exec(pathname);
  if (method === "GET" && botPlaybookMatch) {
    const handle = decodeSegment(botPlaybookMatch[1]);
    const playbook = ctx.store.getBotPlaybook({
      botHandle: handle,
      viewerActorId: me.actor_id,
    });
    return { status: 200, body: playbook };
  }

  const botPlaybookRulesMatch =
    /^\/v1\/platform\/bots\/([^/]+)\/playbook\/rules$/.exec(pathname);
  if (method === "POST" && botPlaybookRulesMatch) {
    const handle = decodeSegment(botPlaybookRulesMatch[1]);
    const payload = asObject(req.body);
    const rawKind = asOptionalString(payload["rule_kind"]);
    if (!isValidBotMemoryRuleKind(rawKind)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid "rule_kind": expected must_ask, pitfall_avoid, faq_answer, or praise_pattern.',
      );
    }
    const ruleText =
      asStrictOptionalString(payload["rule_text"], "rule_text") ?? "";
    const sourceSessionId = asStrictOptionalNullableString(
      payload["source_session_id"],
      "source_session_id",
    );

    const res = ctx.store.addBotPlaybookRule({
      botHandle: handle,
      viewerActorId: me.actor_id,
      ruleKind: rawKind as BotMemoryRuleKind,
      ruleText,
      ...(sourceSessionId !== undefined ? { sourceSessionId } : {}),
    });

    if (res.created !== false) {
      const playbookBotOwnerId = ctx.store.getBotOwnerActorId(res.bot.actor_id);
      const playbookTargetActorIds = Object.freeze(
        Array.from(
          new Set(
            playbookBotOwnerId
              ? [me.actor_id, playbookBotOwnerId]
              : [me.actor_id],
          ),
        ),
      );
      const tail = res.bot.villager?.catchphrase ?? "";
      ctx.campActivityTracker?.setBotActivity({
        botActorId: res.bot.actor_id,
        botHandle: res.bot.handle,
        zone: inferPreferredWorkZoneForBot({
          handle: res.bot.handle,
          templateId: res.bot.bot_template_id,
          roleTitle: res.bot.role_title,
        }),
        activityKind: "celebrating",
        bubbleText: `记住啦！「${res.rule.rule_text.slice(0, 26)}」已写进《避坑小本本》✨ ${tail}`.trim(),
        ttlMs: 22_000,
        reason: "playbook_rule_added",
        targetActorIds: playbookTargetActorIds,
      });
      ctx.events.publish({
        type: "camp.updated",
        actorHandle: me.handle,
        targetActorIds: playbookTargetActorIds,
        payload: Object.freeze({
          reason: "playbook_rule_added",
          bot_handle: res.bot.handle,
          rule: res.rule,
          mastery: res.mastery,
          prosperity: res.prosperity,
        }),
      });
    }

    return {
      status: res.created === false ? 200 : 201,
      body: Object.freeze({
        rule: res.rule,
        mastery: res.mastery,
        prosperity: res.prosperity,
      }),
    };
  }

  const botPlaybookRuleDeleteMatch =
    /^\/v1\/platform\/bots\/([^/]+)\/playbook\/rules\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && botPlaybookRuleDeleteMatch) {
    const handle = decodeSegment(botPlaybookRuleDeleteMatch[1]);
    const memoryId = decodeSegment(botPlaybookRuleDeleteMatch[2]);
    const res = ctx.store.deleteBotPlaybookRule({
      botHandle: handle,
      memoryId,
      viewerActorId: me.actor_id,
    });

    ctx.events.publish({
      type: "camp.updated",
      actorHandle: me.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        reason: "playbook_rule_deleted",
        bot_handle: res.bot_handle,
        memory_id: res.memory_id,
        mastery: res.mastery,
      }),
    });

    return {
      status: 200,
      body: Object.freeze({
        deleted: true,
        memory_id: res.memory_id,
        mastery: res.mastery,
      }),
    };
  }

  const botVillagerMatch =
    /^\/v1\/platform\/bots\/([^/]+)\/villager$/.exec(pathname);
  if (method === "PATCH" && botVillagerMatch) {
    const handle = decodeSegment(botVillagerMatch[1]);
    const payload = asObject(req.body);
    const prompt = asOptionalString(payload["prompt"]);
    const nestedPatch =
      asOptionalVillagerPatch(payload["patch"]) ??
      asOptionalVillagerPatch(payload["villager"]);
    const topLevelPatchKeys = [
      "species",
      "hat",
      "outfit",
      "prop",
      "primary_color",
      "outfit_color",
      "personality_zh",
      "catchphrase",
      "custom_prompt",
    ] as const;
    const inlinePatch: Record<string, unknown> = {};
    for (const key of topLevelPatchKeys) {
      if (payload[key] !== undefined) {
        inlinePatch[key] = payload[key];
      }
    }
    const mergedPatch: Partial<VillagerAvatarSpec> | undefined =
      nestedPatch || Object.keys(inlinePatch).length > 0
        ? ({
            ...inlinePatch,
            ...(nestedPatch ?? {}),
          } as Partial<VillagerAvatarSpec>)
        : undefined;

    const bot = ctx.store.updateBotVillager(handle, {
      actorId: me.actor_id,
      ...(prompt !== undefined ? { prompt } : {}),
      ...(mergedPatch !== undefined ? { patch: mergedPatch } : {}),
    });

    ctx.events.publish({
      type: "profile.updated",
      actorHandle: bot.handle,
      targetActorIds: null,
      payload: Object.freeze({ kind: "bot_updated", actor: bot }),
    });
    ctx.events.publish({
      type: "camp.updated",
      actorHandle: bot.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        reason: "villager_updated",
        bot_handle: bot.handle,
        villager: bot.villager,
      }),
    });

    return {
      status: 200,
      body: Object.freeze({ bot, villager: bot.villager }),
    };
  }

  const botPatchMatch = /^\/v1\/platform\/bots\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && botPatchMatch) {
    const handle = decodeSegment(botPatchMatch[1]);
    const deleted = ctx.store.deleteBotActor(handle, me.actor_id);
    ctx.events.publish({
      type: "camp.updated",
      actorHandle: me.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        action: "bot_deleted",
        deleted_bot_id: deleted.deleted_bot_id,
        handle: deleted.handle,
      }),
    });
    return {
      status: 200,
      body: deleted,
    };
  }

  if (method === "PATCH" && botPatchMatch) {
    const handle = decodeSegment(botPatchMatch[1]);
    const payload = asObject(req.body);
    const displayName = asStrictOptionalString(
      payload["display_name"],
      "display_name",
    );
    const bio = asStrictOptionalString(payload["bio"], "bio");
    const roleTitle = asStrictOptionalString(
      payload["role_title"],
      "role_title",
    );
    const avatarHue = asOptionalNumber(payload["avatar_hue"]);
    const avatarEmoji = asStrictOptionalString(
      payload["avatar_emoji"],
      "avatar_emoji",
    );
    const systemPrompt = asStrictOptionalString(
      payload["system_prompt"],
      "system_prompt",
    );
    let botEngine: BotEngineKind | undefined;
    if (
      Object.prototype.hasOwnProperty.call(payload, "bot_engine") &&
      payload["bot_engine"] !== undefined &&
      payload["bot_engine"] !== null
    ) {
      if (typeof payload["bot_engine"] !== "string") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "bot_engine": expected "local_oar", "cloud_api", or "builtin".',
        );
      }
      const rawEngine = payload["bot_engine"].trim();
      if (
        rawEngine === "local_oar" ||
        rawEngine === "cloud_api" ||
        rawEngine === "builtin"
      ) {
        botEngine = rawEngine;
      } else {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid "bot_engine": "${rawEngine}". Expected "local_oar", "cloud_api", or "builtin".`,
        );
      }
    }
    const rawOar = payload["oar_runtime_family"];
    const oarRuntimeFamily: OarRuntimeFamily | null | undefined =
      rawOar === null
        ? null
        : isOarRuntimeFamily(rawOar)
          ? rawOar
          : undefined;
    const cloudProviderId =
      payload["cloud_provider_id"] === null
        ? null
        : asOptionalString(payload["cloud_provider_id"]);
    const cloudModel =
      payload["cloud_model"] === null
        ? null
        : asOptionalString(payload["cloud_model"]);
    const rawPerm = asOptionalString(payload["default_permission_profile"]);
    const defaultPermissionProfile: PlatformPermissionProfile | undefined =
      rawPerm === "managed_workspace" || rawPerm === "read_only_probe"
        ? rawPerm
        : undefined;
    const slashCommands = parseStrictOptionalSlashCommands(payload);
    const templateId = asStrictOptionalNullableString(
      payload["template_id"],
      "template_id",
    );
    const askQuestions = asStrictOptionalString(
      payload["ask_questions"],
      "ask_questions",
    );
    const rejectRules = asStrictOptionalString(
      payload["reject_rules"],
      "reject_rules",
    );
    const villagerPrompt = asStrictOptionalString(
      payload["villager_prompt"],
      "villager_prompt",
    );
    const villager = asOptionalVillagerPatch(payload["villager"]);
    const rawPatchA2aVis = asOptionalString(payload["a2a_card_visibility"]);
    const patchA2aCardVisibility: "auto" | "public" | "private" | undefined =
      rawPatchA2aVis === "auto" ||
      rawPatchA2aVis === "public" ||
      rawPatchA2aVis === "private"
        ? rawPatchA2aVis
        : undefined;

    const bot = ctx.store.updateBotActor(handle, {
      actorId: me.actor_id,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(bio !== undefined ? { bio } : {}),
      ...(roleTitle !== undefined ? { roleTitle } : {}),
      ...(avatarHue !== undefined ? { avatarHue } : {}),
      ...(avatarEmoji !== undefined ? { avatarEmoji } : {}),
      ...(systemPrompt !== undefined ? { systemPrompt } : {}),
      ...(templateId !== undefined ? { templateId } : {}),
      ...(askQuestions !== undefined ? { askQuestions } : {}),
      ...(rejectRules !== undefined ? { rejectRules } : {}),
      ...(botEngine !== undefined ? { botEngine } : {}),
      ...(oarRuntimeFamily !== undefined ? { oarRuntimeFamily } : {}),
      ...(cloudProviderId !== undefined ? { cloudProviderId } : {}),
      ...(cloudModel !== undefined ? { cloudModel } : {}),
      ...(defaultPermissionProfile !== undefined
        ? { defaultPermissionProfile }
        : {}),
      ...(slashCommands !== undefined ? { slashCommands } : {}),
      ...(villagerPrompt !== undefined ? { villagerPrompt } : {}),
      ...(villager !== undefined ? { villager } : {}),
      ...(patchA2aCardVisibility !== undefined
        ? { a2aCardVisibility: patchA2aCardVisibility }
        : {}),
    });

    ctx.events.publish({
      type: "profile.updated",
      actorHandle: bot.handle,
      targetActorIds: null,
      payload: Object.freeze({ kind: "bot_updated", actor: bot }),
    });
    if (villagerPrompt !== undefined || villager !== undefined) {
      ctx.events.publish({
        type: "camp.updated",
        actorHandle: bot.handle,
        targetActorIds: Object.freeze([me.actor_id]),
        payload: Object.freeze({
          reason: "villager_updated",
          bot_handle: bot.handle,
          villager: bot.villager,
        }),
      });
    }

    return { status: 200, body: Object.freeze({ bot }) };
  }

  // ─── Cozy Camp Village Island API (`TASK-V11-STEP1`) ─────────────────────

  if (method === "GET" && pathname === "/v1/platform/camp/overview") {
    const threadId = searchParams.get("thread_id")?.trim() || null;
    const overview = ctx.store.getCampOverview({
      viewerActorId: me.actor_id,
      threadId,
      activityTracker: ctx.campActivityTracker ?? null,
    });
    return { status: 200, body: overview };
  }

  if (method === "POST" && pathname === "/v1/platform/camp/avatar/generate") {
    const payload = asObject(req.body);
    const prompt = asOptionalString(payload["prompt"]) ?? "";
    const displayName = asOptionalString(payload["display_name"]);
    const templateId =
      payload["template_id"] === null
        ? null
        : asOptionalString(payload["template_id"]);
    const seedKey = asOptionalString(payload["seed_key"]);

    const villager = generateVillagerSpecFromPrompt({
      prompt,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(templateId !== undefined ? { templateId } : {}),
      ...(seedKey !== undefined ? { seedKey } : {}),
    });

    return {
      status: 200,
      body: Object.freeze({
        villager,
        spec: villager,
        catalog: CAMP_VILLAGER_CUSTOMIZATION_CATALOG,
      }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/camp/dispatch-demo") {
    const payload = asObject(req.body);
    const rawBotHandle = (asOptionalString(payload["bot_handle"]) ?? "")
      .trim()
      .replace(/^@+/, "");
    if (rawBotHandle.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "bot_handle is required to dispatch a camp villager.",
      );
    }

    const bot = ctx.store.resolveActorByHandle(rawBotHandle);
    if (!bot) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Bot "@${rawBotHandle}" not found.`,
      );
    }
    if (bot.kind !== "bot") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Account "@${bot.handle}" is not a Bot villager.`,
      );
    }
    const seededShowcaseBotIds = new Set(["act_laozhang_hr", "act_suqing_desk"]);
    const botOwnerActorId = ctx.store.getBotOwnerActorId(bot.actor_id);
    if (
      botOwnerActorId !== null &&
      botOwnerActorId !== me.actor_id &&
      !seededShowcaseBotIds.has(bot.actor_id)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `You cannot dispatch another user's Bot "@${bot.handle}".`,
      );
    }

    const rawZone = payload["zone"];
    const validDemoActivities = new Set<CampActivityKind>([
      "screening",
      "negotiating",
      "researching",
      "creating",
      "coding",
    ]);
    const rawActivity = asOptionalString(payload["activity_kind"]);
    const requestedActivity: CampActivityKind | undefined =
      rawActivity && validDemoActivities.has(rawActivity as CampActivityKind)
        ? (rawActivity as CampActivityKind)
        : undefined;

    let targetZone: CampZoneId;
    let targetActivityKind: CampActivityKind;
    if (isValidCampZone(rawZone)) {
      targetZone = rawZone;
      targetActivityKind =
        requestedActivity ?? defaultActivityKindForZone(targetZone);
    } else if (requestedActivity) {
      targetActivityKind = requestedActivity;
      targetZone = defaultZoneForActivityKind(requestedActivity);
    } else {
      targetZone = inferPreferredWorkZoneForBot({
        handle: bot.handle,
        templateId: bot.bot_template_id,
        roleTitle: bot.role_title,
      });
      targetActivityKind = defaultActivityKindForZone(targetZone);
    }

    const zoneLabel = CAMP_ZONE_LABELS[targetZone];
    const tail = bot.villager?.catchphrase ?? "";
    const demoBubbles: Readonly<Record<CampZoneId, string>> = {
      tea_patio: `泡好热茶在初筛接待驿站演练接待初筛啦！${tail}`,
      round_table: `正和伙伴在圆桌洽谈茶寮核对方案要点！${tail}`,
      oak_library: `正在资料阅览书屋翻阅资料、提炼重点笔记！${tail}`,
      easel_deck: `正在灵感创意花房构思好文案与创意策划！${tail}`,
      craft_workshop: `正在造物研发工坊专心编写代码、打磨作品！${tail}`,
      campfire_lawn: `在中央篝火广场转了一圈向主理人挥挥手！${tail}`,
    };

    let partnerBot: PublicActorView | null = null;
    let activity = {
      zone: targetZone,
      zone_label_zh: zoneLabel,
      activity_kind: targetActivityKind,
      bubble_text: demoBubbles[targetZone].trim(),
      partner_bot_handle: null as string | null,
      active_thread_id: null as string | null,
      updated_at: new Date().toISOString(),
    };

    if (ctx.campActivityTracker) {
      if (targetZone === "round_table") {
        const candidates = ctx.store
          .listBotActors()
          .filter((b) => b.actor_id !== bot.actor_id);
        partnerBot =
          candidates.find((b) => b.handle === "screening_helper") ??
          candidates.find((b) => b.handle === "guide") ??
          candidates.find((b) => b.handle === "agy_reviewer") ??
          candidates[0] ??
          null;
        if (partnerBot) {
          const pair = ctx.campActivityTracker.setRoundTablePair({
            primaryBot: {
              actor_id: bot.actor_id,
              handle: bot.handle,
              catchphrase: tail,
            },
            reviewerBot: {
              actor_id: partnerBot.actor_id,
              handle: partnerBot.handle,
              catchphrase: partnerBot.villager?.catchphrase ?? "",
            },
            activityKind: "negotiating",
            activeThreadId: null,
            taskTitle: "工坊协同演练",
            ttlMs: 20_000,
          });
          activity = pair.primary;
        } else {
          activity = ctx.campActivityTracker.setBotActivity({
            botActorId: bot.actor_id,
            botHandle: bot.handle,
            zone: targetZone,
            activityKind: targetActivityKind,
            bubbleText: demoBubbles[targetZone],
            ttlMs: 15_000,
            reason: "dispatch_demo",
          });
        }
      } else {
        activity = ctx.campActivityTracker.setBotActivity({
          botActorId: bot.actor_id,
          botHandle: bot.handle,
          zone: targetZone,
          activityKind: targetActivityKind,
          bubbleText: demoBubbles[targetZone],
          ttlMs: 15_000,
          reason: "dispatch_demo",
        });
      }
    }

    const patrol = ctx.store.createCampPatrolHarvest({
      ownerActorId: me.actor_id,
      botActorId: bot.actor_id,
      botDisplayName: bot.display_name,
      zone: targetZone,
    });
    if (patrol.harvest) {
      ctx.events.publish({
        type: "camp.updated",
        actorHandle: bot.handle,
        targetActorIds: Object.freeze([me.actor_id]),
        payload: Object.freeze({
          reason: "harvest_created",
          bot_handle: bot.handle,
          harvest: patrol.harvest,
        }),
      });
    }

    const prosperity = ctx.store.getCampProsperity(me.actor_id);
    const feedbackMessage =
      targetZone === "round_table" && partnerBot
        ? patrol.harvest
          ? `${bot.display_name}拉上${partnerBot.display_name}围坐「${zoneLabel}」洽谈啦，顺手点亮一枚 🍎 工坊巡礼成果（+5 ✨ 工坊星火）！`
          : `${bot.display_name}拉上${partnerBot.display_name}围坐「${zoneLabel}」热烈讨论起来啦！（刚收获过星火，歇一会儿再来收集～）`
        : patrol.harvest
          ? `${bot.display_name}欢快地跑到「${zoneLabel}」干活啦，顺手点亮一枚 🍎 工坊巡礼成果（+5 ✨ 工坊星火）！`
          : `${bot.display_name}立刻跑到「${zoneLabel}」干劲满满地忙碌起来啦！（刚收获过星火，歇一会儿再来收集～）`;

    return {
      status: 200,
      body: Object.freeze({
        bot,
        partner_bot: partnerBot,
        activity,
        harvest: patrol.harvest,
        harvest_cooldown: patrol.rateLimited,
        feedback_message: feedbackMessage,
        prosperity,
      }),
    };
  }

  if (
    method === "POST" &&
    pathname === "/v1/platform/camp/harvests/collect-all"
  ) {
    const result = ctx.store.collectAllCampHarvests(me.actor_id);
    ctx.events.publish({
      type: "camp.updated",
      actorHandle: me.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        reason: "harvest_collected",
        collected_count: result.collected_count,
        leaves_gained: result.leaves_gained,
        prosperity: result.prosperity,
      }),
    });
    return { status: 200, body: result };
  }

  const harvestCollectMatch =
    /^\/v1\/platform\/camp\/harvests\/([^/]+)\/collect$/.exec(pathname);
  if (method === "POST" && harvestCollectMatch) {
    const harvestId = decodeSegment(harvestCollectMatch[1]);
    const result = ctx.store.collectCampHarvest({
      harvestId,
      actorId: me.actor_id,
    });
    ctx.events.publish({
      type: "camp.updated",
      actorHandle: me.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        reason: "harvest_collected",
        harvest: result.harvest,
        leaves_gained: result.leaves_gained,
        prosperity: result.prosperity,
      }),
    });
    return { status: 200, body: result };
  }

  // ─── v1.3 Retention Flywheel: Escalations, Morning Briefing & Visit Mode ──

  const escalationResolveMatch =
    /^\/v1\/platform\/camp\/escalations\/([^/]+)\/resolve$/.exec(pathname);
  if (method === "POST" && escalationResolveMatch) {
    const escalationId = decodeSegment(escalationResolveMatch[1]);
    const payload = asObject(req.body);
    const chosenAnswer = asOptionalString(payload["chosen_answer"]) ?? "";
    const saveToPlaybook =
      typeof payload["save_to_playbook"] === "boolean"
        ? payload["save_to_playbook"]
        : true;

    const result = ctx.store.resolveCampEscalation({
      escalationId,
      viewerActorId: me.actor_id,
      chosenAnswer,
      saveToPlaybook,
    });

    ctx.campActivityTracker?.setBotActivity({
      botActorId: result.escalation.bot_actor_id,
      botHandle: result.escalation.bot_handle,
      zone: "tea_patio",
      activityKind: "celebrating",
      bubbleText: `记住啦！「${result.escalation.chosen_answer ?? chosenAnswer}」已写进避坑小本本 ✨`,
      ttlMs: 25_000,
      reason: "escalation_resolved",
    });

    ctx.events.publish({
      type: "camp.updated",
      actorHandle: me.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        reason: "escalation_resolved",
        bot_handle: result.escalation.bot_handle,
        escalation: result.escalation,
        created_rule: result.created_rule,
        mastery: result.mastery,
        prosperity: result.prosperity,
      }),
    });

    return { status: 200, body: result };
  }

  if (method === "GET" && pathname === "/v1/platform/camp/morning-briefing") {
    const briefing = ctx.store.getCampMorningBriefing(me.actor_id);
    return { status: 200, body: briefing };
  }

  if (
    method === "POST" &&
    pathname === "/v1/platform/camp/morning-briefing/claim"
  ) {
    const payload =
      req.body !== undefined && req.body !== null ? asObject(req.body) : {};
    const collectAllParcels =
      typeof payload["collect_all_parcels"] === "boolean"
        ? payload["collect_all_parcels"]
        : true;

    const result = ctx.store.claimCampMorningBriefing({
      viewerActorId: me.actor_id,
      collectAllParcels,
    });

    ctx.events.publish({
      type: "camp.updated",
      actorHandle: me.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        reason: "morning_briefing_claimed",
        claimed_now: result.claimed_now,
        sparks_gained: result.sparks_gained,
        prosperity: result.prosperity,
      }),
    });

    return { status: 200, body: result };
  }

  if (method === "GET" && pathname === "/v1/platform/camp/featured-hosts") {
    const items = ctx.store.listCampFeaturedHosts(me.actor_id);
    return { status: 200, body: Object.freeze({ items }) };
  }

  const campVisitGreetMatch =
    /^\/v1\/platform\/camp\/visit\/([^/]+)\/greet$/.exec(pathname);
  if (method === "POST" && campVisitGreetMatch) {
    const hostHandle = decodeSegment(campVisitGreetMatch[1]);
    const payload = asObject(req.body);
    const message = (asOptionalString(payload["message"]) ?? "").trim();
    if (message.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "message 不能为空，请输入想对营地迎宾助理说的话。",
      );
    }
    const requestedPostId = asOptionalString(payload["post_id"])?.trim() || null;

    const target = ctx.store.resolveCampVisitTarget(hostHandle);
    const isSelf = target.host.actor_id === me.actor_id;

    let selectedScreeningPostId: string | null = null;
    if (requestedPostId) {
      const post = ctx.store.getSocialPostById(requestedPostId, me.actor_id);
      if (!post) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Post "${requestedPostId}" not found.`,
        );
      }
      if (post.author.actor_id !== target.host.actor_id) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Post "${requestedPostId}" does not belong to "@${target.host.handle}".`,
        );
      }
      if (!isSelf && post.screening?.enabled) {
        selectedScreeningPostId = post.post_id;
      }
    } else if (!isSelf) {
      const latestPost = ctx.store.getLatestScreeningPostForHost(
        target.host.actor_id,
      );
      if (latestPost) {
        selectedScreeningPostId = latestPost.post_id;
      }
    }

    if (selectedScreeningPostId) {
      const res = ctx.store.inquireSocialPost({
        postId: selectedScreeningPostId,
        applicantActorId: me.actor_id,
        initialMessage: message,
      });

      if (res.created) {
        ctx.events.publish({
          type: "im.thread.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            thread_kind: res.thread.thread_kind,
            reason: res.session ? "screening_created" : "created",
          }),
        });
        if (res.welcomeMessage) {
          ctx.events.publish({
            type: "im.message.created",
            actorHandle: res.welcomeMessage.sender.handle,
            targetActorIds: res.memberActorIds,
            payload: Object.freeze({
              thread_id: res.thread.thread_id,
              message: res.welcomeMessage,
            }),
          });
        }
        if (res.session) {
          ctx.events.publish({
            type: "screening.session.updated",
            actorHandle: me.handle,
            targetActorIds: res.memberActorIds,
            payload: Object.freeze({
              action: "created",
              session: res.session,
            }),
          });
          const asstBot = res.session.assistant_bot;
          ctx.campActivityTracker?.setBotActivity({
            botActorId: asstBot.actor_id,
            botHandle: asstBot.handle,
            zone: "tea_patio",
            activityKind: "screening",
            bubbleText: `正在初筛接待驿站热情接待串门来客 ${res.session.applicant.display_name} ${asstBot.villager?.catchphrase ?? ""}`.trim(),
            activeThreadId: res.thread.thread_id,
            ttlMs: 30_000,
            reason: "screening_created",
          });
        }
      }

      if (res.initialMessageRecord) {
        ctx.events.publish({
          type: "im.message.created",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            message: res.initialMessageRecord,
          }),
        });
        ctx.events.publish({
          type: "im.thread.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            last_message_seq: res.initialMessageRecord.seq,
            last_message_at: res.initialMessageRecord.created_at,
            reason: "new_message",
          }),
        });
        ctx.orchestrator?.onHumanThreadMessage({
          threadId: res.thread.thread_id,
          message: res.initialMessageRecord,
        });
      }

      const greetResult: CampVisitGreetResult = Object.freeze({
        thread_id: res.thread.thread_id,
        session_id: res.session?.session_id ?? null,
        reception_bot_handle:
          res.session?.assistant_bot.handle ?? target.receptionBot.handle,
        mode: "post_screening" as CampVisitGreetMode,
      });
      return { status: 200, body: greetResult };
    }

    if (!isSelf && target.host.gatekeeper_enabled === 1) {
      const res = ctx.store.inquireUserProfile({
        targetHandle: target.host.handle,
        applicantActorId: me.actor_id,
        initialMessage: message,
      });

      if (res.created) {
        ctx.events.publish({
          type: "im.thread.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            thread_kind: res.thread.thread_kind,
            reason: res.session ? "screening_created" : "created",
          }),
        });
        if (res.welcomeMessage) {
          ctx.events.publish({
            type: "im.message.created",
            actorHandle: res.welcomeMessage.sender.handle,
            targetActorIds: res.memberActorIds,
            payload: Object.freeze({
              thread_id: res.thread.thread_id,
              message: res.welcomeMessage,
            }),
          });
        }
        if (res.session) {
          ctx.events.publish({
            type: "screening.session.updated",
            actorHandle: me.handle,
            targetActorIds: res.memberActorIds,
            payload: Object.freeze({
              action: "created",
              session: res.session,
            }),
          });
          const asstBot = res.session.assistant_bot;
          ctx.campActivityTracker?.setBotActivity({
            botActorId: asstBot.actor_id,
            botHandle: asstBot.handle,
            zone: "tea_patio",
            activityKind: "screening",
            bubbleText: `正在初筛接待驿站热情接待串门来客 ${res.session.applicant.display_name} ${asstBot.villager?.catchphrase ?? ""}`.trim(),
            activeThreadId: res.thread.thread_id,
            ttlMs: 30_000,
            reason: "screening_created",
          });
        }
      }

      if (res.initialMessageRecord) {
        ctx.events.publish({
          type: "im.message.created",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            message: res.initialMessageRecord,
          }),
        });
        ctx.events.publish({
          type: "im.thread.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            last_message_seq: res.initialMessageRecord.seq,
            last_message_at: res.initialMessageRecord.created_at,
            reason: "new_message",
          }),
        });
        ctx.orchestrator?.onHumanThreadMessage({
          threadId: res.thread.thread_id,
          message: res.initialMessageRecord,
        });
      }

      const greetResult: CampVisitGreetResult = Object.freeze({
        thread_id: res.thread.thread_id,
        session_id: res.session?.session_id ?? null,
        reception_bot_handle:
          res.session?.assistant_bot.handle ?? target.receptionBot.handle,
        mode: "profile_screening" as CampVisitGreetMode,
      });
      return { status: 200, body: greetResult };
    }

    // Fallback: direct chat with the host's reception bot (`bot_dm`)
    const dm = ctx.store.createOrGetDirectThread(
      me.actor_id,
      target.receptionBot.handle,
    );
    if (dm.created) {
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: dm.memberActorIds,
        payload: Object.freeze({
          thread_id: dm.thread.thread_id,
          thread_kind: dm.thread.thread_kind,
          reason: "created",
        }),
      });
    }
    const sent = ctx.store.sendMessage({
      threadId: dm.thread.thread_id,
      senderActorId: me.actor_id,
      body: message,
    });
    ctx.events.publish({
      type: "im.message.created",
      actorHandle: me.handle,
      targetActorIds: sent.memberActorIds,
      payload: Object.freeze({
        thread_id: dm.thread.thread_id,
        message: sent.message,
      }),
    });
    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: me.handle,
      targetActorIds: sent.memberActorIds,
      payload: Object.freeze({
        thread_id: dm.thread.thread_id,
        last_message_seq: sent.message.seq,
        last_message_at: sent.message.created_at,
        reason: "new_message",
      }),
    });
    ctx.orchestrator?.onHumanThreadMessage({
      threadId: dm.thread.thread_id,
      message: sent.message,
    });

    const greetResult: CampVisitGreetResult = Object.freeze({
      thread_id: dm.thread.thread_id,
      session_id: null,
      reception_bot_handle: target.receptionBot.handle,
      mode: "bot_dm" as CampVisitGreetMode,
    });
    return { status: 200, body: greetResult };
  }

  const campVisitMatch = /^\/v1\/platform\/camp\/visit\/([^/]+)$/.exec(
    pathname,
  );
  if (method === "GET" && campVisitMatch) {
    const hostHandle = decodeSegment(campVisitMatch[1]);
    const visitOverview = ctx.store.getCampVisitOverview({
      hostHandle,
      viewerActorId: me.actor_id,
    });
    return { status: 200, body: visitOverview };
  }

  // ─── BC05 & BC06: Resource-Domain, Billing Attribution, Versioned Approvals,
  //     Idempotency Ledger, Truthful Stop, Monotonic Lease & Reconcile Routes ──

  const parseArtifactFiles = (
    raw: unknown,
  ): readonly BcArtifactFileEntry[] => {
    if (!Array.isArray(raw)) {
      return Object.freeze([]);
    }
    const out: BcArtifactFileEntry[] = [];
    for (const item of raw) {
      if (item === null || typeof item !== "object") {
        continue;
      }
      const obj = item as Record<string, unknown>;
      const rel = asOptionalString(obj["relative_path"])?.trim() ?? "";
      const sha = asOptionalString(obj["content_sha256"])?.trim() ?? "";
      const bytes = asOptionalNumber(obj["byte_length"]) ?? 0;
      const summary = asOptionalString(obj["summary"]);
      if (rel.length === 0 || sha.length === 0) {
        continue;
      }
      out.push(
        Object.freeze({
          relative_path: rel,
          content_sha256: sha,
          byte_length: Math.max(0, Math.floor(bytes)),
          ...(summary !== undefined ? { summary } : {}),
        }),
      );
    }
    return Object.freeze(out);
  };

  if (method === "POST" && pathname === "/v1/platform/ledger/billing-accounts") {
    const payload = asObject(req.body);
    const rawKind = payload["account_kind"];
    if (!isValidResourceDomain(rawKind)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'account_kind must be "personal" or "team".',
      );
    }
    const displayName = asOptionalString(payload["display_name"]) ?? "";
    const domainSpaceId = asOptionalString(payload["domain_space_id"]);
    const billingAccountId = asOptionalString(payload["billing_account_id"]);
    const rawStatus = payload["status"];
    const status: BcBillingAccountStatus | undefined =
      rawStatus === "active" ||
      rawStatus === "suspended" ||
      rawStatus === "quota_exhausted"
        ? rawStatus
        : undefined;
    const quotaLimitUnits =
      payload["quota_limit_units"] === null
        ? null
        : asOptionalNumber(payload["quota_limit_units"]);

    const account = ctx.store.ledger.createBillingAccount({
      ...(billingAccountId !== undefined ? { billingAccountId } : {}),
      accountKind: rawKind,
      ...(domainSpaceId !== undefined ? { domainSpaceId } : {}),
      ownerActorId: me.actor_id,
      displayName,
      ...(status !== undefined ? { status } : {}),
      ...(quotaLimitUnits !== undefined ? { quotaLimitUnits } : {}),
    });
    return { status: 201, body: Object.freeze({ billing_account: account }) };
  }

  if (method === "GET" && pathname === "/v1/platform/ledger/billing-accounts") {
    const items = ctx.store.ledger.listBillingAccountsForActor(me.actor_id);
    return { status: 200, body: Object.freeze({ items }) };
  }

  const ledgerBillMembersMatch =
    /^\/v1\/platform\/ledger\/billing-accounts\/([^/]+)\/members$/.exec(
      pathname,
    );
  if (method === "POST" && ledgerBillMembersMatch) {
    const accountId = decodeSegment(ledgerBillMembersMatch[1]);
    const payload = asObject(req.body);
    const rawTarget =
      asOptionalString(payload["actor_id"])?.trim() ||
      asOptionalString(payload["actor_handle"])?.trim() ||
      "";
    const targetActor =
      ctx.store.resolveActorByHandle(rawTarget.replace(/^@+/, "")) ??
      (rawTarget.startsWith("act_") ? { actor_id: rawTarget } : null);
    if (!targetActor) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Target actor "${rawTarget}" not found.`,
      );
    }
    const rawRole = payload["role"];
    const role: BcBillingMemberRole =
      rawRole === "owner" || rawRole === "payer" || rawRole === "viewer"
        ? rawRole
        : "payer";
    const canCharge = payload["can_charge"] === true;

    const member = ctx.store.ledger.setBillingAccountMember({
      billingAccountId: accountId,
      granterActorId: me.actor_id,
      targetActorId: targetActor.actor_id,
      role,
      canCharge,
    });
    return { status: 200, body: Object.freeze({ member }) };
  }

  const ledgerBillMemberDelMatch =
    /^\/v1\/platform\/ledger\/billing-accounts\/([^/]+)\/members\/([^/]+)$/.exec(
      pathname,
    );
  if (method === "DELETE" && ledgerBillMemberDelMatch) {
    const accountId = decodeSegment(ledgerBillMemberDelMatch[1]);
    const targetRef = decodeSegment(ledgerBillMemberDelMatch[2]);
    const resolvedTarget =
      ctx.store.resolveActorByHandle(targetRef.replace(/^@+/, "")) ??
      (targetRef.startsWith("act_") ? { actor_id: targetRef } : null);
    if (!resolvedTarget) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Target actor "${targetRef}" not found.`,
      );
    }
    const member = ctx.store.ledger.revokeBillingAccountMember({
      billingAccountId: accountId,
      revokerActorId: me.actor_id,
      targetActorId: resolvedTarget.actor_id,
    });
    return { status: 200, body: Object.freeze({ member }) };
  }

  const ledgerBillQuotaMatch =
    /^\/v1\/platform\/ledger\/billing-accounts\/([^/]+)\/quota$/.exec(
      pathname,
    );
  if (method === "PATCH" && ledgerBillQuotaMatch) {
    const accountId = decodeSegment(ledgerBillQuotaMatch[1]);
    const payload = asObject(req.body);
    const rawStatus = payload["status"];
    const status: BcBillingAccountStatus | undefined =
      rawStatus === "active" ||
      rawStatus === "suspended" ||
      rawStatus === "quota_exhausted"
        ? rawStatus
        : undefined;
    const quotaLimitUnits =
      payload["quota_limit_units"] === null
        ? null
        : asOptionalNumber(payload["quota_limit_units"]);
    const usedUnits = asOptionalNumber(payload["used_units"]);
    const updated = ctx.store.ledger.updateBillingAccountQuota({
      billingAccountId: accountId,
      actorId: me.actor_id,
      isAdmin: ctx.store.isServerAdminActor(me.actor_id),
      ...(status !== undefined ? { status } : {}),
      ...(quotaLimitUnits !== undefined ? { quotaLimitUnits } : {}),
      ...(usedUnits !== undefined ? { usedUnits } : {}),
    });
    return { status: 200, body: Object.freeze({ billing_account: updated }) };
  }

  if (method === "POST" && pathname === "/v1/platform/ledger/devices") {
    const payload = asObject(req.body);
    const deviceId = asOptionalString(payload["device_id"]) ?? "";
    const label = asOptionalString(payload["label"]);
    const device = ctx.store.ledger.registerPersonalDevice({
      deviceId,
      ownerActorId: me.actor_id,
      ...(label !== undefined ? { label } : {}),
    });
    return { status: 201, body: Object.freeze({ device }) };
  }

  if (method === "POST" && pathname === "/v1/platform/ledger/grants") {
    const payload = asObject(req.body);
    const rawKind = payload["resource_kind"];
    if (
      rawKind !== "thread" &&
      rawKind !== "upload" &&
      rawKind !== "task" &&
      rawKind !== "artifact" &&
      rawKind !== "share_link"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'resource_kind must be one of "thread", "upload", "task", "artifact", "share_link".',
      );
    }
    const resourceId = asOptionalString(payload["resource_id"])?.trim() ?? "";
    if (resourceId.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Grant creation requires non-empty "resource_id".',
      );
    }
    const domainSpaceId =
      asOptionalString(payload["domain_space_id"])?.trim() ||
      `personal:${me.actor_id}`;
    const rawScope = payload["scope"];
    const scope: BcDomainGrantScope =
      rawScope === "read" || rawScope === "comment" || rawScope === "execute"
        ? rawScope
        : "read";
    const granteeRef =
      asOptionalString(payload["grantee_actor_id"])?.trim() ||
      asOptionalString(payload["grantee_handle"])?.trim() ||
      null;
    const granteeActor =
      granteeRef !== null
        ? (ctx.store.resolveActorByHandle(granteeRef.replace(/^@+/, "")) ??
          (granteeRef.startsWith("act_") ? { actor_id: granteeRef } : null))
        : null;
    const rawShareToken = asOptionalString(payload["share_token"]) ?? null;
    const grant = ctx.store.ledger.createDomainAccessGrant({
      resourceKind: rawKind as BcDomainGrantResourceKind,
      resourceId,
      domainSpaceId,
      granteeActorId: granteeActor?.actor_id ?? null,
      grantedByActorId: me.actor_id,
      scope,
      rawShareToken,
    });
    return { status: 201, body: Object.freeze({ grant }) };
  }

  const ledgerGrantRevokeMatch =
    /^\/v1\/platform\/ledger\/grants\/([^/]+)\/revoke$/.exec(pathname);
  if (method === "POST" && ledgerGrantRevokeMatch) {
    // Always allowed even if billing account is quota_exhausted!
    const grantId = decodeSegment(ledgerGrantRevokeMatch[1]);
    const payload = asObject(req.body);
    const reason = asOptionalString(payload["reason"]);
    const grant = ctx.store.ledger.revokeDomainAccessGrant({
      grantId,
      revokerActorId: me.actor_id,
      ...(reason !== undefined ? { reason } : {}),
    });
    return { status: 200, body: Object.freeze({ grant }) };
  }

  if (method === "GET" && pathname === "/v1/platform/ledger/export") {
    // BC05 Invariant: Personal data export is ALWAYS allowed even when quota is exhausted!
    const bundle = ctx.store.exportPersonalDataForActor(me.actor_id);
    return { status: 200, body: bundle };
  }

  if (method === "POST" && pathname === "/v1/platform/ledger/tasks") {
    const payload = asObject(req.body);
    const title = (asOptionalString(payload["title"]) ?? "").trim();
    const goal = (asOptionalString(payload["goal"]) ?? title).trim();
    const rawDomain = payload["resource_domain"];
    if (!isValidResourceDomain(rawDomain)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'resource_domain must be "personal" or "team".',
      );
    }
    const rawBillingMode = payload["billing_mode"];
    if (!isValidBillingMode(rawBillingMode)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'billing_mode must be one of "not_applicable", "no_platform_charge", "external_unobserved", "platform_metered".',
      );
    }
    const threadId = asOptionalString(payload["thread_id"])?.trim() || null;
    const messageId = asOptionalString(payload["message_id"])?.trim() || null;
    const domainSpaceId =
      asOptionalString(payload["domain_space_id"])?.trim() ||
      (rawDomain === "personal"
        ? `personal:${me.actor_id}`
        : `team:${threadId ?? "unassigned"}`);
    const executorRef =
      asOptionalString(payload["executor_actor_id"])?.trim() ||
      asOptionalString(payload["executor_handle"])?.trim() ||
      me.handle;
    const resolvedExecutor =
      ctx.store.resolveActorByHandle(executorRef.replace(/^@+/, "")) ??
      (executorRef.startsWith("act_") ? { actor_id: executorRef } : null);
    if (!resolvedExecutor) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Executor actor "${executorRef}" not found.`,
      );
    }

    // Check personal cloud provider ownership if cloud_provider_id is provided
    const cloudProviderId =
      asOptionalString(payload["cloud_provider_id"])?.trim() || null;
    if (cloudProviderId !== null) {
      ctx.store.getCloudProviderSecretForActor(cloudProviderId, me.actor_id);
    }

    const targetDeviceId =
      asOptionalString(payload["target_device_id"])?.trim() || null;
    const connectorId =
      asOptionalString(payload["connector_id"])?.trim() || null;
    const rawPerm = asOptionalString(payload["permission_profile"]);
    const permissionProfile: PlatformPermissionProfile =
      rawPerm === "read_only_probe" ? "read_only_probe" : "managed_workspace";
    const sourceProjectDir =
      asOptionalString(payload["source_project_dir"])?.trim() || null;
    const billingAccountId =
      asOptionalString(payload["billing_account_id"])?.trim() || null;
    const externalVendorAccountRef =
      asOptionalString(payload["external_vendor_account_ref"])?.trim() || null;
    const estimatedPlatformFeeCny = asOptionalNumber(
      payload["estimated_platform_fee_cny"],
    );
    const supportsRemoteQuery = payload["supports_remote_query"] === true;
    const hasExternalSideEffects =
      payload["has_external_side_effects"] !== false;
    const initialFiles = parseArtifactFiles(payload["initial_files"]);

    const effectiveIdempotencyKey =
      headers["idempotency-key"]?.trim() ||
      asOptionalString(payload["idempotency_key"])?.trim() ||
      null;

    const createLedgerTaskNow = () => {
      const task = ctx.store.ledger.createLedgerTask({
        messageId,
        threadId,
        title,
        goal,
        resourceDomain: rawDomain,
        domainSpaceId,
        requestedByActorId: me.actor_id,
        executorActorId: resolvedExecutor.actor_id,
        targetDeviceId,
        connectorId,
        permissionProfile,
        sourceProjectDir,
        billingMode: rawBillingMode,
        billingAccountId,
        externalVendorAccountRef,
        estimatedPlatformFeeCny: estimatedPlatformFeeCny ?? null,
        supportsRemoteQuery,
        hasExternalSideEffects,
        initialFiles,
      });
      return {
        status: 201,
        body: Object.freeze({ task }),
        resourceId: task.task_id,
      };
    };

    if (effectiveIdempotencyKey !== null) {
      const idem = await ctx.store.ledger.executeIdempotent({
        actorId: me.actor_id,
        routeKey: "POST:/v1/platform/ledger/tasks",
        method: "POST",
        path: pathname,
        idempotencyKey: effectiveIdempotencyKey,
        businessParams: {
          message_id: messageId,
          thread_id: threadId,
          title,
          goal,
          resource_domain: rawDomain,
          domain_space_id: domainSpaceId,
          executor_actor_id: resolvedExecutor.actor_id,
          target_device_id: targetDeviceId,
          connector_id: connectorId,
          cloud_provider_id: cloudProviderId,
          permission_profile: permissionProfile,
          source_project_dir: sourceProjectDir,
          billing_mode: rawBillingMode,
          billing_account_id: billingAccountId,
          external_vendor_account_ref: externalVendorAccountRef,
          estimated_platform_fee_cny: estimatedPlatformFeeCny ?? null,
          supports_remote_query: supportsRemoteQuery,
          has_external_side_effects: hasExternalSideEffects,
          initial_files: initialFiles,
        },
        handler: createLedgerTaskNow,
      });
      return {
        status: idem.status,
        headers: idem.headers,
        body: idem.body,
      };
    }

    const created = createLedgerTaskNow();
    return { status: created.status, body: created.body };
  }

  if (method === "GET" && pathname === "/v1/platform/ledger/tasks") {
    const rawDomain = searchParams.get("resource_domain");
    const resourceDomain: BcResourceDomain | undefined = isValidResourceDomain(
      rawDomain,
    )
      ? rawDomain
      : undefined;
    const rawState = searchParams.get("state");
    const state: BcLedgerTaskState | undefined = isValidLedgerTaskState(rawState)
      ? rawState
      : undefined;
    const threadId = searchParams.get("thread_id")?.trim() || undefined;
    const items = ctx.store.ledger.listLedgerTasksForActor(me.actor_id, {
      ...(resourceDomain !== undefined ? { resourceDomain } : {}),
      ...(state !== undefined ? { state } : {}),
      ...(threadId !== undefined ? { threadId } : {}),
    });
    return { status: 200, body: Object.freeze({ items }) };
  }

  const ledgerTaskActionMatch =
    /^\/v1\/platform\/ledger\/tasks\/([^/]+)\/(artifacts|revise|approvals|execute-approved|stop|check-lease|reconcile)$/.exec(
      pathname,
    );
  if (method === "POST" && ledgerTaskActionMatch) {
    const taskId = decodeSegment(ledgerTaskActionMatch[1]);
    const action = ledgerTaskActionMatch[2] as
      | "artifacts"
      | "revise"
      | "approvals"
      | "execute-approved"
      | "stop"
      | "check-lease"
      | "reconcile";
    const payload = asObject(req.body);

    if (action === "artifacts") {
      const files = parseArtifactFiles(payload["files"]);
      if (files.length === 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Artifact version requires non-empty "files" array with relative_path and content_sha256.',
        );
      }
      const title = asOptionalString(payload["title"]);
      const rawPerm = asOptionalString(payload["permission_profile"]);
      const permissionProfile: PlatformPermissionProfile | undefined =
        rawPerm === "read_only_probe" || rawPerm === "managed_workspace"
          ? rawPerm
          : undefined;
      const hasDir = Object.prototype.hasOwnProperty.call(
        payload,
        "source_project_dir",
      );
      const sourceProjectDir = hasDir
        ? payload["source_project_dir"] === null
          ? null
          : asOptionalString(payload["source_project_dir"]) ?? null
        : undefined;
      const attemptId = asOptionalString(payload["attempt_id"]) ?? null;
      const res = ctx.store.ledger.recordArtifactVersion({
        taskId,
        attemptId,
        actorId: me.actor_id,
        ...(title !== undefined ? { title } : {}),
        files,
        ...(permissionProfile !== undefined ? { permissionProfile } : {}),
        ...(sourceProjectDir !== undefined ? { sourceProjectDir } : {}),
      });
      return { status: 201, body: res };
    }

    if (action === "revise") {
      const feedback = asOptionalString(payload["feedback"]);
      const rawPerm = asOptionalString(payload["permission_profile"]);
      const permissionProfile: PlatformPermissionProfile | undefined =
        rawPerm === "read_only_probe" || rawPerm === "managed_workspace"
          ? rawPerm
          : undefined;
      const hasDir = Object.prototype.hasOwnProperty.call(
        payload,
        "source_project_dir",
      );
      const sourceProjectDir = hasDir
        ? payload["source_project_dir"] === null
          ? null
          : asOptionalString(payload["source_project_dir"]) ?? null
        : undefined;
      const files = Array.isArray(payload["files"])
        ? parseArtifactFiles(payload["files"])
        : undefined;
      const res = ctx.store.ledger.reviseLedgerTask({
        taskId,
        actorId: me.actor_id,
        ...(feedback !== undefined ? { feedback } : {}),
        ...(permissionProfile !== undefined ? { permissionProfile } : {}),
        ...(sourceProjectDir !== undefined ? { sourceProjectDir } : {}),
        ...(files !== undefined ? { files } : {}),
      });
      return { status: 200, body: res };
    }

    if (action === "approvals") {
      const artifactVersionId =
        asOptionalString(payload["artifact_version_id"]) ?? null;
      const rawKind = payload["action_kind"];
      const actionKind: BcApprovalActionKind =
        rawKind === "writeback" || rawKind === "execute" || rawKind === "publish"
          ? rawKind
          : "writeback";
      const res = ctx.store.ledger.grantVersionedApproval({
        taskId,
        actorId: me.actor_id,
        artifactVersionId,
        actionKind,
      });
      return { status: 201, body: res };
    }

    if (action === "execute-approved") {
      const approvalId = asOptionalString(payload["approval_id"])?.trim() ?? "";
      if (approvalId.length === 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'execute-approved requires "approval_id".',
        );
      }
      const res = ctx.store.ledger.verifyAndConsumeApproval({
        taskId,
        approvalId,
        actorId: me.actor_id,
        consume: payload["consume"] !== false,
      });
      return { status: 200, body: res };
    }

    if (action === "stop") {
      // BC05 + BC06: Stop is ALWAYS allowed even when quota_exhausted!
      const runnerStatus = ctx.getRunnerStatus(me.actor_id);
      const { runnerOnline } = ctx.getLiveRuntimeInspections(me.actor_id);
      const explicitRunnerOnline = asOptionalBoolean(payload["runner_online"]);
      const explicitLastHb = asOptionalString(
        payload["runner_last_heartbeat_at"],
      );
      let perDeviceOnline = runnerOnline && runnerStatus.runner_online;
      let perDeviceLastHb = runnerStatus.last_heartbeat_at;
      if (ctx.getRunnerDeviceHeartbeatStatus) {
        try {
          const ledgerTask = ctx.store.ledger.getLedgerTask(taskId, me.actor_id);
          const activeAttempt = ledgerTask.attempts.find(
            (a) => a.state === "running" || a.state === "stop_requested",
          );
          const claimedDeviceId =
            activeAttempt?.lease_owner_device_id ??
            activeAttempt?.target_device_id ??
            ledgerTask.target_device_id ??
            null;
          if (claimedDeviceId !== null) {
            const devHb = ctx.getRunnerDeviceHeartbeatStatus(
              claimedDeviceId,
              me.actor_id,
            );
            perDeviceOnline = devHb.runnerOnline;
            perDeviceLastHb = devHb.lastHeartbeatAt;
          }
        } catch {
          // Fall back to owner-level status if task lookup throws before ledger check
        }
      }
      const effectiveRunnerOnline =
        explicitRunnerOnline !== undefined
          ? explicitRunnerOnline
          : perDeviceOnline;
      const nowMs = asOptionalNumber(payload["now_ms"]);
      const res = ctx.store.ledger.requestStopLedgerTask({
        taskId,
        actorId: me.actor_id,
        runnerOnline: effectiveRunnerOnline,
        runnerLastHeartbeatAt: explicitLastHb ?? perDeviceLastHb,
        ...(nowMs !== undefined ? { nowMs } : {}),
      });
      return { status: 200, body: res };
    }

    if (action === "check-lease") {
      ctx.store.ledger.getLedgerTask(taskId, me.actor_id);
      const nowMs = asOptionalNumber(payload["now_ms"]);
      const res = ctx.store.ledger.checkAttemptLeaseTimeout({
        taskId,
        ...(nowMs !== undefined ? { nowMs } : {}),
      });
      return { status: 200, body: res };
    }

    // action === "reconcile"
    const rawAction = payload["action"];
    if (
      rawAction !== "confirm_succeeded" &&
      rawAction !== "confirm_not_executed_retry" &&
      rawAction !== "mark_failed"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'reconcile action must be "confirm_succeeded", "confirm_not_executed_retry", or "mark_failed".',
      );
    }
    const note = asOptionalString(payload["note"]);
    const externalEvidence = asOptionalString(payload["external_evidence"]);
    const res = ctx.store.ledger.reconcileVerificationRequiredTask({
      taskId,
      actorId: me.actor_id,
      action: rawAction as BcReconcileAction,
      ...(note !== undefined ? { note } : {}),
      ...(externalEvidence !== undefined ? { externalEvidence } : {}),
    });
    return { status: 200, body: res };
  }

  const ledgerTaskDetailMatch = /^\/v1\/platform\/ledger\/tasks\/([^/]+)$/.exec(
    pathname,
  );
  if (method === "GET" && ledgerTaskDetailMatch) {
    // BC05: Status receipt is ALWAYS allowed even when quota_exhausted!
    const taskId = decodeSegment(ledgerTaskDetailMatch[1]);
    const task = ctx.store.ledger.getLedgerTask(taskId, me.actor_id);
    return { status: 200, body: Object.freeze({ task }) };
  }

  const ledgerAttemptActionMatch =
    /^\/v1\/platform\/ledger\/attempts\/([^/]+)\/(claim|report)$/.exec(
      pathname,
    );
  if (method === "POST" && ledgerAttemptActionMatch) {
    const attemptId = decodeSegment(ledgerAttemptActionMatch[1]);
    const action = ledgerAttemptActionMatch[2] as "claim" | "report";
    const payload = asObject(req.body);

    if (action === "claim") {
      const deviceId =
        asOptionalString(payload["device_id"])?.trim() || "dev_default_runner";
      const runnerSessionEpoch = asOptionalNumber(
        payload["runner_session_epoch"],
      );
      const leaseTtlMs = asOptionalNumber(payload["lease_ttl_ms"]);
      const nowMs = asOptionalNumber(payload["now_ms"]);
      const res = ctx.store.ledger.claimAttemptLease({
        attemptId,
        deviceId,
        actorId: me.actor_id,
        ...(runnerSessionEpoch !== undefined ? { runnerSessionEpoch } : {}),
        ...(leaseTtlMs !== undefined ? { leaseTtlMs } : {}),
        ...(nowMs !== undefined ? { nowMs } : {}),
      });
      return { status: 200, body: res };
    }

    // action === "report"
    const rawReportAction = payload["action"];
    if (
      rawReportAction !== "heartbeat" &&
      rawReportAction !== "confirm_stopped" &&
      rawReportAction !== "complete" &&
      rawReportAction !== "fail"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Attempt report action must be "heartbeat", "confirm_stopped", "complete", or "fail".',
      );
    }
    const leaseEpoch = asOptionalNumber(payload["lease_epoch"]);
    if (leaseEpoch === undefined) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Attempt report requires numeric "lease_epoch".',
      );
    }
    const deviceId = asOptionalString(payload["device_id"]) ?? null;
    const runnerSessionEpoch = asOptionalNumber(
      payload["runner_session_epoch"],
    );
    const summary = asOptionalString(payload["summary"]);
    const errorMessage = asOptionalString(payload["error_message"]);
    const files = Array.isArray(payload["files"])
      ? parseArtifactFiles(payload["files"])
      : undefined;
    const leaseTtlMs = asOptionalNumber(payload["lease_ttl_ms"]);
    const nowMs = asOptionalNumber(payload["now_ms"]);

    const res = ctx.store.ledger.reportAttemptLifecycle({
      attemptId,
      action: rawReportAction,
      leaseEpoch,
      actorId: me.actor_id,
      deviceId,
      ...(runnerSessionEpoch !== undefined ? { runnerSessionEpoch } : {}),
      ...(summary !== undefined ? { summary } : {}),
      ...(errorMessage !== undefined ? { errorMessage } : {}),
      ...(files !== undefined ? { files } : {}),
      ...(leaseTtlMs !== undefined ? { leaseTtlMs } : {}),
      ...(nowMs !== undefined ? { nowMs } : {}),
    });
    return { status: 200, body: res };
  }

  if (method === "POST" && pathname === "/v1/platform/ledger/usage") {
    const payload = asObject(req.body);
    const idempotencyKey =
      headers["idempotency-key"]?.trim() ||
      asOptionalString(payload["idempotency_key"])?.trim() ||
      "";
    if (idempotencyKey.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.IDEMPOTENCY_KEY_REQUIRED,
        400,
        "POST /v1/platform/ledger/usage requires an Idempotency-Key header or idempotency_key body field.",
      );
    }
    const rawDomain = payload["resource_domain"];
    if (!isValidResourceDomain(rawDomain)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'resource_domain must be "personal" or "team".',
      );
    }
    const rawBillingMode = payload["billing_mode"];
    if (!isValidBillingMode(rawBillingMode)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'billing_mode must be one of "not_applicable", "no_platform_charge", "external_unobserved", "platform_metered".',
      );
    }
    const metricName = asOptionalString(payload["metric_name"]) ?? "";
    const quantity = asOptionalNumber(payload["quantity"]);
    const unit = asOptionalString(payload["unit"]) ?? "";
    if (quantity === undefined) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Usage record requires numeric "quantity".',
      );
    }
    const domainSpaceId = asOptionalString(payload["domain_space_id"]);
    const taskId = asOptionalString(payload["task_id"]) ?? null;
    const attemptId = asOptionalString(payload["attempt_id"]) ?? null;
    const billingAccountId =
      asOptionalString(payload["billing_account_id"]) ?? null;
    const externalVendorAccountRef =
      asOptionalString(payload["external_vendor_account_ref"]) ?? null;
    const estimatedPlatformFeeCny = asOptionalNumber(
      payload["estimated_platform_fee_cny"],
    );

    const idem = await ctx.store.ledger.recordIdempotentUsage({
      actorId: me.actor_id,
      idempotencyKey,
      method: "POST",
      path: pathname,
      taskId,
      attemptId,
      resourceDomain: rawDomain,
      ...(domainSpaceId !== undefined ? { domainSpaceId } : {}),
      billingMode: rawBillingMode,
      billingAccountId,
      externalVendorAccountRef,
      metricName,
      quantity,
      unit,
      estimatedPlatformFeeCny: estimatedPlatformFeeCny ?? null,
    });
    return {
      status: idem.status,
      headers: idem.headers,
      body: idem.body,
    };
  }

  if (method === "GET" && pathname === "/v1/platform/ledger/usage") {
    const taskId = searchParams.get("task_id")?.trim() || undefined;
    const billingAccountId =
      searchParams.get("billing_account_id")?.trim() || undefined;
    const items = ctx.store.ledger.listUsageRecordsForActor(me.actor_id, {
      ...(taskId !== undefined ? { taskId } : {}),
      ...(billingAccountId !== undefined ? { billingAccountId } : {}),
    });
    return { status: 200, body: Object.freeze({ items }) };
  }

  // ─── BC02: Telemetry Events, §7.2 Core Metrics & Integrity Checks ────────

  if (method === "POST" && pathname === "/v1/platform/telemetry/events") {
    const payload = asObject(req.body);
    const rawEventName = asOptionalString(payload["event_name"])?.trim() ?? "";
    if (
      !(TELEMETRY_EVENT_NAMES as readonly string[]).includes(rawEventName)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid telemetry event_name "${rawEventName}".`,
      );
    }
    const rawSpaceDomain = asOptionalString(payload["space_domain"])?.trim();
    const spaceDomain: TelemetrySpaceDomain =
      rawSpaceDomain === "team" ? "team" : "personal";
    const rawOutcome = asOptionalString(payload["outcome"])?.trim() ?? "succeeded";
    const outcome: TelemetryOutcome =
      rawOutcome === "succeeded" ||
      rawOutcome === "failed" ||
      rawOutcome === "canceled" ||
      rawOutcome === "pending" ||
      rawOutcome === "blocked_precondition"
        ? rawOutcome
        : "succeeded";
    const rawSource = asOptionalString(payload["source"])?.trim() ?? "client";
    const source: TelemetrySource =
      rawSource === "server" || rawSource === "runner" ? rawSource : "client";
    const rawActorKind =
      asOptionalString(payload["source_actor_kind"])?.trim() ?? me.kind;
    const sourceActorKind: TelemetryActorKind =
      rawActorKind === "bot" || rawActorKind === "system"
        ? rawActorKind
        : "human";
    const rawEnv = asOptionalString(payload["environment"])?.trim();
    const environment: TelemetryEnvironment | undefined =
      rawEnv && (TELEMETRY_ENVIRONMENTS as readonly string[]).includes(rawEnv)
        ? (rawEnv as TelemetryEnvironment)
        : undefined;
    const subjectPseudonym =
      asOptionalString(payload["subject_pseudonym_id"])?.trim() ||
      ctx.store.telemetry.pseudonymizeSubject(me.actor_id);
    const objectType =
      asOptionalString(payload["object_type"])?.trim() || "platform";
    const objectId =
      asOptionalString(payload["object_id"])?.trim() || me.actor_id;
    const logicalDedupKey =
      asOptionalString(payload["logical_dedup_key"])?.trim() ||
      `${rawEventName}:${objectId}:${new Date().toISOString()}`;
    const rawProperties =
      payload["properties"] !== null &&
      typeof payload["properties"] === "object" &&
      !Array.isArray(payload["properties"])
        ? (payload["properties"] as Record<string, unknown>)
        : undefined;

    const result = ctx.store.telemetry.recordEvent({
      ...(asOptionalString(payload["event_id"])
        ? { event_id: asOptionalString(payload["event_id"]) }
        : {}),
      event_name: rawEventName as TelemetryEventName,
      occurred_at:
        asOptionalString(payload["occurred_at"])?.trim() ||
        new Date().toISOString(),
      ...(asOptionalString(payload["received_at"])
        ? { received_at: asOptionalString(payload["received_at"]) }
        : {}),
      ...(environment !== undefined ? { environment } : {}),
      is_synthetic: payload["is_synthetic"] === true,
      ...(typeof payload["is_internal"] === "boolean"
        ? { is_internal: payload["is_internal"] }
        : {}),
      subject_pseudonym_id: subjectPseudonym,
      source_actor_kind: sourceActorKind,
      space_domain: spaceDomain,
      space_id:
        asOptionalString(payload["space_id"])?.trim() ||
        `${spaceDomain}:${me.actor_id}`,
      object_type: objectType,
      object_id: objectId,
      outcome,
      source,
      logical_dedup_key: logicalDedupKey,
      ...(asOptionalString(payload["correlation_id"])
        ? { correlation_id: asOptionalString(payload["correlation_id"]) }
        : {}),
      ...(asOptionalString(payload["cohort_vendor"])
        ? { cohort_vendor: asOptionalString(payload["cohort_vendor"]) }
        : {}),
      ...(asOptionalString(payload["cohort_os"])
        ? { cohort_os: asOptionalString(payload["cohort_os"]) }
        : {}),
      ...(asOptionalString(payload["cohort_device"])
        ? { cohort_device: asOptionalString(payload["cohort_device"]) }
        : {}),
      ...(rawProperties !== undefined ? { properties: rawProperties } : {}),
    });

    return {
      status: result.inserted ? 201 : 200,
      body: result,
    };
  }

  if (method === "GET" && pathname === "/v1/platform/telemetry/metrics") {
    const asOf = searchParams.get("as_of")?.trim() || undefined;
    const windowStart = searchParams.get("window_start")?.trim() || undefined;
    const windowEnd = searchParams.get("window_end")?.trim() || undefined;
    const spaceDomainParam = searchParams.get("space_domain")?.trim();
    const vendor = searchParams.get("vendor")?.trim() || undefined;
    const os = searchParams.get("os")?.trim() || undefined;
    const device = searchParams.get("device")?.trim() || undefined;
    const hasCohortFilter =
      spaceDomainParam === "personal" ||
      spaceDomainParam === "team" ||
      vendor !== undefined ||
      os !== undefined ||
      device !== undefined;

    const report = ctx.store.telemetry.computeCoreMetrics({
      ...(asOf !== undefined ? { as_of: asOf } : {}),
      ...(windowStart !== undefined ? { window_start: windowStart } : {}),
      ...(windowEnd !== undefined ? { window_end: windowEnd } : {}),
      ...(hasCohortFilter
        ? {
            cohort_filter: {
              ...(spaceDomainParam === "personal" || spaceDomainParam === "team"
                ? { space_domain: spaceDomainParam }
                : {}),
              ...(vendor !== undefined ? { vendor } : {}),
              ...(os !== undefined ? { os } : {}),
              ...(device !== undefined ? { device } : {}),
            },
          }
        : {}),
    });
    return { status: 200, body: report };
  }

  if (method === "GET" && pathname === "/v1/platform/telemetry/integrity") {
    const rawEnv = searchParams.get("environment")?.trim();
    const environment =
      rawEnv && (TELEMETRY_ENVIRONMENTS as readonly string[]).includes(rawEnv)
        ? (rawEnv as TelemetryEnvironment)
        : undefined;
    const includeSynthetic = searchParams.get("include_synthetic") === "true";
    const includeInternal = searchParams.get("include_internal") === "true";
    const integrity = ctx.store.telemetry.inspectEventIntegrity({
      ...(environment !== undefined ? { environment } : {}),
      include_synthetic: includeSynthetic,
      include_internal: includeInternal,
    });
    return { status: 200, body: integrity };
  }

  // ─── BC04: Truthful Connector Capability Matrix & Enforcement ────────────

  if (method === "GET" && pathname === "/v1/platform/connectors/capabilities") {
    const snapshot = ctx.store.capabilities.exportMatrixSnapshot(
      new Date().toISOString(),
    );
    const runnerStatus = ctx.getRunnerStatus(me.actor_id);
    const { runnerOnline, inspections } = ctx.getLiveRuntimeInspections(
      me.actor_id,
    );
    const cloudProviders = ctx.store.listCloudProviders(me.actor_id);
    const hasConfiguredApiKey = cloudProviders.some((p) => p.has_api_key);

    const liveRuntimeStates = snapshot.connectors.map((entry) => {
      const matched = inspections.find(
        (item) => item.connector_id === entry.connector_id,
      );
      if (entry.integration_channel === "authorized_cli_oar") {
        return resolveTruthfulConnectionState(
          {
            connectorId: entry.connector_id,
            runnerOnline,
            runtimeInstalled: matched ? matched.runtime_installed : false,
            authenticated: matched ? matched.authenticated : false,
            detectedVersion: matched?.runtime_version ?? null,
            lastConfirmedAt: runnerStatus.last_heartbeat_at,
            probeFailureReason:
              matched && !matched.authenticated
                ? matched.state
                : null,
            verificationContext: "live_probe",
          },
          ctx.store.capabilities,
        );
      }
      if (entry.integration_channel === "official_model_api") {
        return resolveTruthfulConnectionState(
          {
            connectorId: entry.connector_id,
            apiKeyConfigured: hasConfiguredApiKey,
            lastConfirmedAt: runnerStatus.last_heartbeat_at,
            verificationContext: "live_probe",
          },
          ctx.store.capabilities,
        );
      }
      return resolveTruthfulConnectionState(
        {
          connectorId: entry.connector_id,
          runnerOnline,
          lastConfirmedAt: runnerStatus.last_heartbeat_at,
          verificationContext: "live_probe",
        },
        ctx.store.capabilities,
      );
    });

    return {
      status: 200,
      body: Object.freeze({
        ...snapshot,
        deployment_mode: ctx.store.deploymentMode,
        runner_online: runnerOnline,
        runner_paused: runnerStatus.paused,
        last_heartbeat_at: runnerStatus.last_heartbeat_at,
        live_runtime_states: Object.freeze(liveRuntimeStates),
      }),
    };
  }

  if (
    method === "POST" &&
    pathname === "/v1/platform/connectors/assert-action"
  ) {
    const payload = asObject(req.body);
    const connectorId = asOptionalString(payload["connector_id"])?.trim() ?? "";
    const action = (asOptionalString(payload["action"])?.trim() ??
      "dispatch_task") as ConnectorGuardAction;
    const executionMode: "live" | "simulation" =
      payload["execution_mode"] === "simulation" ||
      payload["execution_mode"] === "mock"
        ? "simulation"
        : "live";
    const claimNativeOfficeAgent = payload["claim_native_office_agent"] === true;
    const requestedProductLabel = asOptionalString(
      payload["requested_product_label"],
    )?.trim();

    const check = assertConnectorActionAllowed(connectorId, action, {
      registry: ctx.store.capabilities,
      executionMode,
      claimNativeOfficeAgent,
      ...(requestedProductLabel !== undefined
        ? { requestedProductLabel }
        : {}),
    });
    return {
      status: 200,
      body: Object.freeze({ ok: true, check }),
    };
  }

  // ─── BC08 & BC09: Controlled Handoffs, Shares, Template Sanitization & Moderation ─

  if (method === "POST" && pathname === "/v1/platform/handoffs") {
    const payload = asObject(req.body);
    const taskId = asOptionalString(payload["task_id"])?.trim() ?? "";
    const threadId = asOptionalString(payload["thread_id"])?.trim() || null;
    if (threadId !== null) {
      ctx.store.assertActorCanAccessHandoffThreadIfPresent(threadId, me.actor_id);
    }
    if (taskId.length > 0) {
      ctx.store.assertActorCanAccessHandoffTaskIfPresent(taskId, me.actor_id);
    }

    const resolveActorRef = (
      idField: string,
      handleField: string,
    ): string => {
      const explicitId = asOptionalString(payload[idField])?.trim();
      if (explicitId) return explicitId;
      const handleVal = asOptionalString(payload[handleField])?.trim();
      if (handleVal) {
        const resolved = ctx.store.resolveActorByHandle(handleVal);
        if (resolved) return resolved.actor_id;
        return handleVal;
      }
      return "";
    };

    const sourceBotActorId = resolveActorRef(
      "source_bot_actor_id",
      "source_bot_handle",
    );
    const targetBotActorId = resolveActorRef(
      "target_bot_actor_id",
      "target_bot_handle",
    );

    let sourceArtifactVersionId =
      asOptionalString(payload["source_artifact_version_id"])?.trim() ?? "";
    let pinnedArtifactSha256 = asOptionalString(
      payload["pinned_artifact_sha256"],
    )?.trim();

    if (
      sourceArtifactVersionId.length === 0 &&
      payload["source_artifact"] !== null &&
      typeof payload["source_artifact"] === "object" &&
      !Array.isArray(payload["source_artifact"])
    ) {
      const artObj = payload["source_artifact"] as Record<string, unknown>;
      const registered = ctx.store.governance.registerArtifactVersion({
        task_id: taskId,
        title: asOptionalString(artObj["title"]) ?? "Handoff Artifact v1",
        summary: asOptionalString(artObj["summary"]) ?? "",
        content_body: asOptionalString(artObj["content_body"]),
        created_by_actor_id: sourceBotActorId || me.actor_id,
      });
      sourceArtifactVersionId = registered.artifact_version_id;
      pinnedArtifactSha256 = registered.content_sha256;
    }

    const parseHandoffProfile = (
      raw: string | undefined,
      fallback: HandoffPermissionProfile,
    ): HandoffPermissionProfile => {
      if (
        raw === "read_only_probe" ||
        raw === "review_comment_only" ||
        raw === "managed_workspace" ||
        raw === "external_side_effect"
      ) {
        return raw;
      }
      return fallback;
    };

    const allowedPaths = asStringArray(payload["allowed_paths"]) ?? [];
    const permissionProfile = parseHandoffProfile(
      asOptionalString(payload["permission_profile"])?.trim(),
      "read_only_probe",
    );

    const rawBudget = asObject(payload["budget_cap"]);
    const rawBillingMode = asOptionalString(rawBudget["billing_mode"])?.trim();
    const budgetCap: HandoffBudgetCap = {
      max_units: asOptionalNumber(rawBudget["max_units"]) ?? 10,
      max_cost_cny: asOptionalNumber(rawBudget["max_cost_cny"]) ?? null,
      billing_mode:
        rawBillingMode === "not_applicable" ||
        rawBillingMode === "no_platform_charge" ||
        rawBillingMode === "external_unobserved" ||
        rawBillingMode === "platform_metered"
          ? rawBillingMode
          : "no_platform_charge",
      billing_account_id:
        asOptionalString(rawBudget["billing_account_id"])?.trim() || null,
    };

    const rawBaseline = asObject(payload["source_approved_baseline"]);
    const baselinePaths =
      asStringArray(rawBaseline["approved_paths"]) ?? allowedPaths;
    const baselineProfile = parseHandoffProfile(
      asOptionalString(rawBaseline["approved_permission_profile"])?.trim(),
      permissionProfile,
    );
    const approvedRecipientBotIds = asStringArray(
      rawBaseline["approved_recipient_bot_ids"] ??
        rawBaseline["approved_target_bot_actor_ids"],
    ) ?? [targetBotActorId];
    const rawBaselineCap = asObject(rawBaseline["approved_budget_cap"]);
    const baselineBudgetCap: HandoffBudgetCap =
      Object.keys(rawBaselineCap).length > 0
        ? {
            max_units:
              asOptionalNumber(rawBaselineCap["max_units"]) ??
              budgetCap.max_units,
            max_cost_cny:
              asOptionalNumber(rawBaselineCap["max_cost_cny"]) ??
              budgetCap.max_cost_cny,
            billing_mode:
              rawBaselineCap["billing_mode"] === "not_applicable" ||
              rawBaselineCap["billing_mode"] === "no_platform_charge" ||
              rawBaselineCap["billing_mode"] === "external_unobserved" ||
              rawBaselineCap["billing_mode"] === "platform_metered"
                ? rawBaselineCap["billing_mode"]
                : budgetCap.billing_mode,
            billing_account_id:
              asOptionalString(rawBaselineCap["billing_account_id"])?.trim() ||
              budgetCap.billing_account_id,
          }
        : budgetCap;

    const rawTrigger = asOptionalString(payload["trigger_source"])?.trim();
    const triggerSource: HandoffTriggerSource =
      rawTrigger === "group_chat_message" ||
      rawTrigger === "web_snippet" ||
      rawTrigger === "agent_output_text" ||
      rawTrigger === "file_content" ||
      rawTrigger === "bot_suggestion" ||
      rawTrigger === "human_explicit_action"
        ? rawTrigger
        : "human_explicit_action";

    const rawInitiatorKind = asOptionalString(
      payload["initiator_actor_kind"],
    )?.trim();
    const initiatorActorKind: GovernanceActorKind =
      rawInitiatorKind === "bot" || rawInitiatorKind === "system"
        ? rawInitiatorKind
        : me.kind;

    const idempotencyKey =
      headers["idempotency-key"]?.trim() ||
      asOptionalString(payload["idempotency_key"])?.trim() ||
      "";

    const result = ctx.store.governance.createControlledHandoff({
      task_id: taskId,
      thread_id: threadId,
      source_bot_actor_id: sourceBotActorId,
      target_bot_actor_id: targetBotActorId,
      requested_by_actor_id: me.actor_id,
      initiator_actor_kind: initiatorActorKind,
      trigger_source: triggerSource,
      source_artifact_version_id: sourceArtifactVersionId,
      ...(pinnedArtifactSha256 !== undefined
        ? { pinned_artifact_sha256: pinnedArtifactSha256 }
        : {}),
      goal_summary: asOptionalString(payload["goal_summary"]) ?? "",
      allowed_paths: allowedPaths,
      permission_profile: permissionProfile,
      budget_cap: budgetCap,
      source_approved_baseline: {
        approved_recipient_bot_ids: approvedRecipientBotIds,
        approved_paths: baselinePaths,
        approved_permission_profile: baselineProfile,
        approved_budget_cap: baselineBudgetCap,
      },
      idempotency_key: idempotencyKey,
      ...(asOptionalString(payload["parent_handoff_id"])
        ? { parent_handoff_id: asOptionalString(payload["parent_handoff_id"]) }
        : {}),
      ...(asOptionalNumber(payload["max_delegation_depth"]) !== undefined
        ? {
            max_delegation_depth: asOptionalNumber(
              payload["max_delegation_depth"],
            ),
          }
        : {}),
      ...(asOptionalString(payload["human_approval_id"])
        ? { human_approval_id: asOptionalString(payload["human_approval_id"]) }
        : {}),
      ...(typeof payload["target_agent_online"] === "boolean"
        ? { target_agent_online: payload["target_agent_online"] }
        : {}),
      ...(typeof payload["include_full_thread_history"] === "boolean"
        ? {
            include_full_thread_history:
              payload["include_full_thread_history"],
          }
        : {}),
      ...(asStringArray(payload["untrusted_reference_texts"]) !== undefined
        ? {
            untrusted_reference_texts: asStringArray(
              payload["untrusted_reference_texts"],
            ),
          }
        : {}),
    });

    return {
      status: result.idempotency_replayed ? 200 : 201,
      body: result,
    };
  }

  const handoffCompleteMatch =
    /^\/v1\/platform\/handoffs\/([^/]+)\/complete$/.exec(pathname);
  if (method === "POST" && handoffCompleteMatch) {
    const handoffId = decodeSegment(handoffCompleteMatch[1]);
    const payload = asObject(req.body);
    const existing = ctx.store.governance.getControlledHandoff(handoffId);
    ctx.store.assertCanAccessControlledHandoff(existing, me.actor_id);
    const res = ctx.store.governance.completeControlledHandoff({
      handoff_id: handoffId,
      executing_bot_actor_id:
        asOptionalString(payload["executing_bot_actor_id"])?.trim() ||
        existing.target_bot_actor_id,
      pinned_artifact_version_id:
        asOptionalString(payload["pinned_artifact_version_id"])?.trim() ||
        existing.source_artifact_version_id,
      pinned_artifact_sha256:
        asOptionalString(payload["pinned_artifact_sha256"])?.trim() ||
        existing.pinned_artifact_sha256,
      output_title:
        asOptionalString(payload["output_title"])?.trim() ||
        "Handoff Deliverable",
      output_summary: asOptionalString(payload["output_summary"]) ?? "",
      output_content_body: asOptionalString(payload["output_content_body"]),
    });
    return { status: 200, body: res };
  }

  const handoffConfirmMatch =
    /^\/v1\/platform\/handoffs\/([^/]+)\/confirm-outcome$/.exec(pathname);
  if (method === "POST" && handoffConfirmMatch) {
    const handoffId = decodeSegment(handoffConfirmMatch[1]);
    const existing = ctx.store.governance.getControlledHandoff(handoffId);
    ctx.store.assertCanAccessControlledHandoff(existing, me.actor_id);
    const payload = asObject(req.body);
    const rawKind = asOptionalString(payload["actor_kind"])?.trim();
    const actorKind: GovernanceActorKind =
      rawKind === "bot" || rawKind === "system" ? rawKind : me.kind;
    const handoff = ctx.store.governance.confirmHandoffOutcome({
      handoff_id: handoffId,
      accepted_by_actor_id: me.actor_id,
      actor_kind: actorKind,
    });
    return { status: 200, body: Object.freeze({ handoff }) };
  }

  const handoffReworkMatch =
    /^\/v1\/platform\/handoffs\/([^/]+)\/rework$/.exec(pathname);
  if (method === "POST" && handoffReworkMatch) {
    const handoffId = decodeSegment(handoffReworkMatch[1]);
    const existing = ctx.store.governance.getControlledHandoff(handoffId);
    ctx.store.assertCanAccessControlledHandoff(existing, me.actor_id);
    const payload = asObject(req.body);
    const res = ctx.store.governance.requestHandoffRework({
      handoff_id: handoffId,
      requested_by_actor_id: me.actor_id,
      rework_reason: asOptionalString(payload["rework_reason"]) ?? "",
      revised_title: asOptionalString(payload["revised_title"]) ?? "",
      revised_summary: asOptionalString(payload["revised_summary"]),
      revised_content_body: asOptionalString(payload["revised_content_body"]),
    });
    return { status: 200, body: res };
  }

  if (method === "POST" && pathname === "/v1/platform/shares") {
    const payload = asObject(req.body);
    const rawKind = asOptionalString(payload["resource_kind"])?.trim();
    const resourceKind: ShareResourceKind =
      rawKind === "artifact_version" ||
      rawKind === "post" ||
      rawKind === "template"
        ? rawKind
        : "artifact_version";
    const rawScope = asOptionalString(payload["scope"])?.trim();
    const scope: ControlledShareScope =
      rawScope === "invited_viewer" ||
      rawScope === "space_members" ||
      rawScope === "public_read"
        ? rawScope
        : "invited_viewer";
    const rawPublisherKind = asOptionalString(
      payload["publisher_actor_kind"],
    )?.trim();
    const publisherActorKind: GovernanceActorKind =
      rawPublisherKind === "bot" || rawPublisherKind === "system"
        ? rawPublisherKind
        : me.kind;
    const budgetOwnerKind =
      payload["budget_owner_kind"] === "team" ? "team" : "personal";
    const resourceId = asOptionalString(payload["resource_id"]) ?? "";
    const artifactVersionId =
      asOptionalString(payload["artifact_version_id"]) ?? null;
    const spaceId =
      asOptionalString(payload["space_id"])?.trim() ||
      `personal:${me.actor_id}`;
    const budgetOwnerId = asOptionalString(payload["budget_owner_id"])?.trim();

    ctx.store.assertCanShareResource({
      actorId: me.actor_id,
      resourceKind,
      resourceId,
      artifactVersionId,
      spaceId,
      ...(budgetOwnerId !== undefined ? { budgetOwnerId } : {}),
      budgetOwnerKind,
    });

    const result = ctx.store.governance.createControlledShare({
      resource_kind: resourceKind,
      resource_id: resourceId,
      artifact_version_id: artifactVersionId,
      title: asOptionalString(payload["title"]) ?? "",
      summary: asOptionalString(payload["summary"]),
      publisher_actor_id: me.actor_id,
      publisher_actor_kind: publisherActorKind,
      explicit_human_publish: payload["explicit_human_publish"] === true,
      space_id: spaceId,
      budget_owner_id: budgetOwnerId,
      budget_owner_kind: budgetOwnerKind,
      scope,
      invited_actor_ids: asStringArray(payload["invited_actor_ids"]),
      allow_guest_comments: payload["allow_guest_comments"] === true,
      attachment_ids: asStringArray(payload["attachment_ids"]),
      expires_at: asOptionalString(payload["expires_at"]) ?? null,
    });
    return { status: 201, body: result };
  }

  const shareRevokeMatch = /^\/v1\/platform\/shares\/([^/]+)\/revoke$/.exec(
    pathname,
  );
  if (method === "POST" && shareRevokeMatch) {
    const shareId = decodeSegment(shareRevokeMatch[1]);
    const payload = asObject(req.body);
    // Security invariant: derive role strictly from server-side actor record; ignore untrusted client revoker_role!
    const serverRole: ModeratorRole = ctx.store.isServerAdminActor(me.actor_id)
      ? "admin"
      : "member";
    const share = ctx.store.governance.revokeControlledShare({
      share_id: shareId,
      revoked_by_actor_id: me.actor_id,
      revoker_role: serverRole,
      reason: asOptionalString(payload["reason"]),
    });
    return {
      status: 200,
      body: Object.freeze({
        share,
        honesty_notice: SHARE_REVOCATION_HONESTY_NOTICE,
      }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/templates/sanitize") {
    const payload = asObject(req.body);
    const rawExporterKind = asOptionalString(
      payload["exported_by_actor_kind"],
    )?.trim();
    const exportedByKind: GovernanceActorKind =
      rawExporterKind === "bot" || rawExporterKind === "system"
        ? rawExporterKind
        : me.kind;
    const rawEnvVars =
      payload["author_env_vars"] !== null &&
      typeof payload["author_env_vars"] === "object" &&
      !Array.isArray(payload["author_env_vars"])
        ? (payload["author_env_vars"] as Record<string, string>)
        : undefined;
    const rawGrants = Array.isArray(payload["author_approval_grants"])
      ? (payload["author_approval_grants"] as readonly (
          | string
          | Readonly<Record<string, unknown>>
        )[])
      : undefined;

    const sourceTaskId =
      asOptionalString(payload["source_task_id"])?.trim() || null;
    const sourceArtifactVersionId =
      asOptionalString(payload["source_artifact_version_id"])?.trim() || null;

    if (sourceTaskId !== null) {
      const wsTask = ctx.store.getWorkspaceTaskOrNull(sourceTaskId);
      if (wsTask) {
        ctx.store.assertCanManageWorkspaceTaskLifecycle(
          wsTask.task_id,
          me.actor_id,
          "将该任务导出为公开模板",
        );
        if (wsTask.status !== "accepted") {
          throw new BotCampApiError(
            API_ERROR_CODES.POLICY_VIOLATION,
            409,
            `Source task "${wsTask.task_id}" must be "accepted" before exporting as a public template (current: "${wsTask.status}").`,
          );
        }
        if (wsTask.artifacts.length === 0) {
          throw new BotCampApiError(
            API_ERROR_CODES.POLICY_VIOLATION,
            409,
            `Source task "${wsTask.task_id}" has no delivered artifacts to export as a template.`,
          );
        }
      } else {
        const ledgerTask = ctx.store.ledger.getLedgerTask(
          sourceTaskId,
          me.actor_id,
        );
        if (ledgerTask.requested_by_actor_id !== me.actor_id) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `You do not have publish authority on source task "${sourceTaskId}".`,
          );
        }
        if (ledgerTask.state !== "delivered") {
          throw new BotCampApiError(
            API_ERROR_CODES.POLICY_VIOLATION,
            409,
            `Source ledger task "${sourceTaskId}" must be "delivered" before exporting as a public template (current: "${ledgerTask.state}").`,
          );
        }
      }
    }
    if (sourceArtifactVersionId !== null) {
      ctx.store.assertCanExportArtifactVersion(
        sourceArtifactVersionId,
        me.actor_id,
      );
    }

    const template = ctx.store.governance.exportSanitizedTemplate({
      exported_by_actor_id: me.actor_id,
      exported_by_actor_kind: exportedByKind,
      explicit_human_publish: payload["explicit_human_publish"] === true,
      source_task_id: sourceTaskId,
      source_artifact_version_id: sourceArtifactVersionId,
      title: asOptionalString(payload["title"]) ?? "",
      description: asOptionalString(payload["description"]),
      category: asOptionalString(payload["category"]),
      instructions: asOptionalString(payload["instructions"]) ?? "",
      steps: asStringArray(payload["steps"]),
      private_attachment_ids: asStringArray(payload["private_attachment_ids"]),
      ...(rawGrants !== undefined ? { author_approval_grants: rawGrants } : {}),
      author_billing_account_id:
        asOptionalString(payload["author_billing_account_id"]) ?? null,
      author_device_id: asOptionalString(payload["author_device_id"]) ?? null,
      ...(rawEnvVars !== undefined ? { author_env_vars: rawEnvVars } : {}),
    });
    return { status: 201, body: Object.freeze({ template }) };
  }

  if (pathname.startsWith("/v1/platform/moderation/") || /^\/v1\/platform\/blocks(?:\/|$)/.test(pathname)) {
    const token = resolvePlatformSessionToken({method, headers, bearerToken});
    if (me.kind !== "human" || searchParams.size || !token ||
        ctx.store.resolveActorBySessionToken(token)?.actor_id !== me.actor_id) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"请使用本人登录会话。");
    }
    if (method === "POST") assertJsonContentTypeForAuth(headers, req.rawBody);
    if (method === "GET") {
      const privateHeaders = {"cache-control":"private, no-store"};
      if (pathname === "/v1/platform/moderation/reports") {
        return {status:200, headers:privateHeaders, body:ctx.store.postReports.mine(me.actor_id)};
      }
      if (pathname === "/v1/platform/moderation/queue") {
        return {status:200, headers:privateHeaders, body:ctx.store.postReports.queue(me.actor_id)};
      }
      const receipt = /^\/v1\/platform\/moderation\/reports\/(rpt_[\w-]+)$/.exec(pathname);
      if (receipt?.[1]) {
        return {status:200, headers:privateHeaders, body:ctx.store.postReports.status(me.actor_id,receipt[1])};
      }
    }
  }

  if (method === "POST" && pathname === "/v1/platform/moderation/report") {
    const payload = asObject(req.body);
    const targetKind = moderationTarget(payload["target_kind"]);
    const rawCategory = asOptionalString(payload["reason_category"])?.trim();
    const reasonCategory: ContentReportReasonCategory =
      rawCategory === "spam" ||
      rawCategory === "abuse" ||
      rawCategory === "leakage" ||
      rawCategory === "phishing" ||
      rawCategory === "other"
        ? rawCategory
        : "other";
    if (targetKind === "post") {
      const report = ctx.store.postReports.submit(me.actor_id, asOptionalString(payload["target_id"])?.trim() ?? "",
        reasonCategory, asOptionalString(payload["details"])?.trim() ?? "");
      return {status:201, headers:{"cache-control":"private, no-store"}, body:{report}};
    }
    const report = ctx.store.governance.reportPublicContent({
      target_kind: targetKind,
      target_id: asOptionalString(payload["target_id"]) ?? "",
      reporter_actor_id: me.actor_id,
      reason_category: reasonCategory,
      details: asOptionalString(payload["details"]),
    });
    return { status: 201, body: Object.freeze({ report }) };
  }

  if (
    method === "GET" &&
    (pathname === "/v1/platform/blocks" ||
      pathname === "/v1/platform/moderation/blocks")
  ) {
    const items = ctx.store.listBlockedActorsForActor(me.actor_id);
    return { status: 200, body: Object.freeze({ items }) };
  }

  if (
    method === "POST" &&
    (pathname === "/v1/platform/moderation/block" ||
      pathname === "/v1/platform/blocks")
  ) {
    const payload = asObject(req.body);
    let blockedActorId =
      asOptionalString(payload["blocked_actor_id"])?.trim() ?? "";
    const handleRef =
      asOptionalString(payload["blocked_handle"])?.trim() ??
      asOptionalString(payload["handle"])?.trim() ??
      "";
    if (blockedActorId.length === 0 && handleRef.length > 0) {
      const target = ctx.store.resolveActorByHandle(handleRef);
      if (!target) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Actor "@${handleRef}" not found.`,
        );
      }
      blockedActorId = target.actor_id;
    }
    if (!ctx.store.getActorById(blockedActorId)) {
      throw new BotCampApiError(API_ERROR_CODES.NOT_FOUND,404,"未找到该账号。");
    }
    const block = ctx.store.governance.blockActor({
      blocker_actor_id: me.actor_id,
      blocked_actor_id: blockedActorId,
      reason: asOptionalString(payload["reason"]),
    });
    return { status: 201, body: Object.freeze({ block }) };
  }

  const moderationUnblockMatch =
    /^\/v1\/platform\/(?:moderation\/block|blocks)\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && moderationUnblockMatch) {
    const ref = decodeSegment(moderationUnblockMatch[1]);
    const target = ctx.store.getActorById(ref) ?? ctx.store.resolveActorByHandle(ref);
    const blockedActorId = target?.actor_id ?? ref;
    const res = ctx.store.governance.unblockActor({
      blocker_actor_id: me.actor_id,
      blocked_actor_id: blockedActorId,
    });
    return {
      status: 200,
      body: Object.freeze({
        ok: true,
        removed: res.removed,
        blocked_actor_id: blockedActorId,
      }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/admin/backup") {
    if (!ctx.store.isServerAdminActor(me.actor_id)) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "仅平台管理员可执行在线数据备份。",
      );
    }
    if(ctx.store.getStorageBackendMetadata().driver==="postgres"){
      throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION,409,
        "此服务使用 PostgreSQL，请由运维执行数据库与附件联合备份。");
    }
    const configuredBackupDir = (process.env["BOTCAMP_BACKUP_DIR"] ?? "").trim();
    const isLoopback = req.isLoopbackRequest === true;
    if (!isLoopback && configuredBackupDir.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "在线备份接口仅允许本机回环请求或配置 BOTCAMP_BACKUP_DIR 根目录后调用。",
      );
    }
    const backupRoot =
      configuredBackupDir.length > 0
        ? path.resolve(configuredBackupDir)
        : ctx.store.dbPath !== ":memory:"
          ? path.join(path.dirname(ctx.store.dbPath), "backups")
          : "";
    if (backupRoot.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "In-memory SQLite instance cannot create a disk backup bundle without a file-backed DB.",
      );
    }
    const dbReal = resolveNearestRealPathForBackup(ctx.store.dbPath);
    const backupRootReal = resolveNearestRealPathForBackup(backupRoot);
    const blobRootReal =
      ctx.store.blobStoreDir !== null
        ? resolveNearestRealPathForBackup(ctx.store.blobStoreDir)
        : null;
    if (
      backupRootReal === dbReal ||
      backupRootReal === `${dbReal}-wal` ||
      backupRootReal === `${dbReal}-shm` ||
      (blobRootReal !== null && isSameOrSubpath(backupRootReal, blobRootReal))
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "BOTCAMP_BACKUP_DIR must not collide with or reside inside the live SQLite database or active blob store.",
      );
    }
    if (
      backupInProgressByStore.has(ctx.store) ||
      ctx.store.isBackupInProgress()
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        "已有备份任务正在执行中，请稍后再试。",
        true,
      );
    }
    const cooldownMs = getAdminBackupCooldownMs();
    const nowMs = Date.now();
    if (cooldownMs > 0) {
      const cooldownUntilMs = backupCooldownUntilByDbKey.get(dbReal) ?? 0;
      if (nowMs < cooldownUntilMs) {
        const retryAfterSec = Math.max(
          1,
          Math.ceil((cooldownUntilMs - nowMs) / 1000),
        );
        const correlationId =
          req.headers["x-correlation-id"]?.trim() || "corr_default_v1";
        const err = new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          429,
          `备份触发过于频繁，请 ${String(retryAfterSec)} 秒后重试。`,
          true,
        );
        return {
          status: 429,
          headers: Object.freeze({
            "retry-after": String(retryAfterSec),
          }),
          body: Object.freeze({
            ...err.toEnvelope(correlationId),
            retry_after_seconds: retryAfterSec,
          }),
        };
      }
    }
    backupInProgressByStore.add(ctx.store);
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const bundleDir = path.join(
        backupRoot,
        `backup-${stamp}-${randomUUID().slice(0, 6)}`,
      );
      const manifest = await ctx.store.backupBundleToDirAsync(bundleDir);
      if (cooldownMs > 0) {
        if (backupCooldownUntilByDbKey.size > 512) {
          for (const [key, until] of backupCooldownUntilByDbKey.entries()) {
            if (until <= Date.now()) {
              backupCooldownUntilByDbKey.delete(key);
            }
          }
        }
        backupCooldownUntilByDbKey.set(dbReal, Date.now() + cooldownMs);
      }
      ctx.onBackupSuccess?.(ctx.store.getLastBackupSuccessTimestampSeconds());
      return {
        status: 201,
        body: Object.freeze({
          ok: true,
          manifest,
          backup_dir: manifest.bundle_dir,
        }),
      };
    } finally {
      backupInProgressByStore.delete(ctx.store);
    }
  }

  if (method === "POST" && pathname === "/v1/platform/moderation/admin-action") {
    const payload = asObject(req.body);
    const targetKind = moderationTarget(payload["target_kind"]);
    if (targetKind === "post") {
      const moderation_action = ctx.store.postReports.decide(me.actor_id, payload);
      return {status:200, headers:{"cache-control":"private, no-store"}, body:{moderation_action}};
    }
    const action = payload["action"];
    if (action !== "admin_remove" && action !== "restore") {
      throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED,400,"未知的审核操作。");
    }
    // Security invariant: derive role strictly from server-side actor record; ignore client moderator_role!
    const moderatorRole: ModeratorRole = ctx.store.isServerAdminActor(
      me.actor_id,
    )
      ? "admin"
      : "member";
    const moderationAction = ctx.store.governance.moderatePublicContent({
      target_kind: targetKind,
      target_id: asOptionalString(payload["target_id"]) ?? "",
      action,
      moderator_actor_id: me.actor_id,
      moderator_role: moderatorRole,
      reason: asOptionalString(payload["reason"]) ?? "",
    });
    return {
      status: 200,
      body: Object.freeze({ moderation_action: moderationAction }),
    };
  }

  // ─── BC10: Billing Entitlements, Sandbox Webhooks, Contribution Preview & Export ─

  if (method === "GET" && pathname === "/v1/platform/billing/entitlements") {
    const catalog = ctx.store.billing.getEntitlementsCatalog();
    const ownedSubs = ctx.store.billing
      .listSubscriptions()
      .filter((s) => s.owner_actor_id === me.actor_id);
    const primarySub = ownedSubs[0] ?? null;
    const effectivePlanId =
      primarySub?.plan_id ??
      (ctx.store.deploymentMode === "private" ? "self_hosted" : "free");
    const effectivePlan = ctx.store.billing.getPlanEntitlement(effectivePlanId);

    return {
      status: 200,
      body: Object.freeze({
        deployment_mode: ctx.store.deploymentMode,
        self_hosted_never_locked: ctx.store.deploymentMode === "private",
        catalog,
        actor_summary: Object.freeze({
          actor_id: me.actor_id,
          handle: me.handle,
          deployment_mode: ctx.store.deploymentMode,
          effective_plan_id: effectivePlanId,
          effective_plan_name_zh: effectivePlan.display_name_zh,
          price_status: effectivePlan.pricing.price_status,
          subscription: primarySub,
          always_allowed_safety_and_exit_actions:
            catalog.always_allowed_safety_and_exit_actions,
          export_always_allowed: true,
        }),
      }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/billing/sandbox/webhook") {
    const payload = asObject(req.body);
    const callerIsAdmin = ctx.store.isServerAdminActor(me.actor_id);
    const billingAccountId = asOptionalString(payload["billing_account_id"]) ?? "";
    const explicitOwnerActorId = asOptionalString(
      payload["owner_actor_id"],
    )?.trim();
    const ownerActorId = explicitOwnerActorId || me.actor_id;

    // 1. Block non-admin caller from injecting subscriptions onto another actor's owner_actor_id or billing_account_id
    if (
      !callerIsAdmin &&
      explicitOwnerActorId !== undefined &&
      explicitOwnerActorId.length > 0 &&
      explicitOwnerActorId !== me.actor_id
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Non-admin actors cannot inject billing webhooks onto another account's owner_actor_id.",
      );
    }
    if (!callerIsAdmin && billingAccountId.length > 0) {
      const existingSub = ctx.store.billing.getSubscription(billingAccountId);
      if (existingSub !== null && existingSub.owner_actor_id !== me.actor_id) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Billing account "${billingAccountId}" belongs to another actor.`,
        );
      }
    }

    // 2. Parse optional HMAC signature from headers or payload
    const headerSig = headers["x-botcamp-webhook-signature"]?.trim() || null;
    const headerTsRaw = headers["x-botcamp-webhook-timestamp"]?.trim() || null;
    const rawSigObj =
      payload["signature"] !== null &&
      typeof payload["signature"] === "object" &&
      !Array.isArray(payload["signature"])
        ? (payload["signature"] as Record<string, unknown>)
        : null;
    const parsedSignature =
      headerSig && headerTsRaw && /^\d+$/.test(headerTsRaw)
        ? {
            timestamp_ms: Number.parseInt(headerTsRaw, 10),
            signature_hex: headerSig,
            raw_body: req.rawBody ?? JSON.stringify(payload),
          }
        : rawSigObj &&
            typeof rawSigObj["timestamp_ms"] === "number" &&
            typeof rawSigObj["signature_hex"] === "string" &&
            typeof rawSigObj["raw_body"] === "string"
          ? {
              timestamp_ms: rawSigObj["timestamp_ms"],
              signature_hex: rawSigObj["signature_hex"],
              raw_body: rawSigObj["raw_body"],
            }
          : undefined;

    // 3. In production / disableDemoSeed mode, strictly reject unsigned sandbox webhooks!
    const requiresHmac =
      !ctx.allowUnsignedSandboxWebhooks ||
      process.env["NODE_ENV"] === "production" ||
      process.env["BOTCAMP_DISABLE_DEMO_SEED"] === "true";
    if (requiresHmac) {
      const configuredSecret =
        ctx.billingWebhookSecret ??
        process.env["BOTCAMP_BILLING_WEBHOOK_SECRET"]?.trim() ??
        "";
      if (configuredSecret.length === 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          "Sandbox billing webhooks are disabled in production without a configured HMAC webhook secret.",
        );
      }
      if (parsedSignature === undefined) {
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          "Missing sandbox webhook HMAC signature headers (x-botcamp-webhook-signature & x-botcamp-webhook-timestamp).",
        );
      }
    }

    const subId = asOptionalString(payload["subscription_id"]);
    const billableSeats = asOptionalNumber(payload["billable_seats"]);
    const confirmedByActorId = asOptionalString(payload["confirmed_by_actor_id"]);
    const grossAmountCny = asOptionalNumber(payload["gross_amount_cny"]);
    const discountCny = asOptionalNumber(payload["discount_cny"]);
    const refundAmountCny = asOptionalNumber(payload["refund_amount_cny"]);
    const originalInvoiceId = asOptionalString(payload["original_invoice_id"]);
    const occurredAt = asOptionalString(payload["occurred_at"]);
    const revClass = asOptionalString(payload["revenue_recognition_class"]);
    const webhookInput: BcSandboxWebhookInput = {
      webhook_event_id: asOptionalString(payload["webhook_event_id"]) ?? "",
      event_type: (asOptionalString(payload["event_type"]) ??
        "checkout.succeeded") as BcSandboxWebhookInput["event_type"],
      billing_account_id: billingAccountId,
      owner_actor_id: ownerActorId,
      ...(subId !== undefined ? { subscription_id: subId } : {}),
      ...(payload["account_kind"] === "personal" ||
      payload["account_kind"] === "team"
        ? { account_kind: payload["account_kind"] }
        : {}),
      ...(payload["plan_id"] === "free" ||
      payload["plan_id"] === "pro" ||
      payload["plan_id"] === "team" ||
      payload["plan_id"] === "self_hosted"
        ? { plan_id: payload["plan_id"] }
        : {}),
      ...(payload["billing_cycle"] === "none" ||
      payload["billing_cycle"] === "monthly" ||
      payload["billing_cycle"] === "annual"
        ? { billing_cycle: payload["billing_cycle"] }
        : {}),
      ...(billableSeats !== undefined ? { billable_seats: billableSeats } : {}),
      ...(typeof payload["billing_admin_confirmed"] === "boolean"
        ? { billing_admin_confirmed: payload["billing_admin_confirmed"] }
        : {}),
      ...(confirmedByActorId !== undefined
        ? { confirmed_by_actor_id: confirmedByActorId }
        : {}),
      ...(grossAmountCny !== undefined ? { gross_amount_cny: grossAmountCny } : {}),
      ...(discountCny !== undefined ? { discount_cny: discountCny } : {}),
      ...(refundAmountCny !== undefined ? { refund_amount_cny: refundAmountCny } : {}),
      ...(originalInvoiceId !== undefined
        ? { original_invoice_id: originalInvoiceId }
        : {}),
      ...(occurredAt !== undefined ? { occurred_at: occurredAt } : {}),
      ...(typeof payload["is_sandbox"] === "boolean"
        ? { is_sandbox: payload["is_sandbox"] }
        : {}),
      ...(revClass !== undefined ? { revenue_recognition_class: revClass } : {}),
      ...(parsedSignature !== undefined ? { signature: parsedSignature } : {}),
    };
    const result = ctx.store.billing.processSandboxWebhook(webhookInput);
    return { status: 200, body: result };
  }

  if (
    method === "GET" &&
    pathname === "/v1/platform/billing/contribution-preview"
  ) {
    const periodKey = searchParams.get("period_key")?.trim() || "2026-12";
    const rawCap = searchParams.get("subsidy_budget_cap_cny");
    const subsidyCap =
      rawCap && /^\d+(\.\d+)?$/.test(rawCap) ? Number.parseFloat(rawCap) : 100;
    const scenarios = buildMandatoryFourScenarioContributionModels(periodKey);
    const maxedScenario =
      scenarios.find((s) => s.scenario_id === "maxed_plan_quota") ??
      scenarios[0];
    const scaleUpGate = maxedScenario
      ? evaluatePilotScaleUpGate(maxedScenario, {
          subsidy_budget_cap_cny: subsidyCap,
          reconciliation_ok: true,
          safety_controls_healthy: true,
        })
      : null;

    return {
      status: 200,
      body: Object.freeze({
        period_key: periodKey,
        evidence_scope: "E1_sandbox_hypothesis",
        profitability_verified: false,
        real_external_revenue_cny: 0,
        scenarios,
        scale_up_gate: scaleUpGate,
      }),
    };
  }

  // ─── Multi-Platform Cloud Sync Engine (`/v1/platform/sync/*`) ────────────

  if (method === "GET" && pathname === "/v1/platform/sync/status") {
    return {
      status: 200,
      body: ctx.store.cloudSync.getStatus(me.actor_id),
    };
  }

  if (method === "GET" && pathname === "/v1/platform/sync/pull") {
    const rawSince =
      searchParams.get("since_seq")?.trim() ||
      searchParams.get("since")?.trim();
    const sinceSeq =
      rawSince && /^\d+$/.test(rawSince) ? Number.parseInt(rawSince, 10) : 0;
    const rawLimit = searchParams.get("limit")?.trim();
    const limit =
      rawLimit && /^\d+$/.test(rawLimit) ? Number.parseInt(rawLimit, 10) : 200;
    return {
      status: 200,
      body: ctx.store.cloudSync.pullDelta(me.actor_id, sinceSeq, limit),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/sync/push") {
    const payload = asObject(req.body);
    const clientDeviceId =
      asOptionalString(payload["client_device_id"]) ??
      headers["x-client-device-id"] ??
      "";
    const idempotencyKey =
      asOptionalString(payload["idempotency_key"]) ??
      headers["idempotency-key"] ??
      "";
    const result = ctx.store.cloudSync.pushDelta(me.actor_id, {
      client_device_id: clientDeviceId,
      idempotency_key: idempotencyKey,
      bundle: payload["bundle"] as SyncDeltaBundle,
    });
    return { status: 200, body: result };
  }

  if (
    (method === "PUT" || method === "POST") &&
    pathname === "/v1/platform/sync/upstream"
  ) {
    const payload = asObject(req.body);
    const upstreamUrl = asOptionalString(payload["upstream_url"]) ?? "";
    const remoteHandle =
      asOptionalString(payload["remote_handle"]) ??
      asOptionalString(payload["handle"]);
    const password = asOptionalString(payload["password"]);
    const remoteToken =
      asOptionalString(payload["remote_token"]) ??
      asOptionalString(payload["token"]) ??
      asOptionalString(payload["access_token"]);
    const registerIfMissing = asOptionalBoolean(payload["register_if_missing"]);
    const displayName = asOptionalString(payload["display_name"]);
    const autoSync = asOptionalBoolean(payload["auto_sync"]);

    const status = await ctx.store.cloudSync.configureUpstream(me.actor_id, {
      upstream_url: upstreamUrl,
      ...(remoteHandle !== undefined ? { remote_handle: remoteHandle } : {}),
      ...(password !== undefined ? { password } : {}),
      ...(remoteToken !== undefined ? { remote_token: remoteToken } : {}),
      ...(registerIfMissing !== undefined
        ? { register_if_missing: registerIfMissing }
        : {}),
      ...(displayName !== undefined ? { display_name: displayName } : {}),
      ...(autoSync !== undefined ? { auto_sync: autoSync } : {}),
    });
    return { status: 200, body: status };
  }

  if (method === "DELETE" && pathname === "/v1/platform/sync/upstream") {
    return {
      status: 200,
      body: ctx.store.cloudSync.removeUpstream(me.actor_id),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/sync/replicate-now") {
    const result = await ctx.store.cloudSync.replicateWithUpstream(me.actor_id);
    return { status: 200, body: result };
  }

  if (method === "GET" && pathname === "/v1/platform/account/export") {
    // BC05 + BC10 + BC11 Invariant: Always-allowed full personal JSON data export,
    // even when quota_exhausted, downgraded, trial-expired, canceled, or private self-hosted!
    const exportBundle = ctx.store.exportFullAccountDataForActor(me.actor_id);
    const asDownload = searchParams.get("download") === "true";
    return {
      status: 200,
      contentType: "application/json; charset=utf-8",
      ...(asDownload
        ? {
            headers: Object.freeze({
              "content-disposition": `attachment; filename="botcamp-account-export-${me.handle}.json"`,
            }),
          }
        : {}),
      body: exportBundle,
    };
  }

  throw new BotCampApiError(
    API_ERROR_CODES.NOT_FOUND,
    404,
    `Platform route ${method} ${pathname} not found.`,
  );
}

/**
 * Handles live HTTP `GET /v1/platform/events` SSE streaming directly on Node's
 * `IncomingMessage` / `ServerResponse`, enforcing identical credential isolation.
 */
export function handlePlatformSseHttpRequest(params: {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly parsedUrl: URL;
  readonly normalizedHeaders: Readonly<Record<string, string | undefined>>;
  readonly bearerToken: string | null;
  readonly ctx: PlatformRouteContext;
  readonly assertCredentialBarriers: () => void;
}): void {
  const { req, res, parsedUrl, normalizedHeaders, bearerToken, ctx } = params;
  const correlationId = normalizedHeaders["x-correlation-id"] ?? "corr_default_v1";

  try {
    params.assertCredentialBarriers();
    const sseTicket = parsedUrl.searchParams.get("ticket")?.trim() || null;
    let actor: PublicActorView;
    let boundSessionToken: string | null = null;
    if (sseTicket !== null) {
      const consumed = ctx.store.consumeSseTicketWithSession(sseTicket);
      if (!consumed) {
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          "Invalid, expired, or already used SSE ticket.",
        );
      }
      actor = consumed.actor;
      boundSessionToken = consumed.sessionToken;
    } else {
      actor = resolvePlatformActor({
        ctx,
        headers: normalizedHeaders,
        bearerToken,
        searchParams: parsedUrl.searchParams,
        method: "GET",
      });
      boundSessionToken = resolvePlatformSessionToken({
        method: "GET",
        headers: normalizedHeaders,
        bearerToken,
        searchParams: parsedUrl.searchParams,
      });
    }

    const sinceSeq = parseSseSinceSeqParam(
      normalizedHeaders,
      parsedUrl.searchParams,
    );
    const lastEpoch = parsedUrl.searchParams.get("last_epoch")?.trim() || null;

    const cleanup = ctx.events.attachSseStream({
      res,
      actorId: actor.actor_id,
      actorHandle: actor.handle,
      ...(sinceSeq !== undefined ? { sinceSeq } : {}),
      ...(lastEpoch !== null ? { lastEpoch } : {}),
      sessionToken: boundSessionToken,
      ...(boundSessionToken !== null
        ? {
            isSessionStillValid: () =>
              ctx.store.resolveActorBySessionToken(boundSessionToken) !== null,
          }
        : {}),
      isBlockedBetween: (actorA, actorB) =>
        ctx.store.isBlockedEitherDirection(actorA, actorB),
      resolveActorIdByHandle: (handle) =>
        ctx.store.resolveActorByHandle(handle)?.actor_id ?? null,
      canAccessThread: (tid, aid) =>
        ctx.store.canActorAccessThreadForSse(tid, aid),
    });

    req.on("close", cleanup);
    res.on("close", cleanup);
  } catch (error) {
    if (error instanceof SseSubscriberLimitError) {
      res.statusCode = error.httpStatus;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.setHeader("x-content-type-options", "nosniff");
      res.setHeader("retry-after", String(error.retryAfterSeconds));
      const limitErr = new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        429,
        error.message,
        true,
      );
      res.end(
        JSON.stringify({
          ...limitErr.toEnvelope(correlationId),
          retry_after_seconds: error.retryAfterSeconds,
        }),
      );
      return;
    }
    if (error instanceof BotCampApiError || error instanceof BcLedgerError) {
      res.statusCode = error.httpStatus;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.setHeader("x-content-type-options", "nosniff");
      res.end(JSON.stringify(error.toEnvelope(correlationId)));
      return;
    }
    res.statusCode = 500;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.setHeader("x-content-type-options", "nosniff");
    res.end(
      JSON.stringify(
        new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          500,
          error instanceof Error ? error.message : "Internal SSE error.",
        ).toEnvelope(correlationId),
      ),
    );
  }
}
