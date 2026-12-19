import { assertRegionLock, relayConfigFromEnv, type RelayConfig } from "./a2a/region-relay.js";
import { RegionService } from "./a2a/region.js";
import { collaborationFor, closeCollaboration } from "./a2a/v55-projects.js";
import { handleMobileRemote, isMobileRemoteForm } from "./mobile-remote.js";
import { tickMobileNotifications, stopMobileNotifications } from "./mobile-notify.js";
import {PostgresTasks} from "./storage/pg-async.js";
import {sweepPrechats} from "./botrank/prechat.js";
import {botRankFor} from "./botrank/service.js";
import {table} from "./botrank/store.js";
import {sweepMemorySync} from "./botrank/memory-sync.js";
import {isPostgres} from "./storage/postgres.js";
import {postgresSize} from "./storage/pg-runtime.js";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import path from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { gzipSync } from "node:zlib";
import {
  AgentProfileRegistry,
  SetupSessionMachine,
  redactSensitiveDiagnostics,
  type ConnectionInspection,
  type SetupSessionSnapshot,
} from "@botcamp/agent-adapter";
import {
  ContentPlatformEngine,
  type BookmarkEntry,
  type ChannelRecord,
  type PostVersionRecord,
} from "@botcamp/content";
import {
  API_ERROR_CODES,
  BUILTIN_DEFAULT_AVATARS,
  BotCampApiError,
  TASK_STATE_TO_VISUAL_MAPPING,
  definePackageBoundary,
  type AgentProfile,
  type AuthoritativeTaskState,
  type ExecutionPermissionProfile,
  type StagingFileEntry,
  type StagingManifestRecord,
} from "@botcamp/contracts";
import {
  PolicyEngine,
  ScopedDataPlaneAuthorizer,
  type DeviceControlOperation,
  type SearchCategory,
  type TwoStageSearchEngine,
} from "@botcamp/policy";
import {
  ConversationSyncEngine,
  type SequencedConversationMessage,
} from "@botcamp/sync";
import { TaskCoreEngine } from "@botcamp/task-core";
import { A2A_OPENAPI_PATH } from "./a2a/a2a-wire-cards.js";
import {
  BotOrchestrator,
  type BotOrchestratorOptions,
  type LiveRunnerStatusSnapshot,
} from "./bot-orchestrator.js";
import {
  BOTCAMP_MEMORY_FILENAME,
  BOTCAMP_MEMORY_INDEX_END,
  BOTCAMP_MEMORY_INDEX_START,
  CLI_MEMORY_CALLBACK_THREAD_TITLE,
  CliMemoryService,
  ensureCliMemoryTables,
  parseBotcampMemoryMarkdown,
  serializeBotcampMemoryMarkdown,
  type CliConnectedRuntimeBotView,
  type CliDiscoveredIntent,
  type CliIntentKind,
  type CliIntentPriority,
  type CliIntentRecommendedCadence,
  type CliIntentStatus,
  type CliMemoryActivePulseStatus,
  type CliMemoryBatchScheduleResult,
  type CliMemoryBootstrapResult,
  type CliMemoryCadenceKind,
  type CliMemoryIntentScheduleResult,
  type CliMemoryOverviewResponse,
  MEMORY_PULSE_SAVE_FAILED,
  type CliMemoryPulseEnqueueResult,
  type CliMemoryPulseJobPayload,
  type CliMemoryPulseMode,
  type CliMemoryPulseReceipt,
  type CliMemoryPulseScheduleView,
  type CliMemoryServiceLiveRunnerStatus,
  type CliMemoryServiceOptions,
} from "./cli-memory-service.js";
import {
  CloudLlmAbortedError,
  CloudLlmDriver,
  CloudLlmStreamError,
  CloudLlmStreamTruncatedError,
  type CloudLlmChatMessage,
  type CloudLlmDriverOptions,
  type CloudLlmStreamRequest,
  type CloudLlmStreamResult,
} from "./cloud-llm-driver.js";
import {
  InMemorySharedEventBus,
  PlatformEventHub,
  SseSubscriberLimitError,
  formatSseFrame,
  type ActiveTyperView,
  type ExternalEventBusAdapter,
  type ExternalEventEnvelope,
  type PlatformEventHubOptions,
  type PlatformEventType,
  type PlatformRealtimeEvent,
} from "./platform-events.js";
import {
  SESSION_COOKIE_NAME,
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  extractSessionCookieToken,
  handlePlatformRoute,
  handlePlatformSseHttpRequest,
  isCookieAuthAllowedForRequest,
  resolvePlatformActor,
  type BotSelfTestResult,
  type CloudProviderTestResult,
  type PlatformRouteContext,
  type PlatformRunnerControlResult,
  type PlatformRunnerStatusView,
  type RunnerControlDirective,
} from "./platform-routes.js";
import {
  CloudSyncService,
  assertSafeSyncUpstreamUrl,
  BC_LEDGER_ERROR_CODES,
  BC_LEDGER_TASK_STATE_LABELS,
  BOT_MEMORY_RULE_META,
  BcLedgerError,
  BcTaskLedger,
  DEFAULT_ATTEMPT_LEASE_TTL_MS,
  DEFAULT_IDEMPOTENCY_RETENTION_HOURS,
  RUNNER_OFFLINE_HEARTBEAT_STALE_MS,
  buildCostDisclosureText,
  canonicalizeLedgerJson,
  computeArtifactContentSha256,
  computeIntentFingerprint,
  computeTargetScopeHash,
  isValidBillingMode,
  isValidLedgerTaskState,
  isValidResourceDomain,
  type BcApprovalActionKind,
  type BcApprovalBindingView,
  type BcApprovalStatus,
  type BcArtifactFileEntry,
  type BcArtifactVersionView,
  type BcBillingAccountMemberView,
  type BcBillingAccountStatus,
  type BcBillingAccountView,
  type BcBillingMemberRole,
  type BcBillingMode,
  type BcCostDisclosureView,
  type BcDomainAccessGrantView,
  type BcDomainGrantResourceKind,
  type BcDomainGrantScope,
  type BcIdempotentResult,
  type BcLedgerErrorCode,
  type BcLedgerErrorEnvelope,
  type BcLedgerPermissionProfile,
  type BcLedgerTaskState,
  type BcLedgerTaskView,
  type BcReconcileAction,
  type BcResourceDomain,
  type BcRunnerConnectivity,
  type BcTaskAttemptView,
  type BcUsageLedgerRecordView,
  type BcVendorCostVisibility,
  BC_BILLING_ERROR_CODES,
  BcBillingSandboxError,
  BillingAndEntitlementsSandbox,
  buildMandatoryFourScenarioContributionModels,
  computeBillableTeamSeats,
  computePeriodContribution,
  evaluatePilotScaleUpGate,
  type BcActionAllowanceResult,
  type BcBillingErrorCode,
  type BcBillingErrorEnvelope,
  type BcDeploymentMode,
  type BcEntitlementsConfig,
  type BcPlanEntitlementConfig,
  type BcPlanId,
  type BcPlatformContributionReport,
  type BcSandboxInvoiceView,
  type BcSandboxSubscriptionView,
  type BcSandboxWebhookInput,
  type BcWebhookProcessResult,
  BC_CAPABILITY_KEYS,
  BC_CAPABILITY_STATUSES,
  BotCampCapabilityError,
  ConnectorCapabilityRegistry,
  DEFAULT_CONNECTOR_CAPABILITY_REGISTRY,
  TRUTHFUL_CONNECTION_BADGES,
  assertConnectorActionAllowed,
  mapOarProbeToConnectionState,
  resolveTruthfulConnectionState,
  type BotCampCapabilityErrorEnvelope,
  type CapabilityMatrixSnapshot,
  type ConnectorActionCheckResult,
  type ConnectorCapabilityEntry,
  type ConnectorGuardAction,
  type TruthfulConnectionBadge,
  type TruthfulConnectionState,
  BC_GOVERNANCE_ERROR_CODES,
  BcGovernanceError,
  GovernanceAndSharingService,
  SHARE_REVOCATION_HONESTY_NOTICE,
  type ActorBlockView,
  type BcGovernanceErrorCode,
  type BcGovernanceErrorEnvelope,
  type ContentReportReasonCategory,
  type ContentReportView,
  type ControlledHandoffView,
  type ControlledShareScope,
  type ControlledShareView,
  type GovernanceActorKind,
  type HandoffArtifactVersionView,
  type HandoffBudgetCap,
  type HandoffPermissionProfile,
  type HandoffTriggerSource,
  type ModerationActionKind,
  type ModerationActionView,
  type ModerationTargetKind,
  type ModeratorRole,
  type ResolvedControlledShareView,
  type SanitizedTemplateView,
  type ShareResourceKind,
  BotCampTelemetryLedger,
  TelemetryService,
  TELEMETRY_EVENT_NAMES,
  TELEMETRY_ENVIRONMENTS,
  TelemetryPrivacyViolationError,
  TelemetryValidationError,
  assertPrivacySafeTelemetryPayload,
  pseudonymizeSubjectId,
  type CoreMetricsQuery,
  type CoreMetricsReport,
  type EventIntegrityOptions,
  type EventIntegrityReport,
  type RecordTelemetryEventInput,
  type RecordTelemetryEventResult,
  type RecordUsageTelemetryEventInput,
  type RecordUsageTelemetryEventResult,
  type StoredTelemetryEvent,
  type TelemetryActorKind,
  type TelemetryEnvironment,
  type TelemetryEventName,
  type TelemetryOutcome,
  type TelemetrySource,
  type TelemetrySpaceDomain,
  BOT_SCENARIO_TEMPLATES,
  BUILTIN_VILLAGER_PRESETS,
  BotCampPlatformStore,
  CAMP_VILLAGER_CUSTOMIZATION_CATALOG,
  CAMP_ZONES,
  CAMP_ZONE_LABELS,
  CampActivityTracker,
  DEFAULT_PLATFORM_TASK_GRANT_TTL_MS,
  PLATFORM_TASK_GRANT_TOKEN_PREFIX,
  PlatformStore,
  SCREENING_STATUS_LABELS,
  VALID_SOCIAL_POST_CATEGORIES,
  assertSafeProviderBaseUrl,
  buildAmbientShowcaseActivityForBot,
  buildBotCardAttachment,
  buildCozyIdleActivity,
  buildGuideBotCreatedReply,
  buildGuideDemoMessages,
  buildGuideGeneralHelpReply,
  buildGuideWelcomeMessage,
  computeBotMastery,
  computeCampProsperity,
  computeRunnerJobCompleteReceiptSha256,
  defaultActivityKindForZone,
  defaultZoneForActivityKind,
  evaluateScreeningHeuristically,
  extractArtifactBlocks,
  extractHashtags,
  extractMentions,
  extractSlashCommands,
  findMatchingFaqAnswers,
  formatBotMemoriesPromptBlock,
  generateVillagerSpecFromPrompt,
  getBotScenarioTemplateById,
  inferCampWorkForMessage,
  inferLanguageFromFilename,
  inferPreferredWorkZoneForBot,
  isPlatformTaskScopedGrantToken,
  isValidBotMemoryRuleKind,
  isValidCampZone,
  maskApiKey,
  mergeVillagerSpecPatch,
  normalizeAndValidateSourceProjectDir,
  normalizeHandle,
  parseNaturalLanguageBotRequest,
  parseReviewVerdictAndSummary,
  parseScreeningEvalOutput,
  parseStoredVillagerSpec,
  resolveDefaultVillagerForBot,
  sanitizeUploadFilename,
  stripScreeningEvalForDisplay,
  synthesizePlainLanguageBotProfile,
  type ActorGatekeeperPatchInput,
  type ActorGatekeeperView,
  type ActorKind,
  type AuthSessionResult,
  type BotEngineKind,
  type BotMasteryView,
  type BotMemoryRuleKind,
  type BotMemoryRuleKindMeta,
  type BotMemoryRuleView,
  type BotPlaybookRuleCreateResult,
  type BotPlaybookView,
  type BotRuntimeStatusView,
  type BotScenarioTemplateId,
  type BotScenarioTemplateView,
  type CloudLlmProtocol,
  type CloudLlmProviderSecretRecord,
  type CloudLlmProviderView,
  type OarRuntimeFamily,
  type OnboardingActionKind,
  type OnboardingStateView,
  type OnlineState,
  type ParsedConversationalBotIntent,
  type ParsedScreeningEval,
  type ParsedSlashCommand,
  type PatchManifestEntry,
  type PlatformBackupManifest,
  type PlatformBackupVerificationResult,
  type PlatformChannelBadge,
  type PlatformBlockedActorView,
  type PlatformCommentParentPreview,
  type PlatformForwardedMessagePreview,
  type PlatformForwardedPostPreview,
  type PlatformGlobalSearchResult,
  type PlatformLastMessagePreview,
  type PlatformMessageAttachment,
  type PlatformMessageKind,
  type PlatformMessageView,
  type PlatformPermissionProfile,
  type PlatformPostArtifact,
  type PlatformReactionSummary,
  type PlatformReplyPreview,
  type PlatformSearchActorHit,
  type PlatformSearchArtifactHit,
  type PlatformSearchMessageHit,
  type PlatformSearchPostHit,
  type PlatformSearchScope,
  type PlatformSocialCommentView,
  type PlatformSocialPostView,
  type PlatformStorageBackendMetadata,
  type PlatformStoreOptions,
  type PlatformStreamingState,
  type PlatformTaskScopedGrantView,
  type PlatformThreadBotMode,
  type PlatformThreadCollabMode,
  type PlatformThreadKind,
  type PlatformThreadMemberRole,
  type PlatformThreadMemberView,
  type PlatformThreadSummary,
  type PlatformUploadRawRecord,
  type PlatformUploadView,
  type ProfileListItemView,
  type PublicActorView,
  type RunnerBotJobKind,
  type RunnerBotJobStatus,
  type RunnerBotJobView,
  type RunnerInputFileEntry,
  type RunnerInputFileManifestEntry,
  type ScreeningEvalStatus,
  type ScreeningSessionCountsView,
  type ScreeningSessionStatus,
  type ScreeningSessionView,
  type ScreeningSourceKind,
  type SlashCommandSpec,
  type SocialFeedTab,
  type SocialPostCategory,
  type SocialPostScreeningInput,
  type SocialPostScreeningView,
  type SocialProfileDetailView,
  type SwitchableAccountView,
  type CampActivityKind,
  type CampAmbientBanterContext,
  type CampColorPresetEntry,
  type CampEscalationResolveResult,
  type CampEscalationStatus,
  type CampEscalationView,
  type CampFeaturedHostView,
  type CampHarvestKind,
  type CampHarvestView,
  type CampMorningBriefingClaimResult,
  type CampMorningBriefingStatsView,
  type CampMorningBriefingView,
  type CampOverviewView,
  type CampPartCatalogEntry,
  type CampProsperityView,
  type CampSpeciesCatalogEntry,
  type CampVillagerCustomizationCatalog,
  type CampVillagerOverviewItem,
  type CampVisitCompanionBotView,
  type CampVisitGreetMode,
  type CampVisitGreetResult,
  type CampVisitOverviewView,
  type CampVisitProsperityView,
  type CampVisitReceptionBotView,
  type CampVisitorFunnelItem,
  type CampVisitorFunnelStatus,
  type CampZoneId,
  type CampZoneMeta,
  type MatchedFaqAnswer,
  type ScreeningMemoryRuleInput,
  type ScreeningMemoryRuleKind,
  type VillagerAvatarSpec,
  type VillagerHat,
  type VillagerLiveActivityView,
  type VillagerOutfit,
  type VillagerProp,
  type VillagerSpecies,
  type WorkspaceApplyStatus,
  type WorkspaceArtifactChangeKind,
  type WorkspaceArtifactInput,
  type WorkspaceArtifactView,
  type WorkspaceTaskLogEntry,
  type WorkspaceTaskReviewStatus,
  type WorkspaceTaskReviewTrigger,
  type WorkspaceTaskReviewVerdict,
  type WorkspaceTaskReviewView,
  type WorkspaceTaskStatus,
  type WorkspaceTaskRevisionSnapshot,
  type WorkspaceTaskView,
  type CollabExecutionMode,
  type DeliverableVariantCandidate,
  BC_GOLDEN_PATHS_ERROR_CODES,
  BcGoldenPathsError,
  TEMPLATE_PRIVACY_GUARANTEE_ZH,
  type ArtifactAnchorKind,
  type ArtifactAnnotationItem,
  type BotScheduleCadenceKind,
  type BotSchedulePrecheckMode,
  type BotScheduleRunOutcome,
  type BotScheduleRunView,
  type BotScheduleStatus,
  type BotScheduleTestRunResultView,
  type BotScheduleView,
  type PublicReusableTemplateSummary,
  type ReusableTemplateSlotSpec,
  type RunnerPairExchangeResultView,
  type RunnerPairIntentCreatedView,
  type RunnerPairIntentStatus,
  type RunnerPairIntentStatusView,
  type SharedBotPolicyKind,
  type TaskToBotPromoteMode,
  type TaskToBotPromoteResultView,
  type TemplateInstantiateResultView,
  type TemplatePreviewResponseView,
} from "./platform-store.js";

export {
  CloudSyncService,
  assertSafeSyncUpstreamUrl,
  SESSION_COOKIE_NAME,
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  extractSessionCookieToken,
  isCookieAuthAllowedForRequest,
  BC_LEDGER_ERROR_CODES,
  BC_LEDGER_TASK_STATE_LABELS,
  BOT_MEMORY_RULE_META,
  BcLedgerError,
  BcTaskLedger,
  DEFAULT_ATTEMPT_LEASE_TTL_MS,
  DEFAULT_IDEMPOTENCY_RETENTION_HOURS,
  RUNNER_OFFLINE_HEARTBEAT_STALE_MS,
  buildCostDisclosureText,
  canonicalizeLedgerJson,
  computeArtifactContentSha256,
  computeIntentFingerprint,
  computeTargetScopeHash,
  isValidBillingMode,
  isValidLedgerTaskState,
  isValidResourceDomain,
  type BcApprovalActionKind,
  type BcApprovalBindingView,
  type BcApprovalStatus,
  type BcArtifactFileEntry,
  type BcArtifactVersionView,
  type BcBillingAccountMemberView,
  type BcBillingAccountStatus,
  type BcBillingAccountView,
  type BcBillingMemberRole,
  type BcBillingMode,
  type BcCostDisclosureView,
  type BcDomainAccessGrantView,
  type BcDomainGrantResourceKind,
  type BcDomainGrantScope,
  type BcIdempotentResult,
  type BcLedgerErrorCode,
  type BcLedgerErrorEnvelope,
  type BcLedgerPermissionProfile,
  type BcLedgerTaskState,
  type BcLedgerTaskView,
  type BcReconcileAction,
  type BcResourceDomain,
  type BcRunnerConnectivity,
  type BcTaskAttemptView,
  type BcUsageLedgerRecordView,
  type BcVendorCostVisibility,
  BC_BILLING_ERROR_CODES,
  BcBillingSandboxError,
  BillingAndEntitlementsSandbox,
  buildMandatoryFourScenarioContributionModels,
  computeBillableTeamSeats,
  computePeriodContribution,
  evaluatePilotScaleUpGate,
  type BcActionAllowanceResult,
  type BcBillingErrorCode,
  type BcBillingErrorEnvelope,
  type BcDeploymentMode,
  type BcEntitlementsConfig,
  type BcPlanEntitlementConfig,
  type BcPlanId,
  type BcPlatformContributionReport,
  type BcSandboxInvoiceView,
  type BcSandboxSubscriptionView,
  type BcSandboxWebhookInput,
  type BcWebhookProcessResult,
  BC_CAPABILITY_KEYS,
  BC_CAPABILITY_STATUSES,
  BotCampCapabilityError,
  ConnectorCapabilityRegistry,
  DEFAULT_CONNECTOR_CAPABILITY_REGISTRY,
  TRUTHFUL_CONNECTION_BADGES,
  assertConnectorActionAllowed,
  mapOarProbeToConnectionState,
  resolveTruthfulConnectionState,
  type BotCampCapabilityErrorEnvelope,
  type CapabilityMatrixSnapshot,
  type ConnectorActionCheckResult,
  type ConnectorCapabilityEntry,
  type ConnectorGuardAction,
  type TruthfulConnectionBadge,
  type TruthfulConnectionState,
  BC_GOVERNANCE_ERROR_CODES,
  BcGovernanceError,
  GovernanceAndSharingService,
  SHARE_REVOCATION_HONESTY_NOTICE,
  type ActorBlockView,
  type BcGovernanceErrorCode,
  type BcGovernanceErrorEnvelope,
  type ContentReportReasonCategory,
  type ContentReportView,
  type ControlledHandoffView,
  type ControlledShareScope,
  type ControlledShareView,
  type GovernanceActorKind,
  type HandoffArtifactVersionView,
  type HandoffBudgetCap,
  type HandoffPermissionProfile,
  type HandoffTriggerSource,
  type ModerationActionKind,
  type ModerationActionView,
  type ModerationTargetKind,
  type ModeratorRole,
  type ResolvedControlledShareView,
  type SanitizedTemplateView,
  type ShareResourceKind,
  BotCampTelemetryLedger,
  TelemetryService,
  TELEMETRY_EVENT_NAMES,
  TELEMETRY_ENVIRONMENTS,
  TelemetryPrivacyViolationError,
  TelemetryValidationError,
  assertPrivacySafeTelemetryPayload,
  pseudonymizeSubjectId,
  type CoreMetricsQuery,
  type CoreMetricsReport,
  type EventIntegrityOptions,
  type EventIntegrityReport,
  type RecordTelemetryEventInput,
  type RecordTelemetryEventResult,
  type RecordUsageTelemetryEventInput,
  type RecordUsageTelemetryEventResult,
  type StoredTelemetryEvent,
  type TelemetryActorKind,
  type TelemetryEnvironment,
  type TelemetryEventName,
  type TelemetryOutcome,
  type TelemetrySource,
  type TelemetrySpaceDomain,
  BOT_SCENARIO_TEMPLATES,
  BUILTIN_VILLAGER_PRESETS,
  BotCampPlatformStore,
  BotOrchestrator,
  CAMP_VILLAGER_CUSTOMIZATION_CATALOG,
  CAMP_ZONES,
  CAMP_ZONE_LABELS,
  CampActivityTracker,
  CloudLlmAbortedError,
  CloudLlmDriver,
  CloudLlmStreamError,
  CloudLlmStreamTruncatedError,
  DEFAULT_PLATFORM_TASK_GRANT_TTL_MS,
  InMemorySharedEventBus,
  PLATFORM_TASK_GRANT_TOKEN_PREFIX,
  PlatformEventHub,
  PlatformStore,
  SCREENING_STATUS_LABELS,
  VALID_SOCIAL_POST_CATEGORIES,
  assertSafeProviderBaseUrl,
  buildAmbientShowcaseActivityForBot,
  buildBotCardAttachment,
  buildCozyIdleActivity,
  buildGuideBotCreatedReply,
  buildGuideDemoMessages,
  buildGuideGeneralHelpReply,
  buildGuideWelcomeMessage,
  computeBotMastery,
  computeCampProsperity,
  computeRunnerJobCompleteReceiptSha256,
  defaultActivityKindForZone,
  defaultZoneForActivityKind,
  evaluateScreeningHeuristically,
  extractArtifactBlocks,
  extractHashtags,
  extractMentions,
  extractSlashCommands,
  findMatchingFaqAnswers,
  formatBotMemoriesPromptBlock,
  formatSseFrame,
  SseSubscriberLimitError,
  generateVillagerSpecFromPrompt,
  getBotScenarioTemplateById,
  inferCampWorkForMessage,
  inferLanguageFromFilename,
  inferPreferredWorkZoneForBot,
  isPlatformTaskScopedGrantToken,
  isValidBotMemoryRuleKind,
  isValidCampZone,
  maskApiKey,
  mergeVillagerSpecPatch,
  normalizeAndValidateSourceProjectDir,
  normalizeHandle,
  parseNaturalLanguageBotRequest,
  parseReviewVerdictAndSummary,
  parseScreeningEvalOutput,
  parseStoredVillagerSpec,
  resolveDefaultVillagerForBot,
  resolvePlatformActor,
  sanitizeUploadFilename,
  stripScreeningEvalForDisplay,
  synthesizePlainLanguageBotProfile,
  type ActiveTyperView,
  type ActorGatekeeperPatchInput,
  type ActorGatekeeperView,
  type ActorKind,
  type AuthSessionResult,
  type BotEngineKind,
  type BotMasteryView,
  type BotMemoryRuleKind,
  type BotMemoryRuleKindMeta,
  type BotMemoryRuleView,
  type BotOrchestratorOptions,
  type BotPlaybookRuleCreateResult,
  type BotPlaybookView,
  type BotRuntimeStatusView,
  type BotScenarioTemplateId,
  type BotScenarioTemplateView,
  type BotSelfTestResult,
  type CloudLlmChatMessage,
  type CloudLlmDriverOptions,
  type CloudLlmProtocol,
  BOTCAMP_MEMORY_FILENAME,
  BOTCAMP_MEMORY_INDEX_END,
  BOTCAMP_MEMORY_INDEX_START,
  CLI_MEMORY_CALLBACK_THREAD_TITLE,
  CliMemoryService,
  ensureCliMemoryTables,
  parseBotcampMemoryMarkdown,
  serializeBotcampMemoryMarkdown,
  type CliConnectedRuntimeBotView,
  type CliDiscoveredIntent,
  type CliIntentKind,
  type CliIntentPriority,
  type CliIntentRecommendedCadence,
  type CliIntentStatus,
  type CliMemoryActivePulseStatus,
  type CliMemoryBatchScheduleResult,
  type CliMemoryBootstrapResult,
  type CliMemoryCadenceKind,
  type CliMemoryIntentScheduleResult,
  type CliMemoryOverviewResponse,
  type CliMemoryPulseEnqueueResult,
  type CliMemoryPulseJobPayload,
  type CliMemoryPulseMode,
  type CliMemoryPulseReceipt,
  type CliMemoryPulseScheduleView,
  type CliMemoryServiceLiveRunnerStatus,
  type CliMemoryServiceOptions,
  type CloudLlmProviderSecretRecord,
  type CloudLlmProviderView,
  type CloudLlmStreamRequest,
  type CloudLlmStreamResult,
  type CloudProviderTestResult,
  type ExternalEventBusAdapter,
  type ExternalEventEnvelope,
  type LiveRunnerStatusSnapshot,
  type OarRuntimeFamily,
  type OnboardingActionKind,
  type OnboardingStateView,
  type OnlineState,
  type ParsedConversationalBotIntent,
  type ParsedScreeningEval,
  type ParsedSlashCommand,
  type PatchManifestEntry,
  type PlatformBackupManifest,
  type PlatformBackupVerificationResult,
  type PlatformChannelBadge,
  type PlatformBlockedActorView,
  type PlatformCommentParentPreview,
  type PlatformEventHubOptions,
  type PlatformEventType,
  type PlatformForwardedMessagePreview,
  type PlatformForwardedPostPreview,
  type PlatformGlobalSearchResult,
  type PlatformLastMessagePreview,
  type PlatformMessageAttachment,
  type PlatformMessageKind,
  type PlatformMessageView,
  type PlatformPermissionProfile,
  type PlatformPostArtifact,
  type PlatformReactionSummary,
  type PlatformRealtimeEvent,
  type PlatformReplyPreview,
  type PlatformRouteContext,
  type PlatformRunnerControlResult,
  type PlatformRunnerStatusView,
  type PlatformSearchActorHit,
  type PlatformSearchArtifactHit,
  type PlatformSearchMessageHit,
  type PlatformSearchPostHit,
  type PlatformSearchScope,
  type PlatformSocialCommentView,
  type PlatformSocialPostView,
  type PlatformStorageBackendMetadata,
  type PlatformStoreOptions,
  type PlatformStreamingState,
  type PlatformTaskScopedGrantView,
  type PlatformThreadBotMode,
  type PlatformThreadCollabMode,
  type PlatformThreadKind,
  type PlatformThreadMemberRole,
  type PlatformThreadMemberView,
  type PlatformThreadSummary,
  type PlatformUploadRawRecord,
  type PlatformUploadView,
  type ProfileListItemView,
  type PublicActorView,
  type RunnerBotJobKind,
  type RunnerBotJobStatus,
  type RunnerBotJobView,
  type RunnerControlDirective,
  type RunnerInputFileEntry,
  type RunnerInputFileManifestEntry,
  type ScreeningEvalStatus,
  type ScreeningSessionCountsView,
  type ScreeningSessionStatus,
  type ScreeningSessionView,
  type ScreeningSourceKind,
  type SlashCommandSpec,
  type SocialFeedTab,
  type SocialPostCategory,
  type SocialPostScreeningInput,
  type SocialPostScreeningView,
  type SocialProfileDetailView,
  type SwitchableAccountView,
  type CampActivityKind,
  type CampAmbientBanterContext,
  type CampColorPresetEntry,
  type CampEscalationResolveResult,
  type CampEscalationStatus,
  type CampEscalationView,
  type CampFeaturedHostView,
  type CampHarvestKind,
  type CampHarvestView,
  type CampMorningBriefingClaimResult,
  type CampMorningBriefingStatsView,
  type CampMorningBriefingView,
  type CampOverviewView,
  type CampPartCatalogEntry,
  type CampProsperityView,
  type CampSpeciesCatalogEntry,
  type CampVillagerCustomizationCatalog,
  type CampVillagerOverviewItem,
  type CampVisitCompanionBotView,
  type CampVisitGreetMode,
  type CampVisitGreetResult,
  type CampVisitOverviewView,
  type CampVisitProsperityView,
  type CampVisitReceptionBotView,
  type CampVisitorFunnelItem,
  type CampVisitorFunnelStatus,
  type CampZoneId,
  type CampZoneMeta,
  type MatchedFaqAnswer,
  type ScreeningMemoryRuleInput,
  type ScreeningMemoryRuleKind,
  type VillagerAvatarSpec,
  type VillagerHat,
  type VillagerLiveActivityView,
  type VillagerOutfit,
  type VillagerProp,
  type VillagerSpecies,
  type WorkspaceApplyStatus,
  type WorkspaceArtifactChangeKind,
  type WorkspaceArtifactInput,
  type WorkspaceArtifactView,
  type WorkspaceTaskLogEntry,
  type WorkspaceTaskReviewStatus,
  type WorkspaceTaskReviewTrigger,
  type WorkspaceTaskReviewVerdict,
  type WorkspaceTaskReviewView,
  type WorkspaceTaskStatus,
  type WorkspaceTaskRevisionSnapshot,
  type WorkspaceTaskView,
  type CollabExecutionMode,
  type DeliverableVariantCandidate,
  BC_GOLDEN_PATHS_ERROR_CODES,
  BcGoldenPathsError,
  TEMPLATE_PRIVACY_GUARANTEE_ZH,
  type ArtifactAnchorKind,
  type ArtifactAnnotationItem,
  type BotScheduleCadenceKind,
  type BotSchedulePrecheckMode,
  type BotScheduleRunOutcome,
  type BotScheduleRunView,
  type BotScheduleStatus,
  type BotScheduleTestRunResultView,
  type BotScheduleView,
  type PublicReusableTemplateSummary,
  type ReusableTemplateSlotSpec,
  type RunnerPairExchangeResultView,
  type RunnerPairIntentCreatedView,
  type RunnerPairIntentStatus,
  type RunnerPairIntentStatusView,
  type SharedBotPolicyKind,
  type TaskToBotPromoteMode,
  type TaskToBotPromoteResultView,
  type TemplateInstantiateResultView,
  type TemplatePreviewResponseView,
};

