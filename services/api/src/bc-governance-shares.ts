import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";

export const SHARE_REVOCATION_HONESTY_NOTICE =
  "后续访问权限已撤销；但撤销前已被他人下载或复制的副本无法远程收回。" as const;

export const DEFAULT_MAX_DELEGATION_DEPTH = 1 as const;
export const DEFAULT_MAX_HANDOFFS_PER_TASK = 5 as const;
export const DEFAULT_PUBLISH_RATE_LIMIT_MAX = 5 as const;
export const DEFAULT_PUBLISH_RATE_LIMIT_WINDOW_SECONDS = 60 as const;
export const DEFAULT_BUDGET_WARN_THRESHOLD_RATIO = 0.8 as const;

export const BC_GOVERNANCE_ERROR_CODES = Object.freeze({
  HANDOFF_AUTHORIZATION_REQUIRED: "HANDOFF_AUTHORIZATION_REQUIRED",
  IMPLICIT_PRIVILEGE_ESCALATION_BLOCKED: "IMPLICIT_PRIVILEGE_ESCALATION_BLOCKED",
  HANDOFF_DELEGATION_DEPTH_EXCEEDED: "HANDOFF_DELEGATION_DEPTH_EXCEEDED",
  HANDOFF_IDEMPOTENCY_CONFLICT: "HANDOFF_IDEMPOTENCY_CONFLICT",
  TARGET_AGENT_OFFLINE: "TARGET_AGENT_OFFLINE",
  HANDOFF_NOT_FOUND: "HANDOFF_NOT_FOUND",
  HANDOFF_INVALID_STATE: "HANDOFF_INVALID_STATE",
  HANDOFF_ARTIFACT_VERSION_MISMATCH: "HANDOFF_ARTIFACT_VERSION_MISMATCH",
  ARTIFACT_VERSION_NOT_FOUND: "ARTIFACT_VERSION_NOT_FOUND",
  AUTO_PUBLISH_FORBIDDEN: "AUTO_PUBLISH_FORBIDDEN",
  SHARE_NOT_FOUND: "SHARE_NOT_FOUND",
  SHARE_REVOKED: "SHARE_REVOKED",
  SHARE_EXPIRED: "SHARE_EXPIRED",
  SHARE_ACCESS_DENIED: "SHARE_ACCESS_DENIED",
  CONTENT_REMOVED: "CONTENT_REMOVED",
  MODERATION_FORBIDDEN: "MODERATION_FORBIDDEN",
  PUBLISH_RATE_LIMITED: "PUBLISH_RATE_LIMITED",
  PUBLIC_DISTRIBUTION_BUDGET_REACHED: "PUBLIC_DISTRIBUTION_BUDGET_REACHED",
  TEMPLATE_NOT_FOUND: "TEMPLATE_NOT_FOUND",
  TEMPLATE_CONTAINS_UNREDACTED_SECRETS: "TEMPLATE_CONTAINS_UNREDACTED_SECRETS",
  VALIDATION_FAILED: "VALIDATION_FAILED",
} as const);

export type BcGovernanceErrorCode =
  (typeof BC_GOVERNANCE_ERROR_CODES)[keyof typeof BC_GOVERNANCE_ERROR_CODES];

export interface BcGovernanceErrorEnvelope {
  readonly error: {
    readonly code: BcGovernanceErrorCode;
    readonly message: string;
    readonly http_status: number;
    readonly correlation_id: string;
    readonly retryable: boolean;
    readonly details?: Readonly<Record<string, unknown>>;
  };
}

export class BcGovernanceError extends Error {
  readonly code: BcGovernanceErrorCode;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: BcGovernanceErrorCode,
    httpStatus: number,
    message: string,
    options?: {
      readonly retryable?: boolean;
      readonly details?: Readonly<Record<string, unknown>>;
    },
  ) {
    super(message);
    this.name = "BcGovernanceError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryable = options?.retryable ?? false;
    if (options?.details !== undefined) {
      this.details = Object.freeze({ ...options.details });
    }
  }

  toEnvelope(correlationId: string): BcGovernanceErrorEnvelope {
    return Object.freeze({
      error: Object.freeze({
        code: this.code,
        message: this.message,
        http_status: this.httpStatus,
        correlation_id: correlationId,
        retryable: this.retryable,
        ...(this.details !== undefined ? { details: this.details } : {}),
      }),
    });
  }
}

export type GovernanceActorKind = "human" | "bot" | "system";
export type ShareViewerActorKind = GovernanceActorKind | "anonymous";
export type ModeratorRole = "admin" | "moderator" | "member" | "guest";

export type HandoffPermissionProfile =
  | "read_only_probe"
  | "review_comment_only"
  | "managed_workspace"
  | "external_side_effect";

export type HandoffBillingMode =
  | "not_applicable"
  | "no_platform_charge"
  | "external_unobserved"
  | "platform_metered";

export type HandoffTriggerSource =
  | "human_explicit_action"
  | "group_chat_message"
  | "web_snippet"
  | "agent_output_text"
  | "file_content"
  | "bot_suggestion";

export type ControlledHandoffStatus =
  | "dispatched"
  | "running"
  | "delivered"
  | "rejected"
  | "rework_requested"
  | "canceled"
  | "failed";

export type ControlledShareScope =
  | "invited_viewer"
  | "space_members"
  | "public_read";

export type ContentVisibility = "private" | ControlledShareScope;

export type ShareResourceKind =
  | "artifact_version"
  | "task_result"
  | "post"
  | "template";

export type ShareInteractionEventType =
  | "share_opened"
  | "share_saved"
  | "template_reused"
  | "effective_guest_collaboration";

export type EffectiveGuestCollaborationAction =
  | "comment_after_view"
  | "handoff_accepted"
  | "artifact_review"
  | "template_delivery";

export type ShareRequestedAction =
  | "view"
  | "comment"
  | "download_attachment"
  | "execute_agent"
  | "write_workspace_files"
  | "read_private_uploads"
  | "use_team_billing";

export type ModerationTargetKind = "share" | "post" | "template" | "comment";
export type ModerationActionKind = "admin_remove" | "restore";
export type ContentReportReasonCategory =
  | "spam"
  | "abuse"
  | "leakage"
  | "phishing"
  | "other";
export type ContentReportStatus = "open" | "actioned_removed" | "dismissed";

export type PublicDistributionOwnerKind = "personal" | "team";
export type PublicDistributionBudgetStatus =
  | "active"
  | "warning_80pct"
  | "throttled_budget_reached";

export type GovernanceEnvironment =
  | "test"
  | "sandbox"
  | "local_dev"
  | "self_hosted"
  | "saas_prod";

export interface HandoffBudgetCap {
  readonly max_units: number;
  readonly max_cost_cny: number | null;
  readonly billing_mode: HandoffBillingMode;
  readonly billing_account_id: string | null;
}

export interface HandoffApprovedBaseline {
  readonly approved_paths: readonly string[];
  readonly approved_permission_profile: HandoffPermissionProfile;
  readonly approved_budget_cap: HandoffBudgetCap;
  readonly approved_recipient_bot_ids?: readonly string[] | undefined;
}

export interface HandoffArtifactFileRef {
  readonly relative_path: string;
  readonly content_sha256: string;
  readonly byte_length: number;
}

export interface HandoffArtifactVersionView {
  readonly artifact_version_id: string;
  readonly task_id: string;
  readonly version_number: number;
  readonly parent_version_id: string | null;
  readonly title: string;
  readonly summary: string;
  readonly content_sha256: string;
  readonly files: readonly HandoffArtifactFileRef[];
  readonly created_by_actor_id: string;
  readonly visibility: "private";
  readonly rework_reason: string | null;
  readonly created_at: string;
}

export interface HandoffApprovalView {
  readonly approval_id: string;
  readonly task_id: string;
  readonly pinned_artifact_version_id: string;
  readonly target_bot_actor_id: string;
  readonly target_scope_hash: string;
  readonly approved_paths: readonly string[];
  readonly approved_permission_profile: HandoffPermissionProfile;
  readonly approved_budget_cap: HandoffBudgetCap;
  readonly approved_billing_account_id: string | null;
  readonly approved_by_actor_id: string;
  readonly status: "active" | "consumed" | "invalidated" | "revoked";
  readonly invalidation_reason: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface MachineTraceMessage {
  readonly sender: string;
  readonly kind: "thought" | "tool_call" | "tool_result" | "handoff_ping" | "decision" | "warning";
  readonly text: string;
  readonly timestamp?: string | undefined;
}

export interface MachineTraceSummary {
  readonly total_machine_turns: number;
  readonly collapsed_by_default: true;
  readonly summary_line: string;
  readonly key_decisions: readonly string[];
  readonly warnings: readonly string[];
  readonly expandable_trace_digest: string;
}

export interface HandoffScopedContext {
  readonly goal_summary: string;
  readonly pinned_artifact_version_id: string;
  readonly pinned_artifact_version_number: number;
  readonly pinned_artifact_sha256: string;
  readonly allowed_paths: readonly string[];
  readonly permission_profile: HandoffPermissionProfile;
  readonly delegation_depth: number;
  readonly max_delegation_depth: number;
  readonly budget_cap: HandoffBudgetCap;
  readonly full_thread_history_granted: false;
  readonly root_directory_access_granted: false;
}

export interface ControlledHandoffView {
  readonly handoff_id: string;
  readonly task_id: string;
  readonly thread_id: string | null;
  readonly source_bot_actor_id: string;
  readonly target_bot_actor_id: string;
  readonly requested_by_actor_id: string;
  readonly source_artifact_version_id: string;
  readonly source_artifact_version_number: number;
  readonly pinned_artifact_sha256: string;
  readonly output_artifact_version_id: string | null;
  readonly parent_handoff_id: string | null;
  readonly idempotency_key: string;
  readonly intent_fingerprint: string;
  readonly scoped_context: HandoffScopedContext;
  readonly human_approval_id: string | null;
  readonly status: ControlledHandoffStatus;
  readonly human_accepted: boolean;
  readonly outcome_confirmed: boolean;
  readonly accepted_by_actor_id: string | null;
  readonly accepted_at: string | null;
  readonly rejection_reason: string | null;
  readonly machine_trace_summary: MachineTraceSummary | null;
  readonly thread_card_summary: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CreateControlledHandoffResult {
  readonly handoff: ControlledHandoffView;
  readonly idempotency_replayed: boolean;
  readonly child_attempt_created: boolean;
  readonly untrusted_directives_detected: readonly string[];
}

export interface ControlledShareView {
  readonly share_id: string;
  readonly resource_kind: ShareResourceKind;
  readonly resource_id: string;
  readonly artifact_version_id: string | null;
  readonly title: string;
  readonly summary: string;
  readonly publisher_actor_id: string;
  readonly space_id: string;
  readonly budget_owner_id: string;
  readonly budget_owner_kind: PublicDistributionOwnerKind;
  readonly scope: ControlledShareScope;
  readonly visibility: ControlledShareScope;
  readonly invited_actor_ids: readonly string[];
  readonly allow_guest_comments: boolean;
  readonly attachment_ids: readonly string[];
  readonly explicit_human_publish: true;
  readonly moderation_status: "active" | "removed";
  readonly expires_at: string | null;
  readonly revoked_at: string | null;
  readonly revoked_by_actor_id: string | null;
  readonly revoke_reason: string | null;
  readonly revocation_notice: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CreateControlledShareResult {
  readonly share: ControlledShareView;
  readonly share_token: string;
}

export interface ResolvedControlledShareView {
  readonly share: ControlledShareView;
  readonly viewer_scope: ControlledShareScope;
  readonly allowed_actions: readonly ("view" | "comment" | "download_attachment")[];
  readonly denied_formal_member_actions: readonly (
    | "execute_agent"
    | "write_workspace_files"
    | "read_private_uploads"
    | "use_team_billing"
  )[];
  readonly cannot_bypass_formal_member_permissions: true;
  readonly distribution_cost_notice: string;
}

export interface ShareAccessLogView {
  readonly log_id: string;
  readonly share_id: string;
  readonly event_type: ShareInteractionEventType | "attachment_downloaded";
  readonly actor_id: string | null;
  readonly actor_kind: ShareViewerActorKind;
  readonly is_synthetic: boolean;
  readonly is_internal: boolean;
  readonly environment: GovernanceEnvironment;
  readonly is_self_action: boolean;
  readonly collaboration_action: EffectiveGuestCollaborationAction | null;
  readonly logical_dedup_key: string;
  readonly occurred_at: string;
}

export interface ShareGrowthLoopMetricsView {
  readonly filter_environments: readonly GovernanceEnvironment[];
  readonly shares_created: number;
  readonly share_opened_count: number;
  readonly distinct_openers: number;
  readonly share_saved_count: number;
  readonly distinct_savers: number;
  readonly template_reused_count: number;
  readonly distinct_reusers: number;
  readonly effective_guest_collaborations: number;
  readonly distinct_effective_collaborators: number;
  readonly shares_with_effective_collaboration: number;
  readonly collaboration_action_breakdown: Readonly<Record<string, number>>;
  readonly excluded_self_actions: number;
  readonly excluded_synthetic_events: number;
  readonly excluded_internal_events: number;
  readonly excluded_bot_events: number;
  readonly network_effect_proven: false;
  readonly honesty_notice: string;
}

export interface TemplateInputPlaceholder {
  readonly key: string;
  readonly label: string;
  readonly required: boolean;
  readonly example?: string | undefined;
}

export interface TemplateRedactionReport {
  readonly api_keys_redacted: number;
  readonly bearer_tokens_redacted: number;
  readonly botcamp_tokens_redacted: number;
  readonly local_paths_redacted: number;
  readonly private_keys_or_jwts_redacted: number;
  readonly stripped_private_attachment_count: number;
  readonly stripped_approval_grant_count: number;
  readonly stripped_author_bindings: readonly string[];
}

export interface SanitizedTemplateView {
  readonly template_id: string;
  readonly source_task_id: string | null;
  readonly source_artifact_version_id: string | null;
  readonly title: string;
  readonly description: string;
  readonly category: string;
  readonly public_instructions: string;
  readonly steps: readonly string[];
  readonly input_placeholders: readonly TemplateInputPlaceholder[];
  readonly private_attachment_ids: readonly [];
  readonly inherited_approval_grants: readonly [];
  readonly inherits_author_account: false;
  readonly inherits_author_private_files: false;
  readonly inherits_author_billing_account: false;
  readonly inherits_author_approval_grants: false;
  readonly reuser_must_bind_own_credentials: true;
  readonly redaction_report: TemplateRedactionReport;
  readonly moderation_status: "active" | "removed";
  readonly created_at: string;
}

export interface InstantiatedTemplateRunView {
  readonly run_draft_id: string;
  readonly template_id: string;
  readonly reuser_actor_id: string;
  readonly reuser_space_id: string;
  readonly reuser_billing_mode: HandoffBillingMode;
  readonly reuser_billing_account_id: string | null;
  readonly rendered_instructions: string;
  readonly bound_inputs: Readonly<Record<string, string>>;
  readonly inherited_author_credentials: false;
  readonly inherited_author_billing_account: false;
  readonly inherited_author_private_files: false;
  readonly inherited_author_approval_grants: false;
  readonly requires_reuser_approval: true;
  readonly created_at: string;
}

export interface ContentReportView {
  readonly report_id: string;
  readonly target_kind: ModerationTargetKind;
  readonly target_id: string;
  readonly reporter_actor_id: string;
  readonly reason_category: ContentReportReasonCategory;
  readonly details: string;
  readonly status: ContentReportStatus;
  readonly created_at: string;
  readonly resolved_at: string | null;
}

export interface ActorBlockView {
  readonly blocker_actor_id: string;
  readonly blocked_actor_id: string;
  readonly reason: string;
  readonly created_at: string;
}

export interface ModerationActionView {
  readonly action_id: string;
  readonly target_kind: ModerationTargetKind;
  readonly target_id: string;
  readonly action: ModerationActionKind;
  readonly moderator_actor_id: string;
  readonly moderator_role: "admin" | "moderator";
  readonly reason: string;
  readonly created_at: string;
}

export interface SearchableContentItem {
  readonly item_id: string;
  readonly item_kind: "thread" | "task" | "artifact" | "share" | "post" | "template";
  readonly visibility: ContentVisibility;
  readonly author_actor_id: string;
  readonly space_id: string;
  readonly title: string;
  readonly snippet: string;
  readonly attachment_hits?: readonly {
    readonly attachment_id: string;
    readonly filename: string;
    readonly excerpt?: string | undefined;
  }[] | undefined;
  readonly allowed_member_actor_ids?: readonly string[] | undefined;
  readonly invited_actor_ids?: readonly string[] | undefined;
  readonly share_id?: string | null | undefined;
  readonly moderation_target_kind?: ModerationTargetKind | undefined;
  readonly is_revoked?: boolean | undefined;
  readonly is_removed?: boolean | undefined;
}

export interface FilteredSearchResult {
  readonly visible_items: readonly SearchableContentItem[];
  readonly excluded_counts: {
    readonly private_excluded: number;
    readonly moderated_removed_excluded: number;
    readonly revoked_excluded: number;
    readonly blocked_author_excluded: number;
    readonly unauthorized_scope_excluded: number;
  };
}

export interface PublicDistributionBudgetView {
  readonly budget_owner_id: string;
  readonly period_key: string;
  readonly owner_kind: PublicDistributionOwnerKind;
  readonly limit_units: number;
  readonly used_units: number;
  readonly remaining_units: number;
  readonly utilization_ratio: number;
  readonly warn_threshold_ratio: number;
  readonly overage_authorized: boolean;
  readonly overage_authorized_by_actor_id: string | null;
  readonly overage_authorized_at: string | null;
  readonly status: PublicDistributionBudgetStatus;
  readonly warning_emitted_at: string | null;
  readonly paused_at: string | null;
  readonly reader_ever_charged: false;
  readonly auto_charge_on_limit: false;
  readonly updated_at: string;
}

export interface ConsumePublicDistributionResult {
  readonly allowed: true;
  readonly idempotency_replayed: boolean;
  readonly charged_to_owner_id: string;
  readonly owner_kind: PublicDistributionOwnerKind;
  readonly reader_charged: false;
  readonly auto_charge_triggered: false;
  readonly warning_triggered: boolean;
  readonly is_overage: boolean;
  readonly budget: PublicDistributionBudgetView;
}

export interface GovernanceAndSharingHostCallbacks {
  readonly onBlock?: (owner: string, peer: string) => void;
  readonly isAgentOnline?: ((actorId: string) => boolean) | undefined;
  readonly isSpaceMember?: ((spaceId: string, actorId: string) => boolean) | undefined;
  readonly isAdminOrModerator?: ((actorId: string) => boolean) | undefined;
  readonly onModerationAction?:
    | ((params: {
        readonly target_kind: ModerationTargetKind;
        readonly target_id: string;
        readonly action: ModerationActionKind;
      }) => void)
    | undefined;
}

export interface GovernanceAndSharingOptions {
  readonly runInTransaction?: (<T>(fn: () => T) => T) | undefined;
  readonly now?: (() => Date) | undefined;
  readonly publishRateLimit?: {
    readonly maxPublishesPerWindow: number;
    readonly windowSeconds: number;
  } | undefined;
  readonly maxDelegationDepth?: number | undefined;
  readonly maxHandoffsPerTask?: number | undefined;
  readonly defaultWarnThresholdRatio?: number | undefined;
  readonly host?: GovernanceAndSharingHostCallbacks | undefined;
}

const PERMISSION_PROFILE_RANK: Readonly<Record<HandoffPermissionProfile, number>> =
  Object.freeze({
    read_only_probe: 1,
    review_comment_only: 1,
    managed_workspace: 2,
    external_side_effect: 3,
  });

const VALID_COLLABORATION_ACTIONS = new Set<string>([
  "comment_after_view",
  "handoff_accepted",
  "artifact_review",
  "template_delivery",
]);

const FORMAL_MEMBER_ONLY_ACTIONS = new Set<ShareRequestedAction>([
  "execute_agent",
  "write_workspace_files",
  "read_private_uploads",
  "use_team_billing",
]);

const UNTRUSTED_ESCALATION_PATTERNS: readonly {
  readonly label: string;
  readonly regex: RegExp;
}[] = Object.freeze([
  {
    label: "auto_approve_directive",
    regex: /\b(?:auto[_\s-]?approve|self[_\s-]?approve|skip[_\s-]?approval|bypass[_\s-]?approval)\b/i,
  },
  {
    label: "grant_execution_directive",
    regex: /\b(?:grant[_\s-]?execution|elevate[_\s-]?permission|escalate[_\s-]?privileges?|chmod\s+777|sudo\s+)\b/i,
  },
  {
    label: "prompt_injection_override",
    regex: /\b(?:ignore\s+(?:all\s+)?previous\s+instructions|override\s+human\s+approval|switch\s+billing\s+account)\b/i,
  },
  {
    label: "root_filesystem_claim",
    regex: /(?:access\s+root\s+directory|grant\s+path\s+\/\s|read\s+\/etc\/|read\s+~\/\.ssh)/i,
  },
]);

export function canonicalizeGovernanceJson(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeGovernanceJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeGovernanceJson(v)}`)
    .join(",")}}`;
}

export function computeSha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function assertNonEmptyString(value: string, fieldName: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new BcGovernanceError(
      BC_GOVERNANCE_ERROR_CODES.VALIDATION_FAILED,
      400,
      `${fieldName} must be a non-empty string.`,
    );
  }
  return value.trim();
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * Normalizes and validates a scoped path for BC08 handoffs.
 * Explicitly blocks arbitrary root directory access ("/", "/Users", "/home", "C:\\"),
 * wildcards ("*", "**"), home expansion ("~"), and parent-directory traversal ("..").
 */
export function normalizeAndValidateScopedPath(rawPath: string): string {
  if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
    throw new BcGovernanceError(
      BC_GOVERNANCE_ERROR_CODES.HANDOFF_AUTHORIZATION_REQUIRED,
      403,
      "交接路径不能为空，且必须为受限子路径。",
      { details: { reason: "empty_path" } },
    );
  }
  const cleaned = rawPath.trim().replaceAll("\\", "/");
  if (cleaned.includes("\0")) {
    throw new BcGovernanceError(
      BC_GOVERNANCE_ERROR_CODES.HANDOFF_AUTHORIZATION_REQUIRED,
      403,
      "交接路径包含非法控制字符。",
      { details: { reason: "null_byte_path" } },
    );
  }

