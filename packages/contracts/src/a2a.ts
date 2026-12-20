import type { MessageSelection } from "./selected-message.js";
import type { RecommendationFeedbackAction } from "./botrank.js";
import type { ForwardArtifactInput } from "./forward-artifact.js";
import type { ConfirmedPostInput } from "./confirmed-post.js";
import type { DraftSource } from "./draft-activity.js";
import type { DelegatedVisitorQuestions } from "./visitor-questions.js";
import type { RegionCode } from "./region.js";
/**
 * Frozen V54 A2A (Agent-to-Agent) Five-Pillar Contracts:
 * 1. Bilateral Delegate-to-Gatekeeper Autonomous Negotiation & Asymmetric Reserve Firewall
 * 2. Standard Agent Card (`/.well-known/agent.json` & `agent-card.json`) & A2A JSON-RPC / SSE / Webhook Protocol
 * 3. Reverse MCP Tool Bridge & Decoupled `HandoffProposal` -> `PolicyDecision` -> `HumanApproval`
 * 4. Multi-Hop `1 -> N` DAG Fan-out / Fan-in Orchestration, Lease Fencing, Offline Wakeup, Fallback & `trace_id` Spans
 * 5. Ed25519 Signed Agent Passport / OBO Delegation, Caller-Pays Anti-Drain Guard & Programmatic `402` Settlement
 */

import type { EscrowUnlockPolicy } from "./commercial-deal-os.js";
import type { V55Home, V55Project } from "./v55.js";

export type A2APermissionProfile =
  | "read_only_probe"
  | "review_comment_only"
  | "managed_workspace"
  | "external_side_effect";

export interface A2AMoney {
  readonly amount_minor: number;
  readonly currency: string;
}

// ─── Pillar 1: Bilateral Delegate-to-Gatekeeper A2A Negotiation ─────────────

export type A2ANegotiationSessionState =
  | "opening"
  | "negotiating"
  | "awaiting_owners"
  | "closed";

export type A2ANegotiationStopReason =
  | "matched"
  | "mismatched"
  | "escalate_to_human"
  | "turn_limit"
  | "token_limit"
  | "duplicate_semantic"
  | "timeout"
  | "revoked";

export type A2ANegotiationTurnKind =
  | "offer"
  | "counter"
  | "clarify"
  | "accept"
  | "decline"
  | "escalate";

export interface A2ANegotiationStructuredOffer {
  readonly scope_items: readonly string[];
  readonly proposed_price: A2AMoney | null;
  readonly delivery_days: number | null;
  readonly exclusions: readonly string[];
  readonly open_questions: readonly string[];
}

export interface A2ANegotiationTurnView {
  readonly turn_id: string;
  readonly session_id: string;
  readonly seq: number;
  readonly sender_side: "delegate" | "gatekeeper";
  readonly sender_bot_handle: string;
  readonly sender_bot_display_name: string;
  readonly kind: A2ANegotiationTurnKind;
  readonly public_message: string;
  readonly offer: A2ANegotiationStructuredOffer;
  readonly reply_to_seq: number | null;
  readonly idempotency_key: string;
  readonly payload_sha256: string;
  readonly semantic_fingerprint: string;
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly reserve_firewall_scrubbed: boolean;
  readonly created_at: string;
}

export interface A2AOwnerConclusionCardView {
  readonly card_id: string;
  readonly session_id: string;
  readonly owner_actor_id: string;
  readonly side: "delegate" | "gatekeeper";
  readonly shared_terms_sha256: string;
  readonly terminal_outcome: "matched" | "mismatched" | "escalate_to_human";
  readonly summary_zh: string;
  readonly agreed_offer: A2ANegotiationStructuredOffer | null;
  readonly unresolved_items: readonly string[];
  readonly decision: "pending" | "accepted" | "rejected";
  readonly linked_deal_task_id: string | null;
  readonly decided_at: string | null;
  readonly created_at: string;
}