export const API_SERVICE = definePackageBoundary({
  name: "@botcamp/api",
  layer: "service",
  runtimeTarget: "node",
  contractLifecycle: "frozen",
  responsibility:
    "Modular monolith /v1 API gateway: idempotency enforcement, principal-resolved domain authorization, interactive collaboration routes, static web hosting, health checks, and directory isolation.",
});

export interface IdempotentResponseRecord<T = unknown> {
  readonly status: number;
  readonly body: T;
  readonly replayed: boolean;
}

interface StoredIdempotentEntry {
  readonly payloadHash: string;
  readonly status: number;
  readonly body: unknown;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
}

export interface IdempotencyCoordinatorOptions {
  readonly ttlMs?: number;
  readonly maxEntries?: number;
}

const DEFAULT_IDEMPOTENCY_COORDINATOR_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_IDEMPOTENCY_COORDINATOR_MAX_ENTRIES = 5_000;
const PAIR_EXCHANGE_RATE_LIMIT_MAX_FAILURES = 10;
const PAIR_EXCHANGE_RATE_LIMIT_WINDOW_MS = 60_000;
const PAIR_EXCHANGE_RATE_LIMIT_MAX_ENTRIES = 5_000;
const DEFAULT_STAGING_ARTIFACT_TTL_MS = 15 * 60 * 1000;
const DEFAULT_MAX_STAGING_MANIFESTS = 2_000;
const DEFAULT_MAINTENANCE_INTERVAL_MS = 5_000;

interface PairExchangeRateLimitBucket {
  failures: number[];
  lastActiveMs: number;
}

interface StagingManifestMeta {
  readonly expiresAtMs: number;
  readonly storageKeys: readonly string[];
  promoted: boolean;
}

function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([a], [b]) => a.localeCompare(b),
  );
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeJson(v)}`)
    .join(",")}}`;
}

export function hashRequestParameters(payload: unknown): string {
  return createHash("sha256")
    .update(canonicalizeJson(payload), "utf8")
    .digest("hex");
}

/**
 * Concurrency-safe Idempotency-Key coordinator (G0-04, AT-08):
 * - Coalesces concurrent in-flight requests sharing `(principalId, routeKey, idempotencyKey)`
 *   so 20 simultaneous identical submissions execute `handler` exactly ONCE.
 * - Immediately rejects any request reusing the same key with altered parameters (`409 Conflict`).
 */
export class IdempotencyCoordinator {
  private readonly completed = new Map<string, StoredIdempotentEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly inFlight = new Map<
    string,
    {
      readonly payloadHash: string;
      readonly promise: Promise<{
        readonly status: number;
        readonly body: unknown;
      }>;
    }
  >();

  constructor(options?: IdempotencyCoordinatorOptions) {
    this.ttlMs = Math.max(
      1,
      Math.trunc(options?.ttlMs ?? DEFAULT_IDEMPOTENCY_COORDINATOR_TTL_MS),
    );
    this.maxEntries = Math.max(
      1,
      Math.trunc(
        options?.maxEntries ?? DEFAULT_IDEMPOTENCY_COORDINATOR_MAX_ENTRIES,
      ),
    );
  }

  getCompletedCount(): number {
    return this.completed.size;
  }

  pruneExpired(nowMs = Date.now()): number {
    let removed = 0;
    for (const [key, entry] of this.completed.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        this.completed.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  private evictOverflow(nowMs: number): void {
    if (this.completed.size < this.maxEntries) {
      return;
    }
    this.pruneExpired(nowMs);
    while (this.completed.size >= this.maxEntries) {
      const oldestKey = this.completed.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.completed.delete(oldestKey);
    }
  }

  async execute<T>(params: {
    readonly principalId: string;
    readonly routeKey: string;
    readonly idempotencyKey: string | undefined;
    readonly requestPayload: unknown;
    readonly handler: () => Promise<{ readonly status: number; readonly body: T }>;
  }): Promise<IdempotentResponseRecord<T>> {
    const rawKey = params.idempotencyKey?.trim() ?? "";
    if (rawKey.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.IDEMPOTENCY_KEY_REQUIRED,
        400,
        "Mutating /v1 creation endpoints require an Idempotency-Key header.",
      );
    }

    const compositeKey = `${params.principalId}::${params.routeKey}::${rawKey}`;
    const payloadHash = hashRequestParameters(params.requestPayload);
    const nowMs = Date.now();

    const existing = this.completed.get(compositeKey);
    if (existing) {
      if (existing.expiresAtMs <= nowMs) {
        this.completed.delete(compositeKey);
      } else {
        if (existing.payloadHash !== payloadHash) {
          throw new BotCampApiError(
            API_ERROR_CODES.IDEMPOTENCY_PARAMETER_CONFLICT,
            409,
            `Idempotency-Key "${rawKey}" was already used with different request parameters.`,
          );
        }
        // Promote LRU recency on hit
        this.completed.delete(compositeKey);
        this.completed.set(compositeKey, existing);
        return Object.freeze({
          status: existing.status,
          body: existing.body as T,
          replayed: true,
        });
      }
    }

    const inflight = this.inFlight.get(compositeKey);
    if (inflight) {
      if (inflight.payloadHash !== payloadHash) {
        throw new BotCampApiError(
          API_ERROR_CODES.IDEMPOTENCY_PARAMETER_CONFLICT,
          409,
          `Concurrent Idempotency-Key "${rawKey}" conflict with different request parameters.`,
        );
      }
      const settled = await inflight.promise;
      return Object.freeze({
        status: settled.status,
        body: settled.body as T,
        replayed: true,
      });
    }

    const executionPromise = params.handler();
    this.inFlight.set(compositeKey, {
      payloadHash,
      promise: executionPromise,
    });

    try {
      const outcome = await executionPromise;
      const settledNowMs = Date.now();
      this.evictOverflow(settledNowMs);
      this.completed.set(compositeKey, {
        payloadHash,
        status: outcome.status,
        body: outcome.body,
        createdAtMs: settledNowMs,
        expiresAtMs: settledNowMs + this.ttlMs,
      });
      return Object.freeze({
        status: outcome.status,
        body: outcome.body,
        replayed: false,
      });
    } finally {
      this.inFlight.delete(compositeKey);
    }
  }
}

export interface ApiGatewayRequest {
  readonly method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  readonly metricMethod?: string;
  readonly path: string;
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly body?: unknown;
  readonly rawBody?: string;
  readonly remoteAddress?: string | null;
}

export interface BotCampApiGatewayOptions {
  readonly regionConfig?: RelayConfig;
  readonly deploymentMode?: "saas" | "private";
  readonly policy?: PolicyEngine;
  readonly searchEngine?: TwoStageSearchEngine;
  readonly dataPlane?: ScopedDataPlaneAuthorizer;
  readonly sync?: ConversationSyncEngine;
  readonly content?: ContentPlatformEngine;
  readonly taskCore?: TaskCoreEngine;
  readonly agentProfiles?: AgentProfileRegistry;
  readonly idempotency?: IdempotencyCoordinator;
  readonly defaultBrowserPrincipalId?: string | null;
  readonly allowDevImpersonation?: boolean;
  readonly shareBootstrapDeviceOnLocalWorkstation?: boolean;
  readonly allowUnsignedSandboxWebhooks?: boolean;
  readonly billingWebhookSecret?: string | null;
  readonly webPublicDir?: string;
  readonly webClientDir?: string;
  readonly devBootstrapDeviceCredential?: DevBootstrapDeviceCredentialConfig;
  readonly platformDbPath?: string;
  readonly postgres?:PlatformStoreOptions["postgres"];
  readonly platformStore?: PlatformStore;
  readonly platformEvents?: PlatformEventHub;
  readonly externalEventBus?: ExternalEventBusAdapter;
  readonly nodeId?: string;
  readonly autoSeedPlatform?: boolean;
  readonly cleanWorkspaceBootstrap?: boolean;
  readonly cloudLlmFetch?: typeof fetch;
  readonly cloudLlmDriver?: CloudLlmDriver;
  readonly defaultSourceProjectDir?: string;
  readonly allowLoopbackSync?: boolean;
  readonly cloudSyncFetch?: typeof fetch;
  readonly corsAllowedOrigins?: readonly string[];
  readonly maintenanceIntervalMs?: number;
  readonly stagingArtifactTtlMs?: number;
  readonly maxSseSubscribersTotal?: number;
  readonly maxSseSubscribersPerActor?: number;
}

export interface ApiGatewayResponse {
  readonly status: number;
  readonly body: unknown;
  readonly contentType?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface CreatedTaskRecord {
  readonly task_id: string;
  readonly resource_domain_id: string;
  readonly conversation_id: string;
  readonly goal: string;
  readonly created_by_principal_id: string;
}

export interface InteractiveConversationRecord {
  readonly conversation_id: string;
  readonly resource_domain_id: string;
  readonly title: string;
  readonly kind: "direct" | "group" | "channel" | "agent_task";
  readonly last_human_or_delivery_at: string;
  readonly last_agent_progress_at: string | null;
  readonly latest_status_summary: string;
  readonly pending_decision_count: number;
  readonly pending_decision_summary: string | null;
  readonly unread_count: number;
  readonly muted: boolean;
}

export interface InteractiveNeedsDecisionBannerItem {
  readonly conversation_id: string;
  readonly title: string;
  readonly pending_decision_count: number;
  readonly summary: string;
  readonly updated_at: string;
}

export interface InteractiveConversationListResponse {
  readonly needs_decision_banner: readonly InteractiveNeedsDecisionBannerItem[];
  readonly total_pending_decisions: number;
  readonly ordered_conversations: readonly InteractiveConversationRecord[];
}

export interface InteractiveTaskCardRecord {
  readonly task_id: string;
  readonly resource_domain_id: string;
  readonly conversation_id: string;
  readonly goal: string;
  readonly lead_agent_id: string;
  readonly lead_agent_name: string;
  readonly lead_avatar_ref: string;
  readonly permission_profile: ExecutionPermissionProfile;
  readonly authoritative_state: AuthoritativeTaskState;
  readonly status_label_zh: string;
  readonly latest_progress_summary: string;
  readonly needs_user_decision: boolean;
  readonly pending_decision_summary: string | null;
  readonly coalesced_event_count: number;
  readonly unified_diff: string | null;
  readonly diff_summary: string | null;
  readonly fake_percentage_bar_rendered: false;
  readonly interactive_controls_blocked: false;
  readonly requires_ceremony_or_reward_dismissal: false;
  readonly created_by_principal_id: string;
  readonly updated_at: string;
}

export interface RunnerHeartbeatSnapshot {
  readonly device_id: string;
  readonly last_inspection_at?: string;
  readonly owner_principal_id: string;
  readonly paused_locally: boolean;
  readonly active_workspace_roots: readonly string[];
  readonly runtime_inspections: readonly ConnectionInspection[];
  readonly last_heartbeat_at: string;
}

export interface SetupOverviewResponse {
  readonly setup: SetupSessionSnapshot;
  readonly runner_online: boolean;
  readonly runner_state: "available" | "paused_locally" | "device_offline";
  readonly runner_heartbeat: RunnerHeartbeatSnapshot | null;
  readonly runtime_inspections: readonly ConnectionInspection[];
  readonly deployment_mode: "saas" | "private";
}

export interface EnrichedBookmarkRecord extends BookmarkEntry {
  readonly post_title: string | null;
  readonly channel_id: string | null;
  readonly accessible: boolean;
  readonly notice: string;
}

export interface StoredDataPlaneArtifact {
  readonly storage_object_key: string;
  readonly resource_domain_id: string;
  readonly task_id: string;
  readonly attempt_id: string;
  readonly relative_path: string;
  readonly content_sha256: string;
  readonly byte_length: number;
  readonly content_base64: string;
  readonly uploaded_at: string;
}

export interface DataPlaneUploadedStorageKeyEntry {
  readonly relative_path: string;
  readonly storage_object_key: string;
  readonly content_sha256: string;
  readonly byte_length: number;
}

export interface DataPlaneArtifactUploadResponse extends StagingManifestRecord {
  readonly storage_keys: readonly DataPlaneUploadedStorageKeyEntry[];
}

export interface DevBootstrapDeviceCredentialConfig {
  readonly device_id: string;
  readonly owner_principal_id: string;
  readonly raw_token: string;
}

const STATIC_ASSET_ALLOWLIST: Readonly<
  Record<string, { readonly filename: string; readonly contentType: string }>
> = Object.freeze({
  "/": { filename: "index.html", contentType: "text/html; charset=utf-8" },
  "/index.html": {
    filename: "index.html",
    contentType: "text/html; charset=utf-8",
  },
  "/styles.css": {
    filename: "styles.css",
    contentType: "text/css; charset=utf-8",
  },
  "/app.js": {
    filename: "app.js",
    contentType: "application/javascript; charset=utf-8",
  },
  "/manifest.webmanifest": {
    filename: "manifest.webmanifest",
    contentType: "application/manifest+json; charset=utf-8",
  },
  "/sw.js": {
    filename: "sw.js",
    contentType: "application/javascript; charset=utf-8",
  },
});

const STATUS_LABELS_ZH: Readonly<Record<AuthoritativeTaskState, string>> =
  Object.freeze({
    queued: "排队中",
    waiting_device: "设备离线",
    running: TASK_STATE_TO_VISUAL_MAPPING.running.statusLabelZh,
    waiting_input: TASK_STATE_TO_VISUAL_MAPPING.waiting_input.statusLabelZh,
    waiting_approval: TASK_STATE_TO_VISUAL_MAPPING.waiting_approval.statusLabelZh,
    reconciling: TASK_STATE_TO_VISUAL_MAPPING.reconciling.statusLabelZh,
    outcome_unknown: TASK_STATE_TO_VISUAL_MAPPING.outcome_unknown.statusLabelZh,
    stop_requested: TASK_STATE_TO_VISUAL_MAPPING.stop_requested.statusLabelZh,
    stopped: TASK_STATE_TO_VISUAL_MAPPING.stopped.statusLabelZh,
    failed: TASK_STATE_TO_VISUAL_MAPPING.failed.statusLabelZh,
    delivered: "已交付",
    accepted: "已验收",
  });

// Desktop and portable bundles ship only the API's dist directory.
const A2A_OPENAPI_FILE = path.basename(import.meta.dirname) === "dist"
  ? path.join(import.meta.dirname, path.basename(A2A_OPENAPI_PATH))
  : path.join(import.meta.dirname, "../../..", A2A_OPENAPI_PATH);
let openApiText: string | undefined;

const DEFAULT_WEB_PUBLIC_DIR = path.resolve(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "apps",
  "web",
  "public",
);

const DEFAULT_WEB_CLIENT_DIR = path.resolve(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "apps",
  "web",
  "dist",
  "client",
);

const CLIENT_ASSET_MIME_TYPES: Readonly<Record<string, string>> = Object.freeze({
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
});

const GZIP_COMPRESSIBLE_ASSET_EXTS = new Set<string>([".js", ".mjs", ".css"]);

const ALLOWED_HTTP_METHODS = "GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS";
const CORS_ALLOWED_HEADERS =
  "Content-Type, Authorization, Last-Event-ID, Idempotency-Key, X-Correlation-Id, X-Actor-Handle, If-None-Match, X-Client-Device-Id, X-Lease-Epoch, X-Runner-Lease-Epoch, X-Reverse-Mcp-Token, X-A2A-Webhook-Signature, X-A2A-Obo-Grant, X-A2A-Task-Capability";
const CORS_EXPOSED_HEADERS =
  "Content-Type, Authorization, Last-Event-ID, Content-Disposition, ETag, X-A2A-Task-Capability";

type MetricRouteGroup =
  | "auth"
  | "im"
  | "social"
  | "circles"
  | "workspace"
  | "screening"
  | "sync"
  | "uploads"
  | "static"
  | "other";

type MetricStatusClass = "2xx" | "3xx" | "4xx" | "5xx";

function isLoopbackIpString(rawIp: string): boolean {
  const cleaned = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return (
    cleaned === "127.0.0.1" ||
    cleaned === "::1" ||
    cleaned === "::ffff:127.0.0.1" ||
    cleaned === "localhost"
  );
}

function isLoopbackGatewayRequest(
  remoteAddress: string | null | undefined,
  headers: Readonly<Record<string, string | undefined>>,
): boolean {
  const xff = headers["x-forwarded-for"]?.trim();
  if (xff && xff.length > 0) {
    const firstHop = xff.split(",")[0]?.trim() ?? "";
    if (!isLoopbackIpString(firstHop)) {
      return false;
    }
  }
  const realIp = headers["x-real-ip"]?.trim();
  if (realIp && realIp.length > 0 && !isLoopbackIpString(realIp)) {
    return false;
  }
  if (remoteAddress !== undefined && remoteAddress !== null && remoteAddress.trim().length > 0) {
    return isLoopbackIpString(remoteAddress);
  }
  return true;
}

function constantTimeTokenMatch(expected: string, actual: string): boolean {
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(actual, "utf8");
  if (expectedBuf.byteLength !== actualBuf.byteLength) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}

const ALLOWED_METRIC_HTTP_METHODS = new Set<string>([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
]);

function normalizeMetricHttpMethod(method: string): string {
  const upper = method.trim().toUpperCase();
  return ALLOWED_METRIC_HTTP_METHODS.has(upper) ? upper : "OTHER";
}

function normalizeMetricRouteGroup(pathname: string): MetricRouteGroup {
  if (pathname === "/v1/platform/auth" || pathname.startsWith("/v1/platform/auth/")) {
    return "auth";
  }
  if (pathname === "/v1/platform/im" || pathname.startsWith("/v1/platform/im/")) {
    return "im";
  }
  if (pathname === "/v1/platform/social" || pathname.startsWith("/v1/platform/social/")) {
    return "social";
  }
  if (pathname === "/v1/platform/circles" || pathname.startsWith("/v1/platform/circles/")) {
    return "circles";
  }
  if (pathname === "/v1/platform/workspace" || pathname.startsWith("/v1/platform/workspace/")) {
    return "workspace";
  }
  if (pathname === "/v1/platform/screening" || pathname.startsWith("/v1/platform/screening/")) {
    return "screening";
  }
  if (pathname === "/v1/platform/sync" || pathname.startsWith("/v1/platform/sync/")) {
    return "sync";
  }
  if (pathname === "/v1/platform/uploads" || pathname.startsWith("/v1/platform/uploads/")) {
    return "uploads";
  }
  if (
    !pathname.startsWith("/v1/") &&
    pathname !== "/v1" &&
    pathname !== "/metrics" &&
    pathname !== "/healthz" &&
    pathname !== "/readyz"
  ) {
    return "static";
  }
  return "other";
}

function normalizeMetricStatusClass(status: number): MetricStatusClass {
  if (status >= 200 && status < 300) return "2xx";
  if (status >= 300 && status < 400) return "3xx";
  if (status >= 400 && status < 500) return "4xx";
  return "5xx";
}

function computeStaticEtag(content: Buffer | string, encodingTag?: string): string {
  const hash = createHash("sha256").update(content).digest("hex").slice(0, 24);
  return encodingTag ? `"s-${hash}-${encodingTag}"` : `"s-${hash}"`;
}

function matchesIfNoneMatch(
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

function parseAcceptEncodingQValue(rawQ: string): number | null {
  const trimmed = rawQ.trim();
  if (!/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(trimmed)) {
    return null;
  }
  const num = Number.parseFloat(trimmed);
  return Number.isFinite(num) && num >= 0 && num <= 1 ? num : null;
}

function negotiateAcceptEncoding(
  acceptEncoding: string | undefined,
  gzipAvailable: boolean,
): "gzip" | "identity" | "not_acceptable" {
  const raw = acceptEncoding?.trim() ?? "";
  if (raw.length === 0) {
    return "identity";
  }

  let gzipExplicitQ: number | null = null;
  let identityExplicitQ: number | null = null;
  let wildcardQ: number | null = null;

  for (const entry of raw.split(",")) {
    const trimmedEntry = entry.trim();
    if (trimmedEntry.length === 0) {
      continue;
    }
    const segments = trimmedEntry.split(";");
    const coding = (segments[0] ?? "").trim().toLowerCase();
    if (coding.length === 0) {
      continue;
    }
    let q = 1;
    let invalidQ = false;
    for (let i = 1; i < segments.length; i += 1) {
      const param = (segments[i] ?? "").trim();
      const eqIdx = param.indexOf("=");
      if (eqIdx === -1) continue;
      const key = param.slice(0, eqIdx).trim().toLowerCase();
      if (key === "q") {
        const parsedQ = parseAcceptEncodingQValue(param.slice(eqIdx + 1));
        if (parsedQ === null) {
          invalidQ = true;
        } else {
          q = parsedQ;
        }
        break;
      }
    }
    if (invalidQ) {
      continue;
    }
    if (coding === "gzip" || coding === "x-gzip") {
      gzipExplicitQ = gzipExplicitQ === null ? q : Math.max(gzipExplicitQ, q);
    } else if (coding === "identity") {
      identityExplicitQ =
        identityExplicitQ === null ? q : Math.max(identityExplicitQ, q);
    } else if (coding === "*") {
      wildcardQ = wildcardQ === null ? q : Math.max(wildcardQ, q);
    }
  }

  const effectiveGzipQ = gzipAvailable
    ? (gzipExplicitQ ?? (wildcardQ ?? 0))
    : 0;
  const effectiveIdentityQ = identityExplicitQ ?? (wildcardQ ?? 1);

  if (effectiveGzipQ <= 0 && effectiveIdentityQ <= 0) {
    return "not_acceptable";
  }
  if (
    gzipAvailable &&
    effectiveGzipQ > 0 &&
    (effectiveIdentityQ <= 0 ||
      effectiveGzipQ > effectiveIdentityQ ||
      (gzipExplicitQ !== null && effectiveGzipQ >= effectiveIdentityQ))
  ) {
    return "gzip";
  }
  if (effectiveIdentityQ > 0) {
    return "identity";
  }
  return "not_acceptable";
}

const BLOB_BYTES_CACHE_TTL_MS = 5_000;
const BLOB_BYTES_SCAN_MAX_ENTRIES = 2_500;
const BLOB_BYTES_SCAN_YIELD_BATCH = 64;
const STATIC_ASSET_CACHE_MAX_ENTRIES = 128;
const STATIC_ASSET_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const LEGACY_TASKS_MAX_ENTRIES = 2_000;
const RUNNER_HEARTBEAT_CACHE_MAX_DEVICES = 1_000;

async function computeDirTotalBytesBoundedAsync(
  dirPath: string,
  maxEntries: number,
  isCancelled: () => boolean,
): Promise<number> {
  let total = 0;
  let scannedEntries = 0;
  let sinceYield = 0;
  const stack: string[] = [dirPath];
  while (stack.length > 0 && scannedEntries < maxEntries && !isCancelled()) {
    const current = stack.pop();
    if (!current) continue;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (scannedEntries >= maxEntries || isCancelled()) {
        break;
      }
      scannedEntries += 1;
      sinceYield += 1;
      if (entry.isSymbolicLink()) {
        continue;
      }
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        try {
          const st = await fs.promises.lstat(fullPath);
          if (!st.isSymbolicLink() && st.isFile()) {
            total += st.size;
          }
        } catch {
          // Ignore transient vanished file
        }
      }
      if (sinceYield >= BLOB_BYTES_SCAN_YIELD_BATCH) {
        sinceYield = 0;
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
      }
    }
  }
  return total;
}

const SECURITY_RESPONSE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
});

function isLoopbackOrDesktopWebViewOrigin(parsed: URL): boolean {
  const proto = parsed.protocol.toLowerCase();
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    (proto === "http:" || proto === "https:") &&
    (host === "127.0.0.1" || host === "localhost" || host === "::1")
  ) {
    return true;
  }
  if (
    (proto === "capacitor:" || proto === "tauri:" || proto === "app:") &&
    host === "localhost"
  ) {
    return true;
  }
  return false;
}