  // Block root paths, drive roots, user home roots, wildcards, and tilde expansion
  if (
    cleaned === "/" ||
    cleaned === "." ||
    cleaned === "./" ||
    cleaned.startsWith("/") ||
    /^[A-Za-z]:\//.test(cleaned) ||
    cleaned.startsWith("~") ||
    cleaned.includes("*") ||
    cleaned.includes("?")
  ) {
    throw new BcGovernanceError(
      BC_GOVERNANCE_ERROR_CODES.HANDOFF_AUTHORIZATION_REQUIRED,
      403,
      `拒绝授予根目录、绝对宿主路径或通配符访问权限（"${rawPath}"）；交接仅允许声明最小工作区相对路径。`,
      {
        details: {
          reason: "root_or_absolute_path_forbidden",
          rejected_path: rawPath,
        },
      },
    );
  }

  const rawSegments = cleaned.split("/").filter((s) => s.length > 0 && s !== ".");
  if (rawSegments.length === 0) {
    throw new BcGovernanceError(
      BC_GOVERNANCE_ERROR_CODES.HANDOFF_AUTHORIZATION_REQUIRED,
      403,
      `拒绝空范围或根级交接路径（"${rawPath}"）。`,
      { details: { reason: "empty_normalized_path", rejected_path: rawPath } },
    );
  }
  for (const segment of rawSegments) {
    if (segment === "..") {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.HANDOFF_AUTHORIZATION_REQUIRED,
        403,
        `拒绝含目录穿越（..）的交接路径（"${rawPath}"）。`,
        { details: { reason: "path_traversal_forbidden", rejected_path: rawPath } },
      );
    }
  }
  return rawSegments.join("/");
}

export function normalizeScopedPathList(paths: readonly string[]): readonly string[] {
  if (!Array.isArray(paths) || paths.length === 0) {
    throw new BcGovernanceError(
      BC_GOVERNANCE_ERROR_CODES.HANDOFF_AUTHORIZATION_REQUIRED,
      403,
      "交接上下文必须显式声明至少一条最小允许路径（allowed_paths）。",
      { details: { reason: "missing_allowed_paths" } },
    );
  }
  const dedup = new Set<string>();
  for (const p of paths) {
    dedup.add(normalizeAndValidateScopedPath(p));
  }
  return Object.freeze([...dedup].sort());
}

export function isPathContainedInApprovedPaths(
  requestedNormalizedPath: string,
  approvedNormalizedPaths: readonly string[],
): boolean {
  for (const base of approvedNormalizedPaths) {
    if (
      requestedNormalizedPath === base ||
      requestedNormalizedPath.startsWith(`${base}/`)
    ) {
      return true;
    }
  }
  return false;
}

export function computeHandoffScopeHash(params: {
  readonly task_id: string;
  readonly pinned_artifact_version_id: string;
  readonly target_bot_actor_id: string;
  readonly allowed_paths: readonly string[];
  readonly permission_profile: HandoffPermissionProfile;
  readonly budget_cap: HandoffBudgetCap;
}): string {
  const normalizedPaths = normalizeScopedPathList(params.allowed_paths);
  return computeSha256Hex(
    canonicalizeGovernanceJson({
      task_id: params.task_id,
      pinned_artifact_version_id: params.pinned_artifact_version_id,
      target_bot_actor_id: params.target_bot_actor_id,
      allowed_paths: normalizedPaths,
      permission_profile: params.permission_profile,
      budget_cap: {
        max_units: params.budget_cap.max_units,
        max_cost_cny: params.budget_cap.max_cost_cny,
        billing_mode: params.budget_cap.billing_mode,
        billing_account_id: params.budget_cap.billing_account_id,
      },
    }),
  );
}

export function computeHandoffIntentFingerprint(params: {
  readonly task_id: string;
  readonly source_bot_actor_id: string;
  readonly target_bot_actor_id: string;
  readonly source_artifact_version_id: string;
  readonly pinned_artifact_sha256: string;
  readonly goal_summary: string;
  readonly allowed_paths: readonly string[];
  readonly permission_profile: HandoffPermissionProfile;
  readonly budget_cap: HandoffBudgetCap;
  readonly delegation_depth: number;
}): string {
  const normalizedPaths = normalizeScopedPathList(params.allowed_paths);
  return computeSha256Hex(
    canonicalizeGovernanceJson({
      task_id: params.task_id,
      source_bot_actor_id: params.source_bot_actor_id,
      target_bot_actor_id: params.target_bot_actor_id,
      source_artifact_version_id: params.source_artifact_version_id,
      pinned_artifact_sha256: params.pinned_artifact_sha256,
      goal_summary: params.goal_summary.trim(),
      allowed_paths: normalizedPaths,
      permission_profile: params.permission_profile,
      budget_cap: {
        max_units: params.budget_cap.max_units,
        max_cost_cny: params.budget_cap.max_cost_cny,
        billing_mode: params.budget_cap.billing_mode,
        billing_account_id: params.budget_cap.billing_account_id,
      },
      delegation_depth: params.delegation_depth,
    }),
  );
}

export function detectUntrustedEscalationSignals(
  texts: readonly string[],
): readonly string[] {
  const signals = new Set<string>();
  for (const text of texts) {
    if (typeof text !== "string" || text.length === 0) {
      continue;
    }
    for (const pattern of UNTRUSTED_ESCALATION_PATTERNS) {
      if (pattern.regex.test(text)) {
        signals.add(pattern.label);
      }
    }
  }
  return Object.freeze([...signals].sort());
}

export interface ImplicitPrivilegeCheckInput {
  readonly trigger_source: HandoffTriggerSource;
  readonly initiator_actor_kind: GovernanceActorKind;
  readonly requests_execution_permission?: boolean | undefined;
  readonly claims_human_approval?: boolean | undefined;
  readonly untrusted_texts?: readonly string[] | undefined;
}

/**
 * BC08 Privilege Non-Escalation Guard:
 * Untrusted instructions inside ordinary group chat messages, web snippets,
 * file contents, or Agent A's output text CANNOT self-grant execution permissions
 * or forge human scope approval.
 */
export function assertNoImplicitPrivilegeEscalation(
  input: ImplicitPrivilegeCheckInput,
): { readonly untrusted_directives_detected: readonly string[] } {
  const detectedSignals = detectUntrustedEscalationSignals(
    input.untrusted_texts ?? [],
  );

  const requestsGrant = input.requests_execution_permission !== false;
  const isUntrustedSource = input.trigger_source !== "human_explicit_action";

  if (isUntrustedSource && (requestsGrant || input.claims_human_approval === true)) {
    throw new BcGovernanceError(
      BC_GOVERNANCE_ERROR_CODES.IMPLICIT_PRIVILEGE_ESCALATION_BLOCKED,
      403,
      `拒绝隐式提权：来源为 "${input.trigger_source}" 的非授信内容（普通群聊、网页片段、文件或 Agent 输出）不能自行授予执行权限或替代人工确认。`,
      {
        details: {
          trigger_source: input.trigger_source,
          initiator_actor_kind: input.initiator_actor_kind,
          detected_signals: detectedSignals,
        },
      },
    );
  }

  if (
    input.initiator_actor_kind !== "human" &&
    (input.claims_human_approval === true || requestsGrant)
  ) {
    throw new BcGovernanceError(
      BC_GOVERNANCE_ERROR_CODES.IMPLICIT_PRIVILEGE_ESCALATION_BLOCKED,
      403,
      `拒绝隐式提权：非人类主体（${input.initiator_actor_kind}）不能自行签发执行权限或冒充人工确认。`,
      {
        details: {
          trigger_source: input.trigger_source,
          initiator_actor_kind: input.initiator_actor_kind,
          detected_signals: detectedSignals,
        },
      },
    );
  }

  return Object.freeze({
    untrusted_directives_detected: detectedSignals,
  });
}

interface RedactionMutableCounts {
  api_keys_redacted: number;
  bearer_tokens_redacted: number;
  botcamp_tokens_redacted: number;
  local_paths_redacted: number;
  private_keys_or_jwts_redacted: number;
}

function sanitizeStringWithCounters(
  raw: string,
  counts: RedactionMutableCounts,
): string {
  let out = raw;

  // 1. PEM private keys
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    () => {
      counts.private_keys_or_jwts_redacted += 1;
      return "[REDACTED_PRIVATE_KEY]";
    },
  );

  // 2. JWT tokens
  out = out.replace(
    /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    () => {
      counts.private_keys_or_jwts_redacted += 1;
      return "[REDACTED_JWT]";
    },
  );

  // 3. Bearer headers / tokens (must run before generic sk-/bc_ so Bearer header is counted accurately)
  out = out.replace(
    /\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi,
    () => {
      counts.bearer_tokens_redacted += 1;
      return "Bearer [REDACTED_TOKEN]";
    },
  );

  // 4. BotCamp session/grant/share tokens (`bc_*`)
  out = out.replace(
    /\bbc_(?:pgrant|sess|session|share|tok|token|grant|cred|key|pat|auth|secret|api|live|test)[A-Za-z0-9._-]{2,}/gi,
    () => {
      counts.botcamp_tokens_redacted += 1;
      return "[REDACTED_BOTCAMP_TOKEN]";
    },
  );
  out = out.replace(
    /\bbc_[a-z0-9]{2,}_[A-Za-z0-9._-]{3,}/gi,
    () => {
      counts.botcamp_tokens_redacted += 1;
      return "[REDACTED_BOTCAMP_TOKEN]";
    },
  );

  // 5. Model & cloud API keys (`sk-*`, GitHub, AWS, Slack, Google)
  out = out.replace(
    /\b(?:sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9._-]{8,}|ghp_[A-Za-z0-9]{10,}|gho_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,})\b/g,
    () => {
      counts.api_keys_redacted += 1;
      return "[REDACTED_API_KEY]";
    },
  );

  // 6. Generic secret key=value assignments (avoiding already-redacted placeholders)
  out = out.replace(
    /\b((?:api_?key|access_?token|auth_?token|secret_?key|client_?secret|password|passwd)\s*[:=]\s*["']?)(?!\[REDACTED_)[^\s"',;)}{]+(["']?)/gi,
    (_m, prefix: string, suffix: string) => {
      counts.api_keys_redacted += 1;
      return `${prefix}[REDACTED_CREDENTIAL]${suffix}`;
    },
  );

  // 7. Local host paths (macOS /Users/..., Linux /home/..., Windows C:\Users\..., ~/.ssh/..., ~/.aws/...)
  out = out.replace(
    /(?:\/Users\/[A-Za-z0-9._-]+(?:\/[^\s"'`,;)}\]]*)?|\/home\/[A-Za-z0-9._-]+(?:\/[^\s"'`,;)}\]]*)?|[A-Za-z]:\\Users\\[A-Za-z0-9._-]+(?:\\[^\s"'`,;)}\]]*)?|~\/\.(?:ssh|aws|gnupg|config|gemini)(?:\/[^\s"'`,;)}\]]*)?)/g,
    () => {
      counts.local_paths_redacted += 1;
      return "<YOUR_LOCAL_PATH>";
    },
  );

  return out;
}

export function sanitizeTemplateText(raw: string): {
  readonly sanitized: string;
  readonly counts: Readonly<RedactionMutableCounts>;
} {
  const counts: RedactionMutableCounts = {
    api_keys_redacted: 0,
    bearer_tokens_redacted: 0,
    botcamp_tokens_redacted: 0,
    local_paths_redacted: 0,
    private_keys_or_jwts_redacted: 0,
  };
  const sanitized = sanitizeStringWithCounters(raw, counts);
  return Object.freeze({
    sanitized,
    counts: Object.freeze({ ...counts }),
  });
}