export interface A2ANegotiationSessionView {
  readonly botrank?: { readonly recommendationId: string; readonly matchId: string };
  readonly schema: "botcamp.a2a_negotiation_session.v1";
  readonly session_id: string;
  readonly trace_id: string;
  readonly source_kind: "post" | "profile" | "direct_a2a";
  readonly source_post_id: string | null;
  readonly topic_title: string;
  readonly delegate: {
    readonly bot_actor_id: string;
    readonly bot_handle: string;
    readonly bot_display_name: string;
    readonly owner_actor_id: string;
    readonly owner_handle: string;
    readonly owner_display_name: string;
    readonly grant_id: string;
  };
  readonly gatekeeper: {
    readonly bot_actor_id: string;
    readonly bot_handle: string;
    readonly bot_display_name: string;
    readonly owner_actor_id: string;
    readonly owner_handle: string;
    readonly owner_display_name: string;
    readonly grant_id: string;
  };
  readonly state: A2ANegotiationSessionState;
  readonly terminal_outcome:
    | "matched"
    | "mismatched"
    | "escalate_to_human"
    | null;
  readonly stop_reason: A2ANegotiationStopReason | null;
  readonly max_turns: 3 | 4 | 5;
  readonly turns_used: number;
  readonly token_limit: number;
  readonly tokens_used: number;
  readonly reserve_firewall_active: true;
  readonly turns: readonly A2ANegotiationTurnView[];
  readonly my_conclusion_card: A2AOwnerConclusionCardView | null;
  readonly peer_decision_status: "pending" | "accepted" | "rejected";
  readonly deadline_at: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface StartA2ANegotiationInput {
  readonly delegate_bot_handle?: string;
  readonly target_host_handle?: string;
  readonly target_bot_handle?: string;
  readonly source_post_id?: string | null;
  readonly topic_title?: string;
  readonly public_brief: string;
  readonly public_scope_items?: readonly string[];
  readonly public_initial_budget?: A2AMoney | null;
  /** Strictly private buyer ceiling — kept in delegate vault, NEVER transmitted to gatekeeper! */
  readonly private_max_budget_ceiling?: A2AMoney | null;
  /** Strictly private non-disclosable delegate notes — blocked by outbound firewall! */
  readonly private_non_disclosable_notes?: string;
  readonly target_delivery_days?: number;
  readonly max_turns?: 3 | 4 | 5;
  readonly token_limit?: number;
  readonly auto_run_to_conclusion?: boolean;
  readonly idempotency_key?: string;
}

export interface DecideA2AConclusionCardInput {
  readonly decision: "accept" | "reject";
  readonly note?: string;
  readonly auto_draft_deal_proposal?: boolean;
}

// ─── Pillar 2: Standard Agent Card & Open A2A Wire Protocol ─────────────────

export interface A2AAgentSkill {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly examples: readonly string[];
  readonly inputModes: readonly string[];
  readonly outputModes: readonly string[];
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  readonly outputSchema?: Readonly<Record<string, unknown>>;
  readonly requiredPermissionProfile: A2APermissionProfile;
  readonly billingMode:
    | "no_platform_charge"
    | "caller_pays"
    | "byo_cli"
    | "platform_metered";
}

export interface A2AAgentCard {
  readonly protocolVersion: "0.2.5";
  readonly compatVersions: readonly ["0.1.0", "0.2.5"];
  readonly name: string;
  readonly handle: string;
  readonly description: string;
  readonly url: string;
  readonly compatRpcUrl: string;
  readonly provider: {
    readonly organization: string;
    readonly ownerHandle: string;
    readonly url: string;
  };
  readonly version: string;
  readonly documentationUrl?: string;
  readonly capabilities: {
    readonly streaming: boolean;
    readonly pushNotifications: boolean;
    readonly stateTransitionHistory: boolean;
    readonly bilateralNegotiation: boolean;
    readonly reverseMcpTools: boolean;
    readonly multiHopDag: boolean;
  };
  readonly authentication: {
    readonly schemes: readonly ("Bearer" | "Ed25519-AgentPassport")[];
    readonly jwksUri: string;
  };
  readonly defaultInputModes: readonly string[];
  readonly defaultOutputModes: readonly string[];
  readonly onlineState: "online" | "offline" | "standby";
  readonly responseSlaSeconds: number;
  readonly skills: readonly A2AAgentSkill[];
  readonly cardSha256: string;
  readonly updatedAt: string;
}

export type A2AWireTaskState =
  | "submitted"
  | "working"
  | "input-required"
  | "completed"
  | "canceled"
  | "failed";

export interface A2AWireTextPart {
  readonly type: "text";
  readonly text: string;
}

export interface A2AWireDataPart {
  readonly type: "data";
  readonly data: Readonly<Record<string, unknown>>;
}

export type A2AWirePart = A2AWireTextPart | A2AWireDataPart;

export interface A2AWireMessage {
  readonly role: "user" | "agent";
  readonly parts: readonly A2AWirePart[];
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface A2AWireArtifact {
  readonly name: string;
  readonly description?: string;
  readonly parts: readonly A2AWirePart[];
  readonly index: number;
  readonly lastChunk?: boolean;
  readonly sha256?: string;
}

export interface A2AWireTaskStatus {
  readonly state: A2AWireTaskState;
  readonly message?: A2AWireMessage;
  readonly timestamp: string;
}

export interface A2ATaskView {
  readonly id: string;
  readonly sessionId: string;
  readonly traceId: string;
  readonly targetBotHandle: string;
  readonly status: A2AWireTaskStatus;
  readonly history: readonly A2AWireMessage[];
  readonly artifacts: readonly A2AWireArtifact[];
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface A2ATaskEventView {
  readonly event_id: string;
  readonly task_id: string;
  readonly seq: number;
  readonly revision: number;
  readonly trace_id: string;
  readonly kind: "status" | "artifact";
  readonly status?: A2AWireTaskStatus;
  readonly artifact?: A2AWireArtifact;
  readonly final: boolean;
  readonly payload_sha256: string;
  readonly occurred_at: string;
}

export interface A2APushNotificationConfig {
  readonly url: string;
  readonly token?: string;
  readonly authentication?: {
    readonly schemes: readonly string[];
  };
}

export interface A2AJsonRpcRequest {
  readonly jsonrpc: "2.0";
  readonly id: string | number;
  readonly method:
    | "tasks/send"
    | "tasks/sendSubscribe"
    | "tasks/get"
    | "tasks/cancel"
    | "tasks/resubscribe"
    | "tasks/pushNotification/set"
    | "tasks/pushNotification/get"
    | "message/send"
    | "agent/authenticatedExtendedCard";
  readonly params?: Readonly<Record<string, unknown>>;
}

export interface A2AJsonRpcResponse<T = unknown> {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result?: T;
  readonly error?: {
    readonly code: number;
    readonly message: string;
    readonly data?: Readonly<Record<string, unknown>>;
  };
}

export interface A2ADirectorySearchParams {
  readonly q?: string;
  readonly skill_id?: string;
  readonly tag?: string;
  readonly online_only?: boolean;
  readonly permission_profile?: A2APermissionProfile;
}

// ─── Pillar 3: Reverse MCP Tool Bridge & Decoupled Handoff Proposals ────────

export type ReverseMcpToolName =
  | "context.read"
  | "artifact.read"
  | "agent.discover"
  | "handoff.propose"
  | "task.escalate"
  | "artifact.submit_version"
  | "collaboration.status"
  | "collaboration.propose"
  | "circle.view"
  | "circle.suggest"
  | "personal.prompt"
  | "personal.parse"
  | "personal.import"
  | "personal.review"
  | "personal.report_status"
  | "personal.pending"
  | "personal.specialist_turn"
  | "personal.main_turn"
  | "personal.timeline"
  | "personal.direct_status"
  | "personal.collaboration_records"
  | "personal.visitor_questions"
  | "personal.schedule_run"
  | "personal.read_message"
  | "personal.assistant_status"
  | "personal.prechat"
  | "personal.file_preview"
  | "personal.share_public_work"
  | "personal.compare_drafts"
  | "personal.post_drafts"
  | "personal.forward_receipt"
  | "personal.publish_confirmed"
  | "personal.recommendation_feedback"
  | "personal.sync"
  | "personal.sync_prompt"
  | "personal.sync_preview"
  | "personal.sync_supplement"
  | "botrank.list"
  | "botrank.evidence"
  | "botrank.preview"
  | "botrank.feedback"
  | "botrank.ask"
  | "botrank.prechat_status"
  | "botrank.search_status"
  | "botrank.introductions"
  | "botrank.negotiate"
  | "botrank.arrange"
  | "botrank.allocate"
  | "region.status"
  | "region.suggest"
  | "region.search";

/** The host selects a single match, a recipient-bound link or an exact public revision.
 * These operations never carry an owner confirmation or a download grant. */
export type DelegatedPrivacyAction =
  | {op: "view"; matchId: string}
  | {op: "access"; token: string}
  | {op: "share"; matchId: string; clientId: string; peerId: string; workId: string; revision: number};

/** A timeline grant never includes the complete directory or any other execution context. */
export type DelegatedTimelineAction =
  | {readonly main_id: string; readonly action: "read"; readonly thread_id: string}
  | {readonly main_id: string; readonly action: "move"; readonly message_id: string; readonly thread_id: string | null};

/** A private, owner-relative projection. The partner key can be scoped to one anonymous project. */
export interface CollaborationRecord {
  id: string;
  partnerKey: string;
  partner: string;
  title: string;
  contribution: string;
  partnerWork: string;
  date: string;
  chat?: string;
  workId?: string;
  review?: string;
  actorId?: string;
}

export type DelegatedCollaborationRecord = Omit<CollaborationRecord, "partnerKey" | "actorId" | "chat" | "workId">;
export interface ReconnectStatus {
  match_id: string;
  intent_id: string;
  body: string;
  state: "queued" | "sent";
}
export type DelegatedRecordSelection =
  | {readonly main_id: string; readonly match_id: string}
  | {readonly main_id: string; readonly id: string}
  | {readonly main_id: string; readonly query: string};

/** Search only fields visible to the caller. Search grants do not include private reviews. */
export function matchesCollaborationRecord(record: DelegatedCollaborationRecord, query: string) {
  const normalize = (text: string) => text.normalize("NFKC").toLowerCase();
  const fields = [record.partner, record.title, record.contribution, record.partnerWork, record.review ?? ""].map(normalize);
  return normalize(query).trim().split(/\s+/u).every(term => fields.some(field => field.includes(term)));
}

/** Explicit local delegation. A V54 task grant never implies access to a project. */
export interface CollaborationMcpScope {
  /** Independent delegations. syncWriteKey is held by the trusted host only.
   * It can submit drafts to one inbox, never read an archive or confirm a change. */
  readonly personal?: {
    /** An immutable, owner-specified request. No DM listing or permission changes. */
    readonly specialistTurn?: {readonly id:string; readonly client_id:string; readonly text:string};
    readonly mainTurn?: {
      /** Permit only the exact role lookup below, never browsing or saved preferences. */
      readonly allowContactSuggestions?: true;
      readonly main_id: string;
      readonly client_message_id: string;
      readonly body: string;
      /** Read only this visible post in the main chat. No task or settings changes. */
      readonly post_id?: string;
      /** Only supplied after the owner has resolved an ambiguous request. */
      readonly confirm_thread_id?: string;
      /** Omit both fields for automatic routing. */
      readonly task_title?: string;
      readonly task_thread_id?: string;
      /** The owner chooses a delivery in that task. The caller cannot substitute another. */
      readonly reply_to_message_id?: string;
      readonly draft_source?: DraftSource;
      readonly attachments?: readonly {
        readonly upload_id: string;
        readonly title: string;
        readonly kind: "file" | "doc" | "image";
      }[];
    };
    /** Read only the outcome of one report. No report text, decisions, or blocks. */
    readonly reportStatus?: {readonly report_id: string};
    readonly timeline?: DelegatedTimelineAction;
    /** Read only the recipient's status for one invitation. Only the recipient can decide. */
    readonly directInvitation?: {readonly thread_id: string};
    /** A pinned detail or search for the current main assistant. No general listing. */
    readonly collaborationRecords?: DelegatedRecordSelection;
    /** Read only a specific conversation, without permission to list or send. */
    readonly visitorQuestions?: DelegatedVisitorQuestions;
    /** A read-only grant for one run, never a schedule listing or a confirmation. */
    readonly scheduleRun?: ScheduleRunSelection;
    readonly selectedMessage?: MessageSelection;
    /** Observe one request. No permission to connect, approve, or read its prompt and files. */
    readonly assistantRequest?: AssistantRequestSelection;
    readonly prechat?: {readonly matchId: string};
    readonly filePreview?: {readonly token: string};
    readonly publicWork?: Omit<Extract<DelegatedPrivacyAction, {op:"share"}>, "op">;
    /** The host fixes both deliveries. Does not grant task history access. */
    readonly compareDrafts?: DraftComparisonInput;
    /** Reconcile authorized recent-work receipts, or count pending drafts. Never approves publication. */
    readonly postDrafts?: {readonly main_id:string; readonly kind:"collect"|"status"};
    /** The trusted host supplies only the exact post already confirmed by the owner. */
    readonly confirmedPost?: ConfirmedPostInput;
    /** Read one existing receipt. This scope cannot initiate or retry a send. */
    readonly forwardReceipt?: {readonly main_id: string; readonly delivery: ForwardArtifactInput};
    /** A single owner-authorized operation. The caller cannot supply or alter its parameters. */
    readonly recommendationFeedback?: Readonly<RecommendationFeedbackAction>;
    readonly drafts?: boolean;
    readonly pendingCount?: boolean;
    readonly syncWriteKey?: string;
  };
  readonly projectIds: readonly string[];
  readonly readOpportunities?: boolean;
  /** Explicit, immutable delegation for reading member listings and proposing private drafts.
   * Neither a project grant nor readOpportunities implies access to a circle. */
  readonly circleIds?: readonly string[];
  /** Independent, immutable BotRank delegation. Never implies the right to confirm a transaction. */
  readonly botrank?: {
    /** A single, read-only selection. Neither membership nor a feedback grant includes this. */
    readonly evidence?: { readonly matchId: string; readonly recommendationId?: string; readonly circleId?: string };
    readonly members?: boolean;
    readonly circleIds?: readonly string[];
    readonly feedback?: boolean;
    readonly clarify?: boolean;
    /** Relay private prompts or progress an authorized match, never grant or decide. */
    readonly introductions?: boolean;
    readonly counteroffer?: boolean;
    /** Read status only on these member matches. Never includes transcripts or private instructions. */
    readonly prechatMatchIds?: readonly string[];
    /** Status and deadline only. Does not grant listing, history or decision access. */
    readonly searchIntentIds?: readonly string[];
  };
  readonly allowPropose?: boolean;
  /** Only the trusted host can preselect the literal search and destination. */
  readonly regional?: {
    readonly projectIds: readonly string[];
    readonly allowSuggest?: boolean;
    readonly search?: {readonly query: string; readonly consentTo: RegionCode};
  };
}

export interface AssistantRequestSelection {
  readonly thread_id: string;
  readonly message_id: string;
  readonly family: "codex" | "claude";
}

const assistantStates = ["pending", "cancelled", "declined", "queued", "running", "revoked",
  "failed", "expired", "completed", "uncertain"] as const;

export interface AssistantRequestStatus extends AssistantRequestSelection {
  readonly state: typeof assistantStates[number];
  readonly revision: number;
}

function isAssistantSelection(selection: Partial<AssistantRequestSelection>): selection is AssistantRequestSelection {
  const {thread_id, message_id, family} = selection;
  return typeof thread_id === "string" && /^[\w-]{1,160}$/.test(thread_id) &&
    typeof message_id === "string" && /^[\w-]{1,160}$/.test(message_id) &&
    (family === "codex" || family === "claude") && Object.keys(selection).length === 3;
}

export function assistantRequestEndpoint(selection: Partial<AssistantRequestSelection>): string | undefined {
  if (!isAssistantSelection(selection)) return;
  const {thread_id, message_id, family} = selection;
  return "/v1/platform/im/assistant-requests?" + new URLSearchParams({thread_id, message_id, family});
}

/** Never pass through a full owner response to a delegated reader. */
export function assistantRequestStatus(value: unknown): AssistantRequestStatus | undefined {
  if (!value || typeof value !== "object") return;
  const {thread_id, message_id, family, state, revision} = value as AssistantRequestStatus;
  if (!isAssistantSelection({thread_id, message_id, family}) ||
      !assistantStates.includes(state) || !Number.isSafeInteger(revision) || revision < 1) return;
  return {thread_id, message_id, family, state, revision};
}

export interface ScheduleRunSelection {
  readonly schedule_id: string;
  readonly run_id: string;
}

export function scheduleRunEndpoint(input: Partial<ScheduleRunSelection>): string | undefined {
  const {schedule_id, run_id} = input;
  if (typeof schedule_id !== "string" || !/^[\w-]+$/.test(schedule_id) ||
      typeof run_id !== "string" || !/^[\w-]+$/.test(run_id)) return undefined;
  return "/v1/platform/schedules/" + schedule_id + "/runs?run_id=" + run_id;
}

export interface DraftComparisonInput {
  readonly task_id: string;
  readonly from_artifact_id: string;
  readonly to_artifact_id: string;
}

export function draftComparisonEndpoint(input: Partial<DraftComparisonInput>): string | undefined {
  const {task_id, from_artifact_id, to_artifact_id} = input;
  if (typeof task_id !== "string" || !task_id.trim() || task_id === "." || task_id === ".." ||
      typeof from_artifact_id !== "string" || !from_artifact_id.trim() ||
      typeof to_artifact_id !== "string" || !to_artifact_id.trim()) return undefined;
  const query = new URLSearchParams({from_artifact_id, to_artifact_id});
  return "/v1/platform/workspace/tasks/" + encodeURIComponent(task_id) + "/compare?" + query;
}

/** Only the two requested deliveries may leave the authenticated client.
 * Never forward a server's entire task or unrelated revision history. */
export function draftComparisonResult(selection: Partial<DraftComparisonInput>, response: unknown) {
  if (!draftComparisonEndpoint(selection) || !response || typeof response !== "object") return;
  const {task_id, from, to, unified_diff} = response as Record<string, unknown>;
  if (typeof task_id !== "string" || task_id !== selection.task_id ||
      (unified_diff !== null && typeof unified_diff !== "string")) return;
  function delivery(value: unknown, expected: string | undefined) {
    if (!value || typeof value !== "object") return;
    const {artifact_id, revision, filename, content} = value as Record<string, unknown>;
    if (typeof artifact_id !== "string" || artifact_id !== expected || typeof revision !== "number" ||
        !Number.isSafeInteger(revision) || revision < 1 || typeof filename !== "string" || typeof content !== "string") return;
    return {artifact_id, revision, filename, content};
  }
  const left = delivery(from, selection.from_artifact_id);
  const right = delivery(to, selection.to_artifact_id);
  if (!left || !right || left.revision === right.revision || left.artifact_id === right.artifact_id) return;
  return {task_id, from:left, to:right, unified_diff};
}

/** A dedicated route prevents an old server from silently treating a circle action as global. */
export function collaborationEndpoint(options: {
  circleId?: string | undefined;
  cursor?: string | undefined;
  links?: boolean;
} = {}): string {
  const scoped = options.circleId !== undefined;
  const query = new URLSearchParams();
  if (options.circleId !== undefined) query.set("circleId", options.circleId);
  if (options.cursor) query.set("cursor", options.cursor);
  if (options.links) query.set("view", "links");
  return "/v1/platform/collaboration" + (scoped ? "/circle" : "") + (query.size ? "?" + query : "");
}

/** An allow-list projection keeps messages, drafts, contact details and device grants private. */
export function collaborationProjectStatus(project: V55Project) {
  const { id, title, phase, round, side, myGrant, peerGranted, artifact, updatedAt } = project;
  const pending = project.manualStep ? "pending_manual_step" : phase === "proposal" ? "pending_bilateral_grant"
    : phase === "review" ? "pending_bilateral_approval"
    : phase === "invited" ? "pending_invitation" : null;
  return {
    id, title, phase, round, updatedAt, pending,
    needsAction: !!project.manualStep || (phase === "invited" && side === "guest") ||
      (phase === "proposal" && !myGrant) || (phase === "review" && !artifact?.mineAccepted),
    myGranted: !!myGrant, peerGranted,
    version: artifact?.version ?? project.previous[0]?.version ?? 0,
    mineAccepted: !!artifact?.mineAccepted, peerAccepted: !!artifact?.peerAccepted,
  };
}

export function collaborationMcpStatus(home: V55Home, scope: CollaborationMcpScope) {
  const ids = new Set(scope.projectIds);
  const { opportunities, nextCursor, circleId } = home.discovery;
  // A delegation predating circle support can only read unaffiliated opportunities.
  const canRead = scope.readOpportunities === true &&
    (circleId === undefined || scope.circleIds?.includes(circleId) === true);
  return {
    projects: home.projects.filter(project => ids.has(project.id)).map(collaborationProjectStatus),
    opportunities: canRead
      ? opportunities.filter(op => op.circleId === circleId).map(({ opportunityId, title, mode, status, deliverable, updatedAt }) =>
        ({ opportunityId, title, mode, status, deliverable, updatedAt })) : [],
    nextCursor: canRead ? nextCursor : null,
  };
}

export interface A2AHandoffScope {
  readonly resource_ids: readonly string[];
  readonly allowed_paths: readonly string[];
  readonly tool_names: readonly ReverseMcpToolName[];
  readonly recipient_bot_handles: readonly string[];
  readonly permission_profile: A2APermissionProfile;
  readonly max_tokens: number;
  readonly max_cost: A2AMoney;
  readonly max_depth: number;
  readonly max_nodes: number;
}

export interface ReverseToolGrantClaims {
  readonly iss: string;
  readonly sub: string;
  readonly aud: "botcamp:reverse-mcp";
  readonly jti: string;
  readonly iat: number;
  readonly nbf: number;
  readonly exp: number;
  readonly owner_id: string;
  readonly bot_id: string;
  readonly bot_handle: string;
  readonly task_id: string;
  readonly job_id: string;
  readonly lease_epoch: number;
  readonly grant_id: string;
  readonly scope_sha256: string;
  readonly policy_version: number;
}

export type A2APolicyDecisionKind = "allow" | "require_human" | "deny";

export interface A2APolicyDecisionView {
  readonly proposal_id: string;
  readonly decision: A2APolicyDecisionKind;
  readonly authority_kind: "preauthorization" | "human_approval" | "none";
  readonly authority_id: string | null;
  readonly scope_sha256: string;
  readonly reasons: readonly string[];
  readonly decided_at: string;
}

export interface A2AHandoffProposalView {
  readonly schema: "botcamp.a2a_handoff_proposal.v1";
  readonly proposal_id: string;
  readonly trace_id: string;
  readonly task_id: string;
  readonly source_bot_id: string;
  readonly source_bot_handle: string;
  readonly source_bot_display_name: string;
  readonly target_bot_id: string;
  readonly target_bot_handle: string;
  readonly target_bot_display_name: string;
  readonly owner_actor_id: string;
  readonly pinned_artifact: {
    readonly version_id: string;
    readonly sha256: string;
  } | null;
  readonly goal_summary: string;
  readonly requested_scope: A2AHandoffScope;
  readonly proposal_sha256: string;
  readonly idempotency_key: string;
  readonly status:
    | "auto_dispatched"
    | "awaiting_human_approval"
    | "human_approved_dispatched"
    | "rejected"
    | "denied_by_policy";
  readonly policy_decision: A2APolicyDecisionView;
  readonly dispatched_handoff_id: string | null;
  readonly dispatched_dag_node_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface SubmitHandoffProposalInput {
  readonly task_id: string;
  readonly target_bot_handle: string;
  readonly goal_summary: string;
  readonly pinned_artifact_version_id?: string;
  readonly pinned_artifact_sha256?: string;
  readonly allowed_paths?: readonly string[];
  readonly permission_profile?: A2APermissionProfile;
  readonly max_tokens?: number;
  readonly max_cost_minor?: number;
  readonly currency?: string;
  readonly idempotency_key?: string;
}

export interface DecideHandoffProposalInput {
  readonly decision: "approve" | "reject";
  readonly expected_proposal_sha256?: string;
  readonly note?: string;
}

export interface ReverseMcpToolCallInput {
  readonly tool_name: ReverseMcpToolName;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly idempotency_key?: string;
}

export interface ReverseMcpToolCallResult {
  readonly ok: boolean;
  readonly tool_name: ReverseMcpToolName;
  readonly trace_id: string;
  readonly data: Readonly<Record<string, unknown>>;
}

// ─── Pillar 4: Multi-Hop `1 -> N` DAG Orchestration & Trace Graph ───────────

export type A2ADagNodeState =
  | "blocked"
  | "ready"
  | "waiting_runner"
  | "running"
  | "input_required"
  | "succeeded"
  | "failed"
  | "canceled";

export type A2ADagJoinMode = "all" | "quorum" | "best_effort";

export interface A2ADagNodeAttemptView {
  readonly attempt_id: string;
  readonly node_id: string;
  readonly attempt_no: number;
  readonly assigned_bot_handle: string;
  readonly is_fallback: boolean;
  readonly lease_owner: string | null;
  readonly lease_epoch: number;
  readonly lease_expires_at: string | null;
  readonly heartbeat_at: string | null;
  readonly span_id: string;
  readonly parent_span_id: string | null;
  readonly linked_span_ids: readonly string[];
  readonly status: "running" | "succeeded" | "failed" | "fenced_stale" | "canceled";
  readonly output_summary: string | null;
  readonly output_sha256: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface A2ADagNodeView {
  readonly node_id: string;
  readonly run_id: string;
  readonly label: string;
  readonly role_tag: string;
  readonly primary_bot_handle: string;
  readonly active_bot_handle: string;
  readonly fallback_bot_handles: readonly string[];
  readonly dependency_node_ids: readonly string[];
  readonly depth: number;
  readonly permission_profile: A2APermissionProfile;
  readonly allocated_tokens: number;
  readonly join_mode: A2ADagJoinMode;
  readonly min_success: number;
  readonly state: A2ADagNodeState;
  readonly prompt: string;
  readonly result_summary: string | null;
  readonly result_artifact_sha256: string | null;
  readonly failed_branches_disclosure: readonly string[];
  readonly attempts: readonly A2ADagNodeAttemptView[];
  readonly updated_at: string;
}

export interface A2ADagRunView {
  readonly schema: "botcamp.a2a_dag_run.v1";
  readonly run_id: string;
  readonly root_task_id: string;
  readonly title: string;
  readonly trace_id: string;
  readonly owner_actor_id: string;
  readonly max_depth: number;
  readonly max_nodes: number;
  readonly max_parallel: number;
  readonly total_budget_tokens: number;
  readonly status: "running" | "waiting_runner" | "completed" | "failed" | "canceled";
  readonly nodes: readonly A2ADagNodeView[];
  readonly aggregated_summary: string | null;
  readonly deadline_at: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CreateA2ADagRunInput {
  readonly root_task_id?: string | null;
  readonly title: string;
  readonly max_depth?: number;
  readonly max_parallel?: number;
  readonly total_budget_tokens?: number;
  readonly nodes: readonly {
    readonly node_key: string;
    readonly label: string;
    readonly role_tag?: string;
    readonly primary_bot_handle: string;
    readonly fallback_bot_handles?: readonly string[];
    readonly dependency_keys?: readonly string[];
    readonly permission_profile?: A2APermissionProfile;
    readonly allocated_tokens?: number;
    readonly join_mode?: A2ADagJoinMode;
    readonly min_success?: number;
    readonly prompt: string;
  }[];
}

export interface A2ATraceSpanView {
  readonly span_id: string;
  readonly trace_id: string;
  readonly parent_span_id: string | null;
  readonly linked_span_ids: readonly string[];
  readonly kind:
    | "negotiation_turn"
    | "a2a_rpc"
    | "reverse_mcp_tool"
    | "dag_node_attempt"
    | "settlement_verify";
  readonly actor_handle: string;
  readonly operation: string;
  readonly status: "ok" | "running" | "error" | "fenced";
  readonly summary: string;
  readonly started_at: string;
  readonly ended_at: string | null;
}

// ─── Pillar 5: Ed25519 Agent Passport, Caller-Pays & Programmatic Settlement ─

export interface A2AAgentPassportClaims {
  readonly iss: string;
  readonly sub: string;
  readonly bot_handle: string;
  readonly aud: string;
  readonly jti: string;
  readonly iat: number;
  readonly nbf: number;
  readonly exp: number;
  readonly instance_id: string;
  readonly owner_id: string;
  readonly owner_handle: string;
  readonly agent_key_thumbprint: string;
  readonly card_sha256: string;
  readonly revocation_epoch: number;
}

export interface A2AOboDelegationClaims {
  readonly iss: string;
  readonly sub: string;
  readonly owner_handle: string;
  readonly act: {
    readonly bot_id: string;
    readonly bot_handle: string;
  };
  readonly aud: string;
  readonly jti: string;
  readonly iat: number;
  readonly nbf: number;
  readonly exp: number;
  readonly parent_grant_id: string | null;
  readonly scope: A2AHandoffScope;
  readonly remaining_depth: number;
  readonly policy_version: number;
  readonly revocation_epoch: number;
}

export interface IssueA2APassportResponse {
  readonly passport_jws: string;
  readonly obo_grant_jws: string | null;
  readonly kid: string;
  readonly claims: A2AAgentPassportClaims;
  readonly obo_claims: A2AOboDelegationClaims | null;
}

export interface A2ACallerChargeAuthView {
  readonly authorization_id: string;
  readonly payer_owner_id: string;
  readonly payee_owner_id: string;
  readonly target_bot_handle: string;
  readonly max_charge: A2AMoney;
  readonly max_tokens: number;
  readonly reserved_tokens: number;
  readonly consumed_tokens: number;
  readonly status: "active" | "settled" | "released" | "expired";
  readonly expires_at: string;
}

export interface A2AMilestoneEvidenceView {
  readonly evidence_id: string;
  readonly task_id: string;
  readonly milestone_id: string;
  readonly locked_revision: number;
  readonly artifact_sha256: string;
  readonly criteria_sha256: string;
  readonly verifier_id: string;
  readonly checks: readonly {
    readonly check_id: string;
    readonly label: string;
    readonly kind: "objective_hash" | "objective_test" | "subjective_review";
    readonly result: "pass" | "fail" | "unknown";
    readonly evidence_sha256: string;
  }[];
  readonly decision: "pass" | "fail" | "needs_human";
  readonly verified_at: string;
  readonly signature: string;
}

export interface A2ASettlementReceiptView {
  readonly receipt_id: string;
  readonly task_id: string;
  readonly milestone_id: string;
  readonly locked_revision: number;
  readonly provider: string;
  readonly merchant_account_id: string;
  readonly provider_event_id: string;
  readonly payment_id: string;
  readonly amount: A2AMoney;
  readonly status: "settled" | "refunded" | "disputed";
  readonly verified_at: string;
  readonly signature: string;
}

export interface A2AEscrowChallengeView {
  readonly schema: "botcamp.a2a_escrow_challenge.v1";
  readonly challenge_id: string;
  readonly asset_id: string;
  readonly blob_sha256: string;
  readonly task_id: string;
  readonly milestone_id: string | null;
  readonly locked_revision: number;
  readonly amount_due: A2AMoney;
  readonly unlock_policy: EscrowUnlockPolicy;
  readonly status_url: string;
  readonly expires_at: string;
}