function resolveAllowedCorsOrigin(
  originHeader: string | undefined,
  explicitAllowlist: readonly string[],
): string | null {
  const rawOrigin = originHeader?.trim();
  if (!rawOrigin || rawOrigin.toLowerCase() === "null") {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    return null;
  }

  const normalizedOrigin = parsed.origin;
  const envOrigins = (process.env["BOTCAMP_CORS_ORIGINS"] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  const combined = [...explicitAllowlist, ...envOrigins];
  for (const allowed of combined) {
    if (allowed === "*") {
      return "*";
    }
    try {
      if (new URL(allowed).origin === normalizedOrigin) {
        return normalizedOrigin;
      }
    } catch {
      if (allowed === rawOrigin) {
        return rawOrigin;
      }
    }
  }

  if (isLoopbackOrDesktopWebViewOrigin(parsed)) {
    return rawOrigin;
  }

  return null;
}

function buildCorsHeaders(
  allowedOrigin: string,
  isPreflight: boolean,
): Record<string, string> {
  return {
    "access-control-allow-origin": allowedOrigin,
    "access-control-allow-methods": ALLOWED_HTTP_METHODS,
    "access-control-allow-headers": CORS_ALLOWED_HEADERS,
    "access-control-expose-headers": CORS_EXPOSED_HEADERS,
    ...(allowedOrigin !== "*" ? { vary: "Origin" } : {}),
    ...(isPreflight ? { "access-control-max-age": "600" } : {}),
  };
}

function mergeResponseHeadersWithCors(
  existingHeaders: Readonly<Record<string, string>> | undefined,
  allowedOrigin: string | null,
  isPreflight: boolean,
): Readonly<Record<string, string>> | undefined {
  if (!allowedOrigin) {
    return existingHeaders;
  }
  const cors = buildCorsHeaders(allowedOrigin, isPreflight);
  const merged: Record<string, string> = { ...(existingHeaders ?? {}) };
  for (const [k, v] of Object.entries(cors)) {
    if (k === "vary" && merged["vary"]) {
      const existingParts = merged["vary"]
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (!existingParts.some((p) => p.toLowerCase() === "origin")) {
        existingParts.push("Origin");
      }
      merged["vary"] = existingParts.join(", ");
    } else {
      merged[k] = v;
    }
  }
  return Object.freeze(merged);
}

function applySecurityResponseHeaders(res: ServerResponse): void {
  for (const [k, v] of Object.entries(SECURITY_RESPONSE_HEADERS)) {
    res.setHeader(k, v);
  }
}

function applyCorsHeadersToServerResponse(
  res: ServerResponse,
  allowedOrigin: string | null,
  isPreflight: boolean,
): void {
  if (!allowedOrigin) {
    return;
  }
  const cors = buildCorsHeaders(allowedOrigin, isPreflight);
  for (const [k, v] of Object.entries(cors)) {
    if (k === "vary") {
      const current = res.getHeader("vary");
      if (typeof current === "string" && current.trim().length > 0) {
        if (!current.toLowerCase().includes("origin")) {
          res.setHeader("vary", `${current}, Origin`);
        }
        continue;
      }
    }
    res.setHeader(k, v);
  }
}

function safeParseGatewayUrl(rawPath: string): URL | null {
  try {
    return new URL(rawPath, "http://botcamp.local");
  } catch {
    return null;
  }
}

function safeDecodeUriSegment(raw: string | undefined): string {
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

const RUNNER_HEARTBEAT_FRESH_MS = RUNNER_OFFLINE_HEARTBEAT_STALE_MS;

function normalizeRequestHeaders(
  headers: Readonly<Record<string, string | undefined>> | undefined,
): Record<string, string | undefined> {
  const normalized: Record<string, string | undefined> = {};
  if (!headers) {
    return normalized;
  }
  for (const [key, value] of Object.entries(headers)) {
    normalized[key.toLowerCase()] = value;
  }
  return normalized;
}

function extractBearerToken(
  authorizationHeader: string | undefined,
): string | null {
  if (!authorizationHeader) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  const token = match?.[1]?.trim();
  return token && token.length > 0 ? token : null;
}

function sanitizeConnectionInspections(
  rawValue: unknown,
): readonly ConnectionInspection[] {
  if (!Array.isArray(rawValue)) {
    return Object.freeze([]);
  }
  const validStates = new Set<ConnectionInspection["state"]>([
    "disconnected",
    "checking",
    "available",
    "needs_login",
    "reauth_required",
    "device_offline",
    "paused_locally",
    "qualification_unsupported",
  ]);
  const sanitized: ConnectionInspection[] = [];
  for (const entry of rawValue) {
    if (entry === null || typeof entry !== "object") {
      continue;
    }
    const obj = entry as Record<string, unknown>;
    const connectorId =
      typeof obj["connector_id"] === "string" ? obj["connector_id"].trim() : "";
    const state = obj["state"];
    if (
      connectorId.length === 0 ||
      typeof state !== "string" ||
      !validStates.has(state as ConnectionInspection["state"])
    ) {
      continue;
    }
    sanitized.push(
      Object.freeze({
        connector_id: connectorId,
        state: state as ConnectionInspection["state"],
        runtime_installed: obj["runtime_installed"] === true,
        authenticated: obj["authenticated"] === true,
        model_ready: obj["model_ready"] === true,
        device_online: obj["device_online"] !== false,
        os_sandbox_enforced: obj["os_sandbox_enforced"] === true,
        permission_boundary_note: redactSensitiveDiagnostics(
          typeof obj["permission_boundary_note"] === "string"
            ? obj["permission_boundary_note"]
            : "受控工作区副本隔离",
        ),
        adapter_version:
          typeof obj["adapter_version"] === "string"
            ? obj["adapter_version"]
            : "0.2.0",
        runtime_version:
          typeof obj["runtime_version"] === "string"
            ? obj["runtime_version"]
            : "0.143.0",
        observed_at:
          typeof obj["observed_at"] === "string"
            ? obj["observed_at"]
            : new Date().toISOString(),
      }),
    );
  }
  return Object.freeze(sanitized);
}

/**
 * Modular Monolith API Application (`services/api`):
 * Supports both SaaS and air-gapped Private deployment modes from the identical codebase (G0-08, AT-15).
 */
export class BotCampApiGateway {
  readonly deploymentMode: "saas" | "private";
  readonly policy: PolicyEngine;
  readonly searchEngine: TwoStageSearchEngine;
  readonly dataPlane: ScopedDataPlaneAuthorizer;
  readonly sync: ConversationSyncEngine;
  readonly content: ContentPlatformEngine;
  readonly taskCore: TaskCoreEngine;
  readonly agentProfiles: AgentProfileRegistry;
  readonly idempotency: IdempotencyCoordinator;
  readonly platformStore: PlatformStore;
  readonly regions: RegionService | undefined;
  readonly platformEvents: PlatformEventHub;
  readonly campActivityTracker: CampActivityTracker;
  readonly cloudLlmDriver: CloudLlmDriver;
  readonly cliMemoryService: CliMemoryService;
  readonly botOrchestrator: BotOrchestrator;
  private readonly defaultBrowserPrincipalId: string | undefined;
  private readonly allowDevImpersonation: boolean;
  private readonly allowUnsignedSandboxWebhooks: boolean;
  private readonly billingWebhookSecret: string | null;
  private readonly corsAllowedOrigins: readonly string[];
  private readonly devBootstrapDeviceId: string | null;
  private readonly webPublicDir: string;
  private readonly webClientDir: string;
  private readonly staticAssetCache = new Map<
    string,
    {
      readonly mtimeMs: number;
      readonly size: number;
      readonly totalBytes: number;
      readonly raw: Buffer;
      readonly rawEtag: string;
      readonly gzip: Buffer | null;
      readonly gzipEtag: string | null;
    }
  >();
  private staticAssetCacheBytes = 0;
  private readonly httpRequestsTotal = new Map<string, number>();
  private readonly httpDurationMsSum = new Map<string, number>();
  private readonly httpDurationMsCount = new Map<string, number>();
  private eventLoopHistogram: ReturnType<typeof monitorEventLoopDelay> | null =
    null;
  private blobBytesCache: { completedAtMs: number; bytes: number } | null = null;
  private blobBytesRefreshInFlight = false;
  private gatewayClosed = false;
  private lastBackupSuccessTimestampSec = 0;
  private scheduleRunnerTimer: ReturnType<typeof setInterval> | null = null;
  private scheduleTickInFlight = false;
  private readonly postgresTasks?:PostgresTasks;
  private maintenanceTimer: ReturnType<typeof setInterval> | null = null;
  private readonly stagingArtifactTtlMs: number;
  private readonly pairExchangeFailures = new Map<
    string,
    PairExchangeRateLimitBucket
  >();
  private readonly stagingManifestMeta = new Map<string, StagingManifestMeta>();
  private readonly rawRevokeDataPlaneDevice: (
    deviceId: string,
    revokedAtIso?: string,
  ) => number;
  private readonly tasks = new Map<string, CreatedTaskRecord>();
  private readonly interactiveTasks = new Map<string, InteractiveTaskCardRecord>();
  private readonly conversations = new Map<string, InteractiveConversationRecord>();
  private readonly setupMachines = new Map<string, SetupSessionMachine>();
  private readonly runnerHeartbeatsByDevice = new Map<
    string,
    RunnerHeartbeatSnapshot
  >();
  private readonly runnerHeartbeatsByOwner = new Map<
    string,
    RunnerHeartbeatSnapshot
  >();
  private readonly desiredRunnerPausedByOwner = new Map<string, boolean>();
  private readonly pendingRunnerDirectivesByOwner = new Map<
    string,
    RunnerControlDirective[]
  >();
  private readonly isSharedLocalWorkstationRunner: boolean;
  private readonly stagingManifests = new Map<string, StagingManifestRecord>();
  private readonly uploadedArtifacts = new Map<string, StoredDataPlaneArtifact>();
  private demoSeeded = false;
  private nextTaskSerial = 1;
  private nextAgentSerial = 1;

  constructor(options?: BotCampApiGatewayOptions) {
    this.deploymentMode = options?.deploymentMode ?? "saas";
    const regionConfig = options?.regionConfig ?? relayConfigFromEnv();
    if (regionConfig && options?.platformStore &&
        (!options.platformStore.admission || options.platformStore.admission.cap !== (regionConfig.admission ?? "closed"))) {
      throw new Error("Injected regional storage must have the same admission policy as the gateway.");
    }
    if (regionConfig && (this.deploymentMode !== "saas" || options?.platformStore?.deploymentMode === "private" ||
        options?.allowDevImpersonation || options?.autoSeedPlatform || options?.devBootstrapDeviceCredential)) {
      throw new Error("Regional exchange requires isolated SaaS storage without demo identities or shared devices.");
    }
    this.allowDevImpersonation = regionConfig ? false : options?.allowDevImpersonation ?? true;
    this.billingWebhookSecret = options?.billingWebhookSecret?.trim() || null;
    this.stagingArtifactTtlMs = Math.max(
      1_000,
      Math.trunc(
        options?.stagingArtifactTtlMs ?? DEFAULT_STAGING_ARTIFACT_TTL_MS,
      ),
    );
    this.corsAllowedOrigins = Object.freeze([
      ...(options?.corsAllowedOrigins ?? []),
    ]);
    this.allowUnsignedSandboxWebhooks =
      options?.allowUnsignedSandboxWebhooks ??
      (this.allowDevImpersonation &&
        process.env["NODE_ENV"] !== "production" &&
        process.env["BOTCAMP_DISABLE_DEMO_SEED"] !== "true");
    this.policy = options?.policy ?? new PolicyEngine();
    this.searchEngine = options?.searchEngine ?? this.policy.searchEngine;
    this.dataPlane =
      options?.dataPlane ?? new ScopedDataPlaneAuthorizer(this.policy);
    this.sync = options?.sync ?? new ConversationSyncEngine();
    this.content =
      options?.content ??
      new ContentPlatformEngine({
        policy: this.policy,
        searchEngine: this.searchEngine,
      });
    this.taskCore = options?.taskCore ?? new TaskCoreEngine();
    this.agentProfiles = options?.agentProfiles ?? new AgentProfileRegistry();
    this.idempotency = options?.idempotency ?? new IdempotencyCoordinator();
    this.platformEvents =
      options?.platformEvents ??
      new PlatformEventHub({
        ...(options?.nodeId !== undefined ? { nodeId: options.nodeId } : {}),
        ...(options?.externalEventBus !== undefined
          ? { externalBus: options.externalEventBus }
          : {}),
        ...(options?.maxSseSubscribersTotal !== undefined
          ? { maxSubscribersTotal: options.maxSseSubscribersTotal }
          : {}),
        ...(options?.maxSseSubscribersPerActor !== undefined
          ? { maxSubscribersPerActor: options.maxSseSubscribersPerActor }
          : {}),
      });
    try {
      this.eventLoopHistogram = monitorEventLoopDelay({ resolution: 20 });
      this.eventLoopHistogram.enable();
    } catch {
      this.eventLoopHistogram = null;
    }
    this.campActivityTracker = new CampActivityTracker(this.platformEvents);
    this.platformStore =
      options?.platformStore ??
      new PlatformStore({
        ...(regionConfig ? {regionConfig, autoSeed:false} : {}),
        deploymentMode: this.deploymentMode,
        ...(options?.postgres ? {postgres:options.postgres}:{}),
        ...(options?.platformDbPath !== undefined
          ? { dbPath: options.platformDbPath }
          : {}),
        ...(options?.autoSeedPlatform !== undefined
          ? { autoSeed: options.autoSeedPlatform }
          : {}),
        ...(options?.cleanWorkspaceBootstrap !== undefined
          ? { cleanWorkspaceBootstrap: options.cleanWorkspaceBootstrap }
          : {}),
        ...(this.billingWebhookSecret !== null
          ? { billingWebhookSecret: this.billingWebhookSecret }
          : {}),
        ...(options?.allowLoopbackSync !== undefined
          ? { allowLoopbackSync: options.allowLoopbackSync }
          : {}),
        ...(options?.cloudSyncFetch !== undefined
          ? { cloudSyncFetch: options.cloudSyncFetch }
          : {}),
        onSyncApplied: (actorId, summary) => {
          this.platformEvents.publish({
            type: "sync.applied",
            actorHandle: null,
            targetActorIds: Object.freeze([actorId]),
            payload: Object.freeze({
              pulled: summary.pulled,
              pushed: summary.pushed,
            }),
          });
        },
      });
    if (options?.platformStore) assertRegionLock(this.platformStore.getDatabaseHandle(), regionConfig);
    this.regions = regionConfig
      ? new RegionService(this.platformStore, regionConfig, (actorId) => {
          this.platformEvents.publish({
            type: "region.updated",
            targetActorIds: [actorId],
            payload: {},
          });
        })
      : undefined;
    this.platformEvents.configureAccessChecks({
      canReadPost: (id,viewer) => this.platformStore.getSocialPostById(id,viewer)!==null,
      quietGroupMessage: (room, viewer, sender, event, blocked) => {
        const data = event.payload as {reason?:string; message?:{message_id?:string}; update_kind?:string};
        const id = data?.message?.message_id;
        if (!blocked) {
          // Replay after an unblock must preserve the original quiet delivery.
          if (!id || !this.platformStore.getDatabaseHandle().prepare(
            "SELECT 1 FROM im_group_quiet WHERE message=? AND viewer=?",
          ).get(id, viewer)) return undefined;
        }
        // Rehydrate for this reader, including on replay and cross-node delivery.
        // Never forward the sender's snapshot of private links or grants.
        if ((blocked && !this.platformStore.isGroupHistory(room, sender)) ||
            !this.platformStore.canActorAccessThreadForSse(room, viewer)) return null;
        if (event.type==="im.thread.updated" && ["new_message","message_edited","message_retracted"].includes(data.reason??"")) {
          return {thread_id:room,reason:data.reason,silent:true};
        }
        if (event.type!=="im.message.created" && event.type!=="im.message.updated") return null;
        if (!id) return null;
        const message=this.platformStore.getMessageByIdForViewer(id,viewer,true);
        if (!message || message.thread_id!==room || message.sender.actor_id!==sender) return null;
        return {thread_id:room,message_id:id,message,update_kind:data.update_kind,silent:true};
      },
      isBlockedBetween: (actorA, actorB) =>
        this.platformStore.isBlockedEitherDirection(actorA, actorB),
      resolveActorIdByHandle: (handle) =>
        this.platformStore.resolveActorByHandle(handle)?.actor_id ?? null,
      canAccessThread: (threadId, actorId) =>
        this.platformStore.canActorAccessThreadForSse(threadId, actorId),
    });
    this.cloudLlmDriver =
      options?.cloudLlmDriver ??
      new CloudLlmDriver({
        ...(options?.cloudLlmFetch !== undefined
          ? { fetchImpl: options.cloudLlmFetch }
          : {}),
      });
    this.platformStore.managedSchedules.driver = this.cloudLlmDriver;
    this.platformStore.assistantConnections.inspect = (owner, device) => {
      const hb = this.runnerHeartbeatsByDevice.get(device);
      if (!hb || this.resolveOwnerKey(hb.owner_principal_id) !== owner) {
        return {online: false, paused: false, inspections: []};
      }
      const paused = hb.paused_locally || this.isSharedWorkstationDesiredPaused(owner);
      // A control-only poll can report a pause, but cannot renew an old probe.
      const recent = Date.now() - Date.parse(hb.last_inspection_at ?? "") <= RUNNER_HEARTBEAT_FRESH_MS;
      const online = (paused || recent) && this.getRunnerDeviceHeartbeatStatus(device, owner).runnerOnline;
      return {online, paused, inspections: hb.runtime_inspections};
    };
    this.cliMemoryService = new CliMemoryService({
      store: this.platformStore,
      events: this.platformEvents,
      getLiveRunnerStatus: (ownerActorId?: string) => {
        const snap = this.getLiveRunnerStatusSnapshot(ownerActorId);
        return {
          runnerOnline: snap.runnerOnline,
          inspections: snap.inspections,
        };
      },
    });
    this.botOrchestrator = new BotOrchestrator({
      store: this.platformStore,
      events: this.platformEvents,
      cloudLlmDriver: this.cloudLlmDriver,
      campActivityTracker: this.campActivityTracker,
      cliMemoryService: this.cliMemoryService,
      getLiveRunnerStatus: (ownerActorId, deviceId) => {
        if (!deviceId) return this.getLiveRunnerStatusSnapshot(ownerActorId);
        const snapshot = this.platformStore.assistantConnections.inspect(ownerActorId ?? "", deviceId);
        return {
          runnerOnline: snapshot.online && !snapshot.paused,
          inspections: snapshot.inspections, activeWorkspaceRoots: [],
        };
      },
      ...(options?.defaultSourceProjectDir !== undefined
        ? { defaultSourceProjectDir: options.defaultSourceProjectDir }
        : {}),
    });
    this.platformStore.configureA2ARuntimeHooks({
      resolveSessionActorId: ({ bearerToken, headers }) => {
        if (bearerToken) {
          return (
            this.platformStore.resolveActorBySessionToken(bearerToken)
              ?.actor_id ?? null
          );
        }
        if (this.allowDevImpersonation) {
          const devHandle = headers["x-actor-handle"]?.trim();
          if (devHandle) {
            return (
              this.platformStore.resolveActorByHandle(devHandle)?.actor_id ??
              null
            );
          }
        }
        return null;
      },
      isRunnerOnlineForOwner: (ownerActorId, oarRuntimeFamily) => {
        const snap = this.getLiveRunnerStatusSnapshot(ownerActorId);
        if (!snap.runnerOnline) {
          return false;
        }
        if (!oarRuntimeFamily || snap.inspections.length === 0) {
          return true;
        }
        const connectorId = `oar-${oarRuntimeFamily}-local`;
        const matched = snap.inspections.find(
          (i) => i.connector_id === connectorId,
        );
        return matched ? matched.state === "available" : true;
      },
      publishEvent: (ev) => {
        this.platformEvents.publish({
          type: "workspace.task.updated",
          actorHandle: ev.actorHandle,
          targetActorIds: ev.targetActorIds
            ? Object.freeze([...ev.targetActorIds])
            : null,
          payload: Object.freeze({
            a2a_event_type: ev.type,
            ...ev.payload,
          }),
        });
      },
      getCliMemoryPrivateText: (ownerActorId) =>
        this.cliMemoryService.getMemoryContextExcerptForOwner(
          ownerActorId,
          200_000,
        ),
      ...(options?.cloudSyncFetch !== undefined
        ? { fetchImpl: options.cloudSyncFetch }
        : {}),
      ...(this.billingWebhookSecret !== null
        ? { settlementWebhookSecret: this.billingWebhookSecret }
        : {}),
    });
    this.defaultBrowserPrincipalId =
      this.allowDevImpersonation && options?.defaultBrowserPrincipalId
        ? options.defaultBrowserPrincipalId
        : undefined;
    this.webPublicDir = path.resolve(
      options?.webPublicDir ?? DEFAULT_WEB_PUBLIC_DIR,
    );
    this.webClientDir = path.resolve(
      options?.webClientDir ?? DEFAULT_WEB_CLIENT_DIR,
    );

    if (options?.cleanWorkspaceBootstrap) {
      this.policy.registerPrincipal({
        principal_id: "pr_alice",
        principal_kind: "human",
        handle: "alice",
        account_id: "acc_alice",
        owner_principal_id: null,
        managed_organization_id: null,
      });
    }

    if (options?.devBootstrapDeviceCredential) {
      this.devBootstrapDeviceId = options.devBootstrapDeviceCredential.device_id;
      this.dataPlane.registerBootstrapDeviceControlCredential(
        options.devBootstrapDeviceCredential,
      );
      this.isSharedLocalWorkstationRunner =
        this.allowDevImpersonation ||
        options.shareBootstrapDeviceOnLocalWorkstation === true;
    } else {
      this.devBootstrapDeviceId = null;
      this.isSharedLocalWorkstationRunner = false;
    }

    // Ensure direct server-side device revocations via `dataPlane.revokeDeviceControlCredential`
    // ALSO persist `revoked_at` in SQLite and reconcile orphan active jobs (`r07_a` #7).
    this.rawRevokeDataPlaneDevice =
      this.dataPlane.revokeDeviceControlCredential.bind(this.dataPlane);
    this.dataPlane.revokeDeviceControlCredential = (
      deviceId: string,
      revokedAtIso?: string,
    ): number => {
      const count = this.rawRevokeDataPlaneDevice(deviceId, revokedAtIso);
      try {
        this.reconcileRevokedRunnerDevice(
          deviceId,
          "device_credential_revoked",
        );
      } catch {
        // Best-effort reconciliation if store already closed
      }
      return count;
    };

    if (options?.postgres && !options.platformStore) {
      // Finish schema changes and RLS installation before accepting traffic.
      botRankFor(this.platformStore);
      this.postgresTasks=new PostgresTasks(options.postgres);
    }

    // Sweep expired Runner job leases immediately on startup (`r07_a` #1)
    try {
      this.runMaintenanceSweep();
    } catch {
      // Isolate startup maintenance errors
    }

    this.regions?.start();
    this.scheduleRunnerTimer = setInterval(() => {
      if (this.scheduleTickInFlight) {
        return;
      }
      this.scheduleTickInFlight = true;
      void this.tickDueBotSchedules()
        .catch(() => {
          // Isolate background schedule tick errors from HTTP gateway lifecycle
        })
        .finally(() => {
          this.scheduleTickInFlight = false;
        });
    }, 15_000);
    this.scheduleRunnerTimer.unref();

    const maintenanceIntervalMs = Math.max(
      250,
      Math.trunc(
        options?.maintenanceIntervalMs ?? DEFAULT_MAINTENANCE_INTERVAL_MS,
      ),
    );
    this.maintenanceTimer = setInterval(() => {
      try {
        this.runMaintenanceSweep();
        void this.postgresTasks?.cleanup().catch((err:unknown)=>{
          // Closing a gateway cancels outstanding pool checkouts.
          if(!this.gatewayClosed){
            const code=(err as {code?:string})?.code;
            process.emitWarning("PostgreSQL expiry sweep failed ("+(code??"pool unavailable")+")");
          }
        });
      } catch {
        // Isolate background maintenance tick errors from HTTP gateway lifecycle
      }
    }, maintenanceIntervalMs);
    this.maintenanceTimer.unref();
  }

  private publishReconciledRunnerJobs(
    reconciled: readonly {
      readonly job: { readonly bot_handle: string };
      readonly task: WorkspaceTaskView | null;
      readonly message: PlatformMessageView | null;
      readonly memberActorIds: readonly string[] | null;
    }[],
    action: string,
  ): void {
    for (const item of reconciled) {
      if (item.message) {
        this.platformEvents.publish({
          type: "im.message.updated",
          actorHandle: item.job.bot_handle,
          targetActorIds: item.memberActorIds,
          payload: Object.freeze({
            thread_id: item.message.thread_id,
            message_id: item.message.message_id,
            update_kind: "stream_error",
            message: item.message,
            streaming_state: "error",
          }),
        });
      }
      if (item.task) {
        this.platformEvents.publish({
          type: "workspace.task.updated",
          actorHandle: item.job.bot_handle,
          targetActorIds: item.memberActorIds,
          payload: Object.freeze({
            action,
            task: item.task,
          }),
        });
      }
    }
  }

  private reconcileRevokedRunnerDevice(
    deviceId: string,
    reason: string,
  ): {
    readonly revoked: boolean;
    readonly device_id: string;
    readonly owner_actor_id: string | null;
    readonly reconciled_job_ids: readonly string[];
  } {
    const trimmed = deviceId.trim();
    const prevHb = this.runnerHeartbeatsByDevice.get(trimmed);
    this.runnerHeartbeatsByDevice.delete(trimmed);
    for (const [ownerKey, hb] of this.runnerHeartbeatsByOwner.entries()) {
      if (hb.device_id === trimmed) {
        this.runnerHeartbeatsByOwner.delete(ownerKey);
      }
    }

    const storeRes = this.platformStore.revokePairedDeviceCredential({
      deviceId: trimmed,
      reason,
    });
    this.platformStore.assistantConnections.unpaired(trimmed);
    this.publishReconciledRunnerJobs(
      storeRes.reconciled_jobs,
      "verification_required",
    );

    const ownerActorId =
      storeRes.owner_actor_id ??
      (prevHb ? this.resolveOwnerKey(prevHb.owner_principal_id) : null);
    if (ownerActorId) {
      this.publishRunnerStatusEvent(ownerActorId, null, {
        reason: "device_revoked",
        revoked_device_id: trimmed,
      });
    }

    return Object.freeze({
      revoked: storeRes.revoked,
      device_id: trimmed,
      owner_actor_id: ownerActorId,
      reconciled_job_ids: Object.freeze(
        storeRes.reconciled_jobs.map((r) => r.job.job_id),
      ),
    });
  }

  revokeRunnerDevice(
    deviceId: string,
    reason = "runner_device_revoked",
  ): {
    readonly revoked: boolean;
    readonly device_id: string;
    readonly owner_actor_id: string | null;
    readonly reconciled_job_ids: readonly string[];
  } {
    this.rawRevokeDataPlaneDevice(deviceId);
    return this.reconcileRevokedRunnerDevice(deviceId, reason);
  }

  /**
   * Marks a staging manifest as promoted to a formal artifact so TTL cleanup preserves it.
   */
  promoteStagingManifest(manifestId: string): boolean {
    const meta = this.stagingManifestMeta.get(manifestId);
    if (!meta) {
      return false;
    }
    meta.promoted = true;
    return true;
  }

  /**
   * Removes expired unpromoted staging manifests and any unreferenced uploaded blobs (`r07_c` #4).
   */
  pruneExpiredStagingArtifacts(nowMs = Date.now()): {
    readonly removed_manifests: number;
    readonly removed_artifacts: number;
  } {
    let removedManifests = 0;
    for (const [manifestId, meta] of this.stagingManifestMeta.entries()) {
      if (!meta.promoted && meta.expiresAtMs <= nowMs) {
        this.stagingManifestMeta.delete(manifestId);
        this.stagingManifests.delete(manifestId);
        removedManifests += 1;
      }
    }

    // Also enforce bounded staging capacity (evicting oldest unpromoted manifests first)
    if (this.stagingManifests.size > DEFAULT_MAX_STAGING_MANIFESTS) {
      for (const [manifestId, meta] of this.stagingManifestMeta.entries()) {
        if (this.stagingManifests.size <= DEFAULT_MAX_STAGING_MANIFESTS) {
          break;
        }
        if (!meta.promoted) {
          this.stagingManifestMeta.delete(manifestId);
          this.stagingManifests.delete(manifestId);
          removedManifests += 1;
        }
      }
    }

    let removedArtifacts = 0;
    if (removedManifests > 0 || this.uploadedArtifacts.size > 0) {
      const referencedKeys = new Set<string>();
      for (const meta of this.stagingManifestMeta.values()) {
        for (const key of meta.storageKeys) {
          referencedKeys.add(key);
        }
      }
      for (const storageKey of [...this.uploadedArtifacts.keys()]) {
        if (!referencedKeys.has(storageKey)) {
          this.uploadedArtifacts.delete(storageKey);
          removedArtifacts += 1;
        }
      }
    }

    return Object.freeze({
      removed_manifests: removedManifests,
      removed_artifacts: removedArtifacts,
    });
  }

  private deleteStaticAssetCacheEntry(candidate: string): void {
    const prev = this.staticAssetCache.get(candidate);
    if (!prev) {
      return;
    }
    this.staticAssetCache.delete(candidate);
    this.staticAssetCacheBytes = Math.max(
      0,
      this.staticAssetCacheBytes - prev.totalBytes,
    );
  }

  private setStaticAssetCacheEntry(
    candidate: string,
    entry: {
      readonly mtimeMs: number;
      readonly size: number;
      readonly totalBytes: number;
      readonly raw: Buffer;
      readonly rawEtag: string;
      readonly gzip: Buffer | null;
      readonly gzipEtag: string | null;
    },
  ): void {
    this.deleteStaticAssetCacheEntry(candidate);
    if (entry.totalBytes > STATIC_ASSET_CACHE_MAX_BYTES) {
      return;
    }
    while (
      this.staticAssetCache.size >= STATIC_ASSET_CACHE_MAX_ENTRIES ||
      (this.staticAssetCacheBytes + entry.totalBytes >
        STATIC_ASSET_CACHE_MAX_BYTES &&
        this.staticAssetCache.size > 0)
    ) {
      const oldestKey = this.staticAssetCache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.deleteStaticAssetCacheEntry(oldestKey);
    }
    this.staticAssetCache.set(candidate, entry);
    this.staticAssetCacheBytes += entry.totalBytes;
  }

  private pruneInvalidStaticAssets(): number {
    let removed = 0;
    for (const [filePath, entry] of [...this.staticAssetCache.entries()]) {
      try {
        const st = fs.statSync(filePath);
        if (
          !st.isFile() ||
          st.mtimeMs !== entry.mtimeMs ||
          st.size !== entry.size
        ) {
          this.deleteStaticAssetCacheEntry(filePath);
          removed += 1;
        }
      } catch {
        this.deleteStaticAssetCacheEntry(filePath);
        removed += 1;
      }
    }
    return removed;
  }

  private reconcileRunnerHeartbeatOwners(nowMs: number): void {
    const freshestByOwnerKey = new Map<string, RunnerHeartbeatSnapshot>();
    for (const hb of this.runnerHeartbeatsByDevice.values()) {
      const hbMs = Date.parse(hb.last_heartbeat_at);
      if (!Number.isFinite(hbMs) || nowMs - hbMs > RUNNER_HEARTBEAT_FRESH_MS) {
        continue;
      }
      const keys = new Set<string>([
        hb.owner_principal_id,
        this.resolveOwnerKey(hb.owner_principal_id),
      ]);
      for (const key of keys) {
        const current = freshestByOwnerKey.get(key);
        if (
          !current ||
          Date.parse(hb.last_heartbeat_at) >= Date.parse(current.last_heartbeat_at)
        ) {
          freshestByOwnerKey.set(key, hb);
        }
      }
    }
    for (const [ownerKey, hb] of [...this.runnerHeartbeatsByOwner.entries()]) {
      const activeDevice = this.runnerHeartbeatsByDevice.get(hb.device_id);
      const hbMs = Date.parse(hb.last_heartbeat_at);
      const isExpired =
        !activeDevice ||
        !Number.isFinite(hbMs) ||
        nowMs - hbMs > RUNNER_HEARTBEAT_FRESH_MS;
      if (isExpired) {
        const replacement = freshestByOwnerKey.get(ownerKey);
        if (replacement) {
          this.runnerHeartbeatsByOwner.set(ownerKey, replacement);
        } else {
          this.runnerHeartbeatsByOwner.delete(ownerKey);
        }
      }
    }
  }

  private recordRunnerHeartbeatSnapshot(
    snapshot: RunnerHeartbeatSnapshot,
    ownerKey: string,
  ): void {
    this.runnerHeartbeatsByDevice.delete(snapshot.device_id);
    this.runnerHeartbeatsByDevice.set(snapshot.device_id, snapshot);
    this.runnerHeartbeatsByOwner.set(snapshot.owner_principal_id, snapshot);
    this.runnerHeartbeatsByOwner.set(ownerKey, snapshot);
    if (this.runnerHeartbeatsByDevice.size > RUNNER_HEARTBEAT_CACHE_MAX_DEVICES) {
      while (
        this.runnerHeartbeatsByDevice.size > RUNNER_HEARTBEAT_CACHE_MAX_DEVICES
      ) {
        const oldestDeviceId = this.runnerHeartbeatsByDevice.keys().next().value;
        if (oldestDeviceId === undefined) {
          break;
        }
        this.runnerHeartbeatsByDevice.delete(oldestDeviceId);
      }
      this.reconcileRunnerHeartbeatOwners(Date.now());
    }
  }

  private pruneExpiredRunnerHeartbeats(nowMs: number): number {
    let pruned = 0;
    for (const [deviceId, hb] of [...this.runnerHeartbeatsByDevice.entries()]) {
      const hbMs = Date.parse(hb.last_heartbeat_at);
      if (!Number.isFinite(hbMs) || nowMs - hbMs > RUNNER_HEARTBEAT_FRESH_MS) {
        this.runnerHeartbeatsByDevice.delete(deviceId);
        pruned += 1;
      }
    }
    while (
      this.runnerHeartbeatsByDevice.size > RUNNER_HEARTBEAT_CACHE_MAX_DEVICES
    ) {
      const oldestDeviceId = this.runnerHeartbeatsByDevice.keys().next().value;
      if (oldestDeviceId === undefined) {
        break;
      }
      this.runnerHeartbeatsByDevice.delete(oldestDeviceId);
      pruned += 1;
    }
    this.reconcileRunnerHeartbeatOwners(nowMs);
    return pruned;
  }

  /**
   * Runs one periodic maintenance pass: expired Runner job lease sweep (`r07_a` #1),
   * SQLite TTL cleanup (`r07_c` #3), in-memory idempotency pruning (`r07_c` #5),
   * staging artifact GC (`r07_c` #4), pair-exchange rate-limiter bucket pruning,
   * expired Runner heartbeat pruning (`r09_b` #5), and deleted static asset cache eviction (`r09_b` #4).
   */
  runMaintenanceSweep(nowMs = Date.now()): {
    readonly expired_runner_jobs: number;
    readonly ttl_cleanup: {
      readonly deleted_sessions: number;
      readonly expired_pair_codes_marked: number;
      readonly deleted_pair_codes: number;
      readonly deleted_idempotency_keys: number;
      readonly deleted_task_grants: number;
    };
    readonly pruned_idempotency_entries: number;
    readonly pruned_staging_manifests: number;
    readonly pruned_staging_artifacts: number;
    readonly pruned_runner_heartbeats: number;
    readonly pruned_static_assets: number;
  } {
    const expiredJobs = this.platformStore.sweepExpiredRunnerJobLeases(nowMs);
    this.botOrchestrator.reconcileReviews();
    if (expiredJobs.length > 0) {
      this.publishReconciledRunnerJobs(expiredJobs, "verification_required");
    }
    const ttlCleanup = this.platformStore.runTtlCleanup({ nowMs });
    const prunedIdem = this.idempotency.pruneExpired(nowMs);
    const prunedStaging = this.pruneExpiredStagingArtifacts(nowMs);
    this.pruneExpiredPairExchangeRateLimits(nowMs);
    const prunedHeartbeats = this.pruneExpiredRunnerHeartbeats(nowMs);
    const prunedStaticAssets = this.pruneInvalidStaticAssets();
    collaborationFor(this.platformStore).advanceDue();
    tickMobileNotifications(this.platformStore);
    sweepMemorySync(this.platformStore.getDatabaseHandle(),nowMs);
    // Upgrade existing SQLite conversations before reading their grant deadlines.
    if (table(this.platformStore.getDatabaseHandle(), "br_intents")) botRankFor(this.platformStore);
    // The host enables its inbox immediately after constructing the gateway.
    // Resolve the selected main agent only after that synchronous setup. A
    // lone, unselected runner would otherwise invalidate the built-in grant.
    void Promise.resolve().then(()=>{
      if (!this.gatewayClosed) return sweepPrechats(this.platformStore,nowMs,this.cloudLlmDriver);
    }).catch(()=>{
      if (!this.gatewayClosed) process.emitWarning("BotRank pending conversation sweep failed");
    });

    return Object.freeze({
      expired_runner_jobs: expiredJobs.length,
      ttl_cleanup: ttlCleanup,
      pruned_idempotency_entries: prunedIdem,
      pruned_staging_manifests: prunedStaging.removed_manifests,
      pruned_staging_artifacts: prunedStaging.removed_artifacts,
      pruned_runner_heartbeats: prunedHeartbeats,
      pruned_static_assets: prunedStaticAssets,
    });
  }

  async tickDueBotSchedules(nowMs?: number): Promise<number> {
    const run = async () => {
      const legacy = await this.botOrchestrator.runDueSchedulesWithMemoryPulses(nowMs);
      const failures: unknown[] = [];
      const now = nowMs ?? Date.now();
      try {
        if (table(this.platformStore.getDatabaseHandle(), "br_intents")) {
          botRankFor(this.platformStore).sweep(now);
        }
      } catch (error) { failures.push(error); }
      // Deliver due reminders before waiting for a model or a paired device.
      const notices = this.deliverDueNotices(now, failures);
      if (this.platformStore.inbox.enabled) {
        try { botRankFor(this.platformStore).introductions.tick(now); }
        catch (error) { failures.push(error); }
      }
      const managed = await this.platformStore.managedSchedules.tick(now);
      if (failures.length) throw new AggregateError(failures, "Private delivery failed");
      return legacy.scheduleRuns.length + legacy.memoryPulsesEnqueued + notices + managed;
    };
    return this.postgresTasks ? (await this.postgresTasks.coordinate("schedules", run)) ?? 0 : run();
  }

  private deliverDueNotices(nowMs: number, failures: unknown[]): number {
    let count = 0;
    for(const owner of this.platformStore.notices.owners()){
      let ids:string[];
      try { ids=this.platformStore.deliverPrivateNotices(owner,nowMs); }
      catch(error){ failures.push(error); continue; }
      count+=ids.length;
      for(const id of ids){
        const message=this.platformStore.getMessageById(id);
        if(!message)continue;
        const threadId=message.thread_id;
        this.platformEvents.publish({type:"im.message.created",actorHandle:message.sender.handle,
          senderActorId:message.sender.actor_id,threadId,targetActorIds:[owner],
          payload:{thread_id:threadId,message},transformForSubscriber:viewer=>{
            const current=viewer===owner && this.platformStore.getMessageByIdForViewer(id,viewer);
            return current?{thread_id:threadId,message:current}:null;
          }});
      }
    }
    return count;
  }

  close(): void {
    this.gatewayClosed = true;
    void this.postgresTasks?.close();
    if (this.scheduleRunnerTimer !== null) {
      clearInterval(this.scheduleRunnerTimer);
      this.scheduleRunnerTimer = null;
    }
    if (this.maintenanceTimer !== null) {
      clearInterval(this.maintenanceTimer);
      this.maintenanceTimer = null;
    }
    if (this.eventLoopHistogram !== null) {
      try {
        this.eventLoopHistogram.disable();
      } catch {
        // Ignore histogram cleanup error
      }
      this.eventLoopHistogram = null;
    }
    stopMobileNotifications(this.platformStore);
    closeCollaboration(this.platformStore);
    this.regions?.close();
    this.campActivityTracker.close();
    this.platformEvents.close();
    try {
      this.platformStore.close();
    } catch {
      // Ignore already-closed platform SQLite DB
    }
    try {
      this.searchEngine.close();
    } catch {
      // Ignore already-closed search SQLite DB
    }
  }

  /** Await before replacing a database, dropping a schema or terminating a CLI. */
  async closeAndDrain():Promise<void> {
    this.close();
    await this.postgresTasks?.close();
  }

  private resolveOwnerKey(ownerActorOrPrincipalId: string): string {
    return this.platformStore.resolveRunnerOwnerActorId(ownerActorOrPrincipalId);
  }

  private enqueueRunnerControlDirective(
    ownerKey: string,
    directive: RunnerControlDirective,
  ): void {
    let queue = this.pendingRunnerDirectivesByOwner.get(ownerKey);
    if (!queue) {
      queue = [];
      this.pendingRunnerDirectivesByOwner.set(ownerKey, queue);
    }
    if (directive === "pause") {
      for (let i = queue.length - 1; i >= 0; i -= 1) {
        if (queue[i] === "resume") {
          queue.splice(i, 1);
        }
      }
    } else if (directive === "resume") {
      for (let i = queue.length - 1; i >= 0; i -= 1) {
        if (queue[i] === "pause") {
          queue.splice(i, 1);
        }
      }
    }
    if (!queue.includes(directive)) {
      queue.push(directive);
    }
  }

  private drainRunnerControlDirectives(
    ownerKey: string,
  ): readonly RunnerControlDirective[] {
    const queue = this.pendingRunnerDirectivesByOwner.get(ownerKey);
    if (!queue || queue.length === 0) {
      return Object.freeze([]);
    }
    const out = Object.freeze([...queue]);
    queue.length = 0;
    return out;
  }

  private getLatestRunnerHeartbeatEntry(ownerActorId?: string): {
    readonly latest: RunnerHeartbeatSnapshot | undefined;
    readonly isFresh: boolean;
  } {
    const targetOwnerKey = ownerActorId
      ? this.resolveOwnerKey(ownerActorId)
      : null;
    const candidates = [...this.runnerHeartbeatsByDevice.values()].filter(
      (hb) =>
        targetOwnerKey === null ||
        this.resolveOwnerKey(hb.owner_principal_id) === targetOwnerKey,
    );
    const latest = candidates.sort(
      (a, b) => Date.parse(b.last_heartbeat_at) - Date.parse(a.last_heartbeat_at),
    )[0];
    const isFresh =
      latest !== undefined &&
      Date.now() - Date.parse(latest.last_heartbeat_at) <=
        RUNNER_HEARTBEAT_FRESH_MS;
    return { latest, isFresh };
  }

  /**
   * Per-device heartbeat freshness check (`r07_a` #5):
   * When `deviceId` is specified, checks ONLY that exact device's heartbeat so another
   * online device on the same account is NEVER attributed to a silent claiming device.
   */
  private getRunnerDeviceHeartbeatStatus(
    deviceId: string | null,
    ownerActorId?: string,
  ): {
    readonly runnerOnline: boolean;
    readonly lastHeartbeatAt: string | null;
  } {
    if (deviceId !== null && deviceId.trim().length > 0) {
      const hb = this.runnerHeartbeatsByDevice.get(deviceId.trim());
      if (!hb) {
        return Object.freeze({ runnerOnline: false, lastHeartbeatAt: null });
      }
      const isFresh =
        Date.now() - Date.parse(hb.last_heartbeat_at) <=
        RUNNER_HEARTBEAT_FRESH_MS;
      return Object.freeze({
        runnerOnline: isFresh,
        lastHeartbeatAt: hb.last_heartbeat_at,
      });
    }
    const { latest, isFresh } = this.getLatestRunnerHeartbeatEntry(ownerActorId);
    return Object.freeze({
      runnerOnline: isFresh && latest !== undefined,
      lastHeartbeatAt: latest?.last_heartbeat_at ?? null,
    });
  }

  private pruneExpiredPairExchangeRateLimits(nowMs: number): void {
    const cutoff = nowMs - PAIR_EXCHANGE_RATE_LIMIT_WINDOW_MS;
    for (const [key, bucket] of this.pairExchangeFailures.entries()) {
      bucket.failures = bucket.failures.filter((ts) => ts > cutoff);
      if (bucket.failures.length === 0) {
        this.pairExchangeFailures.delete(key);
      }
    }
  }

  private checkPairExchangeRateLimit(
    keys: readonly string[],
    nowMs: number,
  ): { readonly limited: boolean; readonly retryAfterSeconds: number } {
    const cutoff = nowMs - PAIR_EXCHANGE_RATE_LIMIT_WINDOW_MS;
    let maxRetryAfterSec = 0;
    for (const key of keys) {
      const bucket = this.pairExchangeFailures.get(key);
      if (!bucket) {
        continue;
      }
      bucket.failures = bucket.failures.filter((ts) => ts > cutoff);
      if (bucket.failures.length === 0) {
        this.pairExchangeFailures.delete(key);
        continue;
      }
      if (bucket.failures.length >= PAIR_EXCHANGE_RATE_LIMIT_MAX_FAILURES) {
        const oldest = bucket.failures[0] ?? nowMs;
        const retrySec = Math.max(
          1,
          Math.ceil((oldest + PAIR_EXCHANGE_RATE_LIMIT_WINDOW_MS - nowMs) / 1000),
        );
        if (retrySec > maxRetryAfterSec) {
          maxRetryAfterSec = retrySec;
        }
      }
    }
    return {
      limited: maxRetryAfterSec > 0,
      retryAfterSeconds: maxRetryAfterSec,
    };
  }

  private recordPairExchangeFailure(
    keys: readonly string[],
    nowMs: number,
  ): void {
    const cutoff = nowMs - PAIR_EXCHANGE_RATE_LIMIT_WINDOW_MS;
    for (const key of keys) {
      let bucket = this.pairExchangeFailures.get(key);
      if (bucket) {
        bucket.failures = bucket.failures.filter((ts) => ts > cutoff);
        bucket.failures.push(nowMs);
        bucket.lastActiveMs = nowMs;
        // Promote LRU recency
        this.pairExchangeFailures.delete(key);
        this.pairExchangeFailures.set(key, bucket);
        continue;
      }
      if (this.pairExchangeFailures.size >= PAIR_EXCHANGE_RATE_LIMIT_MAX_ENTRIES) {
        this.pruneExpiredPairExchangeRateLimits(nowMs);
      }
      while (
        this.pairExchangeFailures.size >= PAIR_EXCHANGE_RATE_LIMIT_MAX_ENTRIES
      ) {
        const oldestKey = this.pairExchangeFailures.keys().next().value;
        if (oldestKey === undefined) {
          break;
        }
        this.pairExchangeFailures.delete(oldestKey);
      }
      bucket = { failures: [nowMs], lastActiveMs: nowMs };
      this.pairExchangeFailures.set(key, bucket);
    }
  }

  private static readonly SHARED_WORKSTATION_RUNNER_KEY =
    "__shared_local_workstation_runner__";

  private isUsingSharedWorkstationBootstrapRunner(ownerKey: string | null): boolean {
    if (
      !this.isSharedLocalWorkstationRunner ||
      this.devBootstrapDeviceId === null
    ) {
      return false;
    }
    if (ownerKey === null) {
      return true;
    }
    const { latest, isFresh } = this.getLatestRunnerHeartbeatEntry(ownerKey);
    if (
      isFresh &&
      latest !== undefined &&
      latest.device_id !== this.devBootstrapDeviceId
    ) {
      return false;
    }
    return true;
  }

  private isSharedWorkstationDesiredPaused(ownerKey: string | null): boolean {
    if (
      ownerKey !== null &&
      this.desiredRunnerPausedByOwner.get(ownerKey) === true
    ) {
      return true;
    }
    if (this.isUsingSharedWorkstationBootstrapRunner(ownerKey)) {
      return (
        this.desiredRunnerPausedByOwner.get(
          BotCampApiGateway.SHARED_WORKSTATION_RUNNER_KEY,
        ) === true
      );
    }
    return false;
  }

  private drainEffectiveRunnerControlDirectives(
    ownerKey: string,
    isSharedBootstrapDevice: boolean,
  ): readonly RunnerControlDirective[] {
    const ownDirectives = this.drainRunnerControlDirectives(ownerKey);
    if (!isSharedBootstrapDevice) {
      return ownDirectives;
    }
    const sharedDirectives = this.drainRunnerControlDirectives(
      BotCampApiGateway.SHARED_WORKSTATION_RUNNER_KEY,
    );
    if (sharedDirectives.length === 0) {
      return ownDirectives;
    }
    if (ownDirectives.length === 0) {
      return sharedDirectives;
    }
    const merged: RunnerControlDirective[] = [...ownDirectives];
    for (const dir of sharedDirectives) {
      if (!merged.includes(dir)) {
        merged.push(dir);
      }
    }
    return Object.freeze(merged);
  }

  private getPlatformRunnerStatus(
    ownerActorId?: string,
  ): PlatformRunnerStatusView {
    const ownerKey = ownerActorId ? this.resolveOwnerKey(ownerActorId) : null;
    const { latest, isFresh } = this.getLatestRunnerHeartbeatEntry(
      ownerKey ?? undefined,
    );
    const connected = isFresh && latest !== undefined;
    const desiredPaused = this.isSharedWorkstationDesiredPaused(ownerKey);
    const paused = desiredPaused || (connected && latest.paused_locally === true);

    // Local workstation / single-host convenience (ONLY when explicit devBootstrapDeviceCredential is active
    // on loopback/desktop workstation; NEVER exposes another user's workspace roots or jobs!):
    if (
      !connected &&
      ownerKey !== null &&
      this.isSharedLocalWorkstationRunner &&
      this.devBootstrapDeviceId !== null
    ) {
      const devHb = this.runnerHeartbeatsByDevice.get(this.devBootstrapDeviceId);
      const devFresh =
        devHb !== undefined &&
        Date.now() - Date.parse(devHb.last_heartbeat_at) <=
          RUNNER_HEARTBEAT_FRESH_MS;
      if (devFresh && devHb) {
        return Object.freeze({
          runner_online: true,
          device_id: devHb.device_id,
          paused: desiredPaused || devHb.paused_locally === true,
          last_heartbeat_at: devHb.last_heartbeat_at,
          active_workspace_roots: Object.freeze([]),
          active_jobs: this.platformStore.listActiveRunnerBotJobs(ownerKey),
          local_oar_runtimes: devHb.runtime_inspections,
          storage_backend: this.platformStore.getStorageBackendMetadata(),
        });
      }
    }

    return Object.freeze({
      runner_online: connected,
      device_id: connected ? latest.device_id : (latest?.device_id ?? null),
      paused,
      last_heartbeat_at: latest?.last_heartbeat_at ?? null,
      active_workspace_roots: latest
        ? latest.active_workspace_roots
        : Object.freeze([]),
      active_jobs:
        ownerKey !== null
          ? this.platformStore.listActiveRunnerBotJobs(ownerKey)
          : Object.freeze([]),
      local_oar_runtimes: latest ? latest.runtime_inspections : Object.freeze([]),
      storage_backend: this.platformStore.getStorageBackendMetadata(),
    });
  }

  private publishRunnerStatusEvent(
    ownerKey: string,
    actorHandle: string | null,
    extra?: Readonly<Record<string, unknown>>,
  ): PlatformRunnerStatusView {
    const status = this.getPlatformRunnerStatus(ownerKey);
    this.platformEvents.publish({
      type: "runner.status.updated",
      actorHandle,
      targetActorIds: Object.freeze([ownerKey]),
      payload: Object.freeze({
        device_id: status.device_id,
        paused: status.paused,
        paused_locally: status.paused,
        runner_connected: status.runner_online,
        runner_online: status.runner_online && !status.paused,
        active_workspace_roots: status.active_workspace_roots,
        active_jobs: status.active_jobs,
        runtime_inspections: status.local_oar_runtimes,
        last_heartbeat_at: status.last_heartbeat_at,
        ...(extra ?? {}),
      }),
    });
    return status;
  }

  private controlPlatformRunner(params: {
    readonly action: RunnerControlDirective;
    readonly deviceId?: string;
    readonly reason?: string;
    readonly actorHandle: string;
    readonly actorId: string;
  }): PlatformRunnerControlResult {
    const { action, reason, actorHandle, actorId } = params;
    const ownerKey = this.resolveOwnerKey(actorId);
    const usesSharedWorkstationRunner =
      this.isUsingSharedWorkstationBootstrapRunner(ownerKey);

    if (action === "pause") {
      this.desiredRunnerPausedByOwner.set(ownerKey, true);
      this.enqueueRunnerControlDirective(ownerKey, "pause");
      if (usesSharedWorkstationRunner) {
        this.desiredRunnerPausedByOwner.set(
          BotCampApiGateway.SHARED_WORKSTATION_RUNNER_KEY,
          true,
        );
        this.enqueueRunnerControlDirective(
          BotCampApiGateway.SHARED_WORKSTATION_RUNNER_KEY,
          "pause",
        );
      }
      const status = this.publishRunnerStatusEvent(ownerKey, actorHandle, {
        control_action: "pause",
      });
      return Object.freeze({
        ok: true,
        action: "pause",
        paused: true,
        runner_status: status,
      });
    }

    if (action === "resume") {
      this.desiredRunnerPausedByOwner.set(ownerKey, false);
      if (usesSharedWorkstationRunner) {
        this.desiredRunnerPausedByOwner.set(
          BotCampApiGateway.SHARED_WORKSTATION_RUNNER_KEY,
          false,
        );
      }
      // Clear cached local pause flag ONLY on devices owned by `ownerKey` (or shared workstation bootstrap device)!
      for (const [devId, hb] of this.runnerHeartbeatsByDevice.entries()) {
        if (
          hb.paused_locally &&
          (this.resolveOwnerKey(hb.owner_principal_id) === ownerKey ||
            (usesSharedWorkstationRunner && devId === this.devBootstrapDeviceId))
        ) {
          const updated = Object.freeze({ ...hb, paused_locally: false });
          this.runnerHeartbeatsByDevice.set(devId, updated);
          this.runnerHeartbeatsByOwner.set(hb.owner_principal_id, updated);
          this.runnerHeartbeatsByOwner.set(ownerKey, updated);
        }
      }
      this.enqueueRunnerControlDirective(ownerKey, "resume");
      if (usesSharedWorkstationRunner) {
        this.enqueueRunnerControlDirective(
          BotCampApiGateway.SHARED_WORKSTATION_RUNNER_KEY,
          "resume",
        );
      }
      const status = this.publishRunnerStatusEvent(ownerKey, actorHandle, {
        control_action: "resume",
      });
      return Object.freeze({
        ok: true,
        action: "resume",
        paused: false,
        runner_status: status,
      });
    }

    if (action === "emergency_stop") {
      // Scope emergency stop strictly to the calling actor's cloud streams & runner jobs!
      const stopRes = this.botOrchestrator.emergencyStopAll(reason, ownerKey);
      this.enqueueRunnerControlDirective(ownerKey, "emergency_stop");
      if (usesSharedWorkstationRunner) {
        this.enqueueRunnerControlDirective(
          BotCampApiGateway.SHARED_WORKSTATION_RUNNER_KEY,
          "emergency_stop",
        );
      }
      const status = this.publishRunnerStatusEvent(ownerKey, actorHandle, {
        control_action: "emergency_stop",
        stopped_job_count: stopRes.stopped_job_count,
        stopped_cloud_count: stopRes.stopped_cloud_count,
      });
      return Object.freeze({
        ok: true,
        action: "emergency_stop",
        paused: status.paused,
        stopped_job_count: stopRes.stopped_job_count,
        stopped_cloud_count: stopRes.stopped_cloud_count,
        runner_status: status,
      });
    }

    // action === "reprobe"
    const queued = params.deviceId
      ? this.platformStore.assistantConnections.reprobe(ownerKey, params.deviceId)
      : this.getPlatformRunnerStatus(ownerKey).runner_online;
    if (queued && !params.deviceId) {
      this.enqueueRunnerControlDirective(ownerKey, "reprobe");
      if (usesSharedWorkstationRunner) {
        this.enqueueRunnerControlDirective(
          BotCampApiGateway.SHARED_WORKSTATION_RUNNER_KEY,
          "reprobe",
        );
      }
    }
    const status = this.publishRunnerStatusEvent(ownerKey, actorHandle, {
      control_action: "reprobe",
      queued,
    });
    return Object.freeze({
      ok: true,
      action: "reprobe",
      paused: status.paused,
      queued,
      runner_status: status,
    });
  }

  private getLiveRunnerStatusSnapshot(
    ownerActorId?: string,
  ): LiveRunnerStatusSnapshot {
    const ownerKey = ownerActorId ? this.resolveOwnerKey(ownerActorId) : null;
    const { latest, isFresh } = this.getLatestRunnerHeartbeatEntry(
      ownerKey ?? undefined,
    );
    const desiredPaused =
      ownerKey !== null
        ? this.isSharedWorkstationDesiredPaused(ownerKey)
        : latest !== undefined
          ? this.isSharedWorkstationDesiredPaused(
              this.resolveOwnerKey(latest.owner_principal_id),
            )
          : false;
    if (
      (!isFresh || latest === undefined) &&
      ownerKey !== null &&
      this.isSharedLocalWorkstationRunner &&
      this.devBootstrapDeviceId !== null
    ) {
      const devHb = this.runnerHeartbeatsByDevice.get(this.devBootstrapDeviceId);
      const devFresh =
        devHb !== undefined &&
        Date.now() - Date.parse(devHb.last_heartbeat_at) <=
          RUNNER_HEARTBEAT_FRESH_MS;
      if (devFresh && devHb) {
        return Object.freeze({
          runnerOnline: !devHb.paused_locally && !desiredPaused,
          inspections: devHb.runtime_inspections,
          activeWorkspaceRoots: Object.freeze([]),
        });
      }
    }
    return Object.freeze({
      runnerOnline:
        isFresh &&
        latest !== undefined &&
        !latest.paused_locally &&
        !desiredPaused,
      inspections: latest ? latest.runtime_inspections : Object.freeze([]),
      activeWorkspaceRoots: latest
        ? latest.active_workspace_roots
        : Object.freeze([]),
    });
  }

  private buildPlatformRouteContext(): PlatformRouteContext {
    const defaultDemoHandle =
      this.allowDevImpersonation && this.defaultBrowserPrincipalId
        ? "alice"
        : null;
    return {
      store: this.platformStore,
      ...(this.regions ? {regions:this.regions} : {}),
      events: this.platformEvents,
      campActivityTracker: this.campActivityTracker,
      orchestrator: this.botOrchestrator,
      cliMemoryService: this.cliMemoryService,
      cloudLlmDriver: this.cloudLlmDriver,
      defaultDemoHandle,
      allowDevImpersonation: this.allowDevImpersonation,
      allowUnsignedSandboxWebhooks: this.allowUnsignedSandboxWebhooks,
      billingWebhookSecret: this.billingWebhookSecret,
      getLiveRuntimeInspections: (ownerActorId?: string) => {
        const snap = this.getLiveRunnerStatusSnapshot(ownerActorId);
        return {
          runnerOnline: snap.runnerOnline,
          inspections: snap.inspections,
        };
      },
      revokeOwnedDevice: id=>this.revokeRunnerDevice(id),
      getRunnerStatus: (ownerActorId?: string) =>
        this.getPlatformRunnerStatus(ownerActorId),
      getRunnerDeviceHeartbeatStatus: (
        deviceId: string | null,
        ownerActorId?: string,
      ) => this.getRunnerDeviceHeartbeatStatus(deviceId, ownerActorId),
      controlRunner: (params) => this.controlPlatformRunner(params),
      onBackupSuccess: (timestampSec) => {
        if (timestampSec > this.lastBackupSuccessTimestampSec) {
          this.lastBackupSuccessTimestampSec = timestampSec;
        }
      },
    };
  }

  private recordHttpMetric(
    method: string,
    pathname: string,
    status: number,
    durationMs: number,
  ): void {
    const safeMethod = normalizeMetricHttpMethod(method);
    const routeGroup = normalizeMetricRouteGroup(pathname);
    const statusClass = normalizeMetricStatusClass(status);
    const reqKey = `${safeMethod}|${routeGroup}|${statusClass}`;
    this.httpRequestsTotal.set(reqKey, (this.httpRequestsTotal.get(reqKey) ?? 0) + 1);
    const safeDuration = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;
    this.httpDurationMsSum.set(
      routeGroup,
      (this.httpDurationMsSum.get(routeGroup) ?? 0) + safeDuration,
    );
    this.httpDurationMsCount.set(
      routeGroup,
      (this.httpDurationMsCount.get(routeGroup) ?? 0) + 1,
    );
  }

  private refreshBlobStoreBytesAsync(blobDir: string): void {
    if (this.gatewayClosed || this.blobBytesRefreshInFlight) {
      return;
    }
    this.blobBytesRefreshInFlight = true;
    void computeDirTotalBytesBoundedAsync(
      blobDir,
      BLOB_BYTES_SCAN_MAX_ENTRIES,
      () => this.gatewayClosed,
    )
      .then((bytes) => {
        if (!this.gatewayClosed) {
          this.blobBytesCache = {
            completedAtMs: Date.now(),
            bytes,
          };
        }
      })
      .catch(() => {
        // Keep last known cached gauge on transient filesystem errors
      })
      .finally(() => {
        this.blobBytesRefreshInFlight = false;
      });
  }

  private getBlobStoreBytesCached(): number {
    const blobDir = this.platformStore.blobStoreDir;
    if (!blobDir) {
      return 0;
    }
    const nowMs = Date.now();
    const needsRefresh =
      this.blobBytesCache === null ||
      nowMs - this.blobBytesCache.completedAtMs >= BLOB_BYTES_CACHE_TTL_MS;
    if (needsRefresh && !this.blobBytesRefreshInFlight && !this.gatewayClosed) {
      this.refreshBlobStoreBytesAsync(blobDir);
    }
    return this.blobBytesCache?.bytes ?? 0;
  }

  private renderPrometheusMetrics(): string {
    const lines: string[] = [];

    lines.push(
      "# HELP botcamp_http_requests_total Total HTTP requests handled by BotCamp API grouped by method, route_group, and status_class.",
    );
    lines.push("# TYPE botcamp_http_requests_total counter");
    for (const [key, count] of [...this.httpRequestsTotal.entries()].sort((a, b) =>
      a[0].localeCompare(b[0]),
    )) {
      const [method, routeGroup, statusClass] = key.split("|");
      lines.push(
        `botcamp_http_requests_total{method="${method}",route_group="${routeGroup}",status_class="${statusClass}"} ${String(count)}`,
      );
    }

    lines.push(
      "# HELP botcamp_http_request_duration_ms HTTP request duration in milliseconds by route_group.",
    );
    lines.push("# TYPE botcamp_http_request_duration_ms summary");
    const durationRouteGroups = [
      ...new Set([
        ...this.httpDurationMsSum.keys(),
        ...this.httpDurationMsCount.keys(),
      ]),
    ].sort((a, b) => a.localeCompare(b));
    for (const routeGroup of durationRouteGroups) {
      const sumMs = this.httpDurationMsSum.get(routeGroup) ?? 0;
      const cnt = this.httpDurationMsCount.get(routeGroup) ?? 0;
      lines.push(
        `botcamp_http_request_duration_ms_sum{route_group="${routeGroup}"} ${sumMs.toFixed(3)}`,
      );
      lines.push(
        `botcamp_http_request_duration_ms_count{route_group="${routeGroup}"} ${String(cnt)}`,
      );
    }

    lines.push(
      "# HELP botcamp_sse_subscribers_active Active realtime SSE subscriber connections.",
    );
    lines.push("# TYPE botcamp_sse_subscribers_active gauge");
    lines.push(
      `botcamp_sse_subscribers_active ${String(this.platformEvents.getSubscriberCount())}`,
    );

    lines.push(
      "# HELP botcamp_sse_dropped_slow_total Total SSE frames dropped due to slow consumer backpressure.",
    );
    lines.push("# TYPE botcamp_sse_dropped_slow_total counter");
    lines.push(
      `botcamp_sse_dropped_slow_total ${String(this.platformEvents.getDroppedSlowCount())}`,
    );

    if (this.regions) {
      const { pending, oldestAgeMs, maxAttempts } = this.regions.relay.backlog();
      // Aggregate only. Never expose peer, project, identity or message contents.
      lines.push(
        "# TYPE botcamp_region_pending gauge",
        `botcamp_region_pending ${pending}`,
        "# TYPE botcamp_region_max_attempts gauge",
        `botcamp_region_max_attempts ${maxAttempts}`,
      );
      if (oldestAgeMs !== null) {
        lines.push("# TYPE botcamp_region_oldest_pending_seconds gauge",
          `botcamp_region_oldest_pending_seconds ${oldestAgeMs / 1000}`);
      }
    }

    let dbBytes = 0;
    let walBytes = 0;
    const handle=this.platformStore.getDatabaseHandle();
    if (isPostgres(handle)) {
      lines.push("# TYPE botcamp_postgres_schema_bytes gauge",`botcamp_postgres_schema_bytes ${postgresSize(handle)}`);
    } else if (this.platformStore.dbPath !== ":memory:") {
      try {
        if (fs.existsSync(this.platformStore.dbPath)) {
          dbBytes = fs.statSync(this.platformStore.dbPath).size;
        }
      } catch {
        dbBytes = 0;
      }
      try {
        const walPath = `${this.platformStore.dbPath}-wal`;
        if (fs.existsSync(walPath)) {
          walBytes = fs.statSync(walPath).size;
        }
      } catch {
        walBytes = 0;
      }
    }

    lines.push("# HELP botcamp_sqlite_db_bytes Primary SQLite database file size in bytes.");
    lines.push("# TYPE botcamp_sqlite_db_bytes gauge");
    lines.push(`botcamp_sqlite_db_bytes ${String(dbBytes)}`);

    lines.push("# HELP botcamp_sqlite_wal_bytes SQLite WAL file size in bytes.");
    lines.push("# TYPE botcamp_sqlite_wal_bytes gauge");
    lines.push(`botcamp_sqlite_wal_bytes ${String(walBytes)}`);

    lines.push(
      "# HELP botcamp_blob_store_bytes Total bytes stored in the content-addressed filesystem blob store.",
    );
    lines.push("# TYPE botcamp_blob_store_bytes gauge");
    lines.push(`botcamp_blob_store_bytes ${String(this.getBlobStoreBytesCached())}`);

    lines.push("# HELP botcamp_process_rss_bytes Node.js resident set size in bytes.");
    lines.push("# TYPE botcamp_process_rss_bytes gauge");
    lines.push(`botcamp_process_rss_bytes ${String(process.memoryUsage().rss)}`);

    const lagMs =
      this.eventLoopHistogram !== null && Number.isFinite(this.eventLoopHistogram.mean)
        ? Math.max(0, this.eventLoopHistogram.mean / 1_000_000)
        : 0;
    lines.push("# HELP botcamp_eventloop_lag_ms Mean Node.js event loop delay in milliseconds.");
    lines.push("# TYPE botcamp_eventloop_lag_ms gauge");
    lines.push(`botcamp_eventloop_lag_ms ${lagMs.toFixed(3)}`);

    const lastBackupSec = Math.max(
      this.lastBackupSuccessTimestampSec,
      this.platformStore.getLastBackupSuccessTimestampSeconds(),
    );
    lines.push(
      "# HELP botcamp_backup_last_success_timestamp_seconds Unix timestamp of the last successful SQLite backup.",
    );
    lines.push("# TYPE botcamp_backup_last_success_timestamp_seconds gauge");
    lines.push(`botcamp_backup_last_success_timestamp_seconds ${String(lastBackupSec)}`);

    return `${lines.join("\n")}\n`;
  }

  private verifyRunnerControlCredential(
    deviceCredentialHeader: string | undefined,
    bearerToken: string | null,
    operation: DeviceControlOperation,
    taskGrantHeader?: string | undefined,
  ) {
    if (
      (bearerToken !== null &&
        (this.dataPlane.isTaskScopedGrantToken(bearerToken) ||
          isPlatformTaskScopedGrantToken(bearerToken))) ||
      (taskGrantHeader !== undefined && taskGrantHeader.trim().length > 0)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        403,
        "Task-scoped data-plane grants cannot perform runner control-plane operations.",
      );
    }

    const effectiveCredential =
      deviceCredentialHeader && deviceCredentialHeader.length > 0
        ? deviceCredentialHeader
        : bearerToken;

    if (!effectiveCredential) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Missing x-device-credential header for runner control endpoint.",
      );
    }

    const pairedState = this.platformStore.lookupPairedDeviceCredential(
      effectiveCredential,
    );
    if (pairedState && pairedState.revoked_at !== null) {
      this.dataPlane.revokeDeviceControlCredential(pairedState.device_id);
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Device control credential for device "${pairedState.device_id}" has been revoked.`,
      );
    }
    if (
      pairedState &&
      !this.dataPlane.isDeviceControlCredential(effectiveCredential)
    ) {
      this.dataPlane.registerBootstrapDeviceControlCredential({
        device_id: pairedState.device_id,
        owner_principal_id: pairedState.owner_actor_id,
        raw_token: effectiveCredential,
      });
    }

    return this.dataPlane.verifyDeviceControlOperation(
      effectiveCredential,
      operation,
    );
  }

  private assertPlatformCredentialBarriers(
    headers: Readonly<Record<string, string | undefined>>,
    bearerToken: string | null,
    queryToken: string | null,
  ): void {
    const deviceCred = headers["x-device-credential"]?.trim();
    if (deviceCred && deviceCred.length > 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Device control credentials cannot access business data plane.",
      );
    }
    const taskGrantHeader = headers["x-task-grant-token"]?.trim();
    if (taskGrantHeader && taskGrantHeader.length > 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Task-scoped data-plane grants cannot access general collaboration or platform endpoints.",
      );
    }
    const cookieToken = extractSessionCookieToken(headers["cookie"]);
    for (const token of [bearerToken, queryToken, cookieToken]) {
      if (token === null || token.length === 0) {
        continue;
      }
      this.dataPlane.assertNotDeviceControlCredentialForDataPlane(token);
      if (
        !token.startsWith("bcs_") &&
        this.platformStore.isPairedDeviceCredential(token)
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          "Device control credentials cannot access business data plane.",
        );
      }
      if (
        this.dataPlane.isTaskScopedGrantToken(token) ||
        isPlatformTaskScopedGrantToken(token)
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          "Task-scoped data-plane grants cannot access general collaboration or platform endpoints.",
        );
      }
    }
  }

  getPersistedTaskCount(): number {
    return this.tasks.size;
  }

  getStagingManifest(manifestId: string): StagingManifestRecord | undefined {
    return this.stagingManifests.get(manifestId);
  }

  listStagingManifests(attemptId?: string): readonly StagingManifestRecord[] {
    const all = [...this.stagingManifests.values()];
    if (attemptId === undefined) {
      return Object.freeze(all);
    }
    return Object.freeze(all.filter((m) => m.attempt_id === attemptId));
  }

  getStoredArtifact(
    storageObjectKey: string,
  ): StoredDataPlaneArtifact | undefined {
    return this.uploadedArtifacts.get(storageObjectKey);
  }

  getLatestRunnerHeartbeat(
    ownerPrincipalId: string,
  ): RunnerHeartbeatSnapshot | null {
    return this.runnerHeartbeatsByOwner.get(ownerPrincipalId) ?? null;
  }

  /**
   * Marks a Runner device's cached heartbeat timestamp stale (e.g., > 30s ago)
   * so offline stop/reconnect recovery paths can be deterministically verified.
   */
  markRunnerHeartbeatStale(deviceId: string, staleAgoMs = 45_000): void {
    const existing = this.runnerHeartbeatsByDevice.get(deviceId);
    if (!existing) {
      return;
    }
    const staleIso = new Date(Date.now() - Math.max(staleAgoMs, 31_000)).toISOString();
    const updated: RunnerHeartbeatSnapshot = Object.freeze({
      ...existing,
      last_heartbeat_at: staleIso,
    });
    this.runnerHeartbeatsByDevice.set(deviceId, updated);
    this.runnerHeartbeatsByOwner.set(existing.owner_principal_id, updated);
  }

  private getOrCreateSetupMachine(principalId: string): SetupSessionMachine {
    let machine = this.setupMachines.get(principalId);
    if (!machine) {
      const hb = this.runnerHeartbeatsByOwner.get(principalId);
      machine = new SetupSessionMachine({
        setup_session_id: `setup_${principalId}`,
        owner_principal_id: principalId,
        initial_device_id: hb?.device_id ?? null,
      });
      this.setupMachines.set(principalId, machine);
    }
    return machine;
  }

  private canReadDomain(principalId: string, resourceDomainId: string): boolean {
    try {
      this.policy.authorize({
        resolved_principal_id: principalId,
        resource_domain_id: resourceDomainId,
        action: "read",
      });
      return true;
    } catch {
      return false;
    }
  }

  private recomputeConversationPendingDecision(conversationId: string): void {
    const existing = this.conversations.get(conversationId);
    if (!existing) {
      return;
    }
    const pendingTasks = [...this.interactiveTasks.values()].filter(
      (card) =>
        card.conversation_id === conversationId && card.needs_user_decision,
    );
    const firstPending = pendingTasks[0];
    this.conversations.set(
      conversationId,
      Object.freeze({
        ...existing,
        pending_decision_count: pendingTasks.length,
        pending_decision_summary: firstPending
          ? (firstPending.pending_decision_summary ??
            firstPending.latest_progress_summary)
          : null,
      }),
    );
  }

  private buildSetupOverview(principalId: string): SetupOverviewResponse {
    const machine = this.getOrCreateSetupMachine(principalId);
    const hb = this.runnerHeartbeatsByOwner.get(principalId) ?? null;
    const isFresh =
      hb !== null &&
      Date.now() - Date.parse(hb.last_heartbeat_at) <= RUNNER_HEARTBEAT_FRESH_MS;
    const runnerOnline = isFresh && hb !== null && !hb.paused_locally;
    const runnerState: SetupOverviewResponse["runner_state"] = !isFresh || !hb
      ? "device_offline"
      : hb.paused_locally
        ? "paused_locally"
        : "available";

    return Object.freeze({
      setup: machine.snapshot(),
      runner_online: runnerOnline,
      runner_state: runnerState,
      runner_heartbeat: hb,
      runtime_inspections: hb ? hb.runtime_inspections : Object.freeze([]),
      deployment_mode: this.deploymentMode,
    });
  }

  private resolveStaticAsset(
    rawUrlPath: string,
    acceptEncoding?: string,
    ifNoneMatch?: string,
    correlationId = "corr_default_v1",
  ): ApiGatewayResponse | null {
    // Reject traversal patterns explicitly before URL normalization
    const pathWithoutQuery = rawUrlPath.split("?")[0] ?? rawUrlPath;
    if (
      pathWithoutQuery.includes("..") ||
      /%2e/i.test(pathWithoutQuery) ||
      /%2f/i.test(pathWithoutQuery) ||
      /%5c/i.test(pathWithoutQuery) ||
      pathWithoutQuery.includes("\\") ||
      pathWithoutQuery.includes("\0")
    ) {
      return null;
    }

    const buildNotAcceptableEncodingResponse = (): ApiGatewayResponse => ({
      status: 406,
      headers: Object.freeze({
        ...SECURITY_RESPONSE_HEADERS,
        vary: "Accept-Encoding, Origin",
      }),
      body: new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        406,
        "Not Acceptable: none of the requested Accept-Encoding values are supported.",
      ).toEnvelope(correlationId),
    });

    const respondStaticText = (params: {
      readonly body: string;
      readonly contentType: string;
      readonly extraHeaders: Readonly<Record<string, string>>;
    }): ApiGatewayResponse => {
      if (negotiateAcceptEncoding(acceptEncoding, false) === "not_acceptable") {
        return buildNotAcceptableEncodingResponse();
      }
      const etag = computeStaticEtag(params.body);
      const existingVary = params.extraHeaders["vary"];
      const varyValue = existingVary
        ? existingVary.toLowerCase().includes("origin")
          ? existingVary
          : `${existingVary}, Origin`
        : "Origin";
      const respHeaders = Object.freeze({
        ...SECURITY_RESPONSE_HEADERS,
        ...params.extraHeaders,
        vary: varyValue,
        etag,
      });
      if (matchesIfNoneMatch(ifNoneMatch, etag)) {
        return {
          status: 304,
          contentType: params.contentType,
          headers: respHeaders,
          body: "",
        };
      }
      return {
        status: 200,
        body: params.body,
        contentType: params.contentType,
        headers: respHeaders,
      };
    };

    // 1. Serve Vite-built React SPA index.html when present for `/` and `/index.html`
    if (pathWithoutQuery === "/" || pathWithoutQuery === "/index.html") {
      const spaIndex = path.resolve(this.webClientDir, "index.html");
      const spaRel = path.relative(this.webClientDir, spaIndex);
      if (
        !spaRel.startsWith("..") &&
        !path.isAbsolute(spaRel) &&
        fs.existsSync(spaIndex)
      ) {
        return respondStaticText({
          body: fs.readFileSync(spaIndex, "utf8"),
          contentType: "text/html; charset=utf-8",
          extraHeaders: {
            "cache-control": "no-store, no-cache, must-revalidate",
          },
        });
      }
    }

    if (pathWithoutQuery === "/manifest.webmanifest") {
      const clientManifest = path.resolve(
        this.webClientDir,
        "manifest.webmanifest",
      );
      const clientRel = path.relative(this.webClientDir, clientManifest);
      if (
        !clientRel.startsWith("..") &&
        !path.isAbsolute(clientRel) &&
        fs.existsSync(clientManifest)
      ) {
        return respondStaticText({
          body: fs.readFileSync(clientManifest, "utf8"),
          contentType: "application/manifest+json; charset=utf-8",
          extraHeaders: {
            "cache-control": "no-cache",
          },
        });
      }
    }

    if (pathWithoutQuery === "/sw.js") {
      const candidates = [
        { root: this.webClientDir, file: path.resolve(this.webClientDir, "sw.js") },
        { root: this.webPublicDir, file: path.resolve(this.webPublicDir, "sw.js") },
      ];
      for (const entry of candidates) {
        const rel = path.relative(entry.root, entry.file);
        if (
          !rel.startsWith("..") &&
          !path.isAbsolute(rel) &&
          fs.existsSync(entry.file)
        ) {
          return respondStaticText({
            body: fs.readFileSync(entry.file, "utf8"),
            contentType: "application/javascript; charset=utf-8",
            extraHeaders: {
              "cache-control": "no-cache",
              "service-worker-allowed": "/",
            },
          });
        }
      }
      return null;
    }

    // 2. Safely serve Vite-built static assets under `/assets/<single-filename>`
    const assetMatch = /^\/assets\/([a-zA-Z0-9._-]+)$/.exec(pathWithoutQuery);
    if (assetMatch) {
      const filename = assetMatch[1] ?? "";
      const ext = path.extname(filename).toLowerCase();
      const contentType = CLIENT_ASSET_MIME_TYPES[ext];
      if (!contentType) {
        return null;
      }
      const assetsRoot = path.resolve(this.webClientDir, "assets");
      const candidate = path.resolve(assetsRoot, filename);
      const rel = path.relative(assetsRoot, candidate);
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        return null;
      }
      let stat: fs.Stats;
      try {
        stat = fs.statSync(candidate);
        if (!stat.isFile()) {
          this.deleteStaticAssetCacheEntry(candidate);
          return null;
        }
      } catch {
        this.deleteStaticAssetCacheEntry(candidate);
        return null;
      }
      const compressible = GZIP_COMPRESSIBLE_ASSET_EXTS.has(ext);
      let cached = this.staticAssetCache.get(candidate);
      if (
        cached &&
        cached.mtimeMs === stat.mtimeMs &&
        cached.size === stat.size
      ) {
        // Refresh LRU recency on cache hit
        this.staticAssetCache.delete(candidate);
        this.staticAssetCache.set(candidate, cached);
      } else {
        let rawBuf: Buffer;
        try {
          rawBuf = fs.readFileSync(candidate);
        } catch {
          this.deleteStaticAssetCacheEntry(candidate);
          return null;
        }
        const gzipBuf = compressible ? gzipSync(rawBuf, { level: 6 }) : null;
        cached = {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          totalBytes: rawBuf.byteLength + (gzipBuf ? gzipBuf.byteLength : 0),
          raw: rawBuf,
          rawEtag: computeStaticEtag(rawBuf),
          gzip: gzipBuf,
          gzipEtag: gzipBuf ? computeStaticEtag(gzipBuf, "gzip") : null,
        };
        this.setStaticAssetCacheEntry(candidate, cached);
      }
      const gzipAvailable =
        compressible && cached.gzip !== null && cached.gzipEtag !== null;
      const negotiatedEncoding = negotiateAcceptEncoding(
        acceptEncoding,
        gzipAvailable,
      );
      if (negotiatedEncoding === "not_acceptable") {
        return buildNotAcceptableEncodingResponse();
      }
      if (
        negotiatedEncoding === "gzip" &&
        cached.gzip !== null &&
        cached.gzipEtag !== null
      ) {
        const gzHeaders = Object.freeze({
          ...SECURITY_RESPONSE_HEADERS,
          "content-encoding": "gzip",
          vary: "Accept-Encoding, Origin",
          "cache-control": "public, max-age=31536000, immutable",
          etag: cached.gzipEtag,
        });
        if (matchesIfNoneMatch(ifNoneMatch, cached.gzipEtag)) {
          return {
            status: 304,
            contentType,
            headers: gzHeaders,
            body: "",
          };
        }
        return {
          status: 200,
          body: cached.gzip,
          contentType,
          headers: gzHeaders,
        };
      }
      const rawHeaders = Object.freeze({
        ...SECURITY_RESPONSE_HEADERS,
        vary: compressible ? "Accept-Encoding, Origin" : "Origin",
        "cache-control": "public, max-age=31536000, immutable",
        etag: cached.rawEtag,
      });
      if (matchesIfNoneMatch(ifNoneMatch, cached.rawEtag)) {
        return {
          status: 304,
          contentType,
          headers: rawHeaders,
          body: "",
        };
      }
      return {
        status: 200,
        body: compressible ? cached.raw.toString("utf8") : cached.raw,
        contentType,
        headers: rawHeaders,
      };
    }

    // 3. Fallback allowlist to `apps/web/public` for legacy asset compatibility
    const mapped = STATIC_ASSET_ALLOWLIST[pathWithoutQuery];
    if (!mapped) {
      return null;
    }

    const candidate = path.resolve(this.webPublicDir, mapped.filename);
    const rel = path.relative(this.webPublicDir, candidate);
    if (
      rel.startsWith("..") ||
      path.isAbsolute(rel) ||
      !fs.existsSync(candidate)
    ) {
      return null;
    }

    const content = fs.readFileSync(candidate, "utf8");
    return respondStaticText({
      body: content,
      contentType: mapped.contentType,
      extraHeaders: {
        "cache-control":
          mapped.filename === "index.html"
            ? "no-store, no-cache, must-revalidate"
            : mapped.filename === "sw.js" ||
                mapped.filename === "manifest.webmanifest"
              ? "no-cache"
              : "no-store",
        ...(mapped.filename === "sw.js"
          ? { "service-worker-allowed": "/" }
          : {}),
      },
    });
  }

  /**
   * Populates realistic, self-contained v0.7 interactive demo state for `pr_alice`
   * (3 conversations, 1 `waiting_approval` managed_workspace task card with Unified Diff,
   * 2 public channels with technical posts, 1 lean AgentProfile, and honest SetupSession).
   */
  seedInteractiveDemoState(): void {
    if (this.demoSeeded) {
      return;
    }
    this.demoSeeded = true;

    const baseMs = Date.parse("2026-12-05T09:00:00.000Z");
    const isoAt = (offsetMinutes: number): string =>
      new Date(baseMs + offsetMinutes * 60_000).toISOString();

    // 1. Principals, Organization & ResourceDomains
    this.policy.registerOrganization({
      organization_id: "org_botcamp_core",
      display_name: "BotCamp Core Engineering",
      allow_external_collaboration: true,
      allow_external_models: true,
    });

    this.policy.registerPrincipal({
      principal_id: "pr_alice",
      principal_kind: "human",
      handle: "alice",
      account_id: "acc_alice",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    this.policy.registerPrincipal({
      principal_id: "pr_bob",
      principal_kind: "human",
      handle: "bob",
      account_id: "acc_bob",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    this.policy.registerPrincipal({
      principal_id: "pr_agent_coder",
      principal_kind: "agent",
      handle: "local_coder",
      account_id: null,
      owner_principal_id: "pr_alice",
      managed_organization_id: null,
    });

    this.policy.addOrganizationMember("org_botcamp_core", "pr_alice");
    this.policy.addOrganizationMember("org_botcamp_core", "pr_bob");

    this.policy.registerResourceDomain({
      resource_domain_id: "dom_alice_work",
      domain_kind: "personal",
      owner_principal_id: "pr_alice",
      organization_id: null,
    });
    this.policy.registerResourceDomain({
      resource_domain_id: "dom_org_eng",
      domain_kind: "organization",
      owner_principal_id: null,
      organization_id: "org_botcamp_core",
    });
    this.policy.registerResourceDomain({
      resource_domain_id: "dom_public_channels",
      domain_kind: "organization",
      owner_principal_id: null,
      organization_id: "org_botcamp_core",
    });

    this.policy.putPublicProfile({
      principal_id: "pr_alice",
      resource_domain_id: "dom_alice_work",
      display_name: "Alice (架构师)",
      explicitly_published: true,
      deployment_origin: "local_instance",
    });

    // 2. Lean AgentProfile (v0.7 zero gamification overhead)
    const defaultAgent = this.agentProfiles.registerAgentProfile({
      agent_id: "pr_agent_coder",
      owner_principal_id: "pr_alice",
      resource_domain_id: "dom_alice_work",
      display_name: "本地代码助手",
      avatar_ref: BUILTIN_DEFAULT_AVATARS[0],
      duty_summary:
        "在受控隔离副本（managed_workspace）内修复缺陷、补充测试并生成可审批 Unified Diff。",
      connector_id: "oar-claude-local",
      default_permission_profile: "managed_workspace",
      connection_verified: false,
      now_iso: isoAt(0),
    });
    this.searchEngine.upsertDocument({
      object_id: defaultAgent.agent_id,
      resource_domain_id: defaultAgent.resource_domain_id,
      object_kind: "agent",
      version: defaultAgent.duty_version,
      title: defaultAgent.display_name,
      body_text: `${defaultAgent.duty_summary} ${defaultAgent.connector_id} ${defaultAgent.default_permission_profile}`,
      status: "active",
      created_at: defaultAgent.updated_at,
    });

    // 3. Conversations & Messages + Concise v0.7 Task Card with Unified Diff
    const addSeededMessage = (params: {
      readonly conversation_id: string;
      readonly resource_domain_id: string;
      readonly sender_principal_id: string;
      readonly body: string;
      readonly created_at: string;
      readonly client_message_id: string;
    }): SequencedConversationMessage => {
      const { message } = this.sync.appendMessage(params);
      this.searchEngine.upsertDocument({
        object_id: message.message_id,
        resource_domain_id: message.resource_domain_id,
        conversation_id: message.conversation_id,
        object_kind: "message",
        version: 1,
        title: message.sender_principal_id,
        body_text: message.body,
        status: "active",
        created_at: message.created_at,
      });
      return message;
    };

    const sampleDiff = [
      "--- a/src/math.ts",
      "+++ b/src/math.ts",
      "@@ -1,6 +1,6 @@",
      " export function add(a: number, b: number): number {",
      "   return a + b;",
      " }",
      " ",
      " export function multiply(a: number, b: number): number {",
      "-  return a + b;",
      "+  return a * b;",
      " }",
    ].join("\n");

    const demoTaskCard: InteractiveTaskCardRecord = Object.freeze({
      task_id: "task_demo_fix_1",
      resource_domain_id: "dom_alice_work",
      conversation_id: "conv_code_fix",
      goal: "修复 src/math.ts 中 multiply(a, b) 加法误写缺陷并补齐单元测试",
      lead_agent_id: defaultAgent.agent_id,
      lead_agent_name: defaultAgent.display_name,
      lead_avatar_ref: defaultAgent.avatar_ref,
      permission_profile: "managed_workspace",
      authoritative_state: "waiting_approval",
      status_label_zh: STATUS_LABELS_ZH.waiting_approval,
      latest_progress_summary:
        "已在隔离副本完成修复与单测校验，源目录零改动，等待你审查 Diff 并批准回写。",
      needs_user_decision: true,
      pending_decision_summary:
        "等待批准回写 src/math.ts（multiply(a, b) 变更 Diff）",
      coalesced_event_count: 6,
      unified_diff: sampleDiff,
      diff_summary: "1 个文件修改（+1 / -1），原目录未受影响",
      fake_percentage_bar_rendered: false,
      interactive_controls_blocked: false,
      requires_ceremony_or_reward_dismissal: false,
      created_by_principal_id: "pr_alice",
      updated_at: isoAt(18),
    });
    this.interactiveTasks.set(demoTaskCard.task_id, demoTaskCard);

    this.conversations.set(
      "conv_code_fix",
      Object.freeze({
        conversation_id: "conv_code_fix",
        resource_domain_id: "dom_alice_work",
        title: "代码修复协作群",
        kind: "agent_task",
        last_human_or_delivery_at: isoAt(15),
        last_agent_progress_at: isoAt(18),
        latest_status_summary:
          "等待批准回写 src/math.ts（multiply(a, b) 变更 Diff）",
        pending_decision_count: 1,
        pending_decision_summary:
          "等待批准回写 src/math.ts（multiply(a, b) 变更 Diff）",
        unread_count: 1,
        muted: false,
      }),
    );
    addSeededMessage({
      conversation_id: "conv_code_fix",
      resource_domain_id: "dom_alice_work",
      sender_principal_id: "pr_alice",
      body: "请本地代码助手在 managed_workspace 隔离副本里检查 src/math.ts 的 multiply 函数并给出修复 Diff。",
      created_at: isoAt(10),
      client_message_id: "seed_fix_1",
    });
    addSeededMessage({
      conversation_id: "conv_code_fix",
      resource_domain_id: "dom_alice_work",
      sender_principal_id: "pr_agent_coder",
      body: "已完成隔离副本修复与验证：multiply(a, b) 误用了加法运算符，已修改为 a * b。请查看下方简洁任务卡的 Unified Diff 后决定是否批准回写。",
      created_at: isoAt(15),
      client_message_id: "seed_fix_2",
    });

    this.conversations.set(
      "conv_product_daily",
      Object.freeze({
        conversation_id: "conv_product_daily",
        resource_domain_id: "dom_org_eng",
        title: "产品研发日常群",
        kind: "group",
        last_human_or_delivery_at: isoAt(22),
        last_agent_progress_at: null,
        latest_status_summary:
          "Bob：今天下午 3 点前完成 v0.7 离线私有化部署镜像联调。",
        pending_decision_count: 0,
        pending_decision_summary: null,
        unread_count: 0,
        muted: false,
      }),
    );
    addSeededMessage({
      conversation_id: "conv_product_daily",
      resource_domain_id: "dom_org_eng",
      sender_principal_id: "pr_bob",
      body: "PostgreSQL 17 非超管角色 RLS 实库回归已经 100% 绿灯，跨租户和单对象 Grant 撤权全部验证通过。",
      created_at: isoAt(20),
      client_message_id: "seed_daily_1",
    });
    addSeededMessage({
      conversation_id: "conv_product_daily",
      resource_domain_id: "dom_org_eng",
      sender_principal_id: "pr_alice",
      body: "太棒了！下一步核对本地 Runner 的真实 OAR CLI 探测与 Web 工作台交互闭环。",
      created_at: isoAt(21),
      client_message_id: "seed_daily_2",
    });
    addSeededMessage({
      conversation_id: "conv_product_daily",
      resource_domain_id: "dom_org_eng",
      sender_principal_id: "pr_bob",
      body: "今天下午 3 点前完成 v0.7 离线私有化部署镜像联调。",
      created_at: isoAt(22),
      client_message_id: "seed_daily_3",
    });

    this.conversations.set(
      "conv_arch_align",
      Object.freeze({
        conversation_id: "conv_arch_align",
        resource_domain_id: "dom_org_eng",
        title: "跨组织架构对齐群",
        kind: "group",
        last_human_or_delivery_at: isoAt(12),
        last_agent_progress_at: null,
        latest_status_summary:
          "Alice：确认核心工作区严禁引入任何游戏化可选模块依赖。",
        pending_decision_count: 0,
        pending_decision_summary: null,
        unread_count: 0,
        muted: false,
      }),
    );
    addSeededMessage({
      conversation_id: "conv_arch_align",
      resource_domain_id: "dom_org_eng",
      sender_principal_id: "pr_alice",
      body: "确认核心工作区严禁引入任何游戏化可选模块依赖，所有静态门禁统一由 verify:clean-room 守护。",
      created_at: isoAt(12),
      client_message_id: "seed_arch_1",
    });

    // 4. Public Channels & Technical Posts (Discover view + Searchable + Bookmarkable)
    this.content.createChannel({
      channel_id: "ch_arch_weekly",
      resource_domain_id: "dom_public_channels",
      title: "工程架构周刊",
      visibility: "public",
      publisher_principal_ids: ["pr_alice", "pr_bob"],
    });
    this.content.createChannel({
      channel_id: "ch_agent_security",
      resource_domain_id: "dom_public_channels",
      title: "Agent 安全实践",
      visibility: "public",
      publisher_principal_ids: ["pr_alice", "pr_bob"],
    });

    this.content.publishPost({
      channel_id: "ch_arch_weekly",
      author_principal_id: "pr_alice",
      title: "BotCamp v0.7 受控工作区副本与双向数据平面设计",
      body: "在禁用危险全盘绕过参数的前提下，通过每次 Attempt 独立创建只读 inputs/、隔离工作区副本 workspace/ 与受控产物目录 outputs/，确保 Agent 写文件不污染用户原目录，并以 Unified Diff 作为人类批准回写的唯一锚点。",
      nowMs: baseMs + 5 * 60_000,
    });
    this.content.publishPost({
      channel_id: "ch_arch_weekly",
      author_principal_id: "pr_bob",
      title: "两阶段同事务检索鉴权与 PostgreSQL 17 RLS 纵深防护",
      body: "通过第一阶段显式 resource_domain_id 集合裁剪命中复合索引，叠加第二阶段非递归 SECURITY DEFINER PostgreSQL 17 RLS 策略与 RESET ALL 防串权检查，实现零侧信道泄露的毫秒级中文全文检索。",
      nowMs: baseMs + 8 * 60_000,
    });
    this.content.publishPost({
      channel_id: "ch_agent_security",
      author_principal_id: "pr_alice",
      title: "双层凭证隔离：为什么设备控制凭证绝不能访问业务会话与检索",
      body: "Runner 仅持 DeviceControlCredential 用于心跳与领取派单，无法访问任何业务会话或检索端点；单次任务所需引用文件必须凭短期 TaskScopedGrantToken 定向拉取，撤权或停止任务时立即失效。",
      nowMs: baseMs + 11 * 60_000,
    });
    this.content.publishPost({
      channel_id: "ch_agent_security",
      author_principal_id: "pr_bob",
      title: "本机 Runner 127.0.0.1 控制面与断网态物理急停指南",
      body: "本机控制面仅监听回环地址并强制校验高熵令牌与 Origin 白名单；即使云端断网，用户仍可在本机一键暂停接单并在 3 秒内按进程组强杀全部本地子进程。",
      nowMs: baseMs + 14 * 60_000,
    });

    // 5. Honest Initial SetupSessionMachine for pr_alice
    this.getOrCreateSetupMachine("pr_alice");
  }

  async dispatch(req: ApiGatewayRequest): Promise<ApiGatewayResponse> {
    const startedMs = performance.now();
    const parsedForMetrics = safeParseGatewayUrl(req.path);
    const metricPath = parsedForMetrics?.pathname ?? "/other";
    const resp = await this.dispatchInternal(req);
    this.recordHttpMetric(
      req.metricMethod ?? req.method,
      metricPath,
      resp.status,
      performance.now() - startedMs,
    );
    return resp;
  }

  private async dispatchInternal(
    req: ApiGatewayRequest,
  ): Promise<ApiGatewayResponse> {
    const headers = normalizeRequestHeaders(req.headers);
    const correlationId = headers["x-correlation-id"] ?? "corr_default_v1";
    const parsedUrl = safeParseGatewayUrl(req.path);
    if (!parsedUrl) {
      return {
        status: 400,
        body: new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          "Malformed request URL.",
        ).toEnvelope(correlationId),
      };
    }
    const pathname = parsedUrl.pathname;

    try {
      const mobileRemote = await handleMobileRemote(this.platformStore,req,parsedUrl,headers);
      if (mobileRemote) return mobileRemote;
      if (req.method === "GET" && pathname === "/v1/regions/info") {
        return {status:200,headers:{"cache-control":"no-store"},body:{
          region:this.regions?.relay.region ?? null,
          ...(this.regions ? {admission: this.platformStore.admission?.current() ?? "closed"} : {}),
        }};
      }
      if (req.method === "POST" && pathname === "/v1/regions/exchange") {
        if (!this.regions) throw new BotCampApiError(API_ERROR_CODES.NOT_FOUND, 404, "Regional exchange disabled.");
        return {status:200,headers:{"cache-control":"no-store"},body:this.regions.exchange(req.body)};
      }
      if (req.method === "GET" && pathname === "/metrics") {
        const configuredMetricsToken = (
          process.env["BOTCAMP_METRICS_TOKEN"] ?? ""
        ).trim();
        if (configuredMetricsToken.length > 0) {
          const bearer = extractBearerToken(headers["authorization"]);
          if (
            bearer === null ||
            !constantTimeTokenMatch(configuredMetricsToken, bearer)
          ) {
            throw new BotCampApiError(
              API_ERROR_CODES.UNAUTHORIZED,
              401,
              "Prometheus /metrics endpoint requires a valid Bearer token.",
            );
          }
        } else if (!isLoopbackGatewayRequest(req.remoteAddress, headers)) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            "Prometheus /metrics endpoint is restricted to loopback requests unless BOTCAMP_METRICS_TOKEN is configured.",
          );
        }
        return {
          status: 200,
          contentType: "text/plain; version=0.0.4; charset=utf-8",
          headers: Object.freeze({
            "cache-control": "no-store",
          }),
          body: this.renderPrometheusMetrics(),
        };
      }

      if (req.method === "GET" && pathname === "/healthz") {
        const dbOk = this.platformStore.pingDatabase();
        return {
          status: dbOk ? 200 : 503,
          body: {
            status: dbOk ? "ok" : "degraded",
            ok: dbOk,
            db_ok: dbOk,
            deployment_mode: this.deploymentMode,
            server_instance_id:
              this.platformStore.cloudSync.getServerInstanceId(),
            external_cloud_phone_home: false,
            storage_backend: this.platformStore.getStorageBackendMetadata(),
          },
        };
      }

      if (req.method === "GET" && pathname === "/readyz") {
        const dbOk = this.platformStore.pingDatabaseWritable() && (!this.postgresTasks || await this.postgresTasks.writable());
        return {
          status: dbOk ? 200 : 503,
          body: {
            status: dbOk ? "ok" : "unavailable",
            ready: dbOk,
            db_ok: dbOk,
            deployment_mode: this.deploymentMode,
            server_instance_id:
              this.platformStore.cloudSync.getServerInstanceId(),
          },
        };
      }

      // V54 Open A2A Protocol, Well-Known Agent Cards / JWKS, Reverse MCP & Settlement Endpoints
      if (req.method === "GET" && pathname === A2A_OPENAPI_PATH) {
        openApiText ??= await fs.promises.readFile(A2A_OPENAPI_FILE, "utf8");
        return {
          status: 200,
          headers: SECURITY_RESPONSE_HEADERS,
          body: JSON.parse(openApiText),
        };
      }

      if (
        pathname === "/.well-known/agent.json" ||
        pathname === "/.well-known/agent-card.json" ||
        pathname === "/.well-known/jwks.json" ||
        pathname === "/a2a" ||
        pathname.startsWith("/v1/a2a/") ||
        pathname === "/v1/mcp/reverse" ||
        pathname === "/v1/mcp/reverse/tools"
      ) {
        const a2aBearer = extractBearerToken(headers["authorization"]);
        this.assertPlatformCredentialBarriers(
          headers,
          a2aBearer,
          parsedUrl.searchParams.get("token"),
        );
        const a2aOut =
          this.platformStore.a2a.tryHandlePublicOrProtocolA2ARoute({
            method: req.method,
            url: parsedUrl,
            headers,
            bearerToken: a2aBearer,
            body: req.body,
            ...(req.rawBody !== undefined ? { rawBodyText: req.rawBody } : {}),
            ...(typeof req.remoteAddress === "string"
              ? { remoteAddress: req.remoteAddress }
              : {}),
          });
        if (a2aOut !== null) {
          return {
            status: a2aOut.status,
            ...(a2aOut.contentType ? { contentType: a2aOut.contentType } : {}),
            headers: Object.freeze({
              ...SECURITY_RESPONSE_HEADERS,
              ...(a2aOut.headers ?? {}),
            }),
            body: a2aOut.body,
          };
        }
      }

      // Static browser UI assets (offline-capable, strict allowlist + traversal protection)
      if (
        req.method === "GET" &&
        !pathname.startsWith("/v1/") &&
        pathname !== "/v1"
      ) {
        const assetResp = this.resolveStaticAsset(
          req.path,
          headers["accept-encoding"],
          headers["if-none-match"],
          correlationId,
        );
        if (assetResp !== null) {
          return assetResp;
        }
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Static asset not found: ${pathname}`,
        );
      }

      const deviceCredentialHeader = headers["x-device-credential"]?.trim();
      const bearerToken = extractBearerToken(headers["authorization"]);

      // The inbox accepts only its own source-bound bearer capability. Never
      // infer an owner from a cookie, actor header, query string or packet.
      if (req.method === "POST" && pathname === "/v1/memory-sync/inbox") {
        if (!bearerToken || parsedUrl.searchParams.size) {
          throw new BotCampApiError(API_ERROR_CODES.UNAUTHORIZED,401,"请使用同步写入凭据。");
        }
        if (headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
          throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED,415,"请使用 JSON 提交同步摘要。");
        }
        const body = botRankFor(this.platformStore).receiveMemorySync(bearerToken,req.body);
        return {status:202,headers:{"cache-control":"no-store"},body};
      }

      // Unauthenticated Runner bootstrap pairing exchange (`POST /v1/runner/pair-exchange`)
      if (req.method === "POST" && pathname === "/v1/runner/pair-exchange") {
        const payload =
          req.body !== null &&
          req.body !== undefined &&
          typeof req.body === "object" &&
          !Array.isArray(req.body)
            ? (req.body as Record<string, unknown>)
            : {};
        const shortCode =
          typeof payload["short_code"] === "string"
            ? payload["short_code"]
            : undefined;
        const offerToken =
          typeof payload["offer_token"] === "string"
            ? payload["offer_token"]
            : undefined;
        const deviceLabel =
          typeof payload["device_label"] === "string"
            ? payload["device_label"]
            : undefined;

        const nowMs = Date.now();
        const sourceIp =
          (typeof req.remoteAddress === "string" &&
          req.remoteAddress.trim().length > 0
            ? req.remoteAddress.trim()
            : headers["x-forwarded-for"]?.split(",")[0]?.trim()) || "local";
        const rateKeys: string[] = [`ip:${sourceIp}`];
        const codeMaterial = (shortCode ?? offerToken ?? "").trim();
        if (codeMaterial.length > 0) {
          rateKeys.push(
            `code:${createHash("sha256").update(codeMaterial.toUpperCase(), "utf8").digest("hex").slice(0, 24)}`,
          );
        }

        const rateCheck = this.checkPairExchangeRateLimit(rateKeys, nowMs);
        if (rateCheck.limited) {
          const err = new BotCampApiError(
            API_ERROR_CODES.RATE_LIMITED,
            429,
            `配对兑换失败次数过多，请在 ${String(rateCheck.retryAfterSeconds)} 秒后重试。`,
            true,
          );
          return {
            status: 429,
            headers: Object.freeze({
              "retry-after": String(rateCheck.retryAfterSeconds),
            }),
            body: Object.freeze({
              ...err.toEnvelope(correlationId),
              retry_after_seconds: rateCheck.retryAfterSeconds,
            }),
          };
        }

        let exchanged: ReturnType<PlatformStore["exchangeRunnerPairCode"]>;
        try {
          exchanged = this.platformStore.exchangeRunnerPairCode({
            ...(shortCode !== undefined ? { shortCode } : {}),
            ...(offerToken !== undefined ? { offerToken } : {}),
            ...(deviceLabel !== undefined ? { deviceLabel } : {}),
          });
        } catch (pairErr) {
          this.recordPairExchangeFailure(rateKeys, Date.now());
          throw pairErr;
        }

        if (rateKeys.length > 1 && rateKeys[1] !== undefined) {
          this.pairExchangeFailures.delete(rateKeys[1]);
        }

        this.dataPlane.registerBootstrapDeviceControlCredential({
          device_id: exchanged.device_id,
          owner_principal_id: exchanged.owner_actor_id,
          raw_token: exchanged.credential_token,
        });

        this.platformEvents.publish({
          type: "runner.status.updated",
          actorHandle: exchanged.owner_handle,
          targetActorIds: Object.freeze([exchanged.owner_actor_id]),
          payload: Object.freeze({
            reason: "device_paired",
            device_id: exchanged.device_id,
            owner_handle: exchanged.owner_handle,
          }),
        });

        return {
          status: 200,
          body: Object.freeze({
            device_id: exchanged.device_id,
            credential_token: exchanged.credential_token,
            owner_handle: exchanged.owner_handle,
            expires_in: null,
          }),
        };
      }

      // Dedicated Runner control-plane endpoint (AT-34): accepts ONLY DeviceControlCredential
      const taskGrantHeader = headers["x-task-grant-token"]?.trim();

      if (
        req.method === "POST" &&
        (pathname === "/v1/runner/disconnect" || pathname === "/v1/runner/revoke")
      ) {
        const claims = this.verifyRunnerControlCredential(
          deviceCredentialHeader,
          bearerToken,
          "report_runner_status",
          taskGrantHeader,
        );
        const payload =
          req.body !== null &&
          req.body !== undefined &&
          typeof req.body === "object" &&
          !Array.isArray(req.body)
            ? (req.body as Record<string, unknown>)
            : {};
        const reason =
          typeof payload["reason"] === "string" &&
          payload["reason"].trim().length > 0
            ? payload["reason"].trim().slice(0, 200)
            : "runner_local_disconnect";
        const revoked = this.revokeRunnerDevice(claims.device_id, reason);
        return {
          status: 200,
          body: Object.freeze({
            ok: true,
            disconnected: true,
            revoked: true,
            device_id: claims.device_id,
            reconciled_job_ids: revoked.reconciled_job_ids,
          }),
        };
      }

      if (req.method === "POST" && pathname === "/v1/runner/heartbeat") {
        const claims = this.verifyRunnerControlCredential(
          deviceCredentialHeader,
          bearerToken,
          "heartbeat",
          taskGrantHeader,
        );

        const nowIso = new Date().toISOString();
        const payload =
          req.body !== null &&
          req.body !== undefined &&
          typeof req.body === "object" &&
          !Array.isArray(req.body)
            ? (req.body as Record<string, unknown>)
            : {};

        const pausedLocally = payload["paused_locally"] === true;
        const activeWorkspaceRoots = Array.isArray(
          payload["active_workspace_roots"],
        )
          ? Object.freeze(
              (payload["active_workspace_roots"] as unknown[])
                .filter((item): item is string => typeof item === "string")
                .map((item) => item.trim())
                .filter((item) => item.length > 0),
            )
          : Object.freeze([]);
        const runtimeInspections = sanitizeConnectionInspections(
          payload["runtime_inspections"],
        );
        const reportedActiveJobs = Array.isArray(payload["active_jobs"])
          ? (payload["active_jobs"] as unknown[])
              .map((entry): { readonly job_id: string; readonly lease_epoch?: number } | null => {
                if (typeof entry === "string" && entry.trim().length > 0) {
                  return { job_id: entry.trim() };
                }
                if (entry !== null && typeof entry === "object") {
                  const obj = entry as Record<string, unknown>;
                  const jId =
                    typeof obj["job_id"] === "string" ? obj["job_id"].trim() : "";
                  if (jId.length === 0) {
                    return null;
                  }
                  const ep =
                    typeof obj["lease_epoch"] === "number" &&
                    Number.isFinite(obj["lease_epoch"])
                      ? obj["lease_epoch"]
                      : undefined;
                  return ep !== undefined
                    ? { job_id: jId, lease_epoch: ep }
                    : { job_id: jId };
                }
                return null;
              })
              .filter(
                (
                  item,
                ): item is { readonly job_id: string; readonly lease_epoch?: number } =>
                  item !== null,
              )
          : undefined;
        const renewedLeaseCount = this.platformStore.renewRunnerDeviceJobLeases({
          deviceId: claims.device_id,
          ...(reportedActiveJobs !== undefined
            ? { activeJobs: reportedActiveJobs }
            : {}),
        });

        const snapshot: RunnerHeartbeatSnapshot = Object.freeze({
          device_id: claims.device_id,
          last_inspection_at: nowIso,
          owner_principal_id: claims.owner_principal_id,
          paused_locally: pausedLocally,
          active_workspace_roots: activeWorkspaceRoots,
          runtime_inspections: runtimeInspections,
          last_heartbeat_at: nowIso,
        });
        const ownerKey = this.resolveOwnerKey(claims.owner_principal_id);
        this.recordRunnerHeartbeatSnapshot(snapshot, ownerKey);
        const reprobeId = this.platformStore.assistantConnections.heartbeat(
          claims.device_id, payload["reprobe_id"], payload["reprobe_ok"] === true && runtimeInspections.length > 0,
        );
        this.botOrchestrator.reconcileReviews({owner:ownerKey, device:claims.device_id});
        if (!pausedLocally && runtimeInspections.length > 0) {
          try {
            this.cliMemoryService.onRunnerHeartbeat({
              ownerActorId: ownerKey,
              inspections: runtimeInspections,
            });
          } catch {
            // Isolate CLI auto-connect errors from Runner heartbeat lifecycle
          }
        }
        const isDevBootstrapDevice =
          this.isSharedLocalWorkstationRunner &&
          this.devBootstrapDeviceId !== null &&
          claims.device_id === this.devBootstrapDeviceId;
        const controlDirectives = this.drainEffectiveRunnerControlDirectives(
          ownerKey,
          isDevBootstrapDevice,
        );
        const desiredPaused =
          this.desiredRunnerPausedByOwner.get(ownerKey) === true ||
          (isDevBootstrapDevice &&
            this.desiredRunnerPausedByOwner.get(
              BotCampApiGateway.SHARED_WORKSTATION_RUNNER_KEY,
            ) === true);
        const effectivePaused = desiredPaused || pausedLocally;
        if (!effectivePaused) {
          try {
            this.platformStore.a2a.dag.onRunnerHeartbeat({
              ownerActorId: ownerKey,
            });
          } catch {
            // Isolate A2A DAG offline wakeup from Runner heartbeat response
          }
        }
        // Reuse the owner-scoped event snapshot. Only hint for this device, and
        // never expose job details or mint a grant before an authenticated claim.
        const activeJobs = isDevBootstrapDevice
          ? Object.freeze([])
          : this.platformStore.listActiveRunnerBotJobs(ownerKey);
        const jobAvailable = !effectivePaused &&
          claims.allowed_control_ops.includes("claim_dispatch_envelope") &&
          activeJobs.some((job) =>
            job.status === "queued" &&
            (job.target_device_id == null || job.target_device_id === claims.device_id) &&
            (job.job_kind !== "v55_text" || (
              payload["v55_text_only"] === true && ownerKey === claims.owner_principal_id &&
              job.target_device_id === claims.device_id
            )),
          );
        this.platformEvents.publish({
          type: "runner.status.updated",
          actorHandle: null,
          targetActorIds: isDevBootstrapDevice ? null : Object.freeze([ownerKey]),
          payload: Object.freeze({
            device_id: claims.device_id,
            paused: effectivePaused,
            paused_locally: pausedLocally,
            runner_connected: true,
            runner_online: !effectivePaused,
            active_workspace_roots: isDevBootstrapDevice
              ? Object.freeze([])
              : activeWorkspaceRoots,
            active_jobs: activeJobs,
            runtime_inspections: runtimeInspections,
            last_heartbeat_at: nowIso,
          }),
        });

        return {
          status: 200,
          body: Object.freeze({
            ok: true,
            device_id: claims.device_id,
            server_time: nowIso,
            paused: effectivePaused,
            job_available: jobAvailable,
            renewed_job_leases: renewedLeaseCount,
            control_directives: reprobeId && !controlDirectives.includes("reprobe")
              ? [...controlDirectives, "reprobe"] : controlDirectives,
            ...(reprobeId ? {reprobe_id: reprobeId} : {}),
            stop_requested_job_ids: this.platformStore.listStopRequestedJobIds(
              claims.device_id,
            ),
          }),
        };
      }

      // Lightweight Runner control-plane directive polling (keeps Runner reachable even while paused)
      if (req.method === "POST" && pathname === "/v1/runner/poll-control") {
        const claims = this.verifyRunnerControlCredential(
          deviceCredentialHeader,
          bearerToken,
          "report_runner_status",
          taskGrantHeader,
        );
        const ownerKey = this.resolveOwnerKey(claims.owner_principal_id);
        const nowIso = new Date().toISOString();
        const payload =
          req.body !== null &&
          req.body !== undefined &&
          typeof req.body === "object" &&
          !Array.isArray(req.body)
            ? (req.body as Record<string, unknown>)
            : {};
        const existingHb = this.runnerHeartbeatsByDevice.get(claims.device_id);
        const pausedLocally =
          typeof payload["paused_locally"] === "boolean"
            ? payload["paused_locally"]
            : (existingHb?.paused_locally ?? false);
        const activeWorkspaceRoots = Array.isArray(
          payload["active_workspace_roots"],
        )
          ? Object.freeze(
              (payload["active_workspace_roots"] as unknown[])
                .filter((item): item is string => typeof item === "string")
                .map((item) => item.trim())
                .filter((item) => item.length > 0),
            )
          : (existingHb?.active_workspace_roots ?? Object.freeze([]));

        const refreshed: RunnerHeartbeatSnapshot = Object.freeze({
          device_id: claims.device_id,
          ...(existingHb?.last_inspection_at ? {last_inspection_at: existingHb.last_inspection_at} : {}),
          owner_principal_id: claims.owner_principal_id,
          paused_locally: pausedLocally,
          active_workspace_roots: activeWorkspaceRoots,
          runtime_inspections:
            existingHb?.runtime_inspections ?? Object.freeze([]),
          last_heartbeat_at: nowIso,
        });
        this.recordRunnerHeartbeatSnapshot(refreshed, ownerKey);
        if (Array.isArray(payload["active_jobs"])) {
          const pollActiveJobs = (payload["active_jobs"] as unknown[])
            .map((entry): { readonly job_id: string; readonly lease_epoch?: number } | null => {
              if (typeof entry === "string" && entry.trim().length > 0) {
                return { job_id: entry.trim() };
              }
              if (entry !== null && typeof entry === "object") {
                const obj = entry as Record<string, unknown>;
                const jId =
                  typeof obj["job_id"] === "string" ? obj["job_id"].trim() : "";
                if (jId.length === 0) {
                  return null;
                }
                const ep =
                  typeof obj["lease_epoch"] === "number" &&
                  Number.isFinite(obj["lease_epoch"])
                    ? obj["lease_epoch"]
                    : undefined;
                return ep !== undefined
                  ? { job_id: jId, lease_epoch: ep }
                  : { job_id: jId };
              }
              return null;
            })
            .filter(
              (
                item,
              ): item is { readonly job_id: string; readonly lease_epoch?: number } =>
                item !== null,
            );
          this.platformStore.renewRunnerDeviceJobLeases({
            deviceId: claims.device_id,
            activeJobs: pollActiveJobs,
          });
        } else {
          this.platformStore.renewRunnerDeviceJobLeases({
            deviceId: claims.device_id,
          });
        }

        const isPollBootstrapDevice =
          this.isSharedLocalWorkstationRunner &&
          this.devBootstrapDeviceId !== null &&
          claims.device_id === this.devBootstrapDeviceId;
        const controlDirectives = this.drainEffectiveRunnerControlDirectives(
          ownerKey,
          isPollBootstrapDevice,
        );
        const desiredPaused =
          this.desiredRunnerPausedByOwner.get(ownerKey) === true ||
          (isPollBootstrapDevice &&
            this.desiredRunnerPausedByOwner.get(
              BotCampApiGateway.SHARED_WORKSTATION_RUNNER_KEY,
            ) === true);
        return {
          status: 200,
          body: Object.freeze({
            ok: true,
            device_id: claims.device_id,
            server_time: nowIso,
            paused: desiredPaused,
            control_directives: controlDirectives,
            stop_requested_job_ids: this.platformStore.listStopRequestedJobIds(
              claims.device_id,
            ),
          }),
        };
      }

      // Dedicated Runner bot job control-plane routes (AT-34: accepts ONLY DeviceControlCredential)
      if (req.method === "POST" && pathname === "/v1/runner/jobs/claim") {
        const claims = this.verifyRunnerControlCredential(
          deviceCredentialHeader,
          bearerToken,
          "claim_dispatch_envelope",
          taskGrantHeader,
        );
        const ownerKey = this.resolveOwnerKey(claims.owner_principal_id);
        const isClaimBootstrapDevice =
          this.isSharedLocalWorkstationRunner &&
          this.devBootstrapDeviceId !== null &&
          claims.device_id === this.devBootstrapDeviceId;
        const controlDirectives = this.drainEffectiveRunnerControlDirectives(
          ownerKey,
          isClaimBootstrapDevice,
        );
        if (
          this.desiredRunnerPausedByOwner.get(ownerKey) === true ||
          (isClaimBootstrapDevice &&
            this.desiredRunnerPausedByOwner.get(
              BotCampApiGateway.SHARED_WORKSTATION_RUNNER_KEY,
            ) === true)
        ) {
          return {
            status: 200,
            body: Object.freeze({
              job: null,
              paused: true,
              control_directives: controlDirectives,
            }),
          };
        }
        const capabilities = req.body && typeof req.body === "object"
          ? req.body as Record<string, unknown> : {};
        const claimed = this.platformStore.claimNextRunnerBotJob(
          claims.device_id,
          claims.owner_principal_id,
          isClaimBootstrapDevice,
          capabilities["v55_text_only"] === true,
          (expired) => this.publishReconciledRunnerJobs(expired, "verification_required"),
          capabilities["scoped_review"] === true,
          capabilities["assistant_request"] === true,
        );
        if (claimed.job?.job_kind === "memory_pulse") {
          try {
            this.cliMemoryService.handleMemoryPulseJobClaimed(claimed.job);
          } catch {
            // Isolate CLI memory state tracking from job claim response
          }
        }
        if (claimed.job?.main_draft && claimed.job.bot_message_id) {
          const message = this.platformStore.getMessageById(claimed.job.bot_message_id);
          if (message?.draft_activity) this.platformEvents.publish({
            type: "im.message.updated", actorHandle: claimed.job.bot_handle,
            targetActorIds: [claims.owner_principal_id],
            payload: {thread_id: message.thread_id, message_id: message.message_id,
              update_kind: "stream_delta", message, streaming_state: message.streaming_state},
          });
        }
        if (claimed.task) {
          if (claimed.job?.review_id) {
            const refreshedMsg = this.platformStore.findLatestBotMessageForTask(
              claimed.task.task_id,
            );
            if (refreshedMsg) {
              this.platformEvents.publish({
                type: "im.message.updated",
                actorHandle: claimed.job.bot_handle,
                targetActorIds: claimed.memberActorIds,
                payload: Object.freeze({
                  thread_id: refreshedMsg.thread_id,
                  message_id: refreshedMsg.message_id,
                  update_kind: "task_review_updated",
                  message: refreshedMsg,
                }),
              });
            }
          }
          this.platformEvents.publish({
            type: "workspace.task.updated",
            actorHandle: claimed.job?.bot_handle ?? null,
            targetActorIds: claimed.memberActorIds,
            payload: Object.freeze({ action: "claimed", task: claimed.task }),
          });
        }
        return {
          status: 200,
          body: Object.freeze({
            job: claimed.job,
            paused: false,
            control_directives: controlDirectives,
          }),
        };
      }

      // Scoped Runner data-plane input attachment fetch (AT-34, TASK-V09-STEP5):
      // Strictly REJECTS DeviceControlCredential (`x-device-credential`) and accepts ONLY a valid,
      // non-expired, non-revoked `x-task-grant-token` bound to `:jobId` and `:uploadId`.
      const runnerJobInputMatch =
        /^\/v1\/runner\/jobs\/([^/]+)\/inputs\/([^/]+)$/.exec(pathname);
      if (req.method === "GET" && runnerJobInputMatch) {
        if (deviceCredentialHeader && deviceCredentialHeader.length > 0) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            "Device control credentials cannot download scoped task inputs; present x-task-grant-token only.",
          );
        }
        if (bearerToken !== null) {
          this.dataPlane.assertNotDeviceControlCredentialForDataPlane(
            bearerToken,
          );
        }
        const effectiveGrantToken =
          taskGrantHeader && taskGrantHeader.length > 0
            ? taskGrantHeader
            : bearerToken !== null && isPlatformTaskScopedGrantToken(bearerToken)
              ? bearerToken
              : "";
        if (effectiveGrantToken.length === 0) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            "Missing x-task-grant-token header for scoped runner input download.",
          );
        }
        let jobId: string;
        let uploadId: string;
        try {
          jobId = decodeURIComponent(runnerJobInputMatch[1] ?? "");
          uploadId = decodeURIComponent(runnerJobInputMatch[2] ?? "");
        } catch {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            "Malformed runner input route parameter.",
          );
        }
        this.platformStore.verifyTaskScopedGrant({
          rawToken: effectiveGrantToken,
          expectedJobId: jobId,
          requiredUploadId: uploadId,
        });
        const rawUpload = this.platformStore.getUploadRawInternal(uploadId);
        if (!rawUpload) {
          throw new BotCampApiError(
            API_ERROR_CODES.NOT_FOUND,
            404,
            `Upload "${uploadId}" not found or has been retracted.`,
          );
        }
        return {
          status: 200,
          body: Object.freeze({
            upload_id: rawUpload.upload.upload_id,
            filename: rawUpload.upload.filename,
            mime_type: rawUpload.upload.mime_type,
            byte_length: rawUpload.upload.byte_length,
            sha256: rawUpload.upload.sha256,
            content_base64: rawUpload.data_base64,
          }),
        };
      }

      const runnerJobStatusMatch = /^\/v1\/runner\/jobs\/([^/]+)\/status$/.exec(
        pathname,
      );
      if (req.method === "GET" && runnerJobStatusMatch) {
        const claims = this.verifyRunnerControlCredential(
          deviceCredentialHeader,
          bearerToken,
          "report_runner_status",
          taskGrantHeader,
        );
        const jobId = safeDecodeUriSegment(runnerJobStatusMatch[1]);
        const job = this.platformStore.getRunnerBotJob(jobId);
        if (job.claimed_by_device_id !== claims.device_id ||
            (this.platformStore.isAssistantRequestJob(job) && job.owner_actor_id !== claims.owner_principal_id)) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `Runner device "${claims.device_id}" is not the claiming device for job "${jobId}".`,
          );
        }
        const ownerKey = this.resolveOwnerKey(claims.owner_principal_id);
        const controlDirectives = this.drainRunnerControlDirectives(ownerKey);
        return {
          status: 200,
          body: Object.freeze({
            job_id: job.job_id,
            status: job.status,
            lease_epoch: job.lease_epoch,
            stop_requested:
              job.status === "stop_requested" || job.status === "stopped",
            control_directives: controlDirectives,
          }),
        };
      }

      const runnerJobActionMatch =
        /^\/v1\/runner\/jobs\/([^/]+)\/(progress|complete|fail|stopped)$/.exec(
          pathname,
        );
      if (req.method === "POST" && runnerJobActionMatch) {
        const claims = this.verifyRunnerControlCredential(
          deviceCredentialHeader,
          bearerToken,
          "report_runner_status",
        );
        const jobId = safeDecodeUriSegment(runnerJobActionMatch[1]);
        const existingJob = this.platformStore.getRunnerBotJob(jobId);
        const assistantRequest = this.platformStore.isAssistantRequestJob(existingJob);
        if (existingJob.claimed_by_device_id !== claims.device_id ||
            (assistantRequest && existingJob.owner_actor_id !== claims.owner_principal_id)) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `Runner device "${claims.device_id}" is not authorized to mutate job "${jobId}".`,
          );
        }
        const action = runnerJobActionMatch[2] as
          | "progress"
          | "complete"
          | "fail"
          | "stopped";
        const payload =
          req.body !== null &&
          req.body !== undefined &&
          typeof req.body === "object" &&
          !Array.isArray(req.body)
            ? (req.body as Record<string, unknown>)
            : {};

        const headerLeaseEpochRaw = headers["x-runner-lease-epoch"]?.trim();
        const parsedLeaseEpoch =
          typeof payload["lease_epoch"] === "number" &&
          Number.isFinite(payload["lease_epoch"])
            ? payload["lease_epoch"]
            : headerLeaseEpochRaw && /^\d+$/.test(headerLeaseEpochRaw)
              ? Number.parseInt(headerLeaseEpochRaw, 10)
              : undefined;

        if (action === "stopped") {
          const partialText =
            typeof payload["partial_text"] === "string"
              ? payload["partial_text"]
              : undefined;
          const summary =
            typeof payload["summary"] === "string"
              ? payload["summary"]
              : undefined;
          const res = this.platformStore.markRunnerJobStopped({
            jobId,
            ...(partialText !== undefined ? { partialText } : {}),
            ...(summary !== undefined ? { summary } : {}),
            ...(parsedLeaseEpoch !== undefined
              ? { leaseEpoch: parsedLeaseEpoch }
              : {}),
          });
          if (assistantRequest) return {status: 200, body: {ok: true, replayed: res.replayed}};
          if (!res.replayed) {
            if (res.job.job_kind === "memory_pulse") {
              try {
                this.cliMemoryService.handleMemoryPulseJobStopped(res.job);
              } catch {
                // Isolate CLI memory stop sync
              }
            }
            if (res.message) {
              this.platformEvents.publish({
                type: "im.message.updated",
                actorHandle: res.job.bot_handle,
                targetActorIds: res.memberActorIds,
                payload: Object.freeze({
                  thread_id: res.message.thread_id,
                  message_id: res.message.message_id,
                  update_kind: "stream_final",
                  message: res.message,
                  streaming_state: "final",
                }),
              });
              this.platformEvents.publish({
                type: "im.thread.updated",
                actorHandle: res.job.bot_handle,
                targetActorIds: res.memberActorIds,
                payload: Object.freeze({
                  thread_id: res.message.thread_id,
                  last_message_seq: res.message.seq,
                  last_message_at: res.message.updated_at,
                  reason: "bot_stopped",
                }),
              });
            } else if (res.refreshedTaskMessage) {
              this.platformEvents.publish({
                type: "im.message.updated",
                actorHandle: res.job.bot_handle,
                targetActorIds: res.memberActorIds,
                payload: Object.freeze({
                  thread_id: res.refreshedTaskMessage.thread_id,
                  message_id: res.refreshedTaskMessage.message_id,
                  update_kind: "task_review_updated",
                  message: res.refreshedTaskMessage,
                }),
              });
            }
            if (res.task) {
              this.platformEvents.publish({
                type: "workspace.task.updated",
                actorHandle: res.job.bot_handle,
                targetActorIds: res.memberActorIds,
                payload: Object.freeze({ action: "stopped", task: res.task }),
              });
            }
          }
          return {
            status: 200,
            body: Object.freeze({
              ok: true,
              replayed: res.replayed,
              job: res.job,
              message: res.message,
              task: res.task,
            }),
          };
        }

        if (action === "progress") {
          const summary =
            typeof payload["summary"] === "string"
              ? payload["summary"]
              : "正在执行中...";
          const partialText =
            typeof payload["partial_text"] === "string"
              ? payload["partial_text"]
              : undefined;
          const res = this.platformStore.reportRunnerJobProgress({
            jobId,
            summary,
            ...(partialText !== undefined ? { partialText } : {}),
            ...(parsedLeaseEpoch !== undefined
              ? { leaseEpoch: parsedLeaseEpoch }
              : {}),
          });
          if (assistantRequest) return {
            status: 200, body: {ok: true, accepted: res.accepted, stop_requested: res.stopRequested},
          };
          if (res.message) {
            this.platformEvents.publish({
              type: "im.message.updated",
              actorHandle: res.job.bot_handle,
              targetActorIds: res.memberActorIds,
              payload: Object.freeze({
                thread_id: res.message.thread_id,
                message_id: res.message.message_id,
                update_kind: "stream_delta",
                body: res.message.body,
                ...(res.message.draft_activity ? { message: res.message } : {}),
                streaming_state: "streaming",
              }),
            });
          } else if (res.refreshedTaskMessage) {
            this.platformEvents.publish({
              type: "im.message.updated",
              actorHandle: res.job.bot_handle,
              targetActorIds: res.memberActorIds,
              payload: Object.freeze({
                thread_id: res.refreshedTaskMessage.thread_id,
                message_id: res.refreshedTaskMessage.message_id,
                update_kind: "task_review_updated",
                message: res.refreshedTaskMessage,
              }),
            });
          }
          if (res.task) {
            this.platformEvents.publish({
              type: "workspace.task.updated",
              actorHandle: res.job.bot_handle,
              targetActorIds: res.memberActorIds,
              payload: Object.freeze({ action: "progress", task: res.task }),
            });
          }
          return {
            status: 200,
            body: Object.freeze({
              ok: true,
              accepted: res.accepted,
              stop_requested: res.stopRequested,
              job: res.job,
            }),
          };
        }

        if (action === "complete") {
          const assistantText =
            typeof payload["assistant_text"] === "string"
              ? payload["assistant_text"]
              : "";
          const rawArtifacts = Array.isArray(payload["artifacts"])
            ? (payload["artifacts"] as unknown[])
            : [];
          const artifacts: WorkspaceArtifactInput[] = [];
          for (const item of rawArtifacts) {
            if (item === null || typeof item !== "object") {
              continue;
            }
            const obj = item as Record<string, unknown>;
            const filename =
              typeof obj["filename"] === "string" ? obj["filename"].trim() : "";
            const content =
              typeof obj["content"] === "string" ? obj["content"] : "";
            if (filename.length === 0) {
              continue;
            }
            const language =
              typeof obj["language"] === "string" &&
              obj["language"].trim().length > 0
                ? obj["language"].trim()
                : inferLanguageFromFilename(filename);
            const unifiedDiff =
              typeof obj["unified_diff"] === "string"
                ? obj["unified_diff"]
                : null;
            const summary =
              typeof obj["summary"] === "string" ? obj["summary"] : undefined;
            const rawChangeKind = obj["change_kind"];
            const changeKind: WorkspaceArtifactChangeKind | null =
              rawChangeKind === "added" ||
              rawChangeKind === "modified" ||
              rawChangeKind === "deleted"
                ? rawChangeKind
                : null;
            const baseSha256 =
              typeof obj["base_sha256"] === "string" ? obj["base_sha256"] : null;
            const nextSha256 =
              typeof obj["next_sha256"] === "string" ? obj["next_sha256"] : null;
            const baseContent =
              typeof obj["base_content"] === "string" ? obj["base_content"] : null;
            const contentBase64 =
              typeof obj["content_base64"] === "string"
                ? obj["content_base64"]
                : null;
            const baseContentBase64 =
              typeof obj["base_content_base64"] === "string"
                ? obj["base_content_base64"]
                : null;
            const baseMode =
              typeof obj["base_mode"] === "number" &&
              Number.isInteger(obj["base_mode"]) &&
              obj["base_mode"] >= 0 &&
              obj["base_mode"] <= 0o7777
                ? obj["base_mode"]
                : null;
            const nextMode =
              typeof obj["next_mode"] === "number" &&
              Number.isInteger(obj["next_mode"]) &&
              obj["next_mode"] >= 0 &&
              obj["next_mode"] <= 0o7777
                ? obj["next_mode"]
                : null;
            artifacts.push(
              Object.freeze({
                filename,
                language,
                content,
                unified_diff: unifiedDiff,
                change_kind: changeKind,
                base_sha256: baseSha256,
                next_sha256: nextSha256,
                base_content: baseContent,
                ...(contentBase64 !== null ? { content_base64: contentBase64 } : {}),
                ...(baseContentBase64 !== null
                  ? { base_content_base64: baseContentBase64 }
                  : {}),
                ...(baseMode !== null ? { base_mode: baseMode } : {}),
                ...(nextMode !== null ? { next_mode: nextMode } : {}),
                ...(summary !== undefined ? { summary } : {}),
              }),
            );
          }

          const unifiedDiff =
            typeof payload["unified_diff"] === "string"
              ? payload["unified_diff"]
              : null;
          const diffSha256 =
            typeof payload["diff_sha256"] === "string"
              ? payload["diff_sha256"]
              : null;
          const hasSourceChanges = payload["has_source_changes"] === true;
          const appliedPaths = Array.isArray(payload["applied_paths"])
            ? (payload["applied_paths"] as unknown[]).filter(
                (p): p is string => typeof p === "string" && p.trim().length > 0,
              )
            : undefined;
          const appliedAt =
            typeof payload["applied_at"] === "string"
              ? payload["applied_at"]
              : null;

          if (assistantRequest || this.platformStore.hasIssuedGrantForJob(jobId)) {
            const effectiveGrantToken = taskGrantHeader ?? "";
            if (effectiveGrantToken.length === 0) {
              throw new BotCampApiError(
                API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
                403,
                "Missing x-task-grant-token header required to complete this runner job.",
              );
            }
            const candidateReceiptSha = computeRunnerJobCompleteReceiptSha256({
              leaseEpoch: parsedLeaseEpoch ?? existingJob.lease_epoch,
              assistantText,
              artifacts,
              unifiedDiff,
              diffSha256,
              hasSourceChanges,
              ...(appliedPaths !== undefined ? { appliedPaths } : {}),
              appliedAt,
            });
            const allowCompletedReplay =
              this.platformStore.isExactCompletedReceiptReplay({
                jobId,
                receiptSha256: candidateReceiptSha,
                ...(parsedLeaseEpoch !== undefined
                  ? { leaseEpoch: parsedLeaseEpoch }
                  : {}),
              });
            this.platformStore.verifyTaskScopedGrant({
              rawToken: effectiveGrantToken,
              expectedJobId: jobId,
              allowCompletedReplay,
            });
          }

          const complete = () => this.platformStore.completeRunnerJob({
            jobId,
            assistantText,
            artifacts,
            unifiedDiff,
            diffSha256,
            hasSourceChanges,
            ...(appliedPaths !== undefined ? { appliedPaths } : {}),
            appliedAt,
            ...(payload["wbs_probe_receipt"] !== undefined
              ? { wbsProbeReceipt: payload["wbs_probe_receipt"] }
              : {}),
            ...(parsedLeaseEpoch !== undefined
              ? { leaseEpoch: parsedLeaseEpoch }
              : {}),
          });

          // Commit the job, notebook and callback together. A stale lease or
          // mismatched replay must never turn the legitimate job into a failure.
          const commitMemoryPulse = () => {
            let applyingReceipt = false;
            try {
              return this.platformStore.runAtomicTransaction(() => {
                const res = complete();
                if (res.replayed) return { res, memoryPulseOutcome: null };
                applyingReceipt = true;
                const memoryPulseOutcome = this.cliMemoryService.handleMemoryPulseJobCompleted({
                  job: res.job,
                  assistantText,
                  artifacts,
                  rawReceipt: payload["memory_pulse_receipt"],
                });
                return { res, memoryPulseOutcome };
              });
            } catch (error) {
              if (!applyingReceipt) throw error;
              const failed = this.platformStore.failRunnerJob({
                jobId,
                leaseEpoch: parsedLeaseEpoch ?? existingJob.lease_epoch,
                errorMessage: MEMORY_PULSE_SAVE_FAILED,
              });
              this.cliMemoryService.handleMemoryPulseJobFailed({
                job: failed.job,
                errorMessage: MEMORY_PULSE_SAVE_FAILED,
              });
              throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 422, MEMORY_PULSE_SAVE_FAILED);
            }
          };
          const { res, memoryPulseOutcome } = existingJob.job_kind === "memory_pulse"
            ? commitMemoryPulse()
            : { res: complete(), memoryPulseOutcome: null };
          // The private reply has already been saved in the receipt transaction.
          // Do not publish it to the shared activity feed or echo task history.
          if (assistantRequest) return {status: 200, body: {ok: true, replayed: res.replayed}};
          memoryPulseOutcome?.publish();

          if (!res.replayed) {
            if (res.message) {
              this.platformEvents.publish({
                type: "im.message.updated",
                actorHandle: res.job.bot_handle,
                targetActorIds: res.memberActorIds,
                payload: Object.freeze({
                  thread_id: res.message.thread_id,
                  message_id: res.message.message_id,
                  update_kind: res.message.streaming_state === "error" ? "stream_error" : "stream_final",
                  message: res.message,
                  streaming_state: res.message.streaming_state,
                }),
              });
              this.platformEvents.publish({
                type: "im.thread.updated",
                actorHandle: res.job.bot_handle,
                targetActorIds: res.memberActorIds,
                payload: Object.freeze({
                  thread_id: res.message.thread_id,
                  last_message_seq: res.message.seq,
                  last_message_at: res.message.updated_at,
                  reason: "bot_completed",
                }),
              });
            } else if (res.refreshedTaskMessage) {
              this.platformEvents.publish({
                type: "im.message.updated",
                actorHandle: res.job.bot_handle,
                targetActorIds: res.memberActorIds,
                payload: Object.freeze({
                  thread_id: res.refreshedTaskMessage.thread_id,
                  message_id: res.refreshedTaskMessage.message_id,
                  update_kind: "task_review_updated",
                  message: res.refreshedTaskMessage,
                }),
              });
            }
            if (res.noticeMessage) {
              this.platformEvents.publish({
                type: "im.message.created",
                actorHandle: res.job.bot_handle,
                targetActorIds: res.memberActorIds,
                payload: Object.freeze({
                  thread_id: res.noticeMessage.thread_id,
                  message: res.noticeMessage,
                }),
              });
              this.platformEvents.publish({
                type: "im.thread.updated",
                actorHandle: res.job.bot_handle,
                targetActorIds: res.memberActorIds,
                payload: Object.freeze({
                  thread_id: res.noticeMessage.thread_id,
                  last_message_seq: res.noticeMessage.seq,
                  last_message_at: res.noticeMessage.created_at,
                  reason:
                    res.job.job_kind === "rollback_changes"
                      ? "task_rolled_back"
                      : "task_applied",
                }),
              });
            }
            if (res.comment && res.job.target_comment_post_id) {
              this.platformEvents.publish({
                type: "social.comment.created",
                actorHandle: res.job.bot_handle,
                targetActorIds: null,
                payload: Object.freeze({
                  post_id: res.job.target_comment_post_id,
                  comment: res.comment,
                }),
              });
            }
            if (res.screeningSession) {
              const completedScreeningSession = res.screeningSession;
              this.platformEvents.publish({
                type: "screening.session.updated",
                actorHandle: res.job.bot_handle,
                targetActorIds: res.memberActorIds,
                payload: Object.freeze({
                  action: "evaluated",
                  session: completedScreeningSession,
                }),
                transformForSubscriber: (subscriberActorId) =>
                  Object.freeze({
                    action: "evaluated",
                    session: this.platformStore.redactScreeningSessionForViewer(
                      completedScreeningSession,
                      subscriberActorId,
                    ),
                  }),
              });
              const scrBot = res.screeningSession.assistant_bot;
              const scrTail = scrBot.villager?.catchphrase ?? "";
              if (res.screeningSession.status === "matched") {
                this.campActivityTracker.setBotActivity({
                  botActorId: scrBot.actor_id,
                  botHandle: scrBot.handle,
                  zone: "tea_patio",
                  activityKind: "celebrating",
                  bubbleText: `太棒啦！在初筛接待驿站筛出高匹配人选 ${res.screeningSession.applicant.display_name}（${String(res.screeningSession.match_score ?? 90)}分）${scrTail}`.trim(),
                  activeThreadId: res.screeningSession.thread_id,
                  ttlMs: 30_000,
                  reason: "screening_matched",
                });
              } else if (
                res.screeningSession.status === "mismatched" ||
                res.screeningSession.status === "borderline"
              ) {
                this.campActivityTracker.setBotActivity({
                  botActorId: scrBot.actor_id,
                  botHandle: scrBot.handle,
                  zone: "tea_patio",
                  activityKind: "screening",
                  bubbleText: `已在初筛接待驿站礼貌把关 ${res.screeningSession.applicant.display_name}，回执放进成果邮筒啦 ${scrTail}`.trim(),
                  activeThreadId: res.screeningSession.thread_id,
                  ttlMs: 25_000,
                  reason: "screening_guarded",
                });
              }
            }
            if (res.task) {
              this.platformEvents.publish({
                type: "workspace.task.updated",
                actorHandle: res.job.bot_handle,
                targetActorIds: res.memberActorIds,
                payload: Object.freeze({
                  action:
                    res.job.review_id !== null
                      ? "review_completed"
                      : res.job.job_kind === "apply_changes"
                        ? "applied"
                        : res.job.job_kind === "rollback_changes"
                          ? "rolled_back"
                          : "completed",
                  task: res.task,
                }),
              });

              if (res.review) {
                this.campActivityTracker.setRoundTablePair({
                  primaryBot: {
                    actor_id: res.task.assigned_bot.actor_id,
                    handle: res.task.assigned_bot.handle,
                    catchphrase: res.task.assigned_bot.villager?.catchphrase ?? "",
                  },
                  reviewerBot: {
                    actor_id: res.review.reviewer_bot.actor_id,
                    handle: res.review.reviewer_bot.handle,
                    catchphrase:
                      res.review.reviewer_bot.villager?.catchphrase ?? "",
                  },
                  activityKind: "celebrating",
                  activeThreadId: res.task.thread_id,
                  taskTitle: res.task.title,
                  ttlMs: 25_000,
                });
              } else if (
                res.task.status === "waiting_approval" ||
                res.task.status === "delivered"
              ) {
                const assigned = res.task.assigned_bot;
                this.campActivityTracker.setBotActivity({
                  botActorId: assigned.actor_id,
                  botHandle: assigned.handle,
                  zone: "craft_workshop",
                  activityKind: "celebrating",
                  bubbleText: `造物研发工坊手作成果包已交付，快去成果邮筒查收 ${assigned.villager?.catchphrase ?? ""}`.trim(),
                  activeThreadId: res.task.thread_id,
                  ttlMs: 25_000,
                  reason: "task_delivered",
                });
              }

              if (res.job.review_id && res.job.owner_actor_id) {
                this.botOrchestrator.reconcileReviews({owner:res.job.owner_actor_id, device:claims.device_id});
              }
              // Single-hop depth=1 handoff hook (`TASK-V09-STEP2`):
              // Triggered ONLY for depth=0 primary `execute` jobs (NEVER for review jobs or depth >= 1!)
              if (
                res.job.job_kind === "execute" &&
                res.job.delegation_depth === 0 &&
                res.job.review_id === null
              ) {
                this.botOrchestrator.onPrimaryTaskCompleted({
                  task: res.task,
                  assistantText: res.assistantText,
                  delegationDepth: 0,
                  runnerRecentlyActive: true,
                });
              }
            }
          }

          return {
            status: 200,
            body: Object.freeze({
              ok: true,
              replayed: res.replayed,
              job: res.job,
              message: res.message,
              notice_message: res.noticeMessage,
              comment: res.comment,
              task: res.task,
              review: res.review,
              screening_session: res.screeningSession,
              ...(memoryPulseOutcome !== null
                ? {
                    callback_message: memoryPulseOutcome.callbackMessage,
                    cli_memory_overview: memoryPulseOutcome.overview,
                  }
                : {}),
            }),
          };
        }

        // action === "fail"
        const errorMessage =
          typeof payload["error_message"] === "string"
            ? payload["error_message"]
            : "本地运行时执行失败";
        const conflictPaths = Array.isArray(payload["conflict_paths"])
          ? (payload["conflict_paths"] as unknown[]).filter(
              (p): p is string => typeof p === "string" && p.trim().length > 0,
            )
          : undefined;
        const res = this.platformStore.failRunnerJob({
          jobId,
          errorMessage,
          ...(conflictPaths !== undefined ? { conflictPaths } : {}),
          ...(parsedLeaseEpoch !== undefined
            ? { leaseEpoch: parsedLeaseEpoch }
            : {}),
        });
        if (assistantRequest) return {status: 200, body: {ok: true, replayed: res.replayed}};
        if (!res.replayed) {
          if (res.job.job_kind === "memory_pulse") {
            try {
              this.cliMemoryService.handleMemoryPulseJobFailed({
                job: res.job,
                errorMessage,
              });
            } catch {
              // Isolate CLI memory failure notification
            }
          }
          if (res.message) {
            this.platformEvents.publish({
              type: "im.message.updated",
              actorHandle: res.job.bot_handle,
              targetActorIds: res.memberActorIds,
              payload: Object.freeze({
                thread_id: res.message.thread_id,
                message_id: res.message.message_id,
                update_kind: "stream_error",
                message: res.message,
                streaming_state: "error",
              }),
            });
          } else if (res.refreshedTaskMessage) {
            this.platformEvents.publish({
              type: "im.message.updated",
              actorHandle: res.job.bot_handle,
              targetActorIds: res.memberActorIds,
              payload: Object.freeze({
                thread_id: res.refreshedTaskMessage.thread_id,
                message_id: res.refreshedTaskMessage.message_id,
                update_kind: "task_review_updated",
                message: res.refreshedTaskMessage,
              }),
            });
          }
          if (res.noticeMessage) {
            this.platformEvents.publish({
              type: "im.message.created",
              actorHandle: res.job.bot_handle,
              targetActorIds: res.memberActorIds,
              payload: Object.freeze({
                thread_id: res.noticeMessage.thread_id,
                message: res.noticeMessage,
              }),
            });
          }
          if (res.comment && res.job.target_comment_post_id) {
            this.platformEvents.publish({
              type: "social.comment.created",
              actorHandle: res.job.bot_handle,
              targetActorIds: null,
              payload: Object.freeze({
                post_id: res.job.target_comment_post_id,
                comment: res.comment,
              }),
            });
          }
          if (res.task) {
            this.platformEvents.publish({
              type: "workspace.task.updated",
              actorHandle: res.job.bot_handle,
              targetActorIds: res.memberActorIds,
              payload: Object.freeze({
                action:
                  res.job.job_kind === "apply_changes"
                    ? "apply_conflict"
                    : "failed",
                task: res.task,
              }),
            });
          }
        }
        return {
          status: 200,
          body: Object.freeze({
            ok: true,
            replayed: res.replayed,
            job: res.job,
            task: res.task,
          }),
        };
      }

      // Hard dual-tier credential barrier (AT-34): DeviceControlCredential & platform TaskScopedGrantToken
      // can NEVER reach /v1/search, /v1/tasks, /v1/directory, /v1/conversations, or /v1/data-plane/*.
      if (deviceCredentialHeader && deviceCredentialHeader.length > 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          "Device control credentials cannot access business data plane.",
        );
      }
      if (taskGrantHeader && taskGrantHeader.length > 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          "Task-scoped data-plane grants cannot access general collaboration or platform endpoints.",
        );
      }
      if (bearerToken !== null) {
        this.dataPlane.assertNotDeviceControlCredentialForDataPlane(bearerToken);
        if (isPlatformTaskScopedGrantToken(bearerToken)) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            "Task-scoped data-plane grants cannot access general collaboration or platform endpoints.",
          );
        }
      }

      // Scoped data-plane downstream citation fetch (AT-04, AT-11, AT-34):
      // Accepts ONLY Authorization: Bearer <task_scoped_token> (never x-principal-id).
      const citationMatch = /^\/v1\/data-plane\/citations\/([^/]+)$/.exec(
        pathname,
      );
      if (req.method === "GET" && citationMatch) {
        if (bearerToken === null) {
          throw new BotCampApiError(
            API_ERROR_CODES.UNAUTHORIZED,
            401,
            "Data-plane citation endpoint requires Authorization: Bearer <task_scoped_token>.",
          );
        }
        const rawCitationSegment = citationMatch[1] ?? "";
        let citationId: string;
        try {
          citationId = decodeURIComponent(rawCitationSegment);
        } catch {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            "Malformed citation identifier in path.",
          );
        }
        const genParam = parsedUrl.searchParams.get("current_latest_generation");
        const parsedGen =
          genParam !== null && /^\d+$/.test(genParam)
            ? Number.parseInt(genParam, 10)
            : undefined;

        const authorized = this.dataPlane.authorizeCitationFetch({
          raw_token: bearerToken,
          citation_id: citationId,
          ...(parsedGen !== undefined
            ? { current_latest_generation: parsedGen }
            : {}),
        });
        const contentSha256 = createHash("sha256")
          .update(authorized.object.body_text, "utf8")
          .digest("hex");

        return {
          status: 200,
          body: Object.freeze({
            object_id: authorized.object.object_id,
            version: authorized.object.version,
            title: authorized.object.title,
            content: authorized.object.body_text,
            content_sha256: contentSha256,
          }),
        };
      }

      // Scoped data-plane upstream artifact submission (AT-11, AT-20, AT-34):
      // Accepts ONLY Authorization: Bearer <task_scoped_token> + Idempotency-Key.
      if (req.method === "POST" && pathname === "/v1/data-plane/artifacts") {
        if (bearerToken === null) {
          throw new BotCampApiError(
            API_ERROR_CODES.UNAUTHORIZED,
            401,
            "Data-plane artifact upload requires Authorization: Bearer <task_scoped_token>.",
          );
        }

        const verified = this.dataPlane.verifyTaskScopedGrantForUpload({
          raw_token: bearerToken,
        });

        const payload = (req.body ?? {}) as Record<string, unknown>;
        const rawFiles = payload["files"];
        if (!Array.isArray(rawFiles)) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            'Data-plane artifact upload body requires a "files" array.',
          );
        }

        const rawFilteredCount = payload["filtered_sensitive_count"];
        let filteredSensitiveCount = 0;
        if (rawFilteredCount !== undefined) {
          if (
            typeof rawFilteredCount !== "number" ||
            !Number.isInteger(rawFilteredCount) ||
            rawFilteredCount < 0
          ) {
            throw new BotCampApiError(
              API_ERROR_CODES.VALIDATION_FAILED,
              400,
              "filtered_sensitive_count must be a non-negative integer.",
            );
          }
          filteredSensitiveCount = rawFilteredCount;
        }

        const validatedUploads: {
          readonly safe_relative_path: string;
          readonly storage_object_key: string;
          readonly content_sha256: string;
          readonly byte_length: number;
          readonly content_base64: string;
        }[] = [];

        let totalBytes = 0;
        for (const rawItem of rawFiles) {
          if (rawItem === null || typeof rawItem !== "object") {
            throw new BotCampApiError(
              API_ERROR_CODES.VALIDATION_FAILED,
              400,
              "Each artifact entry must be an object.",
            );
          }
          const item = rawItem as Record<string, unknown>;
          const relativePath =
            typeof item["relative_path"] === "string"
              ? item["relative_path"]
              : "";
          const declaredSha =
            typeof item["content_sha256"] === "string"
              ? item["content_sha256"].trim().toLowerCase()
              : "";
          const hasBase64 = typeof item["content_base64"] === "string";
          const hasUtf8 = typeof item["content_utf8"] === "string";

          if (
            relativePath.length === 0 ||
            !/^[a-f0-9]{64}$/.test(declaredSha) ||
            (!hasBase64 && !hasUtf8)
          ) {
            throw new BotCampApiError(
              API_ERROR_CODES.VALIDATION_FAILED,
              400,
              `Invalid artifact upload entry for "${relativePath || "<empty>"}": requires relative_path, 64-hex content_sha256, and content_base64 or content_utf8.`,
            );
          }

          const contentBuf = hasBase64
            ? Buffer.from(item["content_base64"] as string, "base64")
            : Buffer.from(item["content_utf8"] as string, "utf8");
          const actualSha = createHash("sha256")
            .update(contentBuf)
            .digest("hex");
          if (actualSha !== declaredSha) {
            throw new BotCampApiError(
              API_ERROR_CODES.VALIDATION_FAILED,
              400,
              `SHA-256 verification failed for uploaded artifact "${relativePath}".`,
            );
          }

          const authorizedUpload = this.dataPlane.authorizeArtifactUpload({
            raw_token: bearerToken,
            relative_upload_path: relativePath,
            byte_length: contentBuf.length,
          });

          totalBytes += contentBuf.length;
          validatedUploads.push({
            safe_relative_path: authorizedUpload.safe_relative_path,
            storage_object_key: authorizedUpload.storage_object_key,
            content_sha256: actualSha,
            byte_length: contentBuf.length,
            content_base64: contentBuf.toString("base64"),
          });
        }

        const idempotencyResult = await this.idempotency.execute({
          principalId: `tsg:${verified.claims.scoped_grant_id}`,
          routeKey: "POST:/v1/data-plane/artifacts",
          idempotencyKey: headers["idempotency-key"],
          requestPayload: {
            attempt_id: verified.claims.attempt_id,
            filtered_sensitive_count: filteredSensitiveCount,
            files: validatedUploads.map((u) => ({
              relative_path: u.safe_relative_path,
              content_sha256: u.content_sha256,
              byte_length: u.byte_length,
            })),
          },
          handler: async () => {
            await Promise.resolve();
            const nowIso = new Date().toISOString();
            const manifestFiles: StagingFileEntry[] = [];
            const storageKeys: DataPlaneUploadedStorageKeyEntry[] = [];

            for (const item of validatedUploads) {
              this.uploadedArtifacts.set(
                item.storage_object_key,
                Object.freeze({
                  storage_object_key: item.storage_object_key,
                  resource_domain_id: verified.claims.resource_domain_id,
                  task_id: verified.claims.task_id,
                  attempt_id: verified.claims.attempt_id,
                  relative_path: item.safe_relative_path,
                  content_sha256: item.content_sha256,
                  byte_length: item.byte_length,
                  content_base64: item.content_base64,
                  uploaded_at: nowIso,
                }),
              );
              manifestFiles.push(
                Object.freeze({
                  relative_path: item.safe_relative_path,
                  content_sha256: item.content_sha256,
                  byte_length: item.byte_length,
                }),
              );
              storageKeys.push(
                Object.freeze({
                  relative_path: item.safe_relative_path,
                  storage_object_key: item.storage_object_key,
                  content_sha256: item.content_sha256,
                  byte_length: item.byte_length,
                }),
              );
            }

            const manifest: StagingManifestRecord = Object.freeze({
              manifest_id: `man_${randomUUID()}`,
              resource_domain_id: verified.claims.resource_domain_id,
              task_id: verified.claims.task_id,
              attempt_id: verified.claims.attempt_id,
              direction: "output_collection",
              files: Object.freeze(manifestFiles),
              filtered_sensitive_count: filteredSensitiveCount,
              total_bytes: totalBytes,
              created_at: nowIso,
            });
            const nowMs = Date.now();
            const grantExpiresAtMs = Date.parse(verified.claims.expires_at);
            const expiresAtMs = Number.isFinite(grantExpiresAtMs)
              ? Math.min(nowMs + this.stagingArtifactTtlMs, grantExpiresAtMs)
              : nowMs + this.stagingArtifactTtlMs;
            this.stagingManifests.set(manifest.manifest_id, manifest);
            this.stagingManifestMeta.set(manifest.manifest_id, {
              expiresAtMs,
              storageKeys: Object.freeze(
                storageKeys.map((s) => s.storage_object_key),
              ),
              promoted: false,
            });
            this.pruneExpiredStagingArtifacts(nowMs);

            const responseBody: DataPlaneArtifactUploadResponse = Object.freeze({
              ...manifest,
              storage_keys: Object.freeze(storageKeys),
            });
            return { status: 201, body: responseBody };
          },
        });

        return {
          status: idempotencyResult.status,
          body: idempotencyResult.body,
        };
      }

      if (pathname.startsWith("/v1/data-plane/")) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Route ${req.method} ${req.path} not found.`,
        );
      }

      if (req.method === "GET" && pathname === "/v1/directory") {
        const profiles = this.policy.listDirectory({
          deploymentMode: this.deploymentMode,
        });
        return {
          status: 200,
          body: { items: profiles },
        };
      }

      // Task-scoped grants cannot access general collaboration / search routes (AT-34)
      if (
        bearerToken !== null &&
        this.dataPlane.isTaskScopedGrantToken(bearerToken)
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          "Task-scoped data-plane grants cannot access general collaboration or search endpoints.",
        );
      }

      // ─── v0.8 Product Platform Routes (`/v1/platform/*`) ─────────────────
      if (pathname.startsWith("/v1/platform/")) {
        const queryToken = parsedUrl.searchParams.get("token")?.trim() || null;
        this.assertPlatformCredentialBarriers(headers, bearerToken, queryToken);
        const platformResp = await handlePlatformRoute(
          {
            method: req.method,
            pathname,
            searchParams: parsedUrl.searchParams,
            headers,
            bearerToken,
            body: req.body,
            ...(req.rawBody !== undefined ? { rawBody: req.rawBody } : {}),
            isLoopbackRequest: isLoopbackGatewayRequest(
              req.remoteAddress,
              headers,
            ),
            remoteAddress: req.remoteAddress ?? null,
          },
          this.buildPlatformRouteContext(),
        );
        if (platformResp !== null) {
          return platformResp;
        }
      }

      // Authenticated routes resolve principal strictly from server-verified header/session.
      // When `allowDevImpersonation` is false (prod / disableDemoSeed), strictly reject `x-principal-id`
      // and require a verified Bearer session token!
      let resolvedPrincipalId: string | undefined;
      const cookieFallbackToken =
        bearerToken === null && isCookieAuthAllowedForRequest(req.method, headers)
          ? extractSessionCookieToken(headers["cookie"])
          : null;
      const effectiveSessionToken = bearerToken ?? cookieFallbackToken;
      if (!this.allowDevImpersonation) {
        if (effectiveSessionToken !== null) {
          const actor =
            this.platformStore.resolveActorBySessionToken(effectiveSessionToken);
          if (actor) {
            resolvedPrincipalId = actor.actor_id;
          }
        }
      } else {
        const headerPrincipalId = headers["x-principal-id"]?.trim();
        resolvedPrincipalId =
          headerPrincipalId && headerPrincipalId.length > 0
            ? headerPrincipalId
            : effectiveSessionToken !== null
              ? this.platformStore.resolveActorBySessionToken(
                  effectiveSessionToken,
                )?.actor_id
              : this.defaultBrowserPrincipalId
                ? this.defaultBrowserPrincipalId
                : undefined;
      }

      if (!resolvedPrincipalId) {
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          "Missing server-verified principal session.",
        );
      }

      // ─── Interactive Collaboration Routes (Step 9) ───────────────────────

      if (req.method === "GET" && pathname === "/v1/conversations") {
        const visible = [...this.conversations.values()].filter((conv) =>
          this.canReadDomain(resolvedPrincipalId, conv.resource_domain_id),
        );
        const ordered = [...visible].sort((a, b) => {
          const timeDiff =
            Date.parse(b.last_human_or_delivery_at) -
            Date.parse(a.last_human_or_delivery_at);
          if (timeDiff !== 0 && !Number.isNaN(timeDiff)) {
            return timeDiff;
          }
          return a.conversation_id.localeCompare(b.conversation_id);
        });
        const banner: InteractiveNeedsDecisionBannerItem[] = [];
        let totalPending = 0;
        for (const item of ordered) {
          if (item.pending_decision_count > 0) {
            totalPending += item.pending_decision_count;
            banner.push(
              Object.freeze({
                conversation_id: item.conversation_id,
                title: item.title,
                pending_decision_count: item.pending_decision_count,
                summary:
                  item.pending_decision_summary ?? item.latest_status_summary,
                updated_at:
                  item.last_agent_progress_at ?? item.last_human_or_delivery_at,
              }),
            );
          }
        }
        const body: InteractiveConversationListResponse = Object.freeze({
          needs_decision_banner: Object.freeze(banner),
          total_pending_decisions: totalPending,
          ordered_conversations: Object.freeze(ordered),
        });
        return { status: 200, body };
      }

      const convMessagesMatch = /^\/v1\/conversations\/([^/]+)\/messages$/.exec(
        pathname,
      );
      if (convMessagesMatch) {
        const conversationId = safeDecodeUriSegment(convMessagesMatch[1]);
        const conv = this.conversations.get(conversationId);
        if (!conv) {
          throw new BotCampApiError(
            API_ERROR_CODES.NOT_FOUND,
            404,
            `Conversation "${conversationId}" not found.`,
          );
        }
        this.policy.authorize({
          resolved_principal_id: resolvedPrincipalId,
          resource_domain_id: conv.resource_domain_id,
          action: "read",
        });

        if (req.method === "GET") {
          const messages = this.sync.getConversationStream(conversationId);
          const taskCards = [...this.interactiveTasks.values()].filter(
            (card) => card.conversation_id === conversationId,
          );
          return {
            status: 200,
            body: Object.freeze({
              conversation: conv,
              messages,
              task_cards: Object.freeze(taskCards),
            }),
          };
        }

        if (req.method === "POST") {
          const payload = (req.body ?? {}) as Record<string, unknown>;
          const messageBody =
            typeof payload["body"] === "string" ? payload["body"].trim() : "";
          if (messageBody.length === 0) {
            throw new BotCampApiError(
              API_ERROR_CODES.VALIDATION_FAILED,
              400,
              "Message body must be a non-empty string.",
            );
          }
          const idempotencyKey = headers["idempotency-key"];
          const clientMessageId =
            typeof payload["client_message_id"] === "string" &&
            payload["client_message_id"].trim().length > 0
              ? payload["client_message_id"].trim()
              : (idempotencyKey?.trim() ?? `cmsg_${randomUUID()}`);

          const result = await this.idempotency.execute({
            principalId: resolvedPrincipalId,
            routeKey: `POST:/v1/conversations/${conversationId}/messages`,
            idempotencyKey,
            requestPayload: {
              conversation_id: conversationId,
              body: messageBody,
              client_message_id: clientMessageId,
            },
            handler: async () => {
              await Promise.resolve();
              const nowIso = new Date().toISOString();
              const appended = this.sync.appendMessage({
                conversation_id: conversationId,
                resource_domain_id: conv.resource_domain_id,
                sender_principal_id: resolvedPrincipalId,
                client_message_id: clientMessageId,
                body: messageBody,
                created_at: nowIso,
              });
              this.searchEngine.upsertDocument({
                object_id: appended.message.message_id,
                resource_domain_id: conv.resource_domain_id,
                conversation_id: conversationId,
                object_kind: "message",
                version: 1,
                title: resolvedPrincipalId,
                body_text: appended.message.body,
                status: "active",
                created_at: appended.message.created_at,
              });
              const latestConv = this.conversations.get(conversationId) ?? conv;
              this.conversations.set(
                conversationId,
                Object.freeze({
                  ...latestConv,
                  last_human_or_delivery_at: nowIso,
                  latest_status_summary: messageBody.slice(0, 120),
                }),
              );
              return {
                status: 201,
                body: Object.freeze({
                  message: appended.message,
                  deduplicated: appended.deduplicated,
                }),
              };
            },
          });
          return { status: result.status, body: result.body };
        }
      }

      if (req.method === "GET" && pathname === "/v1/tasks") {
        const visibleCards = [...this.interactiveTasks.values()].filter((card) =>
          this.canReadDomain(resolvedPrincipalId, card.resource_domain_id),
        );
        return {
          status: 200,
          body: Object.freeze({ items: Object.freeze(visibleCards) }),
        };
      }

      const taskActionMatch = /^\/v1\/tasks\/([^/]+)\/(approve|accept)$/.exec(
        pathname,
      );
      if (req.method === "POST" && taskActionMatch) {
        const taskId = safeDecodeUriSegment(taskActionMatch[1]);
        const action = taskActionMatch[2] as "approve" | "accept";
        const existingCard = this.interactiveTasks.get(taskId);
        if (!existingCard) {
          throw new BotCampApiError(
            API_ERROR_CODES.NOT_FOUND,
            404,
            `Task "${taskId}" not found.`,
          );
        }
        this.policy.authorize({
          resolved_principal_id: resolvedPrincipalId,
          resource_domain_id: existingCard.resource_domain_id,
          action: "delegate",
        });

        const result = await this.idempotency.execute({
          principalId: resolvedPrincipalId,
          routeKey: `POST:/v1/tasks/${taskId}/${action}`,
          idempotencyKey: headers["idempotency-key"],
          requestPayload: { task_id: taskId, action },
          handler: async () => {
            await Promise.resolve();
            const current = this.interactiveTasks.get(taskId);
            if (!current) {
              throw new BotCampApiError(
                API_ERROR_CODES.NOT_FOUND,
                404,
                `Task "${taskId}" not found.`,
              );
            }
            const nowIso = new Date().toISOString();
            if (action === "approve") {
              if (current.authoritative_state !== "waiting_approval") {
                throw new BotCampApiError(
                  API_ERROR_CODES.POLICY_VIOLATION,
                  409,
                  `Task "${taskId}" is in state "${current.authoritative_state}" and cannot be approved.`,
                );
              }
              const updated: InteractiveTaskCardRecord = Object.freeze({
                ...current,
                authoritative_state: "delivered",
                status_label_zh: STATUS_LABELS_ZH.delivered,
                latest_progress_summary:
                  "变更 Diff 已获批准并完成受控回写交付，等待最终确认验收。",
                needs_user_decision: false,
                pending_decision_summary: null,
                coalesced_event_count: current.coalesced_event_count + 1,
                updated_at: nowIso,
              });
              this.interactiveTasks.set(taskId, updated);
              this.recomputeConversationPendingDecision(current.conversation_id);

              const conv = this.conversations.get(current.conversation_id);
              if (conv) {
                this.conversations.set(
                  current.conversation_id,
                  Object.freeze({
                    ...conv,
                    last_human_or_delivery_at: nowIso,
                    latest_status_summary: updated.latest_progress_summary,
                  }),
                );
              }
              return { status: 200, body: Object.freeze({ task: updated }) };
            }

            // action === "accept"
            if (current.authoritative_state !== "delivered") {
              throw new BotCampApiError(
                API_ERROR_CODES.POLICY_VIOLATION,
                409,
                `Task "${taskId}" must be in "delivered" state before acceptance (current: "${current.authoritative_state}").`,
              );
            }
            const accepted: InteractiveTaskCardRecord = Object.freeze({
              ...current,
              authoritative_state: "accepted",
              status_label_zh: STATUS_LABELS_ZH.accepted,
              latest_progress_summary: "任务成果已由人类正式确认验收。",
              needs_user_decision: false,
              pending_decision_summary: null,
              coalesced_event_count: current.coalesced_event_count + 1,
              updated_at: nowIso,
            });
            this.interactiveTasks.set(taskId, accepted);
            return { status: 200, body: Object.freeze({ task: accepted }) };
          },
        });
        return { status: result.status, body: result.body };
      }

      if (req.method === "GET" && pathname === "/v1/channels") {
        const visibleChannels = this.content
          .listChannels()
          .filter(
            (ch: ChannelRecord) =>
              ch.visibility === "public" ||
              this.canReadDomain(resolvedPrincipalId, ch.resource_domain_id),
          )
          .map((ch) =>
            Object.freeze({
              ...ch,
              post_count: this.content.listPostsByChannel(ch.channel_id).length,
            }),
          );
        return {
          status: 200,
          body: Object.freeze({ items: Object.freeze(visibleChannels) }),
        };
      }

      const channelPostsMatch = /^\/v1\/channels\/([^/]+)\/posts$/.exec(
        pathname,
      );
      if (req.method === "GET" && channelPostsMatch) {
        const channelId = safeDecodeUriSegment(channelPostsMatch[1]);
        const channel = this.content.getChannel(channelId);
        if (!channel) {
          throw new BotCampApiError(
            API_ERROR_CODES.NOT_FOUND,
            404,
            `Channel "${channelId}" not found.`,
          );
        }
        if (channel.visibility === "private_invite") {
          this.policy.authorize({
            resolved_principal_id: resolvedPrincipalId,
            resource_domain_id: channel.resource_domain_id,
            action: "read",
          });
        }
        const posts: readonly PostVersionRecord[] =
          this.content.listPostsByChannel(channelId);
        return {
          status: 200,
          body: Object.freeze({ channel, items: posts }),
        };
      }

      if (req.method === "GET" && pathname === "/v1/bookmarks") {
        const bookmarks = this.content
          .listBookmarksByPrincipal(resolvedPrincipalId)
          .map((bm): EnrichedBookmarkRecord => {
            const readRes = this.content.readBookmark(
              resolvedPrincipalId,
              bm.bookmark_id,
            );
            const post = this.content.getPostVersion(bm.post_id, bm.version);
            return Object.freeze({
              ...bm,
              post_title: post?.title ?? null,
              channel_id: post?.channel_id ?? null,
              accessible: readRes.accessible,
              notice: readRes.notice,
            });
          });
        return {
          status: 200,
          body: Object.freeze({ items: Object.freeze(bookmarks) }),
        };
      }

      if (req.method === "POST" && pathname === "/v1/bookmarks") {
        const payload = (req.body ?? {}) as Record<string, unknown>;
        const postId =
          typeof payload["post_id"] === "string" ? payload["post_id"].trim() : "";
        const version =
          typeof payload["version"] === "number" &&
          Number.isInteger(payload["version"]) &&
          payload["version"] >= 1
            ? payload["version"]
            : 1;
        const rawMode = payload["mode"];
        const mode: "live_citation" | "authorized_copy" =
          rawMode === "authorized_copy" ? "authorized_copy" : "live_citation";

        if (postId.length === 0) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            'Bookmark creation requires a non-empty "post_id".',
          );
        }

        const result = await this.idempotency.execute({
          principalId: resolvedPrincipalId,
          routeKey: "POST:/v1/bookmarks",
          idempotencyKey: headers["idempotency-key"],
          requestPayload: { post_id: postId, version, mode },
          handler: async () => {
            await Promise.resolve();
            const created = this.content.bookmarkPost({
              principal_id: resolvedPrincipalId,
              post_id: postId,
              version,
              mode,
            });
            const readRes = this.content.readBookmark(
              resolvedPrincipalId,
              created.bookmark_id,
            );
            const post = this.content.getPostVersion(
              created.post_id,
              created.version,
            );
            const enriched: EnrichedBookmarkRecord = Object.freeze({
              ...created,
              post_title: post?.title ?? null,
              channel_id: post?.channel_id ?? null,
              accessible: readRes.accessible,
              notice: readRes.notice,
            });
            return { status: 201, body: Object.freeze({ bookmark: enriched }) };
          },
        });
        return { status: result.status, body: result.body };
      }

      if (req.method === "GET" && pathname === "/v1/setup") {
        return {
          status: 200,
          body: this.buildSetupOverview(resolvedPrincipalId),
        };
      }

      if (req.method === "POST" && pathname === "/v1/setup/prompt") {
        const payload = (req.body ?? {}) as Record<string, unknown>;
        const prompt =
          typeof payload["prompt"] === "string" ? payload["prompt"] : "";
        const machine = this.getOrCreateSetupMachine(resolvedPrincipalId);
        const guidance = machine.handleUserPromptInWizard(prompt);
        return { status: 200, body: guidance };
      }

      if (req.method === "POST" && pathname === "/v1/setup/reprobe") {
        const machine = this.getOrCreateSetupMachine(resolvedPrincipalId);
        const overview = this.buildSetupOverview(resolvedPrincipalId);
        const inspections = overview.runtime_inspections;
        const installedEntries = inspections.filter((i) => i.runtime_installed);
        const availableEntries = inspections.filter(
          (i) => i.runtime_installed && i.authenticated && i.state === "available",
        );

        await machine.reprobeCheck("runtime_location", async () => {
          await Promise.resolve();
          if (!overview.runner_online) {
            return {
              passed: false,
              summary: `本机 Runner 未在线（state=${overview.runner_state}），请先启动 pnpm start:runner 完成心跳配对。`,
              adapter_version: "0.2.0",
              runtime_version: "unknown",
            };
          }
          if (installedEntries.length === 0) {
            return {
              passed: false,
              summary:
                "Runner 已在线，但本机未检测到可用的受支持 CLI 运行时（codex / claude / antigravity）。",
              adapter_version: "0.2.0",
              runtime_version: inspections[0]?.runtime_version ?? "0.143.0",
            };
          }
          const installedList = installedEntries
            .map((e) => `${e.connector_id} (${e.runtime_version})`)
            .join(", ");
          return {
            passed: true,
            summary: `已检测到本机已安装运行时：${installedList}`,
            adapter_version: installedEntries[0]?.adapter_version ?? "0.2.0",
            runtime_version: installedEntries[0]?.runtime_version ?? "0.143.0",
          };
        });

        await machine.reprobeCheck("native_identity", async () => {
          await Promise.resolve();
          if (!overview.runner_online) {
            return {
              passed: false,
              summary: "本机 Runner 未在线，无法验证原生账号登录态。",
              adapter_version: "0.2.0",
              runtime_version: "unknown",
            };
          }
          if (availableEntries.length === 0) {
            const statesSummary =
              inspections.length > 0
                ? inspections
                    .map((e) => `${e.connector_id}:${e.state}`)
                    .join(", ")
                : "无运行时报告";
            return {
              passed: false,
              summary: `尚未检测到已完成原生登录并就绪的 CLI（当前真实状态：${statesSummary}）。请在本机终端完成原产品官方登录后重新检测。`,
              adapter_version: inspections[0]?.adapter_version ?? "0.2.0",
              runtime_version: inspections[0]?.runtime_version ?? "0.143.0",
            };
          }
          const readyList = availableEntries
            .map((e) => e.connector_id)
            .join(", ");
          return {
            passed: true,
            summary: `已确认原生登录就绪：${readyList}`,
            adapter_version: availableEntries[0]?.adapter_version ?? "0.2.0",
            runtime_version: availableEntries[0]?.runtime_version ?? "0.143.0",
          };
        });

        return {
          status: 200,
          body: this.buildSetupOverview(resolvedPrincipalId),
        };
      }

      if (req.method === "GET" && pathname === "/v1/agents") {
        const visibleAgents: AgentProfile[] = this.agentProfiles
          .listProfiles()
          .filter(
            (profile) =>
              profile.owner_principal_id === resolvedPrincipalId ||
              this.canReadDomain(resolvedPrincipalId, profile.resource_domain_id),
          );
        return {
          status: 200,
          body: Object.freeze({ items: Object.freeze(visibleAgents) }),
        };
      }

      if (req.method === "POST" && pathname === "/v1/agents") {
        const payload = (req.body ?? {}) as Record<string, unknown>;
        const displayName =
          typeof payload["display_name"] === "string"
            ? payload["display_name"].trim()
            : "";
        const dutySummary =
          typeof payload["duty_summary"] === "string"
            ? payload["duty_summary"].trim()
            : "";
        const connectorId =
          typeof payload["connector_id"] === "string" &&
          payload["connector_id"].trim().length > 0
            ? payload["connector_id"].trim()
            : "oar-claude-local";
        const avatarRef =
          typeof payload["avatar_ref"] === "string" &&
          payload["avatar_ref"].trim().length > 0
            ? payload["avatar_ref"].trim()
            : BUILTIN_DEFAULT_AVATARS[0];
        const rawProfile = payload["default_permission_profile"];
        const permissionProfile: ExecutionPermissionProfile =
          rawProfile === "read_only_probe" ||
          rawProfile === "managed_workspace" ||
          rawProfile === "interactive_native_approval"
            ? rawProfile
            : "managed_workspace";

        if (permissionProfile === "interactive_native_approval") {
          throw new BotCampApiError(
            API_ERROR_CODES.CAPABILITY_NOT_SUPPORTED,
            400,
            'Connector does not have verified_live native_approval support; choose "managed_workspace" or "read_only_probe".',
          );
        }

        const requestedDomainId =
          typeof payload["resource_domain_id"] === "string" &&
          payload["resource_domain_id"].trim().length > 0
            ? payload["resource_domain_id"].trim()
            : ([
                ...this.policy.resolveAccessibleScopeSet({
                  resolved_principal_id: resolvedPrincipalId,
                  action: "delegate",
                }).full_domain_ids,
              ][0] ?? "");

        if (requestedDomainId.length === 0) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            "No accessible resource_domain_id found for principal.",
          );
        }

        this.policy.authorize({
          resolved_principal_id: resolvedPrincipalId,
          resource_domain_id: requestedDomainId,
          action: "delegate",
        });

        const result = await this.idempotency.execute({
          principalId: resolvedPrincipalId,
          routeKey: "POST:/v1/agents",
          idempotencyKey: headers["idempotency-key"],
          requestPayload: {
            display_name: displayName,
            duty_summary: dutySummary,
            connector_id: connectorId,
            avatar_ref: avatarRef,
            default_permission_profile: permissionProfile,
            resource_domain_id: requestedDomainId,
          },
          handler: async () => {
            await Promise.resolve();
            const agentId = `pr_agent_custom_${String(this.nextAgentSerial++)}`;
            this.policy.registerPrincipal({
              principal_id: agentId,
              principal_kind: "agent",
              handle: agentId,
              account_id: null,
              owner_principal_id: resolvedPrincipalId,
              managed_organization_id: null,
            });
            const created = this.agentProfiles.registerAgentProfile({
              agent_id: agentId,
              owner_principal_id: resolvedPrincipalId,
              resource_domain_id: requestedDomainId,
              display_name: displayName,
              avatar_ref: avatarRef,
              duty_summary: dutySummary,
              connector_id: connectorId,
              default_permission_profile: permissionProfile,
              connection_verified: false,
            });
            this.searchEngine.upsertDocument({
              object_id: created.agent_id,
              resource_domain_id: created.resource_domain_id,
              object_kind: "agent",
              version: created.duty_version,
              title: created.display_name,
              body_text: `${created.duty_summary} ${created.connector_id} ${created.default_permission_profile}`,
              status: "active",
              created_at: created.updated_at,
            });
            return { status: 201, body: Object.freeze({ agent: created }) };
          },
        });

        return { status: result.status, body: result.body };
      }

      if (req.method === "POST" && pathname === "/v1/tasks") {
        const idempotencyKey = headers["idempotency-key"];
        const payload = (req.body ?? {}) as Record<string, unknown>;
        const resourceDomainId =
          typeof payload["resource_domain_id"] === "string"
            ? payload["resource_domain_id"]
            : "";
        const conversationId =
          typeof payload["conversation_id"] === "string"
            ? payload["conversation_id"]
            : "";
        const goal =
          typeof payload["goal"] === "string" ? payload["goal"] : "";

        // Authorize against ResourceDomain while completely ignoring any spoofed payload.org_id
        this.policy.authorize({
          resolved_principal_id: resolvedPrincipalId,
          resource_domain_id: resourceDomainId,
          action: "delegate",
          ...(typeof payload["org_id"] === "string"
            ? { untrusted_client_org_id: payload["org_id"] }
            : {}),
        });

        const result = await this.idempotency.execute({
          principalId: resolvedPrincipalId,
          routeKey: "POST:/v1/tasks",
          idempotencyKey,
          requestPayload: {
            resource_domain_id: resourceDomainId,
            conversation_id: conversationId,
            goal,
          },
          handler: async () => {
            await Promise.resolve();
            const taskId = `task_${String(this.nextTaskSerial++)}`;
            const created: CreatedTaskRecord = Object.freeze({
              task_id: taskId,
              resource_domain_id: resourceDomainId,
              conversation_id: conversationId,
              goal,
              created_by_principal_id: resolvedPrincipalId,
            });
            while (this.tasks.size >= LEGACY_TASKS_MAX_ENTRIES) {
              const oldestTaskId = this.tasks.keys().next().value;
              if (oldestTaskId === undefined) {
                break;
              }
              this.tasks.delete(oldestTaskId);
            }
            this.tasks.set(taskId, created);
            return { status: 201, body: created };
          },
        });

        return {
          status: result.status,
          body: result.body,
        };
      }

      if (req.method === "GET" && pathname === "/v1/search") {
        const q = parsedUrl.searchParams.get("q") ?? "";
        const rawCategory = parsedUrl.searchParams.get("category");
        const validCategories = new Set<SearchCategory>([
          "all",
          "message",
          "post",
          "file",
          "contact",
          "agent",
        ]);
        const category: SearchCategory | undefined =
          rawCategory !== null &&
          validCategories.has(rawCategory as SearchCategory)
            ? (rawCategory as SearchCategory)
            : undefined;
        const conversationId =
          parsedUrl.searchParams.get("conversation_id") ?? undefined;
        const rawLimit = parsedUrl.searchParams.get("limit");
        const parsedLimit =
          rawLimit !== null && /^\d+$/.test(rawLimit)
            ? Number.parseInt(rawLimit, 10)
            : undefined;

        const results = this.searchEngine.search({
          resolved_principal_id: resolvedPrincipalId,
          query: q,
          ...(category !== undefined ? { category } : {}),
          ...(conversationId !== undefined
            ? { conversation_id: conversationId }
            : {}),
          ...(parsedLimit !== undefined ? { limit: parsedLimit } : {}),
        });
        return {
          status: 200,
          body: results,
        };
      }

      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Route ${req.method} ${req.path} not found.`,
      );
    } catch (error) {
      if (
        error instanceof BotCampApiError ||
        error instanceof BcLedgerError ||
        error instanceof BotCampCapabilityError ||
        error instanceof BcGovernanceError ||
        error instanceof BcBillingSandboxError ||
        error instanceof BcGoldenPathsError
      ) {
        return {
          status: error.httpStatus,
          body: error.toEnvelope(correlationId),
        };
      }
      if (error instanceof TelemetryPrivacyViolationError) {
        return {
          status: error.httpStatus,
          body: Object.freeze({
            error: Object.freeze({
              code: error.code,
              message: error.message,
              correlation_id: correlationId,
              retryable: false,
              details: Object.freeze({
                violations: error.violations,
              }),
            }),
          }),
        };
      }
      if (error instanceof TelemetryValidationError) {
        return {
          status: error.httpStatus,
          body: Object.freeze({
            error: Object.freeze({
              code: error.code,
              message: error.message,
              correlation_id: correlationId,
              retryable: false,
            }),
          }),
        };
      }
      throw error;
    }
  }

  /**
   * Parses raw HTTP JSON body safely before dispatching, returning a standard
   * `400 VALIDATION_FAILED` error envelope on malformed JSON without crashing the process.
   */
  async handleRawHttpRequest(params: {
    readonly method: string;
    readonly url: string;
    readonly headers?: Readonly<Record<string, string | undefined>>;
    readonly rawBody?: string;
    readonly remoteAddress?: string | null;
  }): Promise<ApiGatewayResponse> {
    const normalizedHeaders = normalizeRequestHeaders(params.headers);
    const correlationId =
      normalizedHeaders["x-correlation-id"] ?? "corr_default_v1";
    const allowedCorsOrigin = resolveAllowedCorsOrigin(
      normalizedHeaders["origin"],
      this.corsAllowedOrigins,
    );
    const rawBody = params.rawBody ?? "";

    const startedMs = performance.now();
    const upperMethod = params.method.toUpperCase();
    if (upperMethod === "OPTIONS") {
      const optHeaders = mergeResponseHeadersWithCors(
        {
          ...SECURITY_RESPONSE_HEADERS,
          allow: ALLOWED_HTTP_METHODS,
        },
        allowedCorsOrigin,
        true,
      );
      const metricPath = safeParseGatewayUrl(params.url)?.pathname ?? "/other";
      this.recordHttpMetric(
        "OPTIONS",
        metricPath,
        204,
        performance.now() - startedMs,
      );
      return {
        status: 204,
        contentType: "text/plain; charset=utf-8",
        ...(optHeaders ? { headers: optHeaders } : {}),
        body: "",
      };
    }

    let parsedBody: unknown = undefined;
    if (rawBody.trim().length > 0 && !isMobileRemoteForm(params.url)) {
      try {
        parsedBody = JSON.parse(rawBody) as unknown;
      } catch {
        const errHeaders = mergeResponseHeadersWithCors(
          SECURITY_RESPONSE_HEADERS,
          allowedCorsOrigin,
          false,
        );
        return {
          status: 400,
          ...(errHeaders ? { headers: errHeaders } : {}),
          body: new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            "Malformed JSON request body.",
          ).toEnvelope(correlationId),
        };
      }
    }

    if (
      upperMethod !== "GET" &&
      upperMethod !== "HEAD" &&
      upperMethod !== "POST" &&
      upperMethod !== "PATCH" &&
      upperMethod !== "PUT" &&
      upperMethod !== "DELETE"
    ) {
      const methodHeaders = mergeResponseHeadersWithCors(
        {
          ...SECURITY_RESPONSE_HEADERS,
          allow: ALLOWED_HTTP_METHODS,
        },
        allowedCorsOrigin,
        false,
      );
      return {
        status: 405,
        ...(methodHeaders ? { headers: methodHeaders } : {}),
        body: new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          405,
          `HTTP method "${upperMethod}" is not allowed.`,
        ).toEnvelope(correlationId),
      };
    }

    const method: ApiGatewayRequest["method"] =
      upperMethod === "HEAD" ? "GET" : upperMethod;
    const response = await this.dispatch({
      method,
      metricMethod: upperMethod,
      path: params.url,
      headers: normalizedHeaders,
      body: parsedBody,
      rawBody,
      ...(params.remoteAddress !== undefined
        ? { remoteAddress: params.remoteAddress }
        : {}),
    });
    if (!allowedCorsOrigin) {
      return response;
    }
    const mergedHeaders = mergeResponseHeadersWithCors(
      response.headers,
      allowedCorsOrigin,
      false,
    );
    return {
      ...response,
      ...(mergedHeaders ? { headers: mergedHeaders } : {}),
    };
  }

  createNodeHttpServer(): Server {
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const normalizedHeaders: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        normalizedHeaders[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
      }

      const rawMethod = (req.method ?? "GET").toUpperCase();
      const correlationId =
        normalizedHeaders["x-correlation-id"] ?? "corr_default_v1";
      const allowedCorsOrigin = resolveAllowedCorsOrigin(
        normalizedHeaders["origin"],
        this.corsAllowedOrigins,
      );
      const parsedUrl = safeParseGatewayUrl(req.url ?? "/");
      if (!parsedUrl) {
        res.statusCode = 400;
        applySecurityResponseHeaders(res);
        applyCorsHeadersToServerResponse(res, allowedCorsOrigin, false);
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(
          JSON.stringify(
            new BotCampApiError(
              API_ERROR_CODES.VALIDATION_FAILED,
              400,
              "Malformed request URL.",
            ).toEnvelope(correlationId),
          ),
        );
        return;
      }

      // Real-time SSE stream (`GET /v1/platform/events`) stays open without request body buffering
      if (rawMethod === "GET" && parsedUrl.pathname === "/v1/platform/events") {
        applySecurityResponseHeaders(res);
        applyCorsHeadersToServerResponse(res, allowedCorsOrigin, false);
        const bearerToken = extractBearerToken(
          normalizedHeaders["authorization"],
        );
        const queryToken = parsedUrl.searchParams.get("token")?.trim() || null;
        handlePlatformSseHttpRequest({
          req,
          res,
          parsedUrl,
          normalizedHeaders,
          bearerToken,
          ctx: this.buildPlatformRouteContext(),
          assertCredentialBarriers: () => {
            this.assertPlatformCredentialBarriers(
              normalizedHeaders,
              bearerToken,
              queryToken,
            );
          },
        });
        return;
      }

      const syncRequest = parsedUrl.pathname === "/v1/memory-sync/inbox" || parsedUrl.pathname === "/v1/platform/memory-sync";
      const MAX_HTTP_BODY_BYTES = syncRequest ? 128 * 1024 : 6 * 1024 * 1024;
      const chunks: Buffer[] = [];
      let totalBodyBytes = 0;
      let bodyTooLarge = false;

      req.on("data", (chunk: Buffer) => {
        if (bodyTooLarge) {
          return;
        }
        totalBodyBytes += chunk.byteLength;
        if (totalBodyBytes > MAX_HTTP_BODY_BYTES) {
          bodyTooLarge = true;
          req.pause();
          res.statusCode = 413;
          applySecurityResponseHeaders(res);
          applyCorsHeadersToServerResponse(res, allowedCorsOrigin, false);
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.setHeader("connection", "close");
          res.end(
            JSON.stringify(
              new BotCampApiError(
                API_ERROR_CODES.VALIDATION_FAILED,
                413,
                syncRequest ? "同步摘要超过 128 KiB。" : "Request payload exceeds the 6 MiB HTTP limit.",
              ).toEnvelope(correlationId),
            ),
            () => {
              req.destroy();
            },
          );
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (bodyTooLarge || res.writableEnded) {
          return;
        }
        void (async () => {
          const rawBody = Buffer.concat(chunks).toString("utf8");
          try {
            const out = await this.handleRawHttpRequest({
              method: rawMethod,
              url: req.url ?? "/",
              headers: normalizedHeaders,
              rawBody,
              remoteAddress: req.socket?.remoteAddress ?? null,
            });
            res.statusCode = out.status;
            applySecurityResponseHeaders(res);
            if (out.headers) {
              for (const [hk, hv] of Object.entries(out.headers)) {
                res.setHeader(hk, hv);
              }
            }
            if (out.status === 204 || out.status === 304) {
              res.end();
              return;
            }
            if (Buffer.isBuffer(out.body) || out.body instanceof Uint8Array) {
              res.setHeader(
                "content-type",
                out.contentType ?? "application/octet-stream",
              );
              res.setHeader("content-length", String(out.body.byteLength));
              res.end(rawMethod === "HEAD" ? undefined : out.body);
            } else if (out.contentType && typeof out.body === "string") {
              res.setHeader("content-type", out.contentType);
              res.end(rawMethod === "HEAD" ? undefined : out.body);
            } else {
              res.setHeader("content-type", "application/json; charset=utf-8");
              res.end(rawMethod === "HEAD" ? undefined : JSON.stringify(out.body));
            }
          } catch (err) {
            res.statusCode = 500;
            applySecurityResponseHeaders(res);
            applyCorsHeadersToServerResponse(res, allowedCorsOrigin, false);
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(
              JSON.stringify(
                new BotCampApiError(
                  API_ERROR_CODES.POLICY_VIOLATION,
                  500,
                  err instanceof Error ? err.message : "Internal server error.",
                ).toEnvelope(correlationId),
              ),
            );
          }
        })();
      });
    });
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 66_000;
    return server;
  }
}