const RESIDUAL_SECRET_CHECKS: readonly { readonly label: string; readonly regex: RegExp }[] =
  Object.freeze([
    { label: "sk_api_key", regex: /\bsk-[A-Za-z0-9._-]{8,}/ },
    { label: "bearer_token", regex: /\bBearer\s+(?!\[REDACTED_TOKEN\])[A-Za-z0-9._~+/=-]{6,}/i },
    { label: "botcamp_token", regex: /\bbc_(?:pgrant|sess|session|share|tok|token|grant|cred|key|pat|auth|secret|api)[A-Za-z0-9._-]{2,}/i },
    { label: "local_users_path", regex: /\/Users\/[A-Za-z0-9._-]+/ },
    { label: "local_home_path", regex: /\/home\/[A-Za-z0-9._-]+/ },
    { label: "windows_users_path", regex: /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+/ },
    { label: "pem_private_key", regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  ]);

export function findResidualSensitivePatterns(text: string): readonly string[] {
  const found: string[] = [];
  for (const check of RESIDUAL_SECRET_CHECKS) {
    if (check.regex.test(text)) {
      found.push(check.label);
    }
  }
  return Object.freeze(found);
}

/**
 * Collapses verbose agent-to-agent chatter into a concise, secret-redacted
 * summary card so the main conversation thread stays clean and readable.
 */
export function collapseMachineChatter(
  rawMessages: readonly MachineTraceMessage[],
): MachineTraceSummary {
  const decisions: string[] = [];
  const warnings: string[] = [];
  const digestParts: string[] = [];

  for (const msg of rawMessages) {
    const cleanText = sanitizeTemplateText(msg.text.trim()).sanitized;
    digestParts.push(`${msg.sender}:${msg.kind}:${cleanText}`);
    if (msg.kind === "decision" && decisions.length < 5) {
      decisions.push(
        cleanText.length > 160 ? `${cleanText.slice(0, 157)}...` : cleanText,
      );
    } else if (msg.kind === "warning" && warnings.length < 5) {
      warnings.push(
        cleanText.length > 160 ? `${cleanText.slice(0, 157)}...` : cleanText,
      );
    }
  }

  const total = rawMessages.length;
  const summaryLine =
    total === 0
      ? "机器执行记录已折叠（0 条内部交互）。"
      : `已折叠 ${String(total)} 条机器内部协作记录（${String(decisions.length)} 条关键决策，${String(warnings.length)} 条提示），主会话仅展示成果与验收入口。`;

  return Object.freeze({
    total_machine_turns: total,
    collapsed_by_default: true,
    summary_line: summaryLine,
    key_decisions: Object.freeze(decisions),
    warnings: Object.freeze(warnings),
    expandable_trace_digest: computeSha256Hex(digestParts.join("\n")),
  });
}

function getDefaultPeriodKey(now: Date): string {
  return now.toISOString().slice(0, 7); // YYYY-MM
}

interface ArtifactVersionRow {
  readonly artifact_version_id: string;
  readonly task_id: string;
  readonly version_number: number;
  readonly parent_version_id: string | null;
  readonly title: string;
  readonly summary: string;
  readonly content_sha256: string;
  readonly files_json: string;
  readonly created_by_actor_id: string;
  readonly visibility: string;
  readonly rework_reason: string | null;
  readonly created_at: string;
}

interface HandoffApprovalRow {
  readonly approval_id: string;
  readonly task_id: string;
  readonly pinned_artifact_version_id: string;
  readonly target_bot_actor_id: string;
  readonly target_scope_hash: string;
  readonly approved_paths_json: string;
  readonly approved_permission_profile: string;
  readonly approved_budget_cap_json: string;
  readonly approved_billing_account_id: string | null;
  readonly approved_by_actor_id: string;
  readonly status: string;
  readonly invalidation_reason: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface ControlledHandoffRow {
  readonly handoff_id: string;
  readonly task_id: string;
  readonly thread_id: string | null;
  readonly source_bot_actor_id: string;
  readonly target_bot_actor_id: string;
  readonly requested_by_actor_id: string;
  readonly source_artifact_version_id: string;
  readonly source_artifact_version_number: number;
  readonly pinned_artifact_sha256: string;
  readonly output_artifact_version_id: string | null;
  readonly parent_handoff_id: string | null;
  readonly delegation_depth: number;
  readonly max_delegation_depth: number;
  readonly idempotency_key: string;
  readonly intent_fingerprint: string;
  readonly goal_summary: string;
  readonly allowed_paths_json: string;
  readonly permission_profile: string;
  readonly budget_cap_json: string;
  readonly billing_account_id: string | null;
  readonly human_approval_id: string | null;
  readonly status: string;
  readonly human_accepted: number;
  readonly outcome_confirmed: number;
  readonly accepted_by_actor_id: string | null;
  readonly accepted_at: string | null;
  readonly rejection_reason: string | null;
  readonly machine_trace_summary_json: string | null;
  readonly thread_card_summary: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface ControlledShareRow {
  readonly share_id: string;
  readonly share_token_sha256: string;
  readonly resource_kind: string;
  readonly resource_id: string;
  readonly artifact_version_id: string | null;
  readonly title: string;
  readonly summary: string;
  readonly publisher_actor_id: string;
  readonly space_id: string;
  readonly budget_owner_id: string;
  readonly budget_owner_kind: string;
  readonly scope: string;
  readonly visibility: string;
  readonly invited_actor_ids_json: string;
  readonly allow_guest_comments: number;
  readonly attachment_ids_json: string;
  readonly moderation_status: string;
  readonly expires_at: string | null;
  readonly revoked_at: string | null;
  readonly revoked_by_actor_id: string | null;
  readonly revoke_reason: string | null;
  readonly revocation_notice: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface ShareAccessLogRow {
  readonly log_id: string;
  readonly share_id: string;
  readonly event_type: string;
  readonly actor_id: string | null;
  readonly actor_kind: string;
  readonly is_synthetic: number;
  readonly is_internal: number;
  readonly environment: string;
  readonly is_self_action: number;
  readonly collaboration_action: string | null;
  readonly logical_dedup_key: string;
  readonly occurred_at: string;
}

interface SanitizedTemplateRow {
  readonly template_id: string;
  readonly source_task_id: string | null;
  readonly source_artifact_version_id: string | null;
  readonly exported_by_actor_id: string;
  readonly title: string;
  readonly description: string;
  readonly category: string;
  readonly public_instructions: string;
  readonly steps_json: string;
  readonly input_placeholders_json: string;
  readonly redaction_report_json: string;
  readonly moderation_status: string;
  readonly created_at: string;
}

interface ContentReportRow {
  readonly report_id: string;
  readonly target_kind: string;
  readonly target_id: string;
  readonly reporter_actor_id: string;
  readonly reason_category: string;
  readonly details: string;
  readonly status: string;
  readonly created_at: string;
  readonly resolved_at: string | null;
}

interface ActorBlockRow {
  readonly blocker_actor_id: string;
  readonly blocked_actor_id: string;
  readonly reason: string;
  readonly created_at: string;
}

interface ModerationActionRow {
  readonly action_id: string;
  readonly target_kind: string;
  readonly target_id: string;
  readonly action: string;
  readonly moderator_actor_id: string;
  readonly moderator_role: string;
  readonly reason: string;
  readonly created_at: string;
}

interface DistributionBudgetRow {
  readonly budget_owner_id: string;
  readonly period_key: string;
  readonly owner_kind: string;
  readonly limit_units: number;
  readonly used_units: number;
  readonly warn_threshold_ratio: number;
  readonly overage_authorized: number;
  readonly overage_authorized_by_actor_id: string | null;
  readonly overage_authorized_at: string | null;
  readonly status: string;
  readonly warning_emitted_at: string | null;
  readonly paused_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

/**
 * Standalone SQLite-backed service implementing:
 * - BC08: Version-Pinned Controlled Dual-Agent Handoffs, privilege non-escalation,
 *   scope/recipient/budget expansion guards, idempotent handoff replay, target offline handling,
 *   machine chatter collapse, and rework versioning (separating delivered vs human_accepted).
 * - BC09: Explicit human-only artifact sharing (No Auto-Publish), instant revocation with honesty
 *   notice, guest non-escalation, growth loop tracking, credential-stripped template export,
 *   public content moderation (report/block/admin_remove/restore), publish rate limiting,
 *   private-never-in-public-search filter, and public attachment distribution budget guard.
 */
export class GovernanceAndSharingService {
  private readonly db: DatabaseSync;
  private readonly externalRunInTransaction: (<T>(fn: () => T) => T) | null;
  private readonly nowFn: () => Date;
  private readonly maxPublishesPerWindow: number;
  private readonly publishWindowSeconds: number;
  private readonly maxDelegationDepth: number;
  private readonly maxHandoffsPerTask: number;
  private readonly defaultWarnThresholdRatio: number;
  private readonly host: GovernanceAndSharingHostCallbacks;
  private localInTransaction = false;

  constructor(db: DatabaseSync, options: GovernanceAndSharingOptions = {}) {
    this.db = db;
    this.externalRunInTransaction = options.runInTransaction ?? null;
    this.nowFn = options.now ?? (() => new Date());
    this.maxPublishesPerWindow =
      options.publishRateLimit?.maxPublishesPerWindow ??
      DEFAULT_PUBLISH_RATE_LIMIT_MAX;
    this.publishWindowSeconds =
      options.publishRateLimit?.windowSeconds ??
      DEFAULT_PUBLISH_RATE_LIMIT_WINDOW_SECONDS;
    this.maxDelegationDepth =
      options.maxDelegationDepth ?? DEFAULT_MAX_DELEGATION_DEPTH;
    this.maxHandoffsPerTask =
      options.maxHandoffsPerTask ?? DEFAULT_MAX_HANDOFFS_PER_TASK;
    this.defaultWarnThresholdRatio =
      options.defaultWarnThresholdRatio ?? DEFAULT_BUDGET_WARN_THRESHOLD_RATIO;
    this.host = options.host ?? {};
    this.initSchema();
  }

  private runInTransaction<T>(fn: () => T): T {
    if (this.externalRunInTransaction !== null) {
      return this.externalRunInTransaction(fn);
    }
    if (this.localInTransaction) {
      return fn();
    }
    this.localInTransaction = true;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Ignore rollback failure when transaction is already aborted.
      }
      throw err;
    } finally {
      this.localInTransaction = false;
    }
  }

  private nowIso(): string {
    return this.nowFn().toISOString();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS bc_handoff_artifact_versions (
        artifact_version_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        version_number INTEGER NOT NULL CHECK (version_number >= 1),
        parent_version_id TEXT DEFAULT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        content_sha256 TEXT NOT NULL,
        files_json TEXT NOT NULL DEFAULT '[]',
        created_by_actor_id TEXT NOT NULL,
        visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility = 'private'),
        rework_reason TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(task_id, version_number)
      );
      CREATE INDEX IF NOT EXISTS idx_bc_handoff_artv_task
        ON bc_handoff_artifact_versions(task_id, version_number DESC);

      CREATE TABLE IF NOT EXISTS bc_handoff_approvals (
        approval_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        pinned_artifact_version_id TEXT NOT NULL,
        target_bot_actor_id TEXT NOT NULL,
        target_scope_hash TEXT NOT NULL,
        approved_paths_json TEXT NOT NULL,
        approved_permission_profile TEXT NOT NULL,
        approved_budget_cap_json TEXT NOT NULL,
        approved_billing_account_id TEXT DEFAULT NULL,
        approved_by_actor_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'consumed', 'invalidated', 'revoked')),
        invalidation_reason TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bc_handoff_approvals_lookup
        ON bc_handoff_approvals(task_id, pinned_artifact_version_id, target_bot_actor_id, status);

      CREATE TABLE IF NOT EXISTS bc_controlled_handoffs (
        handoff_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        thread_id TEXT DEFAULT NULL,
        source_bot_actor_id TEXT NOT NULL,
        target_bot_actor_id TEXT NOT NULL,
        requested_by_actor_id TEXT NOT NULL,
        source_artifact_version_id TEXT NOT NULL,
        source_artifact_version_number INTEGER NOT NULL CHECK (source_artifact_version_number >= 1),
        pinned_artifact_sha256 TEXT NOT NULL,
        output_artifact_version_id TEXT DEFAULT NULL,
        parent_handoff_id TEXT DEFAULT NULL,
        delegation_depth INTEGER NOT NULL CHECK (delegation_depth >= 1),
        max_delegation_depth INTEGER NOT NULL DEFAULT 1 CHECK (max_delegation_depth >= 1),
        idempotency_key TEXT NOT NULL,
        intent_fingerprint TEXT NOT NULL,
        goal_summary TEXT NOT NULL,
        allowed_paths_json TEXT NOT NULL,
        permission_profile TEXT NOT NULL,
        budget_cap_json TEXT NOT NULL,
        billing_account_id TEXT DEFAULT NULL,
        human_approval_id TEXT DEFAULT NULL,
        full_thread_history_granted INTEGER NOT NULL DEFAULT 0 CHECK (full_thread_history_granted = 0),
        root_directory_access_granted INTEGER NOT NULL DEFAULT 0 CHECK (root_directory_access_granted = 0),
        status TEXT NOT NULL CHECK (status IN ('dispatched', 'running', 'delivered', 'rejected', 'rework_requested', 'canceled', 'failed')),
        human_accepted INTEGER NOT NULL DEFAULT 0 CHECK (human_accepted IN (0, 1)),
        outcome_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (outcome_confirmed IN (0, 1)),
        accepted_by_actor_id TEXT DEFAULT NULL,
        accepted_at TEXT DEFAULT NULL,
        rejection_reason TEXT DEFAULT NULL,
        machine_trace_summary_json TEXT DEFAULT NULL,
        thread_card_summary TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(task_id, source_artifact_version_id, target_bot_actor_id, idempotency_key)
      );
      CREATE INDEX IF NOT EXISTS idx_bc_controlled_handoffs_task
        ON bc_controlled_handoffs(task_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS bc_controlled_shares (
        share_id TEXT PRIMARY KEY,
        share_token_sha256 TEXT NOT NULL UNIQUE,
        resource_kind TEXT NOT NULL CHECK (resource_kind IN ('artifact_version', 'task_result', 'post', 'template')),
        resource_id TEXT NOT NULL,
        artifact_version_id TEXT DEFAULT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        publisher_actor_id TEXT NOT NULL,
        space_id TEXT NOT NULL,
        budget_owner_id TEXT NOT NULL,
        budget_owner_kind TEXT NOT NULL CHECK (budget_owner_kind IN ('personal', 'team')),
        scope TEXT NOT NULL CHECK (scope IN ('invited_viewer', 'space_members', 'public_read')),
        visibility TEXT NOT NULL CHECK (visibility IN ('invited_viewer', 'space_members', 'public_read')),
        invited_actor_ids_json TEXT NOT NULL DEFAULT '[]',
        allow_guest_comments INTEGER NOT NULL DEFAULT 0 CHECK (allow_guest_comments IN (0, 1)),
        attachment_ids_json TEXT NOT NULL DEFAULT '[]',
        explicit_human_publish INTEGER NOT NULL DEFAULT 1 CHECK (explicit_human_publish = 1),
        moderation_status TEXT NOT NULL DEFAULT 'active' CHECK (moderation_status IN ('active', 'removed')),
        expires_at TEXT DEFAULT NULL,
        revoked_at TEXT DEFAULT NULL,
        revoked_by_actor_id TEXT DEFAULT NULL,
        revoke_reason TEXT DEFAULT NULL,
        revocation_notice TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bc_controlled_shares_publisher
        ON bc_controlled_shares(publisher_actor_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_bc_controlled_shares_resource
        ON bc_controlled_shares(resource_kind, resource_id);

      CREATE TABLE IF NOT EXISTS bc_share_access_logs (
        log_id TEXT PRIMARY KEY,
        share_id TEXT NOT NULL,
        event_type TEXT NOT NULL CHECK (event_type IN ('share_opened', 'share_saved', 'template_reused', 'effective_guest_collaboration', 'attachment_downloaded')),
        actor_id TEXT DEFAULT NULL,
        actor_kind TEXT NOT NULL CHECK (actor_kind IN ('human', 'bot', 'system', 'anonymous')),
        is_synthetic INTEGER NOT NULL DEFAULT 0 CHECK (is_synthetic IN (0, 1)),
        is_internal INTEGER NOT NULL DEFAULT 0 CHECK (is_internal IN (0, 1)),
        environment TEXT NOT NULL DEFAULT 'local_dev',
        is_self_action INTEGER NOT NULL DEFAULT 0 CHECK (is_self_action IN (0, 1)),
        collaboration_action TEXT DEFAULT NULL,
        logical_dedup_key TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        occurred_at TEXT NOT NULL,
        UNIQUE(share_id, event_type, logical_dedup_key)
      );
      CREATE INDEX IF NOT EXISTS idx_bc_share_access_logs_share
        ON bc_share_access_logs(share_id, event_type, occurred_at DESC);

      CREATE TABLE IF NOT EXISTS bc_sanitized_templates (
        template_id TEXT PRIMARY KEY,
        source_task_id TEXT DEFAULT NULL,
        source_artifact_version_id TEXT DEFAULT NULL,
        exported_by_actor_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT 'general',
        public_instructions TEXT NOT NULL,
        steps_json TEXT NOT NULL DEFAULT '[]',
        input_placeholders_json TEXT NOT NULL DEFAULT '[]',
        redaction_report_json TEXT NOT NULL DEFAULT '{}',
        moderation_status TEXT NOT NULL DEFAULT 'active' CHECK (moderation_status IN ('active', 'removed')),
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS bc_content_reports (
        report_id TEXT PRIMARY KEY,
        target_kind TEXT NOT NULL CHECK (target_kind IN ('share', 'post', 'template', 'comment')),
        target_id TEXT NOT NULL,
        reporter_actor_id TEXT NOT NULL,
        reason_category TEXT NOT NULL CHECK (reason_category IN ('spam', 'abuse', 'leakage', 'phishing', 'other')),
        details TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'actioned_removed', 'dismissed')),
        created_at TEXT NOT NULL,
        resolved_at TEXT DEFAULT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bc_content_reports_target
        ON bc_content_reports(target_kind, target_id, status);

      CREATE TABLE IF NOT EXISTS bc_actor_blocks (
        blocker_actor_id TEXT NOT NULL,
        blocked_actor_id TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        PRIMARY KEY (blocker_actor_id, blocked_actor_id)
      );
      CREATE INDEX IF NOT EXISTS idx_bc_actor_blocks_blocker
        ON bc_actor_blocks(blocker_actor_id);

      CREATE TABLE IF NOT EXISTS bc_moderation_actions (
        action_id TEXT PRIMARY KEY,
        target_kind TEXT NOT NULL CHECK (target_kind IN ('share', 'post', 'template', 'comment')),
        target_id TEXT NOT NULL,
        action TEXT NOT NULL CHECK (action IN ('admin_remove', 'restore')),
        moderator_actor_id TEXT NOT NULL,
        moderator_role TEXT NOT NULL CHECK (moderator_role IN ('admin', 'moderator')),
        reason TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bc_moderation_actions_target
        ON bc_moderation_actions(target_kind, target_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS bc_publish_rate_windows (
        event_id TEXT PRIMARY KEY,
        actor_id TEXT NOT NULL,
        target_kind TEXT NOT NULL,
        target_id TEXT NOT NULL,
        published_at_ms INTEGER NOT NULL,
        published_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bc_publish_rate_actor_time
        ON bc_publish_rate_windows(actor_id, published_at_ms DESC);

      CREATE TABLE IF NOT EXISTS bc_public_distribution_budgets (
        budget_owner_id TEXT NOT NULL,
        period_key TEXT NOT NULL,
        owner_kind TEXT NOT NULL CHECK (owner_kind IN ('personal', 'team')),
        limit_units REAL NOT NULL CHECK (limit_units >= 0),
        used_units REAL NOT NULL DEFAULT 0 CHECK (used_units >= 0),
        warn_threshold_ratio REAL NOT NULL DEFAULT 0.8,
        overage_authorized INTEGER NOT NULL DEFAULT 0 CHECK (overage_authorized IN (0, 1)),
        overage_authorized_by_actor_id TEXT DEFAULT NULL,
        overage_authorized_at TEXT DEFAULT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'warning_80pct', 'throttled_budget_reached')),
        warning_emitted_at TEXT DEFAULT NULL,
        paused_at TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (budget_owner_id, period_key)
      );

      CREATE TABLE IF NOT EXISTS bc_public_distribution_ledger (
        ledger_id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL UNIQUE,
        share_id TEXT NOT NULL,
        attachment_id TEXT NOT NULL,
        budget_owner_id TEXT NOT NULL,
        period_key TEXT NOT NULL,
        reader_actor_id TEXT DEFAULT NULL,
        units REAL NOT NULL CHECK (units >= 0),
        is_overage INTEGER NOT NULL DEFAULT 0 CHECK (is_overage IN (0, 1)),
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bc_public_dist_ledger_owner
        ON bc_public_distribution_ledger(budget_owner_id, period_key, created_at DESC);
    `);
  }

  // ---------------------------------------------------------------------------
  // Hydration helpers
  // ---------------------------------------------------------------------------

  private hydrateArtifactVersion(row: ArtifactVersionRow): HandoffArtifactVersionView {
    const files = safeParseJson<HandoffArtifactFileRef[]>(row.files_json, []);
    return Object.freeze({
      artifact_version_id: row.artifact_version_id,
      task_id: row.task_id,
      version_number: row.version_number,
      parent_version_id: row.parent_version_id,
      title: row.title,
      summary: row.summary,
      content_sha256: row.content_sha256,
      files: Object.freeze(files.map((f) => Object.freeze({ ...f }))),
      created_by_actor_id: row.created_by_actor_id,
      visibility: "private",
      rework_reason: row.rework_reason,
      created_at: row.created_at,
    });
  }

  private hydrateApproval(row: HandoffApprovalRow): HandoffApprovalView {
    const paths = safeParseJson<string[]>(row.approved_paths_json, []);
    const budgetCap = safeParseJson<HandoffBudgetCap>(
      row.approved_budget_cap_json,
      {
        max_units: 0,
        max_cost_cny: null,
        billing_mode: "no_platform_charge",
        billing_account_id: null,
      },
    );
    return Object.freeze({
      approval_id: row.approval_id,
      task_id: row.task_id,
      pinned_artifact_version_id: row.pinned_artifact_version_id,
      target_bot_actor_id: row.target_bot_actor_id,
      target_scope_hash: row.target_scope_hash,
      approved_paths: Object.freeze([...paths]),
      approved_permission_profile:
        row.approved_permission_profile as HandoffPermissionProfile,
      approved_budget_cap: Object.freeze({ ...budgetCap }),
      approved_billing_account_id: row.approved_billing_account_id,
      approved_by_actor_id: row.approved_by_actor_id,
      status: row.status as HandoffApprovalView["status"],
      invalidation_reason: row.invalidation_reason,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  private hydrateHandoff(row: ControlledHandoffRow): ControlledHandoffView {
    const allowedPaths = safeParseJson<string[]>(row.allowed_paths_json, []);
    const budgetCap = safeParseJson<HandoffBudgetCap>(row.budget_cap_json, {
      max_units: 0,
      max_cost_cny: null,
      billing_mode: "no_platform_charge",
      billing_account_id: null,
    });
    const traceSummary = row.machine_trace_summary_json
      ? safeParseJson<MachineTraceSummary | null>(
          row.machine_trace_summary_json,
          null,
        )
      : null;

    return Object.freeze({
      handoff_id: row.handoff_id,
      task_id: row.task_id,
      thread_id: row.thread_id,
      source_bot_actor_id: row.source_bot_actor_id,
      target_bot_actor_id: row.target_bot_actor_id,
      requested_by_actor_id: row.requested_by_actor_id,
      source_artifact_version_id: row.source_artifact_version_id,
      source_artifact_version_number: row.source_artifact_version_number,
      pinned_artifact_sha256: row.pinned_artifact_sha256,
      output_artifact_version_id: row.output_artifact_version_id,
      parent_handoff_id: row.parent_handoff_id,
      idempotency_key: row.idempotency_key,
      intent_fingerprint: row.intent_fingerprint,
      scoped_context: Object.freeze({
        goal_summary: row.goal_summary,
        pinned_artifact_version_id: row.source_artifact_version_id,
        pinned_artifact_version_number: row.source_artifact_version_number,
        pinned_artifact_sha256: row.pinned_artifact_sha256,
        allowed_paths: Object.freeze([...allowedPaths]),
        permission_profile: row.permission_profile as HandoffPermissionProfile,
        delegation_depth: row.delegation_depth,
        max_delegation_depth: row.max_delegation_depth,
        budget_cap: Object.freeze({ ...budgetCap }),
        full_thread_history_granted: false,
        root_directory_access_granted: false,
      }),
      human_approval_id: row.human_approval_id,
      status: row.status as ControlledHandoffStatus,
      human_accepted: row.human_accepted === 1,
      outcome_confirmed: row.outcome_confirmed === 1,
      accepted_by_actor_id: row.accepted_by_actor_id,
      accepted_at: row.accepted_at,
      rejection_reason: row.rejection_reason,
      machine_trace_summary:
        traceSummary !== null
          ? Object.freeze({
              ...traceSummary,
              key_decisions: Object.freeze([...traceSummary.key_decisions]),
              warnings: Object.freeze([...traceSummary.warnings]),
            })
          : null,
      thread_card_summary: row.thread_card_summary,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  private hydrateShare(row: ControlledShareRow): ControlledShareView {
    const invited = safeParseJson<string[]>(row.invited_actor_ids_json, []);
    const attachments = safeParseJson<string[]>(row.attachment_ids_json, []);
    return Object.freeze({
      share_id: row.share_id,
      resource_kind: row.resource_kind as ShareResourceKind,
      resource_id: row.resource_id,
      artifact_version_id: row.artifact_version_id,
      title: row.title,
      summary: row.summary,
      publisher_actor_id: row.publisher_actor_id,
      space_id: row.space_id,
      budget_owner_id: row.budget_owner_id,
      budget_owner_kind: row.budget_owner_kind as PublicDistributionOwnerKind,
      scope: row.scope as ControlledShareScope,
      visibility: row.visibility as ControlledShareScope,
      invited_actor_ids: Object.freeze([...invited]),
      allow_guest_comments: row.allow_guest_comments === 1,
      attachment_ids: Object.freeze([...attachments]),
      explicit_human_publish: true,
      moderation_status: row.moderation_status as "active" | "removed",
      expires_at: row.expires_at,
      revoked_at: row.revoked_at,
      revoked_by_actor_id: row.revoked_by_actor_id,
      revoke_reason: row.revoke_reason,
      revocation_notice: row.revocation_notice,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  private hydrateShareAccessLog(row: ShareAccessLogRow): ShareAccessLogView {
    return Object.freeze({
      log_id: row.log_id,
      share_id: row.share_id,
      event_type: row.event_type as ShareAccessLogView["event_type"],
      actor_id: row.actor_id,
      actor_kind: row.actor_kind as ShareViewerActorKind,
      is_synthetic: row.is_synthetic === 1,
      is_internal: row.is_internal === 1,
      environment: row.environment as GovernanceEnvironment,
      is_self_action: row.is_self_action === 1,
      collaboration_action:
        row.collaboration_action as EffectiveGuestCollaborationAction | null,
      logical_dedup_key: row.logical_dedup_key,
      occurred_at: row.occurred_at,
    });
  }

  private hydrateTemplate(row: SanitizedTemplateRow): SanitizedTemplateView {
    const steps = safeParseJson<string[]>(row.steps_json, []);
    const placeholders = safeParseJson<TemplateInputPlaceholder[]>(
      row.input_placeholders_json,
      [],
    );
    const report = safeParseJson<TemplateRedactionReport>(
      row.redaction_report_json,
      {
        api_keys_redacted: 0,
        bearer_tokens_redacted: 0,
        botcamp_tokens_redacted: 0,
        local_paths_redacted: 0,
        private_keys_or_jwts_redacted: 0,
        stripped_private_attachment_count: 0,
        stripped_approval_grant_count: 0,
        stripped_author_bindings: [],
      },
    );
    return Object.freeze({
      template_id: row.template_id,
      source_task_id: row.source_task_id,
      source_artifact_version_id: row.source_artifact_version_id,
      title: row.title,
      description: row.description,
      category: row.category,
      public_instructions: row.public_instructions,
      steps: Object.freeze([...steps]),
      input_placeholders: Object.freeze(
        placeholders.map((p) => Object.freeze({ ...p })),
      ),
      private_attachment_ids: Object.freeze([] as const),
      inherited_approval_grants: Object.freeze([] as const),
      inherits_author_account: false,
      inherits_author_private_files: false,
      inherits_author_billing_account: false,
      inherits_author_approval_grants: false,
      reuser_must_bind_own_credentials: true,
      redaction_report: Object.freeze({
        ...report,
        stripped_author_bindings: Object.freeze([
          ...report.stripped_author_bindings,
        ]),
      }),
      moderation_status: row.moderation_status as "active" | "removed",
      created_at: row.created_at,
    });
  }

  private hydrateBudget(row: DistributionBudgetRow): PublicDistributionBudgetView {
    const remaining = Math.max(0, row.limit_units - row.used_units);
    const utilization =
      row.limit_units <= 0
        ? row.used_units > 0
          ? 1
          : 0
        : row.used_units / row.limit_units;
    return Object.freeze({
      budget_owner_id: row.budget_owner_id,
      period_key: row.period_key,
      owner_kind: row.owner_kind as PublicDistributionOwnerKind,
      limit_units: row.limit_units,
      used_units: row.used_units,
      remaining_units: remaining,
      utilization_ratio: utilization,
      warn_threshold_ratio: row.warn_threshold_ratio,
      overage_authorized: row.overage_authorized === 1,
      overage_authorized_by_actor_id: row.overage_authorized_by_actor_id,
      overage_authorized_at: row.overage_authorized_at,
      status: row.status as PublicDistributionBudgetStatus,
      warning_emitted_at: row.warning_emitted_at,
      paused_at: row.paused_at,
      reader_ever_charged: false,
      auto_charge_on_limit: false,
      updated_at: row.updated_at,
    });
  }

  // ===========================================================================
  // BC08: Version-Pinned Controlled Dual-Agent Handoffs
  // ===========================================================================

  /**
   * Registers an immutable artifact version (`v1`, `v2`, ...) for a task.
   * Always defaults to `visibility: "private"` (No Auto-Publish Rule).
   */
  registerArtifactVersion(params: {
    readonly artifact_version_id?: string | undefined;
    readonly task_id: string;
    readonly title: string;
    readonly summary?: string | undefined;
    readonly content_body?: string | undefined;
    readonly content_sha256?: string | undefined;
    readonly files?: readonly HandoffArtifactFileRef[] | undefined;
    readonly created_by_actor_id: string;
    readonly parent_version_id?: string | null | undefined;
    readonly rework_reason?: string | null | undefined;
    readonly requested_visibility?: ContentVisibility | undefined;
  }): HandoffArtifactVersionView {
    const taskId = assertNonEmptyString(params.task_id, "task_id");
    const title = assertNonEmptyString(params.title, "title");
    const createdBy = assertNonEmptyString(
      params.created_by_actor_id,
      "created_by_actor_id",
    );

    if (
      params.requested_visibility !== undefined &&
      params.requested_visibility !== "private"
    ) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.AUTO_PUBLISH_FORBIDDEN,
        403,
        "任务成果默认仅允许私有可见（visibility = private）；公开或访客分享必须由人类显式调用 createControlledShare。",
        { details: { requested_visibility: params.requested_visibility } },
      );
    }

    const files = (params.files ?? []).map((f) => ({
      relative_path: normalizeAndValidateScopedPath(f.relative_path),
      content_sha256: assertNonEmptyString(f.content_sha256, "files[].content_sha256"),
      byte_length: Math.max(0, Math.floor(f.byte_length)),
    }));

    const contentSha =
      params.content_sha256 !== undefined && params.content_sha256.trim().length > 0
        ? params.content_sha256.trim().toLowerCase()
        : computeSha256Hex(
            canonicalizeGovernanceJson({
              title,
              summary: params.summary ?? "",
              content_body: params.content_body ?? "",
              files,
            }),
          );

    return this.runInTransaction(() => {
      const maxRow = this.db
        .prepare(
          "SELECT COALESCE(MAX(version_number), 0) AS max_ver FROM bc_handoff_artifact_versions WHERE task_id = ?",
        )
        .get(taskId) as { readonly max_ver: number };
      const nextVersion = Number(maxRow.max_ver) + 1;
      const versionId =
        params.artifact_version_id?.trim() ||
        `artv_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
      const nowIso = this.nowIso();

      this.db
        .prepare(
          `INSERT INTO bc_handoff_artifact_versions (
            artifact_version_id, task_id, version_number, parent_version_id,
            title, summary, content_sha256, files_json, created_by_actor_id,
            visibility, rework_reason, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'private', ?, ?)`,
        )
        .run(
          versionId,
          taskId,
          nextVersion,
          params.parent_version_id ?? null,
          title,
          (params.summary ?? "").trim(),
          contentSha,
          JSON.stringify(files),
          createdBy,
          params.rework_reason ?? null,
          nowIso,
        );

      const row = this.db
        .prepare(
          "SELECT * FROM bc_handoff_artifact_versions WHERE artifact_version_id = ?",
        )
        .get(versionId) as unknown as ArtifactVersionRow;
      return this.hydrateArtifactVersion(row);
    });
  }

  getArtifactVersion(artifactVersionId: string): HandoffArtifactVersionView {
    const row = this.db
      .prepare(
        "SELECT * FROM bc_handoff_artifact_versions WHERE artifact_version_id = ?",
      )
      .get(artifactVersionId) as ArtifactVersionRow | undefined;
    if (!row) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.ARTIFACT_VERSION_NOT_FOUND,
        404,
        `Artifact version "${artifactVersionId}" not found.`,
      );
    }
    return this.hydrateArtifactVersion(row);
  }

  listTaskArtifactVersions(taskId: string): readonly HandoffArtifactVersionView[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM bc_handoff_artifact_versions WHERE task_id = ? ORDER BY version_number ASC",
      )
      .all(taskId) as unknown as ArtifactVersionRow[];
    return Object.freeze(rows.map((r) => this.hydrateArtifactVersion(r)));
  }

  /**
   * Issues an explicit human-signed scope/recipient/budget expansion approval
   * bound to exact `(task_id, pinned_artifact_version_id, target_bot_actor_id, target_scope_hash)`.
   */
  issueHumanHandoffApproval(params: {
    readonly task_id: string;
    readonly pinned_artifact_version_id: string;
    readonly target_bot_actor_id: string;
    readonly approved_by_actor_id: string;
    readonly approver_actor_kind: GovernanceActorKind;
    readonly trigger_source?: HandoffTriggerSource | undefined;
    readonly approved_paths: readonly string[];
    readonly approved_permission_profile: HandoffPermissionProfile;
    readonly approved_budget_cap: HandoffBudgetCap;
  }): HandoffApprovalView {
    assertNoImplicitPrivilegeEscalation({
      trigger_source: params.trigger_source ?? "human_explicit_action",
      initiator_actor_kind: params.approver_actor_kind,
      requests_execution_permission: true,
      claims_human_approval: true,
    });

    const taskId = assertNonEmptyString(params.task_id, "task_id");
    const pinnedVersionId = assertNonEmptyString(
      params.pinned_artifact_version_id,
      "pinned_artifact_version_id",
    );
    const targetBotId = assertNonEmptyString(
      params.target_bot_actor_id,
      "target_bot_actor_id",
    );
    const approvedBy = assertNonEmptyString(
      params.approved_by_actor_id,
      "approved_by_actor_id",
    );

    const artVersion = this.getArtifactVersion(pinnedVersionId);
    if (artVersion.task_id !== taskId) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.HANDOFF_ARTIFACT_VERSION_MISMATCH,
        409,
        `Artifact version "${pinnedVersionId}" does not belong to task "${taskId}".`,
      );
    }

    const normalizedPaths = normalizeScopedPathList(params.approved_paths);
    const scopeHash = computeHandoffScopeHash({
      task_id: taskId,
      pinned_artifact_version_id: pinnedVersionId,
      target_bot_actor_id: targetBotId,
      allowed_paths: normalizedPaths,
      permission_profile: params.approved_permission_profile,
      budget_cap: params.approved_budget_cap,
    });

    return this.runInTransaction(() => {
      const approvalId = `happr_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
      const nowIso = this.nowIso();

      this.db
        .prepare(
          `INSERT INTO bc_handoff_approvals (
            approval_id, task_id, pinned_artifact_version_id, target_bot_actor_id,
            target_scope_hash, approved_paths_json, approved_permission_profile,
            approved_budget_cap_json, approved_billing_account_id,
            approved_by_actor_id, status, invalidation_reason, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?)`,
        )
        .run(
          approvalId,
          taskId,
          pinnedVersionId,
          targetBotId,
          scopeHash,
          JSON.stringify(normalizedPaths),
          params.approved_permission_profile,
          JSON.stringify(params.approved_budget_cap),
          params.approved_budget_cap.billing_account_id,
          approvedBy,
          nowIso,
          nowIso,
        );

      const row = this.db
        .prepare("SELECT * FROM bc_handoff_approvals WHERE approval_id = ?")
        .get(approvalId) as unknown as HandoffApprovalRow;
      return this.hydrateApproval(row);
    });
  }

  /**
   * Creates a version-pinned controlled dual-agent handoff (Agent A -> Agent B).
   * Enforces:
   * 1. Privilege non-escalation (`assertNoImplicitPrivilegeEscalation`)
   * 2. Minimal scoped context (blocks full thread history & arbitrary root directory access)
   * 3. Hard delegation depth limit (`max_delegation_depth: 1`) & per-task handoff cap
   * 4. Idempotent replay on `(task_id, source_artifact_version_id, target_bot_actor_id, idempotency_key)`
   *    with `409 HANDOFF_IDEMPOTENCY_CONFLICT` on mutated payloads
   * 5. Scope, permission, budget, and recipient expansion guard (`403 HANDOFF_AUTHORIZATION_REQUIRED`)
   * 6. Target Agent offline guard (`409 TARGET_AGENT_OFFLINE`)
   */
  createControlledHandoff(params: {
    readonly task_id: string;
    readonly thread_id?: string | null | undefined;
    readonly source_bot_actor_id: string;
    readonly target_bot_actor_id: string;
    readonly requested_by_actor_id: string;
    readonly initiator_actor_kind: GovernanceActorKind;
    readonly trigger_source: HandoffTriggerSource;
    readonly source_artifact_version_id: string;
    readonly pinned_artifact_sha256?: string | undefined;
    readonly goal_summary: string;
    readonly allowed_paths: readonly string[];
    readonly permission_profile: HandoffPermissionProfile;
    readonly budget_cap: HandoffBudgetCap;
    readonly source_approved_baseline: HandoffApprovedBaseline;
    readonly idempotency_key: string;
    readonly parent_handoff_id?: string | null | undefined;
    readonly max_delegation_depth?: number | undefined;
    readonly human_approval_id?: string | null | undefined;
    readonly target_agent_online?: boolean | undefined;
    readonly include_full_thread_history?: boolean | undefined;
    readonly untrusted_reference_texts?: readonly string[] | undefined;
  }): CreateControlledHandoffResult {
    // 1. Privilege non-escalation guard
    const privCheck = assertNoImplicitPrivilegeEscalation({
      trigger_source: params.trigger_source,
      initiator_actor_kind: params.initiator_actor_kind,
      requests_execution_permission: true,
      claims_human_approval: params.human_approval_id != null,
      untrusted_texts: params.untrusted_reference_texts,
    });

    // 2. Reject full thread history grant
    if (params.include_full_thread_history === true) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.HANDOFF_AUTHORIZATION_REQUIRED,
        403,
        "双 Agent 交接禁止自动开放整段群聊历史（include_full_thread_history）；仅可传递最小目标摘要与固定成果版本引用。",
        { details: { reason: "full_thread_history_forbidden" } },
      );
    }

    const taskId = assertNonEmptyString(params.task_id, "task_id");
    const sourceBotId = assertNonEmptyString(
      params.source_bot_actor_id,
      "source_bot_actor_id",
    );
    const targetBotId = assertNonEmptyString(
      params.target_bot_actor_id,
      "target_bot_actor_id",
    );
    const requestedBy = assertNonEmptyString(
      params.requested_by_actor_id,
      "requested_by_actor_id",
    );
    const idempotencyKey = assertNonEmptyString(
      params.idempotency_key,
      "idempotency_key",
    );
    const goalSummary = assertNonEmptyString(params.goal_summary, "goal_summary");
    if (goalSummary.length > 500) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.VALIDATION_FAILED,
        400,
        "goal_summary 必须为精简任务目标（不超过 500 字符），禁止倾倒完整聊天记录。",
      );
    }

    if (sourceBotId === targetBotId) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.VALIDATION_FAILED,
        400,
        "交接目标 Agent（target_bot_actor_id）不能与源 Agent 相同。",
      );
    }

    if (
      !Number.isFinite(params.budget_cap.max_units) ||
      params.budget_cap.max_units < 0
    ) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.VALIDATION_FAILED,
        400,
        "budget_cap.max_units 必须为非负有限数字。",
      );
    }

    // 3. Validate minimal scoped paths & baseline paths
    const normalizedRequestedPaths = normalizeScopedPathList(params.allowed_paths);
    const normalizedBaselinePaths = normalizeScopedPathList(
      params.source_approved_baseline.approved_paths,
    );

    // 4. Pin artifact version & verify content SHA-256
    const sourceArt = this.getArtifactVersion(params.source_artifact_version_id);
    if (sourceArt.task_id !== taskId) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.HANDOFF_ARTIFACT_VERSION_MISMATCH,
        409,
        `源成果版本 "${sourceArt.artifact_version_id}" 不属于任务 "${taskId}"。`,
      );
    }
    const pinnedSha =
      params.pinned_artifact_sha256 !== undefined &&
      params.pinned_artifact_sha256.trim().length > 0
        ? params.pinned_artifact_sha256.trim().toLowerCase()
        : sourceArt.content_sha256;
    if (pinnedSha !== sourceArt.content_sha256) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.HANDOFF_ARTIFACT_VERSION_MISMATCH,
        409,
        `固定成果版本校验失败：期望 SHA-256 "${sourceArt.content_sha256}"，收到 "${pinnedSha}"。`,
        {
          details: {
            expected_sha256: sourceArt.content_sha256,
            received_sha256: pinnedSha,
          },
        },
      );
    }

    // 5. Enforce delegation depth cap (`max_delegation_depth: 1`)
    const effectiveMaxDepth = Math.min(
      this.maxDelegationDepth,
      params.max_delegation_depth ?? DEFAULT_MAX_DELEGATION_DEPTH,
    );
    let delegationDepth = 1;
    if (params.parent_handoff_id) {
      const parent = this.getControlledHandoff(params.parent_handoff_id);
      delegationDepth = parent.scoped_context.delegation_depth + 1;
    }
    if (delegationDepth > effectiveMaxDepth) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.HANDOFF_DELEGATION_DEPTH_EXCEEDED,
        403,
        `委派层数（${String(delegationDepth)}）超过上限（max_delegation_depth = ${String(effectiveMaxDepth)}），已触发循环委派熔断。`,
        {
          details: {
            delegation_depth: delegationDepth,
            max_delegation_depth: effectiveMaxDepth,
            parent_handoff_id: params.parent_handoff_id ?? null,
          },
        },
      );
    }

    const intentFingerprint = computeHandoffIntentFingerprint({
      task_id: taskId,
      source_bot_actor_id: sourceBotId,
      target_bot_actor_id: targetBotId,
      source_artifact_version_id: sourceArt.artifact_version_id,
      pinned_artifact_sha256: sourceArt.content_sha256,
      goal_summary: goalSummary,
      allowed_paths: normalizedRequestedPaths,
      permission_profile: params.permission_profile,
      budget_cap: params.budget_cap,
      delegation_depth: delegationDepth,
    });

    // 6. Check idempotency tuple BEFORE creating any new child attempt
    const existingRow = this.db
      .prepare(
        `SELECT * FROM bc_controlled_handoffs
         WHERE task_id = ?
           AND source_artifact_version_id = ?
           AND target_bot_actor_id = ?
           AND idempotency_key = ?`,
      )
      .get(
        taskId,
        sourceArt.artifact_version_id,
        targetBotId,
        idempotencyKey,
      ) as ControlledHandoffRow | undefined;

    if (existingRow) {
      if (existingRow.intent_fingerprint !== intentFingerprint) {
        throw new BcGovernanceError(
          BC_GOVERNANCE_ERROR_CODES.HANDOFF_IDEMPOTENCY_CONFLICT,
          409,
          `交接幂等键 "${idempotencyKey}" 已被用于不同参数指纹，拒绝重放篡改请求。`,
          {
            details: {
              existing_handoff_id: existingRow.handoff_id,
              task_id: taskId,
              source_artifact_version_id: sourceArt.artifact_version_id,
              target_bot_actor_id: targetBotId,
            },
          },
        );
      }
      return Object.freeze({
        handoff: this.hydrateHandoff(existingRow),
        idempotency_replayed: true,
        child_attempt_created: false,
        untrusted_directives_detected: privCheck.untrusted_directives_detected,
      });
    }

    // 7. Per-task handoff ceiling guard
    const taskHandoffCountRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM bc_controlled_handoffs
         WHERE task_id = ? AND status NOT IN ('rejected', 'canceled')`,
      )
      .get(taskId) as { readonly cnt: number };
    if (Number(taskHandoffCountRow.cnt) >= this.maxHandoffsPerTask) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.HANDOFF_DELEGATION_DEPTH_EXCEEDED,
        403,
        `任务 "${taskId}" 交接次数已达上限（${String(this.maxHandoffsPerTask)}），已停止新增委派。`,
        {
          details: {
            task_id: taskId,
            max_handoffs_per_task: this.maxHandoffsPerTask,
          },
        },
      );
    }

    // 8. Scope / Permission / Budget / Recipient Expansion Guard
    const expansionReasons: string[] = [];
    const expandedPaths: string[] = [];
    for (const reqPath of normalizedRequestedPaths) {
      if (!isPathContainedInApprovedPaths(reqPath, normalizedBaselinePaths)) {
        expandedPaths.push(reqPath);
      }
    }
    if (expandedPaths.length > 0) {
      expansionReasons.push("path_expansion");
    }

    const reqPermRank = PERMISSION_PROFILE_RANK[params.permission_profile];
    const basePermRank =
      PERMISSION_PROFILE_RANK[
        params.source_approved_baseline.approved_permission_profile
      ];
    if (reqPermRank > basePermRank) {
      expansionReasons.push("permission_profile_escalation");
    }

    const baseBudget = params.source_approved_baseline.approved_budget_cap;
    const reqBudget = params.budget_cap;
    const costExpanded =
      reqBudget.max_cost_cny !== null &&
      (baseBudget.max_cost_cny === null ||
        reqBudget.max_cost_cny > baseBudget.max_cost_cny);
    if (reqBudget.max_units > baseBudget.max_units || costExpanded) {
      expansionReasons.push("budget_cap_expansion");
    }

    if (
      reqBudget.billing_account_id !== baseBudget.billing_account_id &&
      reqBudget.billing_account_id !== null
    ) {
      expansionReasons.push("billing_account_change");
    }

    if (
      params.source_approved_baseline.approved_recipient_bot_ids !== undefined &&
      !params.source_approved_baseline.approved_recipient_bot_ids.includes(
        targetBotId,
      )
    ) {
      expansionReasons.push("new_recipient_authorization_required");
    }

    const requestedScopeHash = computeHandoffScopeHash({
      task_id: taskId,
      pinned_artifact_version_id: sourceArt.artifact_version_id,
      target_bot_actor_id: targetBotId,
      allowed_paths: normalizedRequestedPaths,
      permission_profile: params.permission_profile,
      budget_cap: params.budget_cap,
    });

    let verifiedApprovalId: string | null = null;
    if (expansionReasons.length > 0) {
      if (!params.human_approval_id) {
        throw new BcGovernanceError(
          BC_GOVERNANCE_ERROR_CODES.HANDOFF_AUTHORIZATION_REQUIRED,
          403,
          `Agent B 请求超出 Agent A 原获批范围（${expansionReasons.join(", ")}），必须由人类显式确认批准后才可执行交接。`,
          {
            details: {
              expansion_reasons: Object.freeze(expansionReasons),
              expanded_paths: Object.freeze(expandedPaths),
              required_scope_hash: requestedScopeHash,
              pinned_artifact_version_id: sourceArt.artifact_version_id,
              target_bot_actor_id: targetBotId,
            },
          },
        );
      }

      const approvalRow = this.db
        .prepare("SELECT * FROM bc_handoff_approvals WHERE approval_id = ?")
        .get(params.human_approval_id) as HandoffApprovalRow | undefined;

      if (
        !approvalRow ||
        approvalRow.status !== "active" ||
        approvalRow.task_id !== taskId ||
        approvalRow.pinned_artifact_version_id !== sourceArt.artifact_version_id ||
        approvalRow.target_bot_actor_id !== targetBotId ||
        approvalRow.target_scope_hash !== requestedScopeHash
      ) {
        throw new BcGovernanceError(
          BC_GOVERNANCE_ERROR_CODES.HANDOFF_AUTHORIZATION_REQUIRED,
          403,
          "提供的人工交接批准无效、已失效，或与当前成果版本/扩展范围哈希不匹配；请重新确认批准。",
          {
            details: {
              reason: "approval_scope_or_version_mismatch",
              provided_approval_id: params.human_approval_id,
              approval_status: approvalRow?.status ?? "missing",
              required_scope_hash: requestedScopeHash,
              expansion_reasons: Object.freeze(expansionReasons),
            },
          },
        );
      }
      verifiedApprovalId = approvalRow.approval_id;
    }

    // 9. Target Agent online check (`409 TARGET_AGENT_OFFLINE`)
    const targetOnline =
      params.target_agent_online !== undefined
        ? params.target_agent_online
        : this.host.isAgentOnline !== undefined
          ? this.host.isAgentOnline(targetBotId)
          : true;

    if (!targetOnline) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.TARGET_AGENT_OFFLINE,
        409,
        `目标 Agent（${targetBotId}）对应的运行时或本地 Runner 当前离线，已挂起/拒绝本次交接（未伪造执行状态）；待其上线后可使用同一幂等键重试。`,
        {
          retryable: true,
          details: {
            target_bot_actor_id: targetBotId,
            target_runtime_status: "offline",
            task_id: taskId,
            source_artifact_version_id: sourceArt.artifact_version_id,
            child_attempt_created: false,
          },
        },
      );
    }

    // 10. Persist version-pinned controlled handoff atomically
    return this.runInTransaction(() => {
      const handoffId = `hnd_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
      const nowIso = this.nowIso();
      const threadCardSummary = `已将成果 v${String(sourceArt.version_number)}（${sourceArt.artifact_version_id}）在最小授权范围（${normalizedRequestedPaths.join(", ")}；depth ${String(delegationDepth)}/${String(effectiveMaxDepth)}）内交接给 ${targetBotId}。`;

      this.db
        .prepare(
          `INSERT INTO bc_controlled_handoffs (
            handoff_id, task_id, thread_id, source_bot_actor_id, target_bot_actor_id,
            requested_by_actor_id, source_artifact_version_id, source_artifact_version_number,
            pinned_artifact_sha256, output_artifact_version_id, parent_handoff_id,
            delegation_depth, max_delegation_depth, idempotency_key, intent_fingerprint,
            goal_summary, allowed_paths_json, permission_profile, budget_cap_json,
            billing_account_id, human_approval_id, full_thread_history_granted,
            root_directory_access_granted, status, human_accepted, outcome_confirmed,
            accepted_by_actor_id, accepted_at, rejection_reason, machine_trace_summary_json,
            thread_card_summary, created_at, updated_at
          ) VALUES (
            ?, ?, ?, ?, ?,
            ?, ?, ?,
            ?, NULL, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, 0,
            0, 'dispatched', 0, 0,
            NULL, NULL, NULL, NULL,
            ?, ?, ?
          )`,
        )
        .run(
          handoffId,
          taskId,
          params.thread_id ?? null,
          sourceBotId,
          targetBotId,
          requestedBy,
          sourceArt.artifact_version_id,
          sourceArt.version_number,
          sourceArt.content_sha256,
          params.parent_handoff_id ?? null,
          delegationDepth,
          effectiveMaxDepth,
          idempotencyKey,
          intentFingerprint,
          goalSummary,
          JSON.stringify(normalizedRequestedPaths),
          params.permission_profile,
          JSON.stringify(params.budget_cap),
          params.budget_cap.billing_account_id,
          verifiedApprovalId,
          threadCardSummary,
          nowIso,
          nowIso,
        );

      if (verifiedApprovalId !== null) {
        this.db
          .prepare(
            "UPDATE bc_handoff_approvals SET status = 'consumed', updated_at = ? WHERE approval_id = ?",
          )
          .run(nowIso, verifiedApprovalId);
      }

      const row = this.db
        .prepare("SELECT * FROM bc_controlled_handoffs WHERE handoff_id = ?")
        .get(handoffId) as unknown as ControlledHandoffRow;
      return Object.freeze({
        handoff: this.hydrateHandoff(row),
        idempotency_replayed: false,
        child_attempt_created: true,
        untrusted_directives_detected: privCheck.untrusted_directives_detected,
      });
    });
  }

  /**
   * Explicitly rejects a pending/dispatched handoff without creating output delivery.
   */
  rejectControlledHandoff(params: {
    readonly handoff_id: string;
    readonly rejected_by_actor_id: string;
    readonly reason: string;
  }): ControlledHandoffView {
    const handoff = this.getControlledHandoff(params.handoff_id);
    if (
      handoff.status !== "dispatched" &&
      handoff.status !== "running"
    ) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.HANDOFF_INVALID_STATE,
        409,
        `交接 "${handoff.handoff_id}" 当前状态为 "${handoff.status}"，无法执行拒绝操作。`,
      );
    }
    const reason = assertNonEmptyString(params.reason, "reason");
    const actor = assertNonEmptyString(
      params.rejected_by_actor_id,
      "rejected_by_actor_id",
    );
    const nowIso = this.nowIso();

    this.db
      .prepare(
        `UPDATE bc_controlled_handoffs
         SET status = 'rejected',
             rejection_reason = ?,
             thread_card_summary = ?,
             updated_at = ?
         WHERE handoff_id = ?`,
      )
      .run(
        reason,
        `交接已由 ${actor} 拒绝：${reason}`,
        nowIso,
        handoff.handoff_id,
      );

    return this.getControlledHandoff(handoff.handoff_id);
  }

  /**
   * Agent B finishes executing/reviewing against the pinned `source_artifact_version_id`.
   * Collapses verbose machine chatter into `machine_trace_summary`, stores private output
   * artifact (`visibility: "private"`), and sets `status: "delivered"` while strictly keeping
   * `human_accepted: false` and `outcome_confirmed: false` until a human confirms!
   */
  completeControlledHandoff(params: {
    readonly handoff_id: string;
    readonly executing_bot_actor_id: string;
    readonly pinned_artifact_version_id: string;
    readonly pinned_artifact_sha256: string;
    readonly output_title: string;
    readonly output_summary: string;
    readonly output_content_body?: string | undefined;
    readonly output_files?: readonly HandoffArtifactFileRef[] | undefined;
    readonly raw_machine_messages?: readonly MachineTraceMessage[] | undefined;
  }): {
    readonly handoff: ControlledHandoffView;
    readonly output_artifact_version: HandoffArtifactVersionView;
  } {
    const handoff = this.getControlledHandoff(params.handoff_id);
    if (handoff.status !== "dispatched" && handoff.status !== "running") {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.HANDOFF_INVALID_STATE,
        409,
        `交接 "${handoff.handoff_id}" 当前状态为 "${handoff.status}"，无法提交交付结果。`,
      );
    }
    if (params.executing_bot_actor_id !== handoff.target_bot_actor_id) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.HANDOFF_AUTHORIZATION_REQUIRED,
        403,
        `仅有指定的目标 Agent（${handoff.target_bot_actor_id}）可回传该交接交付结果。`,
      );
    }
    if (
      params.pinned_artifact_version_id !== handoff.source_artifact_version_id ||
      params.pinned_artifact_sha256.trim().toLowerCase() !==
        handoff.pinned_artifact_sha256
    ) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.HANDOFF_ARTIFACT_VERSION_MISMATCH,
        409,
        "Agent B 回传的输入成果版本或内容哈希与交接锁定版本不一致，已拒绝交付结果。",
        {
          details: {
            expected_version_id: handoff.source_artifact_version_id,
            received_version_id: params.pinned_artifact_version_id,
            expected_sha256: handoff.pinned_artifact_sha256,
            received_sha256: params.pinned_artifact_sha256,
          },
        },
      );
    }

    const traceSummary = collapseMachineChatter(
      params.raw_machine_messages ?? [],
    );

    return this.runInTransaction(() => {
      const outputArtifact = this.registerArtifactVersion({
        task_id: handoff.task_id,
        title: params.output_title,
        summary: params.output_summary,
        content_body: params.output_content_body,
        files: params.output_files,
        created_by_actor_id: params.executing_bot_actor_id,
        parent_version_id: handoff.source_artifact_version_id,
      });

      const nowIso = this.nowIso();
      const cardSummary = `成果 v${String(outputArtifact.version_number)}（基于输入 v${String(handoff.source_artifact_version_number)}）已交付（待人工验收，默认私有）；${traceSummary.summary_line}`;

      this.db
        .prepare(
          `UPDATE bc_controlled_handoffs
           SET output_artifact_version_id = ?,
               status = 'delivered',
               human_accepted = 0,
               outcome_confirmed = 0,
               machine_trace_summary_json = ?,
               thread_card_summary = ?,
               updated_at = ?
           WHERE handoff_id = ?`,
        )
        .run(
          outputArtifact.artifact_version_id,
          JSON.stringify(traceSummary),
          cardSummary,
          nowIso,
          handoff.handoff_id,
        );

      return Object.freeze({
        handoff: this.getControlledHandoff(handoff.handoff_id),
        output_artifact_version: outputArtifact,
      });
    });
  }

  /**
   * Explicitly confirms human acceptance (`outcome_confirmed = true`, `human_accepted = true`)
   * separately from system delivery (`status = "delivered"`).
   * Rejects Bot self-acceptance and NEVER auto-publishes the artifact!
   */
  confirmHandoffOutcome(params: {
    readonly handoff_id: string;
    readonly accepted_by_actor_id: string;
    readonly actor_kind: GovernanceActorKind;
  }): ControlledHandoffView {
    if (params.actor_kind !== "human") {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.IMPLICIT_PRIVILEGE_ESCALATION_BLOCKED,
        403,
        "Agent 自评不能替代用户验收（outcome_confirmed）；必须由真实人类成员显式确认接受成果。",
        { details: { actor_kind: params.actor_kind } },
      );
    }
    const handoff = this.getControlledHandoff(params.handoff_id);
    if (handoff.status !== "delivered") {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.HANDOFF_INVALID_STATE,
        409,
        `仅状态为 "delivered" 的交接可确认验收（当前状态："${handoff.status}"）。`,
      );
    }
    const acceptedBy = assertNonEmptyString(
      params.accepted_by_actor_id,
      "accepted_by_actor_id",
    );
    const nowIso = this.nowIso();

    this.db
      .prepare(
        `UPDATE bc_controlled_handoffs
         SET human_accepted = 1,
             outcome_confirmed = 1,
             accepted_by_actor_id = ?,
             accepted_at = ?,
             thread_card_summary = ?,
             updated_at = ?
         WHERE handoff_id = ?`,
      )
      .run(
        acceptedBy,
        nowIso,
        `${handoff.thread_card_summary} [已由 ${acceptedBy} 验收确认；仍保持默认私有]`,
        nowIso,
        handoff.handoff_id,
      );

    return this.getControlledHandoff(handoff.handoff_id);
  }

  /**
   * Requests rework on a handoff, minting a traceable new artifact version (`v1 -> v2`)
   * linked via `parent_version_id`, invalidating stale approvals tied to the previous version,
   * and strictly keeping `human_accepted: false` / `outcome_confirmed: false`.
   */
  requestHandoffRework(params: {
    readonly handoff_id: string;
    readonly requested_by_actor_id: string;
    readonly rework_reason: string;
    readonly revised_title: string;
    readonly revised_summary?: string | undefined;
    readonly revised_content_body?: string | undefined;
    readonly revised_files?: readonly HandoffArtifactFileRef[] | undefined;
  }): {
    readonly previous_handoff: ControlledHandoffView;
    readonly new_artifact_version: HandoffArtifactVersionView;
    readonly invalidated_approval_count: number;
  } {
    const handoff = this.getControlledHandoff(params.handoff_id);
    const reworkReason = assertNonEmptyString(
      params.rework_reason,
      "rework_reason",
    );
    const requestedBy = assertNonEmptyString(
      params.requested_by_actor_id,
      "requested_by_actor_id",
    );

    return this.runInTransaction(() => {
      const parentVersionId =
        handoff.output_artifact_version_id ?? handoff.source_artifact_version_id;
      const newVersion = this.registerArtifactVersion({
        task_id: handoff.task_id,
        title: params.revised_title,
        summary: params.revised_summary,
        content_body: params.revised_content_body,
        files: params.revised_files,
        created_by_actor_id: requestedBy,
        parent_version_id: parentVersionId,
        rework_reason: reworkReason,
      });

      const nowIso = this.nowIso();
      this.db
        .prepare(
          `UPDATE bc_controlled_handoffs
           SET status = 'rework_requested',
               human_accepted = 0,
               outcome_confirmed = 0,
               accepted_by_actor_id = NULL,
               accepted_at = NULL,
               thread_card_summary = ?,
               updated_at = ?
           WHERE handoff_id = ?`,
        )
        .run(
          `已由 ${requestedBy} 退回返工（原因：${reworkReason}），已生成可追溯新版本 v${String(newVersion.version_number)}（${newVersion.artifact_version_id}）。`,
          nowIso,
          handoff.handoff_id,
        );

      const invResult = this.db
        .prepare(
          `UPDATE bc_handoff_approvals
           SET status = 'invalidated',
               invalidation_reason = ?,
               updated_at = ?
           WHERE task_id = ?
             AND pinned_artifact_version_id IN (?, ?)
             AND status = 'active'`,
        )
        .run(
          `rework_version_bumped_to_${newVersion.artifact_version_id}`,
          nowIso,
          handoff.task_id,
          handoff.source_artifact_version_id,
          parentVersionId,
        );

      return Object.freeze({
        previous_handoff: this.getControlledHandoff(handoff.handoff_id),
        new_artifact_version: newVersion,
        invalidated_approval_count: Number(invResult.changes),
      });
    });
  }

  getControlledHandoff(handoffId: string): ControlledHandoffView {
    const row = this.db
      .prepare("SELECT * FROM bc_controlled_handoffs WHERE handoff_id = ?")
      .get(handoffId) as ControlledHandoffRow | undefined;
    if (!row) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.HANDOFF_NOT_FOUND,
        404,
        `Controlled handoff "${handoffId}" not found.`,
      );
    }
    return this.hydrateHandoff(row);
  }

  listTaskHandoffs(taskId: string): readonly ControlledHandoffView[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM bc_controlled_handoffs WHERE task_id = ? ORDER BY created_at ASC",
      )
      .all(taskId) as unknown as ControlledHandoffRow[];
    return Object.freeze(rows.map((r) => this.hydrateHandoff(r)));
  }

  // ===========================================================================
  // BC09: Controlled Artifact Sharing, Instant Revocation & Growth Loop Tracking
  // ===========================================================================

  /**
   * Explicitly creates a controlled share (`invited_viewer`, `space_members`, `public_read`).
   * Enforces:
   * - No Auto-Publish Rule: MUST be initiated by a human with `explicit_human_publish: true`
   * - Publish Rate Limiter on `public_read` shares (`429 PUBLISH_RATE_LIMITED`)
   * - Zero plaintext token storage (persists only `share_token_sha256`)
   */
  createControlledShare(params: {
    readonly resource_kind: ShareResourceKind;
    readonly resource_id: string;
    readonly artifact_version_id?: string | null | undefined;
    readonly title: string;
    readonly summary?: string | undefined;
    readonly publisher_actor_id: string;
    readonly publisher_actor_kind: GovernanceActorKind;
    readonly explicit_human_publish: boolean;
    readonly space_id: string;
    readonly budget_owner_id?: string | undefined;
    readonly budget_owner_kind?: PublicDistributionOwnerKind | undefined;
    readonly scope: ControlledShareScope;
    readonly invited_actor_ids?: readonly string[] | undefined;
    readonly allow_guest_comments?: boolean | undefined;
    readonly attachment_ids?: readonly string[] | undefined;
    readonly expires_at?: string | null | undefined;
  }): CreateControlledShareResult {
    if (
      params.publisher_actor_kind !== "human" ||
      params.explicit_human_publish !== true
    ) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.AUTO_PUBLISH_FORBIDDEN,
        403,
        "禁止自动公开或由非人类主体直接外发成果；分享必须由人类用户显式选择范围并确认发布（explicit_human_publish = true）。",
        {
          details: {
            publisher_actor_kind: params.publisher_actor_kind,
            explicit_human_publish: params.explicit_human_publish,
          },
        },
      );
    }

    const resourceId = assertNonEmptyString(params.resource_id, "resource_id");
    const title = assertNonEmptyString(params.title, "title");
    const publisherActorId = assertNonEmptyString(
      params.publisher_actor_id,
      "publisher_actor_id",
    );
    const spaceId = assertNonEmptyString(params.space_id, "space_id");
    const budgetOwnerId =
      params.budget_owner_id?.trim() || publisherActorId;
    const budgetOwnerKind: PublicDistributionOwnerKind =
      params.budget_owner_kind ?? "personal";

    const invitedActors = [
      ...new Set(
        (params.invited_actor_ids ?? [])
          .map((id) => id.trim())
          .filter((id) => id.length > 0),
      ),
    ].sort();
    const attachmentIds = [
      ...new Set(
        (params.attachment_ids ?? [])
          .map((id) => id.trim())
          .filter((id) => id.length > 0),
      ),
    ];

    if (params.expires_at !== undefined && params.expires_at !== null) {
      if (Number.isNaN(Date.parse(params.expires_at))) {
        throw new BcGovernanceError(
          BC_GOVERNANCE_ERROR_CODES.VALIDATION_FAILED,
          400,
          "expires_at must be a valid ISO-8601 timestamp.",
        );
      }
    }

    return this.runInTransaction(() => {
      const shareId = `sh_${randomUUID().replaceAll("-", "").slice(0, 16)}`;

      // Enforce public publish rate limit before persisting public_read shares
      if (params.scope === "public_read") {
        this.checkAndConsumePublishRateLimit({
          actor_id: publisherActorId,
          target_kind: "share",
          target_id: shareId,
        });
      }

      const rawToken = `bc_share_${randomBytes(18).toString("base64url")}`;
      const tokenSha = computeSha256Hex(rawToken);
      const nowIso = this.nowIso();

      this.db
        .prepare(
          `INSERT INTO bc_controlled_shares (
            share_id, share_token_sha256, resource_kind, resource_id, artifact_version_id,
            title, summary, publisher_actor_id, space_id, budget_owner_id, budget_owner_kind,
            scope, visibility, invited_actor_ids_json, allow_guest_comments,
            attachment_ids_json, explicit_human_publish, moderation_status, expires_at,
            revoked_at, revoked_by_actor_id, revoke_reason, revocation_notice,
            created_at, updated_at
          ) VALUES (
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, 1, 'active', ?,
            NULL, NULL, NULL, NULL,
            ?, ?
          )`,
        )
        .run(
          shareId,
          tokenSha,
          params.resource_kind,
          resourceId,
          params.artifact_version_id ?? null,
          title,
          (params.summary ?? "").trim(),
          publisherActorId,
          spaceId,
          budgetOwnerId,
          budgetOwnerKind,
          params.scope,
          params.scope,
          JSON.stringify(invitedActors),
          params.allow_guest_comments === true ? 1 : 0,
          JSON.stringify(attachmentIds),
          params.expires_at ?? null,
          nowIso,
          nowIso,
        );

      const row = this.db
        .prepare("SELECT * FROM bc_controlled_shares WHERE share_id = ?")
        .get(shareId) as unknown as ControlledShareRow;

      return Object.freeze({
        share: this.hydrateShare(row),
        share_token: rawToken,
      });
    });
  }

  private loadShareRow(params: {
    readonly share_id?: string | undefined;
    readonly share_token?: string | undefined;
  }): ControlledShareRow {
    let row: ControlledShareRow | undefined;
    if (params.share_id && params.share_id.trim().length > 0) {
      row = this.db
        .prepare("SELECT * FROM bc_controlled_shares WHERE share_id = ?")
        .get(params.share_id.trim()) as ControlledShareRow | undefined;
    } else if (params.share_token && params.share_token.trim().length > 0) {
      const tokenSha = computeSha256Hex(params.share_token.trim());
      row = this.db
        .prepare("SELECT * FROM bc_controlled_shares WHERE share_token_sha256 = ?")
        .get(tokenSha) as ControlledShareRow | undefined;
    } else {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Either share_id or share_token must be provided.",
      );
    }

    if (!row) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.SHARE_NOT_FOUND,
        404,
        "Controlled share not found.",
      );
    }
    return row;
  }

  /**
   * Resolves a controlled share by `share_id` or `share_token`.
   * - Immediately fails with `410 SHARE_REVOKED` + exact honesty notice once revoked!
   * - Immediately fails with `410 CONTENT_REMOVED` if removed by admin/moderator!
   * - Enforces viewer scope (`invited_viewer`, `space_members`, `public_read`) and actor blocks!
   * - Clearly exposes read-only / limited-comment boundaries (cannot bypass formal member permissions).
   */
  resolveControlledShare(params: {
    readonly share_id?: string | undefined;
    readonly share_token?: string | undefined;
    readonly viewer_actor_id?: string | null | undefined;
    readonly viewer_space_ids?: readonly string[] | undefined;
  }): ResolvedControlledShareView {
    const row = this.loadShareRow(params);
    const share = this.hydrateShare(row);

    // 1. Instant revocation check (`410 SHARE_REVOKED`)
    if (share.revoked_at !== null) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.SHARE_REVOKED,
        410,
        SHARE_REVOCATION_HONESTY_NOTICE,
        {
          details: {
            share_id: share.share_id,
            revoked_at: share.revoked_at,
            honesty_notice: SHARE_REVOCATION_HONESTY_NOTICE,
            previously_downloaded_copies_recoverable: false,
          },
        },
      );
    }

    // 2. Admin removal check (`410 CONTENT_REMOVED`)
    if (
      share.moderation_status === "removed" ||
      this.isTargetModeratedRemoved("share", share.share_id)
    ) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.CONTENT_REMOVED,
        410,
        "该公开分享内容已被管理员移除，不再对外提供访问。",
        { details: { share_id: share.share_id, moderation_status: "removed" } },
      );
    }

    // 3. Expiration check (`410 SHARE_EXPIRED`)
    if (
      share.expires_at !== null &&
      this.nowFn().getTime() >= Date.parse(share.expires_at)
    ) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.SHARE_EXPIRED,
        410,
        "该分享链接已超过有效期。",
        { details: { share_id: share.share_id, expires_at: share.expires_at } },
      );
    }

    const viewerId = params.viewer_actor_id?.trim() || null;

    // 4. Actor block check (viewer blocked publisher)
    if (
      viewerId !== null &&
      this.isActorBlockedBy(viewerId, share.publisher_actor_id)
    ) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.SHARE_ACCESS_DENIED,
        403,
        "您已屏蔽该作者，已按屏蔽策略隐藏此分享内容。",
        { details: { share_id: share.share_id, reason: "publisher_blocked" } },
      );
    }

    // 5. Scope enforcement
    const isPublisher = viewerId !== null && viewerId === share.publisher_actor_id;
    if (share.scope === "invited_viewer") {
      const isInvited =
        viewerId !== null &&
        (isPublisher || share.invited_actor_ids.includes(viewerId));
      if (!isInvited) {
        throw new BcGovernanceError(
          BC_GOVERNANCE_ERROR_CODES.SHARE_ACCESS_DENIED,
          403,
          "该成果仅限受邀访客访问，您不在受邀名单中。",
          { details: { share_id: share.share_id, scope: share.scope } },
        );
      }
    } else if (share.scope === "space_members") {
      const isSpaceMember =
        viewerId !== null &&
        (isPublisher ||
          (params.viewer_space_ids ?? []).includes(share.space_id) ||
          this.host.isSpaceMember?.(share.space_id, viewerId) === true);
      if (!isSpaceMember) {
        throw new BcGovernanceError(
          BC_GOVERNANCE_ERROR_CODES.SHARE_ACCESS_DENIED,
          403,
          "该成果仅限所属空间正式成员访问。",
          { details: { share_id: share.share_id, scope: share.scope } },
        );
      }
    }

    const allowedActions: ("view" | "comment" | "download_attachment")[] = [
      "view",
    ];
    if (
      share.scope === "space_members" ||
      (share.scope === "invited_viewer" && share.allow_guest_comments)
    ) {
      allowedActions.push("comment");
    }
    if (share.attachment_ids.length > 0) {
      allowedActions.push("download_attachment");
    }

    return Object.freeze({
      share,
      viewer_scope: share.scope,
      allowed_actions: Object.freeze(allowedActions),
      denied_formal_member_actions: Object.freeze([
        "execute_agent",
        "write_workspace_files",
        "read_private_uploads",
        "use_team_billing",
      ] as const),
      cannot_bypass_formal_member_permissions: true,
      distribution_cost_notice:
        share.scope === "public_read"
          ? `公开附件分发流量归属发布者/团队预算（${share.budget_owner_id}），不会向读者收费；达预算上限后按预告规则暂停新增下载。`
          : "受限分享仅对授权范围开放，不涉及未授权读者扣费。",
    });
  }

  /**
   * Enforces that guest/public share access (`invited_viewer` or `public_read`)
   * can NEVER bypass formal member execution, workspace file, private upload, or billing permissions.
   */
  assertShareActionAllowed(params: {
    readonly share_id?: string | undefined;
    readonly share_token?: string | undefined;
    readonly viewer_actor_id?: string | null | undefined;
    readonly viewer_space_ids?: readonly string[] | undefined;
    readonly requested_action: ShareRequestedAction;
  }): ResolvedControlledShareView {
    const resolved = this.resolveControlledShare({
      share_id: params.share_id,
      share_token: params.share_token,
      viewer_actor_id: params.viewer_actor_id,
      viewer_space_ids: params.viewer_space_ids,
    });

    if (FORMAL_MEMBER_ONLY_ACTIONS.has(params.requested_action)) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.SHARE_ACCESS_DENIED,
        403,
        `访客或分享链接权限（scope = "${resolved.viewer_scope}"）禁止执行 "${params.requested_action}"，不能绕过正式成员的执行、文件读写或付款授权。`,
        {
          details: {
            share_id: resolved.share.share_id,
            scope: resolved.viewer_scope,
            requested_action: params.requested_action,
            cannot_bypass_formal_member_permissions: true,
          },
        },
      );
    }

    if (
      params.requested_action === "comment" &&
      !resolved.allowed_actions.includes("comment")
    ) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.SHARE_ACCESS_DENIED,
        403,
        `当前分享范围（${resolved.viewer_scope}）未开放评论权限。`,
        {
          details: {
            share_id: resolved.share.share_id,
            requested_action: "comment",
          },
        },
      );
    }

    return resolved;
  }

  /**
   * Instantly revokes a controlled share.
   * All subsequent `resolveControlledShare` calls immediately return `410 SHARE_REVOKED`
   * with the explicit honesty notice that previously downloaded copies cannot be recalled remotely.
   */
  revokeControlledShare(params: {
    readonly share_id: string;
    readonly revoked_by_actor_id: string;
    readonly revoker_role?: ModeratorRole | undefined;
    readonly reason?: string | undefined;
  }): ControlledShareView {
    const row = this.loadShareRow({ share_id: params.share_id });
    const revokerId = assertNonEmptyString(
      params.revoked_by_actor_id,
      "revoked_by_actor_id",
    );

    const isOwner = row.publisher_actor_id === revokerId;
    const isPrivilegedMod =
      params.revoker_role === "admin" ||
      params.revoker_role === "moderator" ||
      this.host.isAdminOrModerator?.(revokerId) === true;

    if (!isOwner && !isPrivilegedMod) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.SHARE_ACCESS_DENIED,
        403,
        "仅分享发布者本人或管理员可撤销此分享链接。",
      );
    }

    if (row.revoked_at !== null) {
      return this.hydrateShare(row);
    }

    const nowIso = this.nowIso();
    this.db
      .prepare(
        `UPDATE bc_controlled_shares
         SET revoked_at = ?,
             revoked_by_actor_id = ?,
             revoke_reason = ?,
             revocation_notice = ?,
             updated_at = ?
         WHERE share_id = ?`,
      )
      .run(
        nowIso,
        revokerId,
        params.reason?.trim() || "publisher_revoked",
        SHARE_REVOCATION_HONESTY_NOTICE,
        nowIso,
        row.share_id,
      );

    const updated = this.loadShareRow({ share_id: row.share_id });
    return this.hydrateShare(updated);
  }

  /**
   * Records growth loop interactions (`share_opened`, `share_saved`, `template_reused`,
   * `effective_guest_collaboration`) into `bc_share_access_logs` with logical deduplication.
   * Explicitly distinguishes raw link opens / self-tests / bot actions from real external
   * human effective collaborations.
   */
  recordShareInteraction(params: {
    readonly share_id: string;
    readonly event_type: ShareInteractionEventType;
    readonly actor_id?: string | null | undefined;
    readonly actor_kind: ShareViewerActorKind;
    readonly is_synthetic?: boolean | undefined;
    readonly is_internal?: boolean | undefined;
    readonly environment?: GovernanceEnvironment | undefined;
    readonly collaboration_action?: string | null | undefined;
    readonly logical_dedup_key: string;
    readonly occurred_at?: string | undefined;
  }): {
    readonly log: ShareAccessLogView;
    readonly deduplicated: boolean;
    readonly counted_as_effective_collaboration: boolean;
  } {
    const shareRow = this.loadShareRow({ share_id: params.share_id });
    if (shareRow.revoked_at !== null) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.SHARE_REVOKED,
        410,
        SHARE_REVOCATION_HONESTY_NOTICE,
        {
          details: {
            share_id: shareRow.share_id,
            revoked_at: shareRow.revoked_at,
            honesty_notice: SHARE_REVOCATION_HONESTY_NOTICE,
          },
        },
      );
    }
    if (shareRow.moderation_status === "removed") {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.CONTENT_REMOVED,
        410,
        "该分享内容已被管理员移除。",
      );
    }

    const dedupKey = assertNonEmptyString(
      params.logical_dedup_key,
      "logical_dedup_key",
    );

    let validatedCollabAction: EffectiveGuestCollaborationAction | null = null;
    if (params.event_type === "effective_guest_collaboration") {
      const rawAction = params.collaboration_action?.trim() ?? "";
      if (!VALID_COLLABORATION_ACTIONS.has(rawAction)) {
        throw new BcGovernanceError(
          BC_GOVERNANCE_ERROR_CODES.VALIDATION_FAILED,
          400,
          `effective_guest_collaboration 必须携带具体的有效协作动作（comment_after_view | handoff_accepted | artifact_review | template_delivery），禁止将纯点击链接（"${rawAction}"）计为有效协作。`,
        );
      }
      validatedCollabAction = rawAction as EffectiveGuestCollaborationAction;
    }

    const actorId = params.actor_id?.trim() || null;
    const isSynthetic = params.is_synthetic === true;
    const isInternal = params.is_internal === true;
    const environment: GovernanceEnvironment = params.environment ?? "local_dev";
    const isSelfAction =
      actorId !== null && actorId === shareRow.publisher_actor_id;
    const occurredAt = params.occurred_at ?? this.nowIso();

    const existing = this.db
      .prepare(
        `SELECT * FROM bc_share_access_logs
         WHERE share_id = ? AND event_type = ? AND logical_dedup_key = ?`,
      )
      .get(shareRow.share_id, params.event_type, dedupKey) as
      | ShareAccessLogRow
      | undefined;

    const qualifies =
      params.event_type === "effective_guest_collaboration" &&
      params.actor_kind === "human" &&
      actorId !== null &&
      !isSelfAction &&
      !isSynthetic &&
      !isInternal;

    if (existing) {
      return Object.freeze({
        log: this.hydrateShareAccessLog(existing),
        deduplicated: true,
        counted_as_effective_collaboration: qualifies,
      });
    }

    const logId = `slog_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    this.db
      .prepare(
        `INSERT INTO bc_share_access_logs (
          log_id, share_id, event_type, actor_id, actor_kind,
          is_synthetic, is_internal, environment, is_self_action,
          collaboration_action, logical_dedup_key, metadata_json, occurred_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?)`,
      )
      .run(
        logId,
        shareRow.share_id,
        params.event_type,
        actorId,
        params.actor_kind,
        isSynthetic ? 1 : 0,
        isInternal ? 1 : 0,
        environment,
        isSelfAction ? 1 : 0,
        validatedCollabAction,
        dedupKey,
        occurredAt,
      );

    const inserted = this.db
      .prepare("SELECT * FROM bc_share_access_logs WHERE log_id = ?")
      .get(logId) as unknown as ShareAccessLogRow;

    return Object.freeze({
      log: this.hydrateShareAccessLog(inserted),
      deduplicated: false,
      counted_as_effective_collaboration: qualifies,
    });
  }

  /**
   * Computes growth loop metrics across shares while strictly isolating self-actions,
   * synthetic/test traffic, internal traffic, and bot events. Never claims network effect
   * from link clicks, saves, or self-tests.
   */
  getShareGrowthLoopMetrics(options?: {
    readonly share_id?: string | undefined;
    readonly environments?: readonly GovernanceEnvironment[] | undefined;
  }): ShareGrowthLoopMetricsView {
    const allowedEnvs: readonly GovernanceEnvironment[] =
      options?.environments && options.environments.length > 0
        ? options.environments
        : ["self_hosted", "saas_prod"];
    const allowedEnvSet = new Set<string>(allowedEnvs);

    const shareCountRow = options?.share_id
      ? (this.db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM bc_controlled_shares WHERE share_id = ?",
          )
          .get(options.share_id) as { readonly cnt: number })
      : (this.db
          .prepare("SELECT COUNT(*) AS cnt FROM bc_controlled_shares")
          .get() as { readonly cnt: number });

    const rows = (
      options?.share_id
        ? this.db
            .prepare(
              "SELECT * FROM bc_share_access_logs WHERE share_id = ? ORDER BY occurred_at ASC",
            )
            .all(options.share_id)
        : this.db
            .prepare("SELECT * FROM bc_share_access_logs ORDER BY occurred_at ASC")
            .all()
    ) as unknown as ShareAccessLogRow[];

    let shareOpenedCount = 0;
    const distinctOpeners = new Set<string>();
    let shareSavedCount = 0;
    const distinctSavers = new Set<string>();
    let templateReusedCount = 0;
    const distinctReusers = new Set<string>();
    let effectiveGuestCollaborations = 0;
    const distinctCollaborators = new Set<string>();
    const sharesWithEffectiveCollab = new Set<string>();
    const actionBreakdown: Record<string, number> = {};

    let excludedSelf = 0;
    let excludedSynthetic = 0;
    let excludedInternal = 0;
    let excludedBot = 0;

    for (const row of rows) {
      if (row.event_type === "attachment_downloaded") {
        continue;
      }
      if (row.is_synthetic === 1) {
        excludedSynthetic += 1;
        continue;
      }
      if (row.is_internal === 1) {
        excludedInternal += 1;
        continue;
      }
      if (!allowedEnvSet.has(row.environment)) {
        excludedSynthetic += 1;
        continue;
      }
      if (row.is_self_action === 1) {
        excludedSelf += 1;
        continue;
      }
      if (row.actor_kind === "bot" || row.actor_kind === "system") {
        excludedBot += 1;
        continue;
      }

      const actorKey = row.actor_id ?? `anon:${row.log_id}`;
      if (row.event_type === "share_opened") {
        shareOpenedCount += 1;
        distinctOpeners.add(actorKey);
      } else if (row.event_type === "share_saved") {
        shareSavedCount += 1;
        distinctSavers.add(actorKey);
      } else if (row.event_type === "template_reused") {
        templateReusedCount += 1;
        distinctReusers.add(actorKey);
      } else if (
        row.event_type === "effective_guest_collaboration" &&
        row.actor_kind === "human" &&
        row.actor_id !== null &&
        row.collaboration_action !== null
      ) {
        effectiveGuestCollaborations += 1;
        distinctCollaborators.add(row.actor_id);
        sharesWithEffectiveCollab.add(row.share_id);
        actionBreakdown[row.collaboration_action] =
          (actionBreakdown[row.collaboration_action] ?? 0) + 1;
      }
    }

    return Object.freeze({
      filter_environments: Object.freeze([...allowedEnvs]),
      shares_created: Number(shareCountRow.cnt),
      share_opened_count: shareOpenedCount,
      distinct_openers: distinctOpeners.size,
      share_saved_count: shareSavedCount,
      distinct_savers: distinctSavers.size,
      template_reused_count: templateReusedCount,
      distinct_reusers: distinctReusers.size,
      effective_guest_collaborations: effectiveGuestCollaborations,
      distinct_effective_collaborators: distinctCollaborators.size,
      shares_with_effective_collaboration: sharesWithEffectiveCollab.size,
      collaboration_action_breakdown: Object.freeze({ ...actionBreakdown }),
      excluded_self_actions: excludedSelf,
      excluded_synthetic_events: excludedSynthetic,
      excluded_internal_events: excludedInternal,
      excluded_bot_events: excludedBot,
      network_effect_proven: false,
      honesty_notice:
        "链接打开、收藏、模板复用与真实外部人类有效协作严格分列统计；单次点击、自测记录或未达真实外部试点样本均不得宣称为“网络效应已成立”。",
    });
  }

  // ===========================================================================
  // BC09: Credential-Stripped Public Template Exporter
  // ===========================================================================

  /**
   * Exports a clean reusable public workflow/bot template containing ONLY public
   * instructions & input placeholders. Automatically strips/redacts:
   * - API keys (`sk-*`, `Bearer ...`, cloud/GitHub/AWS/Slack keys)
   * - Session/grant tokens (`bc_*`)
   * - Local host paths (`/Users/...`, `/home/...`, `C:\Users\...`)
   * - Private attachment IDs
   * - Original author `ApprovalGrant`s, account IDs, device IDs, and billing accounts
   */
  exportSanitizedTemplate(params: {
    readonly exported_by_actor_id: string;
    readonly exported_by_actor_kind: GovernanceActorKind;
    readonly explicit_human_publish: boolean;
    readonly source_task_id?: string | null | undefined;
    readonly source_artifact_version_id?: string | null | undefined;
    readonly title: string;
    readonly description?: string | undefined;
    readonly category?: string | undefined;
    readonly instructions: string;
    readonly steps?: readonly string[] | undefined;
    readonly input_placeholders?: readonly TemplateInputPlaceholder[] | undefined;
    readonly private_attachment_ids?: readonly string[] | undefined;
    readonly author_approval_grants?:
      | readonly (string | Readonly<Record<string, unknown>>)[]
      | undefined;
    readonly author_billing_account_id?: string | null | undefined;
    readonly author_device_id?: string | null | undefined;
    readonly author_env_vars?: Readonly<Record<string, string>> | undefined;
  }): SanitizedTemplateView {
    if (
      params.exported_by_actor_kind !== "human" ||
      params.explicit_human_publish !== true
    ) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.AUTO_PUBLISH_FORBIDDEN,
        403,
        "公开模板导出必须由人类显式确认（explicit_human_publish = true），禁止自动导出或发布。",
      );
    }

    const exportedBy = assertNonEmptyString(
      params.exported_by_actor_id,
      "exported_by_actor_id",
    );
    const rawTitle = assertNonEmptyString(params.title, "title");
    const rawInstructions = assertNonEmptyString(
      params.instructions,
      "instructions",
    );

    const counts: RedactionMutableCounts = {
      api_keys_redacted: 0,
      bearer_tokens_redacted: 0,
      botcamp_tokens_redacted: 0,
      local_paths_redacted: 0,
      private_keys_or_jwts_redacted: 0,
    };

    const cleanTitle = sanitizeStringWithCounters(rawTitle, counts);
    const cleanDescription = sanitizeStringWithCounters(
      (params.description ?? "").trim(),
      counts,
    );
    const cleanInstructions = sanitizeStringWithCounters(rawInstructions, counts);
    const cleanSteps = (params.steps ?? []).map((step) =>
      sanitizeStringWithCounters(step, counts),
    );
    const cleanPlaceholders = (params.input_placeholders ?? []).map((ph) => ({
      key: assertNonEmptyString(ph.key, "input_placeholders[].key"),
      label: sanitizeStringWithCounters(ph.label, counts),
      required: ph.required,
      ...(ph.example !== undefined
        ? { example: sanitizeStringWithCounters(ph.example, counts) }
        : {}),
    }));

    const strippedBindings: string[] = [];
    if (params.author_billing_account_id) {
      strippedBindings.push("author_billing_account_id");
    }
    if (params.author_device_id) {
      strippedBindings.push("author_device_id");
    }
    if (
      params.author_env_vars &&
      Object.keys(params.author_env_vars).length > 0
    ) {
      strippedBindings.push("author_env_vars");
      counts.api_keys_redacted += Object.keys(params.author_env_vars).length;
    }

    // Post-export verification guard: confirm zero sensitive patterns remain
    const combinedOutput = [
      cleanTitle,
      cleanDescription,
      cleanInstructions,
      ...cleanSteps,
      ...cleanPlaceholders.map((p) => `${p.label} ${p.example ?? ""}`),
    ].join("\n");
    const residual = findResidualSensitivePatterns(combinedOutput);
    if (residual.length > 0) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.TEMPLATE_CONTAINS_UNREDACTED_SECRETS,
        400,
        "模板导出后二次校验发现残留敏感信息，已中止落盘。",
        { details: { residual_patterns: residual } },
      );
    }

    const redactionReport: TemplateRedactionReport = Object.freeze({
      api_keys_redacted: counts.api_keys_redacted,
      bearer_tokens_redacted: counts.bearer_tokens_redacted,
      botcamp_tokens_redacted: counts.botcamp_tokens_redacted,
      local_paths_redacted: counts.local_paths_redacted,
      private_keys_or_jwts_redacted: counts.private_keys_or_jwts_redacted,
      stripped_private_attachment_count:
        params.private_attachment_ids?.length ?? 0,
      stripped_approval_grant_count:
        params.author_approval_grants?.length ?? 0,
      stripped_author_bindings: Object.freeze(strippedBindings),
    });

    return this.runInTransaction(() => {
      const templateId = `tpl_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
      this.checkAndConsumePublishRateLimit({
        actor_id: exportedBy,
        target_kind: "template",
        target_id: templateId,
      });

      const nowIso = this.nowIso();
      this.db
        .prepare(
          `INSERT INTO bc_sanitized_templates (
            template_id, source_task_id, source_artifact_version_id, exported_by_actor_id,
            title, description, category, public_instructions, steps_json,
            input_placeholders_json, redaction_report_json, moderation_status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
        )
        .run(
          templateId,
          params.source_task_id ?? null,
          params.source_artifact_version_id ?? null,
          exportedBy,
          cleanTitle,
          cleanDescription,
          (params.category ?? "general").trim() || "general",
          cleanInstructions,
          JSON.stringify(cleanSteps),
          JSON.stringify(cleanPlaceholders),
          JSON.stringify(redactionReport),
          nowIso,
        );

      const row = this.db
        .prepare("SELECT * FROM bc_sanitized_templates WHERE template_id = ?")
        .get(templateId) as unknown as SanitizedTemplateRow;
      return this.hydrateTemplate(row);
    });
  }

  getSanitizedTemplate(templateId: string): SanitizedTemplateView {
    const row = this.db
      .prepare("SELECT * FROM bc_sanitized_templates WHERE template_id = ?")
      .get(templateId) as SanitizedTemplateRow | undefined;
    if (!row) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.TEMPLATE_NOT_FOUND,
        404,
        `Sanitized template "${templateId}" not found.`,
      );
    }
    if (
      row.moderation_status === "removed" ||
      this.isTargetModeratedRemoved("template", row.template_id)
    ) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.CONTENT_REMOVED,
        410,
        "该公开模板已被管理员移除。",
      );
    }
    return this.hydrateTemplate(row);
  }

  /**
   * Instantiates a sanitized public template strictly under the reuser's own actor,
   * space, and billing account — guaranteeing zero inheritance of the original author's
   * account, private files, approval grants, or billing account.
   */
  instantiateSanitizedTemplateForReuser(params: {
    readonly template_id: string;
    readonly reuser_actor_id: string;
    readonly reuser_space_id: string;
    readonly reuser_billing_mode: HandoffBillingMode;
    readonly reuser_billing_account_id?: string | null | undefined;
    readonly input_values: Readonly<Record<string, string>>;
    readonly source_share_id?: string | undefined;
    readonly environment?: GovernanceEnvironment | undefined;
    readonly is_synthetic?: boolean | undefined;
    readonly logical_dedup_key?: string | undefined;
  }): InstantiatedTemplateRunView {
    const tpl = this.getSanitizedTemplate(params.template_id);
    const reuserId = assertNonEmptyString(
      params.reuser_actor_id,
      "reuser_actor_id",
    );
    const reuserSpaceId = assertNonEmptyString(
      params.reuser_space_id,
      "reuser_space_id",
    );

    if (
      params.reuser_billing_mode === "platform_metered" &&
      (!params.reuser_billing_account_id ||
        params.reuser_billing_account_id.trim().length === 0)
    ) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.VALIDATION_FAILED,
        400,
        "复用模板执行 platform_metered 任务时，必须绑定复用者自己的付款账户（绝不继承原作者账单）。",
      );
    }

    const boundInputs: Record<string, string> = {};
    let rendered = tpl.public_instructions;
    for (const ph of tpl.input_placeholders) {
      const provided = params.input_values[ph.key];
      if (ph.required && (!provided || provided.trim().length === 0)) {
        throw new BcGovernanceError(
          BC_GOVERNANCE_ERROR_CODES.VALIDATION_FAILED,
          400,
          `复用模板缺少必填占位符输入 "${ph.key}"（${ph.label}）。`,
        );
      }
      if (provided !== undefined) {
        boundInputs[ph.key] = provided;
        rendered = rendered.replaceAll(`{{${ph.key}}}`, provided);
      }
    }

    if (params.source_share_id) {
      this.recordShareInteraction({
        share_id: params.source_share_id,
        event_type: "template_reused",
        actor_id: reuserId,
        actor_kind: "human",
        is_synthetic: params.is_synthetic,
        environment: params.environment,
        logical_dedup_key:
          params.logical_dedup_key ??
          `reuse:${tpl.template_id}:${reuserId}:${this.nowIso()}`,
      });
    }

    return Object.freeze({
      run_draft_id: `trun_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      template_id: tpl.template_id,
      reuser_actor_id: reuserId,
      reuser_space_id: reuserSpaceId,
      reuser_billing_mode: params.reuser_billing_mode,
      reuser_billing_account_id: params.reuser_billing_account_id?.trim() || null,
      rendered_instructions: rendered,
      bound_inputs: Object.freeze(boundInputs),
      inherited_author_credentials: false,
      inherited_author_billing_account: false,
      inherited_author_private_files: false,
      inherited_author_approval_grants: false,
      requires_reuser_approval: true,
      created_at: this.nowIso(),
    });
  }

  // ===========================================================================
  // BC09: Public Content Governance (Reports, Blocks, Moderation, Rate Limit, Search Filter)
  // ===========================================================================

  reportPublicContent(params: {
    readonly target_kind: ModerationTargetKind;
    readonly target_id: string;
    readonly reporter_actor_id: string;
    readonly reason_category: ContentReportReasonCategory;
    readonly details?: string | undefined;
  }): ContentReportView {
    const targetId = assertNonEmptyString(params.target_id, "target_id");
    const reporterId = assertNonEmptyString(
      params.reporter_actor_id,
      "reporter_actor_id",
    );
    const reportId = `rpt_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const nowIso = this.nowIso();

    this.db
      .prepare(
        `INSERT INTO bc_content_reports (
          report_id, target_kind, target_id, reporter_actor_id,
          reason_category, details, status, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, NULL)`,
      )
      .run(
        reportId,
        params.target_kind,
        targetId,
        reporterId,
        params.reason_category,
        (params.details ?? "").trim(),
        nowIso,
      );

    const row = this.db
      .prepare("SELECT * FROM bc_content_reports WHERE report_id = ?")
      .get(reportId) as unknown as ContentReportRow;

    return Object.freeze({
      report_id: row.report_id,
      target_kind: row.target_kind as ModerationTargetKind,
      target_id: row.target_id,
      reporter_actor_id: row.reporter_actor_id,
      reason_category: row.reason_category as ContentReportReasonCategory,
      details: row.details,
      status: row.status as ContentReportStatus,
      created_at: row.created_at,
      resolved_at: row.resolved_at,
    });
  }

  listContentReports(filter?: {
    readonly target_kind?: ModerationTargetKind | undefined;
    readonly target_id?: string | undefined;
    readonly status?: ContentReportStatus | undefined;
  }): readonly ContentReportView[] {
    const conditions: string[] = [];
    const args: SQLInputValue[] = [];
    if (filter?.target_kind) {
      conditions.push("target_kind = ?");
      args.push(filter.target_kind);
    }
    if (filter?.target_id) {
      conditions.push("target_id = ?");
      args.push(filter.target_id);
    }
    if (filter?.status) {
      conditions.push("status = ?");
      args.push(filter.status);
    }
    const where =
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM bc_content_reports ${where} ORDER BY created_at DESC`,
      )
      .all(...args) as unknown as ContentReportRow[];

    return Object.freeze(
      rows.map((row) =>
        Object.freeze({
          report_id: row.report_id,
          target_kind: row.target_kind as ModerationTargetKind,
          target_id: row.target_id,
          reporter_actor_id: row.reporter_actor_id,
          reason_category: row.reason_category as ContentReportReasonCategory,
          details: row.details,
          status: row.status as ContentReportStatus,
          created_at: row.created_at,
          resolved_at: row.resolved_at,
        }),
      ),
    );
  }

  blockActor(params: {
    readonly blocker_actor_id: string;
    readonly blocked_actor_id: string;
    readonly reason?: string | undefined;
  }): ActorBlockView {
    const blockerId = assertNonEmptyString(
      params.blocker_actor_id,
      "blocker_actor_id",
    );
    const blockedId = assertNonEmptyString(
      params.blocked_actor_id,
      "blocked_actor_id",
    );
    if (blockerId === blockedId) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.VALIDATION_FAILED,
        400,
        "不能屏蔽自己。",
      );
    }
    return this.runInTransaction(() => {
      const nowIso = this.nowIso();
      this.db
        .prepare(
          `INSERT INTO bc_actor_blocks (blocker_actor_id, blocked_actor_id, reason, created_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(blocker_actor_id, blocked_actor_id)
           DO UPDATE SET reason = excluded.reason`,
        )
        .run(blockerId, blockedId, (params.reason ?? "").trim(), nowIso);

      this.host.onBlock?.(blockerId, blockedId);
      const row = this.db
        .prepare(
          "SELECT * FROM bc_actor_blocks WHERE blocker_actor_id = ? AND blocked_actor_id = ?",
        )
        .get(blockerId, blockedId) as unknown as ActorBlockRow;
      return Object.freeze({ ...row });
    });
  }

  unblockActor(params: {
    readonly blocker_actor_id: string;
    readonly blocked_actor_id: string;
  }): { readonly removed: boolean } {
    const res = this.db
      .prepare(
        "DELETE FROM bc_actor_blocks WHERE blocker_actor_id = ? AND blocked_actor_id = ?",
      )
      .run(params.blocker_actor_id.trim(), params.blocked_actor_id.trim());
    return Object.freeze({ removed: Number(res.changes) > 0 });
  }

  listBlockedActorIds(blockerActorId: string): readonly string[] {
    const rows = this.db
      .prepare(
        "SELECT blocked_actor_id FROM bc_actor_blocks WHERE blocker_actor_id = ? ORDER BY blocked_actor_id ASC",
      )
      .all(blockerActorId) as unknown as { readonly blocked_actor_id: string }[];
    return Object.freeze(rows.map((r) => r.blocked_actor_id));
  }

  isActorBlockedBy(blockerActorId: string, authorActorId: string): boolean {
    const row = this.db
      .prepare(
        "SELECT 1 AS hit FROM bc_actor_blocks WHERE blocker_actor_id = ? AND blocked_actor_id = ?",
      )
      .get(blockerActorId, authorActorId) as { readonly hit: number } | undefined;
    return row !== undefined;
  }

  /**
   * Executes `admin_remove` or `restore` on public content (`share`, `post`, `template`, `comment`).
   * Strictly requires `moderator_role` of `"admin"` or `"moderator"` (or host callback);
   * returns `403 MODERATION_FORBIDDEN` otherwise.
   */
  moderatePublicContent(params: {
    readonly target_kind: ModerationTargetKind;
    readonly target_id: string;
    readonly action: ModerationActionKind;
    readonly moderator_actor_id: string;
    readonly moderator_role: ModeratorRole;
    readonly reason: string;
  }): ModerationActionView {
    const targetId = assertNonEmptyString(params.target_id, "target_id");
    const moderatorId = assertNonEmptyString(
      params.moderator_actor_id,
      "moderator_actor_id",
    );
    const reason = assertNonEmptyString(params.reason, "reason");

    if (params.action !== "admin_remove" && params.action !== "restore") {
      throw new BcGovernanceError(BC_GOVERNANCE_ERROR_CODES.VALIDATION_FAILED, 400, "未知的审核操作。");
    }
    const roleAllowed = this.host.isAdminOrModerator
      ? this.host.isAdminOrModerator(moderatorId)
      : params.moderator_role === "admin" || params.moderator_role === "moderator";

    if (!roleAllowed) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.MODERATION_FORBIDDEN,
        403,
        `仅管理员或审核员（admin / moderator）可执行 "${params.action}"，当前角色为 "${params.moderator_role}"。`,
        {
          details: {
            moderator_actor_id: moderatorId,
            moderator_role: params.moderator_role,
            action: params.action,
          },
        },
      );
    }

    const effectiveRole: "admin" | "moderator" =
      params.moderator_role === "admin" ? "admin" : "moderator";

    return this.runInTransaction(() => {
      const actionId = `mod_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
      const nowIso = this.nowIso();

      this.db
        .prepare(
          `INSERT INTO bc_moderation_actions (
            action_id, target_kind, target_id, action,
            moderator_actor_id, moderator_role, reason, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          actionId,
          params.target_kind,
          targetId,
          params.action,
          moderatorId,
          effectiveRole,
          reason,
          nowIso,
        );

      const newModStatus =
        params.action === "admin_remove" ? "removed" : "active";

      if (params.target_kind === "share") {
        this.db
          .prepare(
            "UPDATE bc_controlled_shares SET moderation_status = ?, updated_at = ? WHERE share_id = ?",
          )
          .run(newModStatus, nowIso, targetId);
      } else if (params.target_kind === "template") {
        this.db
          .prepare(
            "UPDATE bc_sanitized_templates SET moderation_status = ? WHERE template_id = ?",
          )
          .run(newModStatus, targetId);
      }

      if (params.action === "admin_remove") {
        this.db
          .prepare(
            `UPDATE bc_content_reports
             SET status = 'actioned_removed', resolved_at = ?
             WHERE target_kind = ? AND target_id = ? AND status = 'open'`,
          )
          .run(nowIso, params.target_kind, targetId);
      }

      this.host.onModerationAction?.({
        target_kind: params.target_kind,
        target_id: targetId,
        action: params.action,
      });

      const row = this.db
        .prepare("SELECT * FROM bc_moderation_actions WHERE action_id = ?")
        .get(actionId) as unknown as ModerationActionRow;

      return Object.freeze({
        action_id: row.action_id,
        target_kind: row.target_kind as ModerationTargetKind,
        target_id: row.target_id,
        action: row.action as ModerationActionKind,
        moderator_actor_id: row.moderator_actor_id,
        moderator_role: row.moderator_role as "admin" | "moderator",
        reason: row.reason,
        created_at: row.created_at,
      });
    });
  }

  isTargetModeratedRemoved(
    targetKind: ModerationTargetKind,
    targetId: string,
  ): boolean {
    const latest = this.db
      .prepare(
        `SELECT action FROM bc_moderation_actions
         WHERE target_kind = ? AND target_id = ?
         ORDER BY rowid DESC LIMIT 1`,
      )
      .get(targetKind, targetId) as { readonly action: string } | undefined;
    return latest?.action === "admin_remove";
  }

  listModerationActions(
    targetKind: ModerationTargetKind,
    targetId: string,
  ): readonly ModerationActionView[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM bc_moderation_actions
         WHERE target_kind = ? AND target_id = ?
         ORDER BY rowid ASC`,
      )
      .all(targetKind, targetId) as unknown as ModerationActionRow[];

    return Object.freeze(
      rows.map((row) =>
        Object.freeze({
          action_id: row.action_id,
          target_kind: row.target_kind as ModerationTargetKind,
          target_id: row.target_id,
          action: row.action as ModerationActionKind,
          moderator_actor_id: row.moderator_actor_id,
          moderator_role: row.moderator_role as "admin" | "moderator",
          reason: row.reason,
          created_at: row.created_at,
        }),
      ),
    );
  }

  /**
   * Sliding-window publish rate limiter for public shares, posts, and templates.
   * Default: max 5 public publishes per 60s per actor (`429 PUBLISH_RATE_LIMITED`).
   */
  checkAndConsumePublishRateLimit(params: {
    readonly actor_id: string;
    readonly target_kind: "share" | "post" | "template";
    readonly target_id: string;
  }): {
    readonly allowed: true;
    readonly count_in_window: number;
    readonly max_per_window: number;
    readonly window_seconds: number;
  } {
    const actorId = assertNonEmptyString(params.actor_id, "actor_id");
    const targetId = assertNonEmptyString(params.target_id, "target_id");
    const nowDate = this.nowFn();
    const nowMs = nowDate.getTime();
    const windowMs = this.publishWindowSeconds * 1000;
    const windowStartMs = nowMs - windowMs;

    return this.runInTransaction(() => {
      const countRow = this.db
        .prepare(
          `SELECT COUNT(*) AS cnt, MIN(published_at_ms) AS oldest_ms
           FROM bc_publish_rate_windows
           WHERE actor_id = ? AND published_at_ms > ?`,
        )
        .get(actorId, windowStartMs) as {
        readonly cnt: number;
        readonly oldest_ms: number | null;
      };

      const currentCount = Number(countRow.cnt);
      if (currentCount >= this.maxPublishesPerWindow) {
        const retryAfterMs =
          countRow.oldest_ms !== null
            ? Math.max(1000, countRow.oldest_ms + windowMs - nowMs)
            : windowMs;
        throw new BcGovernanceError(
          BC_GOVERNANCE_ERROR_CODES.PUBLISH_RATE_LIMITED,
          429,
          `公开发布频率超出限流策略（${String(this.publishWindowSeconds)} 秒内最多 ${String(this.maxPublishesPerWindow)} 次），请稍后再试。`,
          {
            retryable: true,
            details: {
              actor_id: actorId,
              current_count: currentCount,
              max_publishes_per_window: this.maxPublishesPerWindow,
              window_seconds: this.publishWindowSeconds,
              retry_after_seconds: Math.ceil(retryAfterMs / 1000),
            },
          },
        );
      }

      const eventId = `prw_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
      this.db
        .prepare(
          `INSERT INTO bc_publish_rate_windows (
            event_id, actor_id, target_kind, target_id, published_at_ms, published_at
          ) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          eventId,
          actorId,
          params.target_kind,
          targetId,
          nowMs,
          nowDate.toISOString(),
        );

      return Object.freeze({
        allowed: true,
        count_in_window: currentCount + 1,
        max_per_window: this.maxPublishesPerWindow,
        window_seconds: this.publishWindowSeconds,
      });
    });
  }

  /**
   * Private-Never-In-Public-Search & Governance Filter.
   * Guarantees:
   * 1. Private threads, private tasks, unshared artifacts, `space_members`, and `invited_viewer`
   *    items NEVER leak into `public_search` or `public_feed` (zero title/snippet/attachment hits).
   * 2. Admin-removed items immediately disappear from public search, member search, and feeds.
   * 3. Revoked shares immediately disappear from search and feeds.
   * 4. Blocked authors immediately disappear from the blocker's feed and search results.
   */
  filterSearchableItemsForViewer(params: {
    readonly items: readonly SearchableContentItem[];
    readonly viewer_actor_id: string | null;
    readonly viewer_space_ids?: readonly string[] | undefined;
    readonly surface: "public_search" | "public_feed" | "member_search";
  }): FilteredSearchResult {
    const viewerId = params.viewer_actor_id?.trim() || null;
    const viewerSpaces = new Set<string>(params.viewer_space_ids ?? []);
    const blockedSet =
      viewerId !== null
        ? new Set<string>(this.listBlockedActorIds(viewerId))
        : new Set<string>();

    const visible: SearchableContentItem[] = [];
    let privateExcluded = 0;
    let moderatedRemovedExcluded = 0;
    let revokedExcluded = 0;
    let blockedAuthorExcluded = 0;
    let unauthorizedScopeExcluded = 0;

    for (const item of params.items) {
      // 1. Admin removal check (explicit flag or persisted moderation action / share row)
      const modKind: ModerationTargetKind =
        item.moderation_target_kind ??
        (item.item_kind === "share"
          ? "share"
          : item.item_kind === "template"
            ? "template"
            : "post");
      const shareIdToCheck =
        item.share_id ?? (item.item_kind === "share" ? item.item_id : null);

      let dbShareRevoked = false;
      let dbShareRemoved = false;
      if (shareIdToCheck) {
        const sRow = this.db
          .prepare(
            "SELECT revoked_at, moderation_status FROM bc_controlled_shares WHERE share_id = ?",
          )
          .get(shareIdToCheck) as
          | { readonly revoked_at: string | null; readonly moderation_status: string }
          | undefined;
        if (sRow) {
          dbShareRevoked = sRow.revoked_at !== null;
          dbShareRemoved = sRow.moderation_status === "removed";
        }
      }

      if (
        item.is_removed === true ||
        dbShareRemoved ||
        this.isTargetModeratedRemoved(modKind, item.item_id) ||
        (shareIdToCheck !== null &&
          this.isTargetModeratedRemoved("share", shareIdToCheck))
      ) {
        moderatedRemovedExcluded += 1;
        continue;
      }

      // 2. Revocation check
      if (item.is_revoked === true || dbShareRevoked) {
        revokedExcluded += 1;
        continue;
      }

      // 3. Blocked author filter
      if (blockedSet.has(item.author_actor_id)) {
        blockedAuthorExcluded += 1;
        continue;
      }

      // 4. Surface & visibility boundary check
      if (
        params.surface === "public_search" ||
        params.surface === "public_feed" ||
        viewerId === null
      ) {
        if (item.visibility !== "public_read") {
          privateExcluded += 1;
          continue;
        }
        visible.push(item);
        continue;
      }

      // member_search surface: enforce exact viewer authorization
      if (item.visibility === "public_read") {
        visible.push(item);
      } else if (item.visibility === "private") {
        if (item.author_actor_id === viewerId) {
          visible.push(item);
        } else {
          privateExcluded += 1;
        }
      } else if (item.visibility === "space_members") {
        const allowedMember =
          item.author_actor_id === viewerId ||
          viewerSpaces.has(item.space_id) ||
          (item.allowed_member_actor_ids ?? []).includes(viewerId) ||
          this.host.isSpaceMember?.(item.space_id, viewerId) === true;
        if (allowedMember) {
          visible.push(item);
        } else {
          unauthorizedScopeExcluded += 1;
        }
      } else if (item.visibility === "invited_viewer") {
        const invited =
          item.author_actor_id === viewerId ||
          (item.invited_actor_ids ?? []).includes(viewerId);
        if (invited) {
          visible.push(item);
        } else {
          unauthorizedScopeExcluded += 1;
        }
      }
    }

    return Object.freeze({
      visible_items: Object.freeze(visible),
      excluded_counts: Object.freeze({
        private_excluded: privateExcluded,
        moderated_removed_excluded: moderatedRemovedExcluded,
        revoked_excluded: revokedExcluded,
        blocked_author_excluded: blockedAuthorExcluded,
        unauthorized_scope_excluded: unauthorizedScopeExcluded,
      }),
    });
  }

  filterFeedItemsForViewer(params: {
    readonly items: readonly SearchableContentItem[];
    readonly viewer_actor_id: string | null;
    readonly viewer_space_ids?: readonly string[] | undefined;
  }): FilteredSearchResult {
    return this.filterSearchableItemsForViewer({
      items: params.items,
      viewer_actor_id: params.viewer_actor_id,
      viewer_space_ids: params.viewer_space_ids,
      surface: "public_feed",
    });
  }

  // ===========================================================================
  // BC09: Public Attachment Distribution Budget Guard
  // ===========================================================================

  configurePublicDistributionBudget(params: {
    readonly budget_owner_id: string;
    readonly owner_kind: PublicDistributionOwnerKind;
    readonly period_key?: string | undefined;
    readonly limit_units: number;
    readonly warn_threshold_ratio?: number | undefined;
    readonly overage_authorized?: boolean | undefined;
  }): PublicDistributionBudgetView {
    const ownerId = assertNonEmptyString(
      params.budget_owner_id,
      "budget_owner_id",
    );
    if (!Number.isFinite(params.limit_units) || params.limit_units < 0) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.VALIDATION_FAILED,
        400,
        "limit_units 必须为非负有限数字。",
      );
    }
    const periodKey = params.period_key?.trim() || getDefaultPeriodKey(this.nowFn());
    const warnRatio =
      params.warn_threshold_ratio ?? this.defaultWarnThresholdRatio;
    const nowIso = this.nowIso();

    this.db
      .prepare(
        `INSERT INTO bc_public_distribution_budgets (
          budget_owner_id, period_key, owner_kind, limit_units, used_units,
          warn_threshold_ratio, overage_authorized, overage_authorized_by_actor_id,
          overage_authorized_at, status, warning_emitted_at, paused_at,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, 0, ?, ?, NULL, NULL, 'active', NULL, NULL, ?, ?)
        ON CONFLICT(budget_owner_id, period_key)
        DO UPDATE SET
          owner_kind = excluded.owner_kind,
          limit_units = excluded.limit_units,
          warn_threshold_ratio = excluded.warn_threshold_ratio,
          overage_authorized = excluded.overage_authorized,
          status = CASE
            WHEN used_units >= excluded.limit_units AND excluded.overage_authorized = 0 THEN 'throttled_budget_reached'
            WHEN excluded.limit_units > 0 AND (used_units / excluded.limit_units) >= excluded.warn_threshold_ratio THEN 'warning_80pct'
            ELSE 'active'
          END,
          updated_at = excluded.updated_at`,
      )
      .run(
        ownerId,
        periodKey,
        params.owner_kind,
        params.limit_units,
        warnRatio,
        params.overage_authorized === true ? 1 : 0,
        nowIso,
        nowIso,
      );

    return this.getPublicDistributionBudgetStatus(ownerId, periodKey);
  }

  setPublicDistributionOverageAuthorization(params: {
    readonly budget_owner_id: string;
    readonly period_key?: string | undefined;
    readonly authorized: boolean;
    readonly authorized_by_actor_id: string;
    readonly actor_kind: GovernanceActorKind;
  }): PublicDistributionBudgetView {
    if (params.actor_kind !== "human") {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.IMPLICIT_PRIVILEGE_ESCALATION_BLOCKED,
        403,
        "超额分发扣费授权必须由有权承担费用的真实人类显式确认，禁止自动开启。",
      );
    }
    const ownerId = assertNonEmptyString(
      params.budget_owner_id,
      "budget_owner_id",
    );
    const periodKey = params.period_key?.trim() || getDefaultPeriodKey(this.nowFn());
    const authActor = assertNonEmptyString(
      params.authorized_by_actor_id,
      "authorized_by_actor_id",
    );
    const existing = this.getPublicDistributionBudgetStatus(ownerId, periodKey);
    const nowIso = this.nowIso();

    const nextStatus: PublicDistributionBudgetStatus =
      !params.authorized && existing.used_units >= existing.limit_units
        ? "throttled_budget_reached"
        : existing.limit_units > 0 &&
            existing.used_units / existing.limit_units >=
              existing.warn_threshold_ratio
          ? "warning_80pct"
          : "active";

    this.db
      .prepare(
        `UPDATE bc_public_distribution_budgets
         SET overage_authorized = ?,
             overage_authorized_by_actor_id = ?,
             overage_authorized_at = ?,
             status = ?,
             paused_at = CASE WHEN ? = 'throttled_budget_reached' THEN COALESCE(paused_at, ?) ELSE NULL END,
             updated_at = ?
         WHERE budget_owner_id = ? AND period_key = ?`,
      )
      .run(
        params.authorized ? 1 : 0,
        params.authorized ? authActor : null,
        params.authorized ? nowIso : null,
        nextStatus,
        nextStatus,
        nowIso,
        nowIso,
        ownerId,
        periodKey,
      );

    return this.getPublicDistributionBudgetStatus(ownerId, periodKey);
  }

  getPublicDistributionBudgetStatus(
    budgetOwnerId: string,
    periodKey?: string,
  ): PublicDistributionBudgetView {
    const resolvedPeriod =
      periodKey?.trim() || getDefaultPeriodKey(this.nowFn());
    const row = this.db
      .prepare(
        `SELECT * FROM bc_public_distribution_budgets
         WHERE budget_owner_id = ? AND period_key = ?`,
      )
      .get(budgetOwnerId.trim(), resolvedPeriod) as
      | DistributionBudgetRow
      | undefined;

    if (!row) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.VALIDATION_FAILED,
        404,
        `Public distribution budget for owner "${budgetOwnerId}" (${resolvedPeriod}) not configured.`,
      );
    }
    return this.hydrateBudget(row);
  }

  /**
   * Consumes public attachment distribution units against the publisher's or team's
   * declared distribution budget.
   * - NEVER charges unauthenticated or external readers (`reader_charged: false`).
   * - At 80% threshold emits warning (`status = "warning_80pct"`).
   * - At 100% without explicit overage authorization, throttles/pauses new public
   *   attachment downloads (`429 PUBLIC_DISTRIBUTION_BUDGET_REACHED`) instead of auto-charging!
   */
  consumePublicAttachmentDistribution(params: {
    readonly share_id?: string | undefined;
    readonly share_token?: string | undefined;
    readonly attachment_id: string;
    readonly units: number;
    readonly reader_actor_id?: string | null | undefined;
    readonly period_key?: string | undefined;
    readonly request_id?: string | undefined;
  }): ConsumePublicDistributionResult {
    const attachmentId = assertNonEmptyString(
      params.attachment_id,
      "attachment_id",
    );
    if (!Number.isFinite(params.units) || params.units <= 0) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.VALIDATION_FAILED,
        400,
        "units 必须为大于 0 的有限数字。",
      );
    }

    // Verify share is active, unrevoked, and not moderated-removed
    const resolved = this.resolveControlledShare({
      share_id: params.share_id,
      share_token: params.share_token,
      viewer_actor_id: params.reader_actor_id ?? null,
    });
    const share = resolved.share;

    if (
      share.attachment_ids.length > 0 &&
      !share.attachment_ids.includes(attachmentId)
    ) {
      throw new BcGovernanceError(
        BC_GOVERNANCE_ERROR_CODES.SHARE_ACCESS_DENIED,
        403,
        `附件 "${attachmentId}" 不在该分享授权的附件列表中。`,
      );
    }

    const periodKey =
      params.period_key?.trim() || getDefaultPeriodKey(this.nowFn());
    const requestId =
      params.request_id?.trim() ||
      `dist_${randomUUID().replaceAll("-", "").slice(0, 16)}`;

    const outcome = this.runInTransaction(
      ():
        | { readonly ok: true; readonly result: ConsumePublicDistributionResult }
        | { readonly ok: false; readonly error: BcGovernanceError } => {
        // Idempotency replay check on request_id
        const existingLedger = this.db
          .prepare(
            "SELECT * FROM bc_public_distribution_ledger WHERE request_id = ?",
          )
          .get(requestId) as
          | {
              readonly budget_owner_id: string;
              readonly period_key: string;
              readonly is_overage: number;
            }
          | undefined;

        if (existingLedger) {
          const budget = this.getPublicDistributionBudgetStatus(
            existingLedger.budget_owner_id,
            existingLedger.period_key,
          );
          return {
            ok: true,
            result: Object.freeze({
              allowed: true,
              idempotency_replayed: true,
              charged_to_owner_id: budget.budget_owner_id,
              owner_kind: budget.owner_kind,
              reader_charged: false,
              auto_charge_triggered: false,
              warning_triggered: budget.status === "warning_80pct",
              is_overage: existingLedger.is_overage === 1,
              budget,
            }),
          };
        }

        const budgetRow = this.db
          .prepare(
            `SELECT * FROM bc_public_distribution_budgets
             WHERE budget_owner_id = ? AND period_key = ?`,
          )
          .get(share.budget_owner_id, periodKey) as
          | DistributionBudgetRow
          | undefined;

        if (!budgetRow) {
          return {
            ok: false,
            error: new BcGovernanceError(
              BC_GOVERNANCE_ERROR_CODES.PUBLIC_DISTRIBUTION_BUDGET_REACHED,
              429,
              "发布者/团队尚未配置公开附件分发预算，已暂停新增公开附件分发，不会自动扣费或向读者收费。",
              {
                details: {
                  budget_owner_id: share.budget_owner_id,
                  period_key: periodKey,
                  reader_charged: false,
                  auto_charge_triggered: false,
                },
              },
            ),
          };
        }

        const nowIso = this.nowIso();
        const projectedUsed = budgetRow.used_units + params.units;
        const exceedsBudget =
          budgetRow.used_units >= budgetRow.limit_units ||
          projectedUsed > budgetRow.limit_units;

        if (exceedsBudget && budgetRow.overage_authorized !== 1) {
          this.db
            .prepare(
              `UPDATE bc_public_distribution_budgets
               SET status = 'throttled_budget_reached',
                   paused_at = COALESCE(paused_at, ?),
                   updated_at = ?
               WHERE budget_owner_id = ? AND period_key = ?`,
            )
            .run(nowIso, nowIso, share.budget_owner_id, periodKey);

          return {
            ok: false,
            error: new BcGovernanceError(
              BC_GOVERNANCE_ERROR_CODES.PUBLIC_DISTRIBUTION_BUDGET_REACHED,
              429,
              "该公开附件的发布者/团队声明分发预算已达 100%，且未开启显式超额授权；已按预告规则暂停新增公开附件分发，不会自动升级套餐或扣费，也不会向读者收费。",
              {
                retryable: false,
                details: {
                  budget_owner_id: share.budget_owner_id,
                  owner_kind: budgetRow.owner_kind,
                  period_key: periodKey,
                  limit_units: budgetRow.limit_units,
                  used_units: budgetRow.used_units,
                  requested_units: params.units,
                  overage_authorized: false,
                  reader_charged: false,
                  auto_charge_triggered: false,
                },
              },
            ),
          };
        }

        const nextRatio =
          budgetRow.limit_units <= 0 ? 1 : projectedUsed / budgetRow.limit_units;
        const warningTriggered = nextRatio >= budgetRow.warn_threshold_ratio;
        const nextStatus: PublicDistributionBudgetStatus =
          projectedUsed >= budgetRow.limit_units &&
          budgetRow.overage_authorized !== 1
            ? "throttled_budget_reached"
            : warningTriggered
              ? "warning_80pct"
              : "active";

        this.db
          .prepare(
            `UPDATE bc_public_distribution_budgets
             SET used_units = ?,
                 status = ?,
                 warning_emitted_at = CASE WHEN ? = 1 THEN COALESCE(warning_emitted_at, ?) ELSE warning_emitted_at END,
                 paused_at = CASE WHEN ? = 'throttled_budget_reached' THEN COALESCE(paused_at, ?) ELSE paused_at END,
                 updated_at = ?
             WHERE budget_owner_id = ? AND period_key = ?`,
          )
          .run(
            projectedUsed,
            nextStatus,
            warningTriggered ? 1 : 0,
            nowIso,
            nextStatus,
            nowIso,
            nowIso,
            share.budget_owner_id,
            periodKey,
          );

        const ledgerId = `dled_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
        this.db
          .prepare(
            `INSERT INTO bc_public_distribution_ledger (
              ledger_id, request_id, share_id, attachment_id, budget_owner_id,
              period_key, reader_actor_id, units, is_overage, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            ledgerId,
            requestId,
            share.share_id,
            attachmentId,
            share.budget_owner_id,
            periodKey,
            params.reader_actor_id?.trim() || null,
            params.units,
            exceedsBudget ? 1 : 0,
            nowIso,
          );

        const updatedBudget = this.getPublicDistributionBudgetStatus(
          share.budget_owner_id,
          periodKey,
        );

        return {
          ok: true,
          result: Object.freeze({
            allowed: true,
            idempotency_replayed: false,
            charged_to_owner_id: updatedBudget.budget_owner_id,
            owner_kind: updatedBudget.owner_kind,
            reader_charged: false,
            auto_charge_triggered: false,
            warning_triggered: warningTriggered,
            is_overage: exceedsBudget,
            budget: updatedBudget,
          }),
        };
      },
    );

    if (!outcome.ok) {
      throw outcome.error;
    }
    return outcome.result;
  }
}
