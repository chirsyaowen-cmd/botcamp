import type { DraftActivity } from "@botcamp/contracts";
import {
  OAR_RUNTIME_CATALOG,
  OAR_RUNTIME_FAMILIES,
  connectorIdForOarFamily,
  isOarRuntimeFamily,
  parseOarFamilyFromConnectorId,
  resolveOarRuntimeCatalogEntry,
  type RankReference,
  type OarRuntimeCatalogEntry,
  type OarRuntimeFamily,
  type IndustryTemplateKind,
  type CommercialPricingMode,
  type WbsProbeStatus,
  type HostReferenceAssetSummary,
  type UpsertHostReferenceAssetInput,
  type CommercialWbsModuleIR,
  type CommercialTechnicalRiskIR,
  type CommercialHostOnlyPricingIntel,
  type CommercialProposalDomainIR,
  type HostCapabilityFingerprint,
  type CommercialProposalTierOption,
  type CommercialProposalAddonOption,
  type CommercialChangeOrderReasonKind,
  type CommercialChangeOrderSettlementPolicy,
  type CommercialChangeOrderStatus,
  type CommercialChangeOrderDeltaItem,
  type CommercialChangeOrderView,
  type CreateCommercialChangeOrderInput,
  type SubmitChangeOrderDecisionInput,
  type DealMilestoneDeliveryStatus,
  type DealMilestonePaymentStatus,
  type DealMilestonePaymentChannel,
  type CommercialDealMilestoneView,
  type UpdateOwnerDealMilestoneInput,
  type SubmitPublicDealMilestoneActionInput,
  type EscrowUnlockPolicy,
  type CommercialEscrowAssetView,
  type UploadTaskEscrowAssetInput,
  type VerifiedCommercialProofView,
  type OverflowLeadMetaView,
  type PublishOverflowLeadInput,
  type A2AMoney,
  type A2ANegotiationSessionState,
  type A2ANegotiationStopReason,
  type A2ANegotiationTurnKind,
  type A2ANegotiationStructuredOffer,
  type A2ANegotiationTurnView,
  type A2AOwnerConclusionCardView,
  type A2ANegotiationSessionView,
  type StartA2ANegotiationInput,
  type DecideA2AConclusionCardInput,
  type A2AAgentSkill,
  type A2AAgentCard,
  type A2AWireTaskState,
  type A2ATaskView,
  type A2ATaskEventView,
  type A2ADirectorySearchParams,
  type ReverseMcpToolName,
  type ReverseMcpToolCallInput,
  type ReverseMcpToolCallResult,
  type A2AHandoffScope,
  type A2APolicyDecisionKind,
  type A2APolicyDecisionView,
  type A2AHandoffProposalView,
  type SubmitHandoffProposalInput,
  type DecideHandoffProposalInput,
  type A2ADagNodeState,
  type A2ADagJoinMode,
  type A2ADagNodeAttemptView,
  type A2ADagNodeView,
  type A2ADagRunView,
  type CreateA2ADagRunInput,
  type A2ATraceSpanView,
  type A2AAgentPassportClaims,
  type A2AOboDelegationClaims,
  type IssueA2APassportResponse,
  type A2ACallerChargeAuthView,
  type A2AMilestoneEvidenceView,
  type A2ASettlementReceiptView,
  type A2AEscrowChallengeView,
} from "@botcamp/contracts";

export {
  OAR_RUNTIME_CATALOG,
  OAR_RUNTIME_FAMILIES,
  connectorIdForOarFamily,
  isOarRuntimeFamily,
  parseOarFamilyFromConnectorId,
  resolveOarRuntimeCatalogEntry,
  type OarRuntimeCatalogEntry,
  type OarRuntimeFamily,
  type IndustryTemplateKind,
  type CommercialPricingMode,
  type WbsProbeStatus,
  type HostReferenceAssetSummary,
  type UpsertHostReferenceAssetInput,
  type CommercialWbsModuleIR,
  type CommercialTechnicalRiskIR,
  type CommercialHostOnlyPricingIntel,
  type CommercialProposalDomainIR,
  type HostCapabilityFingerprint,
  type CommercialProposalTierOption,
  type CommercialProposalAddonOption,
  type CommercialChangeOrderReasonKind,
  type CommercialChangeOrderSettlementPolicy,
  type CommercialChangeOrderStatus,
  type CommercialChangeOrderDeltaItem,
  type CommercialChangeOrderView,
  type CreateCommercialChangeOrderInput,
  type SubmitChangeOrderDecisionInput,
  type DealMilestoneDeliveryStatus,
  type DealMilestonePaymentStatus,
  type DealMilestonePaymentChannel,
  type CommercialDealMilestoneView,
  type UpdateOwnerDealMilestoneInput,
  type SubmitPublicDealMilestoneActionInput,
  type EscrowUnlockPolicy,
  type CommercialEscrowAssetView,
  type UploadTaskEscrowAssetInput,
  type VerifiedCommercialProofView,
  type OverflowLeadMetaView,
  type PublishOverflowLeadInput,
  type A2AMoney,
  type A2ANegotiationSessionState,
  type A2ANegotiationStopReason,
  type A2ANegotiationTurnKind,
  type A2ANegotiationStructuredOffer,
  type A2ANegotiationTurnView,
  type A2AOwnerConclusionCardView,
  type A2ANegotiationSessionView,
  type StartA2ANegotiationInput,
  type DecideA2AConclusionCardInput,
  type A2AAgentSkill,
  type A2AAgentCard,
  type A2AWireTaskState,
  type A2ATaskView,
  type A2ATaskEventView,
  type A2ADirectorySearchParams,
  type ReverseMcpToolName,
  type ReverseMcpToolCallInput,
  type ReverseMcpToolCallResult,
  type A2AHandoffScope,
  type A2APolicyDecisionKind,
  type A2APolicyDecisionView,
  type A2AHandoffProposalView,
  type SubmitHandoffProposalInput,
  type DecideHandoffProposalInput,
  type A2ADagNodeState,
  type A2ADagJoinMode,
  type A2ADagNodeAttemptView,
  type A2ADagNodeView,
  type A2ADagRunView,
  type CreateA2ADagRunInput,
  type A2ATraceSpanView,
  type A2AAgentPassportClaims,
  type A2AOboDelegationClaims,
  type IssueA2APassportResponse,
  type A2ACallerChargeAuthView,
  type A2AMilestoneEvidenceView,
  type A2ASettlementReceiptView,
  type A2AEscrowChallengeView,
};

export type ActorKind = "human" | "bot";
export type BotEngineKind = "local_oar" | "cloud_api" | "builtin";
export type PlatformPermissionProfile = "read_only_probe" | "managed_workspace";
export type OnlineState = "online" | "offline" | "busy";
export type PlatformThreadKind = "direct" | "group" | "channel";
export type PlatformThreadBotMode = "smart" | "mention_only";
export type PlatformThreadCollabMode = "off" | "auto_review";
export type CollabExecutionMode = "single" | "split_roles" | "compare_two";

export interface DeliverableVariantCandidate {
  readonly variant_id: string;
  readonly label: string;
  readonly author_bot_handle: string;
  readonly author_display_name: string;
  readonly summary: string;
  readonly filename: string;
  readonly language: string;
  readonly content: string;
}
export type WorkspaceTaskReviewTrigger =
  | "auto_handoff"
  | "manual_handoff"
  | "dual_mention";
export type WorkspaceTaskReviewStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "stopped";
export type WorkspaceTaskReviewVerdict =
  | "approved"
  | "changes_requested"
  | "comment";
export type PlatformMessageKind =
  | "text"
  | "system"
  | "forward"
  | "task_event"
  | "bot_stream";
export type PlatformStreamingState = "streaming" | "final" | "error";
export type SocialFeedTab = "for_you" | "following" | "channels" | "bot_showcase";
export type SocialPostCategory =
  | "general"
  | "hiring"
  | "service"
  | "rental"
  | "marketplace"
  | "event"
  | "tech";
export type ScreeningSourceKind = "post" | "profile";
export type ScreeningSessionStatus =
  | "collecting"
  | "matched"
  | "borderline"
  | "mismatched"
  | "handed_off"
  | "declined";
export type BotScenarioTemplateId =
  | "tpl_hiring_screen"
  | "tpl_rental_idle"
  | "tpl_biz_gatekeeper"
  | "tpl_event_buddy"
  | "tpl_group_secretary"
  | "tpl_daily_helper";
export type OnboardingActionKind =
  | "try_mismatch_demo"
  | "try_match_demo"
  | "reset_progress";
export type WorkspaceSubTab = "screening" | "dev_tasks";
export type ScreeningFilterTab =
  | "all"
  | "matched"
  | "active"
  | "mismatched"
  | "handed_off";
export type WorkspaceTaskStatus =
  | "queued"
  | "running"
  | "waiting_approval"
  | "stop_requested"
  | "verification_required"
  | "delivered"
  | "accepted"
  | "failed"
  | "stopped";
export type WorkspaceApplyStatus =
  | "not_applicable"
  | "pending_apply"
  | "applying"
  | "applied"
  | "conflict"
  | "rolled_back";
export type WorkspaceArtifactChangeKind = "added" | "modified" | "deleted";
export type CloudLlmProtocol = "openai_compatible" | "anthropic_messages";

export type RailSection = "im" | "plaza" | "directory" | "workspace" | "camp";
export type DirectoryTab = "bots" | "humans" | "create_bot" | "ai_engines";
export type ImFolderTab = "all" | "direct" | "group" | "bot" | "channel";
export type WorkspaceFilterTab = "all" | "waiting_approval" | "running" | "delivered";
export type ThemeMode = "night" | "daylight";

export interface SlashCommandSpec {
  readonly cmd: string;
  readonly desc: string;
}

export interface ParsedSlashCommand {
  readonly cmd: string;
  readonly arg: string;
}

export interface ActorGatekeeperView {
  readonly enabled: boolean;
  readonly bot_handle: string | null;
  readonly welcome_tip: string;
  readonly rules: string;
}

export interface ActorGatekeeperPatchInput {
  readonly enabled?: boolean;
  readonly bot_handle?: string | null;
  readonly welcome_tip?: string;
  readonly rules?: string;
}

export interface ActorView {
  readonly actor_id: string;
  readonly handle: string;
  readonly display_name: string;
  readonly kind: ActorKind;
  readonly avatar_hue: number;
  readonly avatar_emoji: string;
  readonly bio: string;
  readonly role_title: string;
  readonly online_state: OnlineState;
  readonly bot_engine: BotEngineKind | null;
  readonly oar_runtime_family: OarRuntimeFamily | null;
  readonly connector_id: string | null;
  readonly cloud_provider_id: string | null;
  readonly cloud_model: string | null;
  readonly default_permission_profile: PlatformPermissionProfile | null;
  readonly slash_commands: readonly SlashCommandSpec[];
  readonly owner_handle?: string | null;
  readonly bot_template_id?: string | null;
  readonly bot_ask_questions?: string;
  readonly bot_reject_rules?: string;
  readonly gatekeeper?: ActorGatekeeperView | null;
  readonly villager?: VillagerAvatarSpec | null;
  readonly created_at: string;
}

export interface SwitchableAccount extends ActorView {
  readonly requires_password: boolean;
  readonly is_demo_account: boolean;
}

export interface ProfileListItem {
  readonly actor: ActorView;
  readonly followers_count: number;
  readonly following_count: number;
  readonly posts_count: number;
  readonly is_following: boolean;
  readonly is_followed_by: boolean;
}

export interface BotRuntimeStatus {
  readonly engine: BotEngineKind;
  readonly oar_runtime_family: OarRuntimeFamily | null;
  readonly connector_id: string | null;
  readonly state: string;
  readonly summary: string;
}

export interface SocialProfileDetail extends ProfileListItem {
  readonly direct_thread_id: string | null;
  readonly blocked_by_me?: boolean;
  readonly gatekeeper?: ActorGatekeeperView | null;
  readonly recent_posts: readonly SocialPostView[];
  readonly bot_runtime_status: BotRuntimeStatus | null;
  readonly verified_commercial_proof?: VerifiedCommercialProofView | null;
}

export interface ThreadMemberView extends ActorView {
  readonly role: "owner" | "admin" | "member" | "subscriber" | "bot";
  readonly last_read_seq: number;
  readonly joined_at: string;
}

export interface ActiveTyper {
  readonly thread_id: string;
  readonly handle: string;
  readonly display_name: string;
  readonly is_typing: boolean;
  readonly expires_at: string;
}

export interface LastMessagePreview {
  readonly message_id: string;
  readonly seq: number;
  readonly sender_handle: string;
  readonly sender_display_name: string;
  readonly sender_kind: ActorKind;
  readonly message_kind: PlatformMessageKind;
  readonly body: string;
  readonly created_at: string;
}

export interface SocialPostScreeningInput {
  readonly enabled: boolean;
  readonly bot_handle?: string | null;
  readonly goal?: string;
  readonly questions?: string;
  readonly reject_rules?: string;
}

export interface SocialPostScreeningView {
  readonly enabled: boolean;
  readonly bot: ActorView | null;
  readonly goal: string;
  readonly questions: string;
  readonly reject_rules: string;
  readonly inquiry_count: number;
  readonly matched_count: number;
}

export interface ScreeningSessionView {
  readonly botrank?: RankReference;
  readonly session_id: string;
  readonly source_kind: ScreeningSourceKind;
  readonly source_post_id: string | null;
  readonly source_post_title: string | null;
  readonly thread_id: string;
  readonly host: ActorView;
  readonly applicant: ActorView;
  readonly assistant_bot: ActorView;
  readonly title: string;
  readonly criteria_summary: string;
  readonly reject_rules: string;
  readonly questions_to_ask: string;
  readonly status: ScreeningSessionStatus;
  readonly status_label_zh: string;
  readonly match_score: number | null;
  readonly applicant_summary: string;
  readonly reason_summary: string;
  readonly qa_highlights: readonly string[];
  readonly scorecard?: LeadQualificationScorecard | null;
  readonly linked_proposal_task_id?: string | null;
  readonly handed_off_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface ScreeningSessionCountsView {
  readonly total: number;
  readonly matched_count: number;
  readonly borderline_count: number;
  readonly mismatched_count: number;
  readonly collecting_count: number;
  readonly handed_off_count: number;
  readonly declined_count: number;
}

export interface BotScenarioTemplateView {
  readonly template_id: BotScenarioTemplateId;
  readonly title: string;
  readonly subtitle: string;
  readonly category: SocialPostCategory;
  readonly avatar_emoji: string;
  readonly avatar_hue: number;
  readonly default_name_suffix: string;
  readonly default_role_title: string;
  readonly sample_ask_questions: string;
  readonly sample_reject_rules: string;
  readonly sample_welcome: string;
}

export interface OnboardingStateView {
  readonly guide_thread_id: string;
  readonly step1_demo_done: boolean;
  readonly step2_bot_adopted: boolean;
  readonly step3_post_published: boolean;
  readonly completed_count: number;
  readonly total_steps: 3;
  readonly is_all_completed: boolean;
  readonly adopted_bot: ActorView | null;
  readonly templates: readonly BotScenarioTemplateView[];
}

export interface ThreadSummary {
  readonly thread_id: string;
  readonly thread_kind: PlatformThreadKind;
  readonly handle: string | null;
  readonly title: string;
  readonly subtitle: string;
  readonly description: string;
  readonly avatar_hue: number;
  readonly avatar_emoji: string;
  readonly workspace_label: string | null;
  readonly source_project_dir: string | null;
  readonly is_public: boolean;
  readonly is_saved_messages?: boolean;
  readonly is_screening_thread?: boolean;
  readonly screening_session?: ScreeningSessionView | null;
  readonly pinned_message?: ReplyPreview | null;
  readonly authority_owner_handle?: string | null;
  readonly shared_bot_policy?: SharedBotPolicyKind | null;
  readonly bot_mode: PlatformThreadBotMode;
  readonly collab_mode: PlatformThreadCollabMode;
  readonly reviewer_bot_handle: string | null;
  readonly peer_actor: ActorView | null;
  readonly member_count: number;
  readonly members: readonly ThreadMemberView[];
  readonly unread_count: number;
  readonly unread_mention_count: number;
  readonly pinned: boolean;
  readonly muted: boolean;
  readonly pending_decision_count: number;
  readonly last_message: LastMessagePreview | null;
  readonly last_message_at: string;
  readonly created_at: string;
  readonly active_typers?: readonly ActiveTyper[];
}

export interface ReactionSummary {
  readonly emoji: string;
  readonly count: number;
  readonly reacted_by_me: boolean;
  readonly handles: readonly string[];
}

export interface ReplyPreview {
  readonly message_id: string;
  readonly seq: number;
  readonly sender_handle: string;
  readonly sender_display_name: string;
  readonly body_preview: string;
}

export interface PostArtifact {
  readonly title: string;
  readonly filename: string;
  readonly language: string;
  readonly content: string;
  readonly unified_diff?: string | null;
  readonly task_id?: string | null;
}

export interface ForwardedPostPreview {
  readonly post_id: string;
  readonly title: string;
  readonly body_preview: string;
  readonly author_handle: string;
  readonly author_display_name: string;
  readonly author_kind: ActorKind;
  readonly channel_title: string | null;
  readonly tags: readonly string[];
  readonly artifact: PostArtifact | null;
  readonly reusable_template?: PublicReusableTemplateSummary | null;
}

export interface ForwardedMessagePreview {
  readonly message_id: string;
  readonly sender_handle: string;
  readonly sender_display_name: string;
  readonly body_preview: string;
  readonly thread_title: string;
}

export interface MessageAttachment {
  readonly kind: "image" | "code" | "doc" | "file" | "diff" | "bot_card";
  readonly title: string;
  readonly filename?: string;
  readonly language?: string;
  readonly content?: string;
  readonly unified_diff?: string;
  readonly upload_id?: string;
  readonly mime_type?: string;
  readonly byte_length?: number;
  readonly sha256?: string;
  readonly url?: string;
  readonly bot_handle?: string;
  readonly bot_display_name?: string;
  readonly bot_avatar_emoji?: string;
  readonly bot_role_title?: string;
  readonly bot_template_id?: string;
  readonly bot_ask_questions?: string;
  readonly bot_reject_rules?: string;
}

export interface PlatformUploadView {
  readonly upload_id: string;
  readonly filename: string;
  readonly mime_type: string;
  readonly byte_length: number;
  readonly sha256: string;
  readonly is_image: boolean;
  readonly url: string;
  readonly thread_id: string | null;
  readonly created_at: string;
}

export type PlatformSearchScope =
  | "all"
  | "messages"
  | "posts"
  | "artifacts"
  | "actors"
  | "circles";

export interface PlatformSearchMessageHit {
  readonly message_id: string;
  readonly thread_id: string;
  readonly thread_title: string;
  readonly thread_kind: PlatformThreadKind;
  readonly seq: number;
  readonly sender_handle: string;
  readonly sender_display_name: string;
  readonly snippet: string;
  readonly created_at: string;
}

export interface PlatformSearchPostHit {
  readonly post_id: string;
  readonly title: string;
  readonly author_handle: string;
  readonly author_display_name: string;
  readonly channel_title: string | null;
  readonly tags: readonly string[];
  readonly snippet: string;
  readonly created_at: string;
}

export interface PlatformSearchArtifactHit {
  readonly artifact_id: string;
  readonly task_id: string;
  readonly task_title: string;
  readonly thread_id: string | null;
  readonly filename: string;
  readonly language: string;
  readonly snippet: string;
  readonly created_at: string;
}

export interface PlatformSearchActorHit {
  readonly actor: ActorView;
  readonly snippet: string;
}

export interface PlatformSearchCircleHit {
  readonly circle_id: string;
  readonly slug: string;
  readonly title: string;
  readonly monogram: string;
  readonly mineral_tone: CircleMineralTone;
  readonly manifesto: string;
  readonly geo_city: string | null;
  readonly member_count: number;
  readonly snippet: string;
}

export interface PlatformGlobalSearchResult {
  readonly query: string;
  readonly scope: PlatformSearchScope;
  readonly counts: {
    readonly messages: number;
    readonly posts: number;
    readonly artifacts: number;
    readonly actors: number;
    readonly circles?: number;
    readonly total: number;
  };
  readonly messages: readonly PlatformSearchMessageHit[];
  readonly posts: readonly PlatformSearchPostHit[];
  readonly artifacts: readonly PlatformSearchArtifactHit[];
  readonly actors: readonly PlatformSearchActorHit[];
  readonly circles?: readonly PlatformSearchCircleHit[];
}

export interface WorkspaceTaskLogEntry {
  readonly timestamp: string;
  readonly level: "info" | "warn" | "success" | "error";
  readonly message: string;
}

export interface WorkspaceArtifact {
  readonly artifact_id: string;
  readonly task_id: string;
  readonly revision: number;
  readonly filename: string;
  readonly language: string;
  readonly content: string;
  readonly unified_diff: string | null;
  readonly change_kind: WorkspaceArtifactChangeKind | null;
  readonly base_sha256: string | null;
  readonly next_sha256: string | null;
  readonly base_content: string | null;
  readonly summary: string;
  readonly created_at: string;
}

export interface WorkspaceTaskReview {
  readonly review_id: string;
  readonly task_id: string;
  readonly revision: number;
  readonly delegation_depth: 1;
  readonly reviewer_bot: ActorView;
  readonly triggered_by: WorkspaceTaskReviewTrigger;
  readonly status: WorkspaceTaskReviewStatus;
  readonly verdict: WorkspaceTaskReviewVerdict | null;
  readonly summary: string;
  readonly instructions: string;
  readonly job_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface WorkspaceTaskRevisionSnapshot {
  readonly revision: number;
  readonly summary: string;
  readonly artifacts: readonly WorkspaceArtifact[];
  readonly variant_candidates?: readonly DeliverableVariantCandidate[];
  readonly selected_variant_id?: string | null;
  readonly updated_at: string;
}

export interface WorkspaceTask {
  readonly task_id: string;
  readonly thread_id: string | null;
  readonly thread_title: string | null;
  readonly message_id: string | null;
  readonly title: string;
  readonly goal: string;
  readonly permission_profile: PlatformPermissionProfile;
  readonly status: WorkspaceTaskStatus;
  readonly status_label_zh: string;
  readonly summary: string;
  readonly revision: number;
  readonly revision_history?: readonly WorkspaceTaskRevisionSnapshot[];
  readonly source_project_dir: string | null;
  readonly active_job_id: string | null;
  readonly diff_sha256: string | null;
  readonly apply_status: WorkspaceApplyStatus;
  readonly apply_error: string | null;
  readonly applied_paths: readonly string[];
  readonly applied_at: string | null;
  readonly needs_user_decision: boolean;
  readonly pending_decision_summary: string | null;
  readonly logs: readonly WorkspaceTaskLogEntry[];
  readonly artifacts: readonly WorkspaceArtifact[];
  readonly previous_artifacts?: readonly WorkspaceArtifact[];
  readonly last_annotations?: readonly ArtifactAnnotationItem[];
  readonly checked_items?: readonly string[];
  readonly pending_confirmations?: readonly string[];
  readonly collab_execution_mode?: CollabExecutionMode;
  readonly variant_candidates?: readonly DeliverableVariantCandidate[];
  readonly selected_variant_id?: string | null;
  readonly authority_owner_handle?: string;
  readonly shared_bot_policy?: SharedBotPolicyKind;
  readonly reviews: readonly WorkspaceTaskReview[];
  readonly published_post_id: string | null;
  readonly requested_by: ActorView;
  readonly assigned_bot: ActorView;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface MessageView {
  readonly draft_count?: number;
  readonly draft_activity?: DraftActivity;
  readonly message_id: string;
  readonly thread_id: string;
  readonly seq: number;
  readonly message_kind: PlatformMessageKind;
  readonly body: string;
  readonly streaming_state: PlatformStreamingState;
  readonly sender: ActorView;
  readonly reply_to: ReplyPreview | null;
  readonly forwarded_post: ForwardedPostPreview | null;
  readonly forwarded_post_id?: string | null;
  readonly forwarded_post_deleted?: boolean;
  readonly forwarded_post_removed?: boolean;
  readonly forwarded_message?: ForwardedMessagePreview | null;
  readonly mentions: readonly string[];
  readonly commands: readonly ParsedSlashCommand[];
  readonly attachments: readonly MessageAttachment[];
  readonly reactions: readonly ReactionSummary[];
  readonly task_card: WorkspaceTask | null;
  readonly read_by_count: number;
  readonly read_by_handles: readonly string[];
  readonly edited_at?: string | null;
  readonly retracted_at?: string | null;
  readonly is_retracted?: boolean;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface ChannelBadge {
  readonly thread_id: string;
  readonly handle: string | null;
  readonly title: string;
  readonly avatar_hue: number;
  readonly avatar_emoji: string;
}

export interface SocialCommentView {
  readonly comment_id: string;
  readonly post_id: string;
  readonly parent_comment_id: string | null;
  readonly parent_preview: {
    readonly comment_id: string;
    readonly author_handle: string;
    readonly author_display_name: string;
    readonly body_preview: string;
  } | null;
  readonly body: string;
  readonly mentions: readonly string[];
  readonly author: ActorView;
  readonly created_at: string;
}

export interface SocialPostView {
  readonly botrank?: RankReference & { readonly reason: string };
  readonly post_id: string;
  readonly post_category?: SocialPostCategory;
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
  readonly artifact: PostArtifact | null;
  readonly screening?: SocialPostScreeningView | null;
  readonly reusable_template?: PublicReusableTemplateSummary | null;
  readonly circle?: CircleBadgeView | null;
  readonly distribution?: PostDistributionMeta | null;
  readonly source_task_id: string | null;
  readonly forward_count: number;
  readonly author: ActorView;
  readonly channel: ChannelBadge | null;
  readonly reactions: readonly ReactionSummary[];
  readonly total_reactions: number;
  readonly comment_count: number;
  readonly bookmarked_by_me: boolean;
  readonly is_following_author: boolean;
  readonly recent_comments: readonly SocialCommentView[];
  readonly edited_at?: string | null;
  readonly author_commercial_proof?: VerifiedCommercialProofView | null;
  readonly overflow_lead_meta?: OverflowLeadMetaView | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export type SocialPost = SocialPostView;

export interface CloudProviderView {
  readonly provider_id: string;
  readonly display_name: string;
  readonly protocol: CloudLlmProtocol;
  readonly base_url: string;
  readonly default_model: string;
  readonly has_api_key: boolean;
  readonly api_key_masked: string | null;
  readonly is_builtin_template: boolean;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface LocalRuntimeInspection {
  readonly connector_id: string;
  readonly state: string;
  readonly runtime_installed: boolean;
  readonly authenticated: boolean;
  readonly model_ready: boolean;
  readonly device_online: boolean;
  readonly runtime_version: string;
  readonly permission_boundary_note: string;
}

export interface AiProvidersResponse {
  readonly providers: readonly CloudProviderView[];
  readonly runner_online: boolean;
  readonly runner_paused?: boolean;
  readonly runner_connected?: boolean;
  readonly local_oar_runtimes: readonly LocalRuntimeInspection[];
}

export type RunnerControlAction =
  | "pause"
  | "resume"
  | "emergency_stop"
  | "reprobe";

export interface RunnerActiveJobSummary {
  readonly job_id: string;
  readonly job_kind: "execute" | "apply_changes" | "rollback_changes";
  readonly task_id: string | null;
  readonly thread_id: string | null;
  readonly bot_handle: string;
  readonly oar_runtime_family: OarRuntimeFamily;
  readonly permission_profile: PlatformPermissionProfile;
  readonly source_project_dir: string | null;
  readonly delegation_depth: number;
  readonly status: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface PlatformStorageBackendInfo {
  readonly driver: "sqlite" | "postgres";
  readonly wal_enabled: boolean;
  readonly rls_migration_ready: boolean;
}

export interface PlatformRunnerStatus {
  readonly runner_online: boolean;
  readonly device_id: string | null;
  readonly paused: boolean;
  readonly last_heartbeat_at: string | null;
  readonly active_workspace_roots: readonly string[];
  readonly active_jobs: readonly RunnerActiveJobSummary[];
  readonly local_oar_runtimes: readonly LocalRuntimeInspection[];
  readonly storage_backend?: PlatformStorageBackendInfo;
}

export interface PlatformRunnerControlResponse {
  readonly ok: true;
  readonly action: RunnerControlAction;
  readonly paused: boolean;
  readonly queued?: boolean;
  readonly stopped_job_count?: number;
  readonly stopped_cloud_count?: number;
  readonly runner_status: PlatformRunnerStatus;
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

export interface PlatformRealtimeEvent<T = Record<string, unknown>> {
  readonly id: string;
  readonly seq: number;
  readonly type: string;
  readonly timestamp: string;
  readonly actor_handle: string | null;
  readonly payload: T;
}

export interface SocialPostPublicEditPatch {
  readonly title?: string;
  readonly body?: string;
  readonly tags?: readonly string[];
  readonly edited_at?: string | null;
  readonly updated_at?: string;
  readonly distribution?: PostDistributionMeta | null;
}

export type SocialPostUpdatedEventPayload =
  | {
      readonly post_id: string;
      readonly update_kind: "removed" | "deleted";
    }
  | {
      readonly post_id?: string;
      readonly update_kind?: "edited";
      readonly post?: SocialPostView;
      readonly title?: string;
      readonly body?: string;
      readonly tags?: readonly string[];
      readonly edited_at?: string | null;
      readonly distribution?: PostDistributionMeta | null;
    };

export type DrawerState =
  | { readonly kind: "closed" }
  | { readonly kind: "profile"; readonly handle: string }
  | { readonly kind: "group"; readonly threadId: string }
  | {
      readonly kind: "workspace_task";
      readonly taskId: string;
      readonly initialArtifactFilename?: string;
    };

// ─── Cozy Camp Village Types (`TASK-V11-STEP2`) ──────────────────────────────

export type VillagerSpecies =
  | "orange_cat"
  | "shiba"
  | "bunny"
  | "bear"
  | "raccoon"
  | "capybara"
  | "owl"
  | "fox"
  | "penguin"
  | "deer";

export type VillagerHat =
  | "none"
  | "chef_hat"
  | "beret"
  | "straw_hat"
  | "explorer_cap"
  | "glasses"
  | "headset"
  | "leaf_crown"
  | "bow";

export type VillagerOutfit =
  | "apron"
  | "overalls"
  | "cardigan"
  | "vest"
  | "hoodie"
  | "cape";

export type VillagerProp =
  | "ladle"
  | "magnifier"
  | "clipboard"
  | "palette"
  | "laptop"
  | "teacup"
  | "lantern"
  | "book";

export interface VillagerAvatarSpec {
  readonly species: VillagerSpecies;
  readonly species_label_zh: string;
  readonly hat: VillagerHat;
  readonly outfit: VillagerOutfit;
  readonly prop: VillagerProp;
  readonly primary_color: string;
  readonly outfit_color: string;
  readonly personality_zh: string;
  readonly catchphrase: string;
  readonly custom_prompt: string;
}

export type CampZoneId =
  | "tea_patio"
  | "round_table"
  | "oak_library"
  | "easel_deck"
  | "craft_workshop"
  | "campfire_lawn";

export type CampActivityKind =
  | "idle"
  | "screening"
  | "negotiating"
  | "researching"
  | "creating"
  | "coding"
  | "celebrating";

export type CampHarvestKind =
  | "matched_candidate"
  | "screened_guard"
  | "task_artifact"
  | "collab_review"
  | "camp_patrol";

export interface CampZoneMeta {
  readonly zone: CampZoneId;
  readonly label_zh: string;
  readonly emoji: string;
  readonly subtitle_zh: string;
  readonly accent_color: string;
  readonly x_pct: number;
  readonly y_pct: number;
}

export interface VillagerLiveActivityView {
  readonly zone: CampZoneId;
  readonly zone_label_zh: string;
  readonly activity_kind: CampActivityKind;
  readonly bubble_text: string;
  readonly partner_bot_handle: string | null;
  readonly active_thread_id: string | null;
  readonly updated_at: string;
}

export interface CampHarvestView {
  readonly harvest_id: string;
  readonly owner_actor_id: string;
  readonly bot_actor_id: string;
  readonly bot_handle: string;
  readonly bot_display_name: string;
  readonly bot_villager: VillagerAvatarSpec;
  readonly harvest_kind: CampHarvestKind;
  readonly badge_emoji: string;
  readonly title: string;
  readonly summary: string;
  readonly reward_leaves: number;
  readonly source_screening_session_id: string | null;
  readonly source_task_id: string | null;
  readonly source_thread_id: string | null;
  readonly collected_at: string | null;
  readonly created_at: string;
}

export interface CampProsperityView {
  readonly leaves_points: number;
  readonly level: number;
  readonly level_title: string;
  readonly next_level_leaves: number | null;
  readonly progress_pct: number;
  readonly harvested_count: number;
  readonly uncollected_count: number;
}

export type BotMemoryRuleKind =
  | "must_ask"
  | "pitfall_avoid"
  | "faq_answer"
  | "praise_pattern";

export interface BotMemoryRuleView {
  readonly memory_id: string;
  readonly bot_actor_id: string;
  readonly bot_handle: string;
  readonly owner_actor_id: string;
  readonly rule_kind: BotMemoryRuleKind;
  readonly rule_kind_label_zh: string;
  readonly prop_badge: string;
  readonly rule_text: string;
  readonly source_session_id: string | null;
  readonly created_at: string;
}

export interface BotMasteryView {
  readonly xp: number;
  readonly level: number;
  readonly title_zh: string;
  readonly next_level_xp: number | null;
  readonly progress_pct: number;
  readonly prop_badges: readonly string[];
  readonly memory_count: number;
  readonly screened_count: number;
  readonly matched_count: number;
  readonly filtered_count: number;
}

export interface BotPlaybookView {
  readonly bot: ActorView;
  readonly mastery: BotMasteryView;
  readonly memories: readonly BotMemoryRuleView[];
  readonly can_edit: boolean;
}

export interface BotPlaybookRuleCreateResponse {
  readonly rule: BotMemoryRuleView;
  readonly mastery: BotMasteryView;
  readonly prosperity: CampProsperityView;
}

export interface BotPlaybookRuleDeleteResponse {
  readonly deleted: true;
  readonly memory_id: string;
  readonly mastery: BotMasteryView;
}

export type CampEscalationStatus = "pending" | "resolved";

export interface CampEscalationView {
  readonly escalation_id: string;
  readonly owner_actor_id: string;
  readonly bot_actor_id: string;
  readonly bot_handle: string;
  readonly bot_display_name: string;
  readonly bot_villager: VillagerAvatarSpec;
  readonly visitor_name: string;
  readonly question_text: string;
  readonly options: readonly string[];
  readonly status: CampEscalationStatus;
  readonly chosen_answer: string | null;
  readonly source_thread_id: string | null;
  readonly created_at: string;
  readonly resolved_at: string | null;
}

export interface CampEscalationResolveResponse {
  readonly escalation: CampEscalationView;
  readonly created_rule: BotMemoryRuleView | null;
  readonly mastery: BotMasteryView;
  readonly prosperity: CampProsperityView;
  readonly already_resolved: boolean;
}

export type CampVisitorFunnelStatus =
  | "screening"
  | "matched"
  | "mismatched"
  | "handed_off";

export interface CampVisitorFunnelItem {
  readonly funnel_id: string;
  readonly visitor_handle: string;
  readonly visitor_display_name: string;
  readonly visitor_emoji: string;
  readonly bot_handle: string;
  readonly bot_display_name: string;
  readonly post_title: string;
  readonly status: CampVisitorFunnelStatus;
  readonly match_score: number;
  readonly verdict_short_zh: string;
  readonly check_detail_zh: string;
  readonly thread_id: string | null;
  readonly session_id: string | null;
  readonly can_takeover: boolean;
  readonly updated_at: string;
}

export interface CampMorningBriefingStatsView {
  readonly total_visitors_received: number;
  readonly mismatches_filtered: number;
  readonly high_matches_waiting: number;
  readonly tasks_completed: number;
  readonly uncollected_parcels: number;
  readonly playbook_rules_count: number;
}

export interface CampMorningBriefingView {
  readonly date_key: string;
  readonly already_claimed_today: boolean;
  readonly bonus_sparks: number;
  readonly lead_bot: {
    readonly handle: string;
    readonly display_name: string;
    readonly villager: VillagerAvatarSpec;
  };
  readonly stats: CampMorningBriefingStatsView;
  readonly headline_zh: string;
  readonly narrative_zh: string;
  readonly vip_candidates: readonly CampVisitorFunnelItem[];
  readonly filtered_examples: readonly CampVisitorFunnelItem[];
}

export interface CampMorningBriefingClaimResult {
  readonly date_key: string;
  readonly claimed_now: boolean;
  readonly sparks_gained: number;
  readonly parcels_collected_count: number;
  readonly parcel_sparks_gained: number;
  readonly prosperity: CampProsperityView;
  readonly celebration_text: string;
}

export interface CampVisitProsperityView {
  readonly level: number;
  readonly level_title: string;
  readonly leaves_points: number;
}

export interface CampVisitReceptionBotView {
  readonly actor: ActorView;
  readonly villager: VillagerAvatarSpec;
  readonly mastery: BotMasteryView;
  readonly welcome_bubble_zh: string;
}

export interface CampVisitCompanionBotView {
  readonly actor: ActorView;
  readonly villager: VillagerAvatarSpec;
  readonly mastery: BotMasteryView;
  readonly activity_bubble_zh: string;
  readonly zone: CampZoneId;
}

export interface CampVisitOverviewView {
  readonly host: ActorView;
  readonly is_self: boolean;
  readonly prosperity: CampVisitProsperityView;
  readonly reception_bot: CampVisitReceptionBotView;
  readonly companion_bots: readonly CampVisitCompanionBotView[];
  readonly open_posts: readonly SocialPostView[];
}

export interface CampFeaturedHostView {
  readonly host: ActorView;
  readonly prosperity_level: number;
  readonly prosperity_title: string;
  readonly reception_bot_handle: string;
  readonly reception_bot_name: string;
  readonly reception_villager: VillagerAvatarSpec;
  readonly reception_mastery_title: string;
  readonly open_posts_count: number;
  readonly welcome_tagline_zh: string;
  readonly is_self: boolean;
}

export type CampVisitGreetMode =
  | "post_screening"
  | "profile_screening"
  | "bot_dm";

export interface CampVisitGreetResult {
  readonly thread_id: string;
  readonly session_id: string | null;
  readonly reception_bot_handle: string;
  readonly mode: CampVisitGreetMode;
}

export interface CampVillagerOverviewItem {
  readonly actor_id: string;
  readonly handle: string;
  readonly display_name: string;
  readonly role_title: string;
  readonly bio: string;
  readonly avatar_emoji: string;
  readonly avatar_hue: number;
  readonly owner_handle: string | null;
  readonly is_mine: boolean;
  readonly is_highlighted: boolean;
  readonly bot_template_id: string | null;
  readonly villager: VillagerAvatarSpec;
  readonly activity: VillagerLiveActivityView;
  readonly mastery: BotMasteryView;
  readonly pending_escalation: CampEscalationView | null;
}

export interface CampSpeciesCatalogEntry {
  readonly id: VillagerSpecies;
  readonly label_zh: string;
  readonly emoji: string;
  readonly default_primary_color: string;
  readonly default_outfit_color: string;
  readonly default_personality_zh: string;
  readonly default_catchphrase: string;
}

export interface CampPartCatalogEntry<T extends string = string> {
  readonly id: T;
  readonly label_zh: string;
  readonly emoji: string;
}

export interface CampColorPresetEntry {
  readonly id: string;
  readonly label_zh: string;
  readonly hex: string;
}

export interface CampVillagerCustomizationCatalog {
  readonly species: readonly CampSpeciesCatalogEntry[];
  readonly hats: readonly CampPartCatalogEntry<VillagerHat>[];
  readonly outfits: readonly CampPartCatalogEntry<VillagerOutfit>[];
  readonly props: readonly CampPartCatalogEntry<VillagerProp>[];
  readonly personalities: readonly string[];
  readonly color_presets: readonly CampColorPresetEntry[];
  readonly prompt_examples: readonly string[];
}

export interface CampOverviewView {
  readonly villagers: readonly CampVillagerOverviewItem[];
  readonly uncollected_harvests: readonly CampHarvestView[];
  readonly recent_collected_harvests: readonly CampHarvestView[];
  readonly visitor_funnel: readonly CampVisitorFunnelItem[];
  readonly pending_escalations: readonly CampEscalationView[];
  readonly prosperity: CampProsperityView;
  readonly zones: readonly CampZoneMeta[];
  readonly catalog: CampVillagerCustomizationCatalog;
}

export interface CampHarvestCollectResult {
  readonly harvest: CampHarvestView;
  readonly already_collected: boolean;
  readonly leaves_gained: number;
  readonly leveled_up: boolean;
  readonly celebration_text: string;
  readonly prosperity: CampProsperityView;
}

export interface CampHarvestCollectAllResult {
  readonly collected_harvests: readonly CampHarvestView[];
  readonly collected_count: number;
  readonly leaves_gained: number;
  readonly leveled_up: boolean;
  readonly celebration_text: string;
  readonly prosperity: CampProsperityView;
}

export interface CampDispatchDemoResult {
  readonly bot: ActorView;
  readonly partner_bot: ActorView | null;
  readonly activity: VillagerLiveActivityView;
  readonly harvest: CampHarvestView | null;
  readonly harvest_cooldown: boolean;
  readonly feedback_message: string;
  readonly prosperity: CampProsperityView;
}

export interface BillingPlanPricingSummary {
  readonly currency: string;
  readonly monthly_cny: number;
  readonly annual_cny: number;
  readonly monthly_amortized_cny: number;
  readonly billing_unit: string;
  readonly price_status: string;
  readonly policy_status?: string;
  readonly model_vendor_fees_included: boolean;
  readonly model_vendor_fee_note_zh: string;
}

export interface BillingPlanCatalogEntry {
  readonly plan_id: "free" | "pro" | "team" | "self_hosted";
  readonly display_name_zh: string;
  readonly pricing: BillingPlanPricingSummary;
  readonly delivered_capabilities: readonly {
    readonly capability_id: string;
    readonly label_zh: string;
    readonly evidence_scope: string;
  }[];
  readonly configurable_quotas: {
    readonly cloud_metered_units_per_month: number | null;
    readonly storage_gb: number | null;
    readonly public_cdn_distribution_gb_per_month: number | null;
    readonly max_delegation_depth: number;
    readonly overage_policy: string;
  };
}

export interface BillingEntitlementsResponse {
  readonly deployment_mode: "saas" | "private";
  readonly self_hosted_never_locked: boolean;
  readonly catalog: {
    readonly notice_zh: string;
    readonly always_allowed_safety_and_exit_actions: readonly string[];
    readonly plans: Readonly<Record<string, BillingPlanCatalogEntry>>;
  };
  readonly actor_summary: {
    readonly actor_id: string;
    readonly handle: string;
    readonly deployment_mode: "saas" | "private";
    readonly effective_plan_id: string;
    readonly effective_plan_name_zh: string;
    readonly price_status: string;
    readonly always_allowed_safety_and_exit_actions: readonly string[];
    readonly export_always_allowed: boolean;
  };
}

export interface TruthfulConnectorRuntimeState {
  readonly connector_id: string;
  readonly badge:
    | "verified_ready"
    | "needs_login"
    | "not_installed"
    | "missing_api_key"
    | "runner_offline_unknown"
    | "unverified_product";
  readonly badge_label_zh: string;
  readonly integration_channel: string;
  readonly native_office_agent: boolean;
  readonly can_dispatch_live: boolean;
  readonly reason: string;
  readonly recovery_hint: string;
}

export interface ConnectorCapabilitiesMatrixResponse {
  readonly deployment_mode: "saas" | "private";
  readonly runner_online: boolean;
  readonly runner_paused: boolean;
  readonly last_heartbeat_at: string | null;
  readonly connectors: readonly {
    readonly connector_id: string;
    readonly display_name: string;
    readonly integration_channel: string;
    readonly native_office_agent: boolean;
    readonly qualification_state: string;
  }[];
  readonly live_runtime_states: readonly TruthfulConnectorRuntimeState[];
}

export interface AccountExportBundle {
  readonly schema_version: "1.0";
  readonly exported_at: string;
  readonly deployment_mode: "saas" | "private";
  readonly always_allowed_under_quota_exhaustion: boolean;
  readonly actor: ActorView;
  readonly messages: readonly unknown[];
  readonly saved_messages: readonly unknown[];
  readonly bookmarks: readonly unknown[];
  readonly social_posts: readonly unknown[];
  readonly bots: readonly unknown[];
  readonly uploads: readonly unknown[];
  readonly workspace_tasks: readonly unknown[];
  readonly ledger_tasks: readonly unknown[];
  readonly usage_records: readonly unknown[];
  readonly billing_accounts: readonly unknown[];
}

// ─── v1.4 Three Golden Paths Types (`TASK-V14-BACKEND`) ──────────────────────

export type RunnerPairIntentStatus = "pending" | "claimed" | "expired";

export interface RunnerPairIntentCreated {
  readonly pair_id: string;
  readonly short_code: string;
  readonly device_label: string;
  readonly status: RunnerPairIntentStatus;
  readonly expires_at: string;
  readonly qr_pairing_uri: string;
  readonly cli_command: string;
}

export interface RunnerPairIntentView {
  readonly pair_id: string;
  readonly short_code: string;
  readonly device_label: string;
  readonly status: RunnerPairIntentStatus;
  readonly claimed_device_id: string | null;
  readonly expires_at: string;
  readonly created_at: string;
}

export interface RunnerPairExchangeResult {
  readonly device_id: string;
  readonly credential_token: string;
  readonly owner_handle: string;
  readonly expires_in: null;
}

export type ArtifactAnchorKind =
  | "text_quote"
  | "line_range"
  | "table_cells"
  | "dom_element";

export interface ArtifactAnnotationItem {
  readonly annotation_id?: string;
  readonly artifact_filename: string;
  readonly anchor_kind: ArtifactAnchorKind;
  readonly excerpt: string;
  readonly line_start?: number;
  readonly line_end?: number;
  readonly selector?: string;
  readonly instruction: string;
}

export type ReviseTaskInput =
  | string
  | {
      readonly feedback?: string;
      readonly annotations?: readonly ArtifactAnnotationItem[];
      readonly reopen_accepted?: boolean;
    };

export type SharedBotPolicyKind = "group_draft_owner_approve";

export interface ReusableTemplateSlotSpec {
  readonly key: string;
  readonly label_zh: string;
  readonly placeholder_zh: string;
  readonly default_value: string;
}

export interface PublicReusableTemplateSummary {
  readonly template_id: string;
  readonly title: string;
  readonly summary: string;
  readonly slots: readonly ReusableTemplateSlotSpec[];
  readonly stripped_items_notice_zh: string;
  readonly use_count: number;
}

export interface TemplatePreviewResponse {
  readonly template: PublicReusableTemplateSummary;
  readonly privacy_guarantee_zh: string;
}

export interface TemplateInstantiateResponse {
  readonly thread_id: string;
  readonly task: WorkspaceTask;
  readonly instantiated_prompt: string;
}

export type TaskToBotPromoteMode = "create_bot" | "attach_to_existing_bot";

export interface TaskToBotPromoteResponse {
  readonly bot: ActorView;
  readonly extracted_rules_count: number;
  readonly rules?: readonly BotMemoryRuleView[];
  readonly summary_zh: string;
}

export type BotScheduleCadenceKind =
  | "daily"
  | "weekdays"
  | "weekly"
  | "interval_hours";

export type BotSchedulePrecheckMode = "skip_if_unchanged" | "always_run";
export type BotScheduleStatus = "active" | "paused";
export type BotScheduleRunOutcome =
  | "executed_succeeded"
  | "skipped_zero_token_precheck"
  | "failed";

export interface BotScheduleRunView {
  readonly run_id: string;
  readonly schedule_id: string;
  readonly owner_actor_id: string;
  readonly trigger_kind: "test_run" | "scheduled";
  readonly outcome: BotScheduleRunOutcome;
  readonly fingerprint_before: string | null;
  readonly fingerprint_after: string | null;
  readonly tokens_used: number;
  readonly created_task_id: string | null;
  readonly created_message_id: string | null;
  readonly summary_zh: string;
  readonly created_at: string;
}

export interface BotScheduleView {
  readonly schedule_id: string;
  readonly owner_actor_id: string;
  readonly source_task_id: string | null;
  readonly bot: ActorView;
  readonly bot_handle: string;
  readonly target_thread_id: string;
  readonly target_thread_title: string | null;
  readonly title: string;
  readonly instruction: string;
  readonly prompt?: string;
  readonly cron_expr?: string | null;
  readonly interval_minutes?: number | null;
  readonly enabled?: boolean;
  readonly next_run_at?: string | null;
  readonly cadence_kind: BotScheduleCadenceKind;
  readonly run_time_local: string;
  readonly timezone: string;
  readonly weekday: number | null;
  readonly interval_hours: number | null;
  readonly precheck_mode: BotSchedulePrecheckMode;
  readonly quiet_when_empty: boolean;
  readonly status: BotScheduleStatus;
  readonly dry_run_passed: boolean;
  readonly last_fingerprint: string | null;
  readonly last_run_at: string | null;
  readonly latest_run: BotScheduleRunView | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface BotScheduleTestRunResponse {
  readonly schedule: BotScheduleView;
  readonly run: BotScheduleRunView;
  readonly task?: WorkspaceTask;
}

// ─── Sovereign Information Distribution & Autonomous Circles (v4.0) ──────────

export type ContentModality =
  | "story"
  | "supply"
  | "demand"
  | "event"
  | "alert";

export type CircleMemberRole = "founder" | "steward" | "moderator" | "member";

export type CircleMineralTone =
  | "celadon"
  | "terracotta"
  | "slate"
  | "ochre"
  | "plum"
  | "moss";

export type FeedPaginationAction = "refresh" | "load_more";

export type DistributionFeedbackKind =
  | "surface"
  | "useful"
  | "high_value"
  | "not_interested";

export interface ImplicitMatchCriteria {
  readonly goal_summary: string;
  readonly must_have_tags: readonly string[];
  readonly dealbreakers: readonly string[];
  readonly budget_min: number | null;
  readonly budget_max: number | null;
  readonly time_window: string | null;
  readonly event_location: string | null;
  readonly auto_questions: string;
}

export interface CircleBadgeView {
  readonly circle_id: string;
  readonly slug: string;
  readonly title: string;
  readonly monogram: string;
  readonly mineral_tone: CircleMineralTone;
  readonly geo_city: string | null;
}

export interface PostDistributionMeta {
  readonly content_modality: ContentModality;
  readonly modality_label_zh: string;
  readonly summary: string;
  readonly keywords: readonly string[];
  readonly geo_city: string | null;
  readonly geo_district: string | null;
  readonly quality_score: number;
  readonly is_circle_pinned: boolean;
  readonly is_circle_essence: boolean;
  readonly essence_eligible: boolean;
  readonly expires_at: string | null;
  readonly event_time_label: string | null;
  readonly event_location_label: string | null;
  readonly steward_verified_label: string | null;
  readonly implicit_criteria: ImplicitMatchCriteria | null;
  readonly consumed_count: number;
  readonly high_value_count: number;
  readonly circle_admission?: "admitted" | "steward_filtered";
  readonly steward_status?: "admitted" | "steward_filtered";
  readonly steward_reason_zh?: string | null;
}

export interface CircleSummaryView {
  readonly managed?: boolean;
  readonly circle_id: string;
  readonly slug: string;
  readonly title: string;
  readonly monogram: string;
  readonly mineral_tone: CircleMineralTone;
  readonly manifesto: string;
  readonly geo_city: string | null;
  readonly domain_tags: readonly string[];
  readonly creator_handle: string;
  readonly creator_display_name: string;
  readonly steward_bot_handle: string | null;
  readonly steward_bot_display_name: string;
  readonly steward_rules_zh: string;
  readonly member_count: number;
  readonly post_count: number;
  readonly essence_count: number;
  readonly active_pairing_count: number;
  readonly viewer_pairing_count: number;
  readonly steward_intercepted_7d: number;
  readonly steward_paired_7d: number;
  readonly steward_whisper_zh: string;
  readonly joined_by_me: boolean;
  readonly my_role: CircleMemberRole | null;
  readonly my_reputation_score: number | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CircleSubFilterFacet {
  readonly key: "all" | ContentModality;
  readonly label_zh: string;
  readonly count: number;
}

export interface CirclePairingPostSnippet {
  readonly post_id: string;
  readonly title: string;
  readonly body_excerpt: string;
  readonly author_handle: string;
  readonly author_display_name: string;
  readonly content_modality: ContentModality;
  readonly created_at: string;
}

export interface CirclePairingView {
  readonly pairing_id: string;
  readonly circle_id: string;
  readonly pair_score: number;
  readonly match_score_100: number;
  readonly reason_zh: string;
  readonly highlights: readonly string[];
  readonly status: "suggested" | "screening" | "connected" | "dismissed";
  readonly screening_session_id: string | null;
  readonly thread_id: string | null;
  readonly post_a: CirclePairingPostSnippet;
  readonly post_b: CirclePairingPostSnippet;
  readonly involves_me: boolean;
  readonly counterpart_post_id: string;
  readonly created_at: string;
}

export interface CircleDetailView {
  readonly circle: CircleSummaryView;
  readonly facets: readonly CircleSubFilterFacet[];
  readonly pinned_posts: readonly SocialPostView[];
  readonly stream_posts: readonly SocialPostView[];
  readonly essence_posts: readonly SocialPostView[];
  readonly pairings: readonly CirclePairingView[];
}

export interface DistributionMilestoneNotice {
  readonly milestone_id: string;
  readonly post_id: string;
  readonly kind: "consumed" | "high_value" | "essence_archived" | "circle_paired";
  readonly message_zh: string;
  readonly created_at: string;
}

export interface CreateCircleRequest {
  readonly title: string;
  readonly slug?: string;
  readonly manifesto: string;
  readonly geo_city?: string | null;
  readonly mineral_tone?: CircleMineralTone;
  readonly domain_tags?: readonly string[];
  readonly steward_rules_zh: string;
  readonly steward_display_name?: string;
}

export interface UpdateCirclePatchInput {
  readonly title?: string;
  readonly manifesto?: string;
  readonly geo_city?: string | null;
  readonly domain_tags?: readonly string[];
  readonly tags?: readonly string[];
  readonly mineral_tone?: CircleMineralTone;
  readonly steward_rules_zh?: string;
}

// ─── v1.0 Multi-Platform Cloud Sync Types ────────────────────────────────────

export interface CloudSyncUpstreamState {
  readonly configured: boolean;
  readonly upstream_url: string | null;
  readonly remote_handle: string | null;
  readonly auto_sync: boolean;
  readonly last_pulled_seq: number;
  readonly last_pushed_seq: number;
  readonly last_synced_at: string | null;
  readonly last_error: string | null;
}

export interface CloudSyncEntityCounts {
  readonly saved_messages: number;
  readonly bookmarks: number;
  readonly custom_bots: number;
  readonly tasks: number;
  readonly circles_joined: number;
}

export interface CloudSyncStatusView {
  readonly deployment_mode: "saas" | "private";
  readonly server_instance_id: string;
  readonly latest_sync_seq: number;
  readonly actor_handle: string;
  readonly upstream: CloudSyncUpstreamState;
  readonly counts: CloudSyncEntityCounts;
}

export interface CloudSyncReplicateResult {
  readonly status: CloudSyncStatusView;
  readonly pulled_items: number;
  readonly pushed_items: number;
  readonly synced_at: string;
}

export interface ConfigureCloudUpstreamInput {
  readonly upstream_url: string;
  readonly remote_handle?: string;
  readonly password?: string;
  readonly remote_token?: string;
  readonly auto_sync?: boolean;
  readonly register_if_missing?: boolean;
  readonly display_name?: string;
}

// ─── v4.9 Everyday Notebook ("我的小本本" · MEMORY.md) & User-Decided Reminders ─

export type CliIntentKind = "explicit" | "latent";

export type CliEntryTier = "todo" | "preference";

export type CliEventCategory =
  | "product_dev"
  | "business_research"
  | "fundraising_strategy"
  | "site_ops"
  | "daily_routine"
  | "general";

export type CliIntentPriority = "high" | "medium" | "low";

export type CliIntentStatus =
  | "new"
  | "active"
  | "scheduled"
  | "completed"
  | "dismissed";

export type CliMemoryCadenceKind =
  | "daily"
  | "weekdays"
  | "weekly"
  | "interval"
  | "cron";

export type CliMemoryPulseMode = "discover" | "feedback";

export type CliMemoryActivePulseStatus =
  | "idle"
  | "queued"
  | "running"
  | "completed"
  | "failed";

export type CliMemoryHubTab = "intents" | "schedule" | "memory";

export interface CliDiscoveredIntentView {
  readonly intent_id: string;
  readonly kind: CliIntentKind;
  readonly title: string;
  readonly summary: string;
  readonly evidence_note: string;
  readonly source_cli_family: string;
  readonly suggested_prompt: string;
  readonly recommended_cadence: CliMemoryCadenceKind;
  readonly recommended_run_time_local: string;
  readonly priority: CliIntentPriority;
  readonly status: CliIntentStatus;
  readonly linked_schedule_id: string | null;
  readonly entry_tier?: CliEntryTier;
  readonly event_key?: string;
  readonly event_title?: string;
  readonly event_category?: CliEventCategory;
  readonly discovered_at: string;
  readonly updated_at: string;
}

export interface CliMemoryEventGroupView {
  readonly event_key: string;
  readonly event_title: string;
  readonly event_category: CliEventCategory;
  readonly category_label_zh: string;
  readonly summary: string;
  readonly source_cli_families: readonly string[];
  readonly why_grouped_note: string;
  readonly todos: readonly CliDiscoveredIntentView[];
  readonly scheduled_todo_count: number;
  readonly completed_todo_count: number;
  readonly updated_at: string;
}

export interface CliConnectedRuntimeBotView {
  readonly bot_actor_id: string;
  readonly bot_handle: string;
  readonly display_name: string;
  readonly oar_runtime_family: OarRuntimeFamily | string;
  readonly connector_id: string;
  readonly ready: boolean;
  readonly state: string;
  readonly runtime_version?: string | null;
}

export interface CliMemoryPulseScheduleView {
  readonly schedule_id: string | null;
  readonly enabled: boolean;
  readonly cadence_kind: CliMemoryCadenceKind;
  readonly run_time_local: string;
  readonly timezone: string;
  readonly weekday: number | null;
  readonly interval_hours: number | null;
  readonly cron_expr: string | null;
  readonly preferred_cli_family: string | null;
  readonly next_run_at: string | null;
  readonly last_run_at: string | null;
}

export interface CliMemoryIntentCountsView {
  readonly total: number;
  readonly explicit_count: number;
  readonly latent_count: number;
  readonly scheduled_count: number;
  readonly event_count?: number;
  readonly todo_count?: number;
  readonly preference_count?: number;
}

export interface CliMemoryTaxonomyCountsView {
  readonly event_count: number;
  readonly todo_count: number;
  readonly preference_count: number;
}

export interface CliMemoryOverviewResponse {
  readonly auto_connect_enabled: boolean;
  readonly bootstrapped: boolean;
  readonly memory_thread_id: string | null;
  readonly memory_filename: "MEMORY.md" | "BOTCAMP_MEMORY.md" | string;
  readonly memory_file_path: string;
  readonly memory_markdown: string;
  readonly last_pulsed_at: string | null;
  readonly active_pulse_job_id: string | null;
  readonly active_pulse_status: CliMemoryActivePulseStatus;
  readonly active_pulse_cli_family?: string | null;
  readonly active_pulse_started_at?: string | null;
  readonly active_pulse_error?: string | null;
  readonly connected_clis: readonly CliConnectedRuntimeBotView[];
  readonly pulse_schedule: CliMemoryPulseScheduleView;
  readonly intents: readonly CliDiscoveredIntentView[];
  readonly events?: readonly CliMemoryEventGroupView[];
  readonly preferences?: readonly CliDiscoveredIntentView[];
  readonly counts: CliMemoryIntentCountsView;
  readonly taxonomy_counts?: CliMemoryTaxonomyCountsView;
}

export interface CliMemoryBootstrapResponse {
  readonly auto_adopted_bots: readonly (ActorView | CliConnectedRuntimeBotView)[];
  readonly pulse_enqueued: boolean;
  readonly job_id: string | null;
  readonly overview: CliMemoryOverviewResponse;
}

export interface CliMemoryPulseTriggerInput {
  readonly mode?: CliMemoryPulseMode;
  readonly feedback_text?: string;
  readonly cli_family?: string;
}

export interface CliMemoryPulseTriggerResponse {
  readonly job_id: string | null;
  readonly pulse_status: CliMemoryActivePulseStatus;
  readonly overview: CliMemoryOverviewResponse;
}

export interface CliMemorySchedulePatchInput {
  readonly enabled?: boolean;
  readonly cadence_kind?: CliMemoryCadenceKind;
  readonly run_time_local?: string;
  readonly timezone?: string;
  readonly weekday?: number | null;
  readonly interval_hours?: number | null;
  readonly cron_expr?: string | null;
  readonly preferred_cli_family?: string | null;
  readonly auto_connect_enabled?: boolean;
}

export interface CliIntentPatchInput {
  readonly status?: CliIntentStatus;
  readonly title?: string;
  readonly summary?: string;
  readonly suggested_prompt?: string;
  readonly entry_tier?: CliEntryTier | null;
  readonly event_key?: string | null;
  readonly event_title?: string | null;
  readonly event_category?: CliEventCategory | null;
  readonly sync_via_cli?: boolean;
}

export interface CliIntentScheduleInput {
  readonly cadence_kind: CliMemoryCadenceKind;
  readonly run_time_local: string;
  readonly timezone?: string;
  readonly weekday?: number | null;
  readonly interval_hours?: number | null;
  readonly cron_expr?: string | null;
  readonly cli_family?: string;
  readonly bot_handle?: string;
  readonly target_thread_id?: string;
  readonly enabled?: boolean;
}

export interface CliBatchIntentScheduleInput extends CliIntentScheduleInput {
  readonly intent_ids?: readonly string[];
  readonly kind_filter?: CliIntentKind | "all";
}

// ─── Commercial True-Demand Wedge: Public AI Gatekeeper, Scorecard & ROI ───

export type CriterionVerificationState =
  | "confirmed"
  | "inferred"
  | "unknown"
  | "contradicted";

export type LeadQualificationCriterionKey =
  | "problem_impact"
  | "delivery_fit"
  | "budget_fit"
  | "authority"
  | "timeline"
  | "next_step";

export interface LeadQualificationCriterion {
  readonly key: LeadQualificationCriterionKey;
  readonly label_zh: string;
  readonly weight: number;
  readonly state: CriterionVerificationState;
  readonly evidence_excerpt: string;
}

export interface LeadQualificationScorecard {
  readonly fit_score: number | null;
  readonly completeness_pct: number;
  readonly verified_count: number;
  readonly total_criteria_count: number;
  readonly hard_disqualifier: string | null;
  readonly original_budget_text: string | null;
  readonly fx_rate_note: string | null;
  readonly missing_questions: readonly string[];
  readonly criteria: readonly LeadQualificationCriterion[];
}

export type PublicIntakeLinkStatus = "active" | "paused" | "revoked";
export type PublicIntakeGuestContactKind = "wechat" | "email" | "phone";
export type PublicIntakePhase =
  | "collecting"
  | "ready_to_submit"
  | "polite_closed"
  | "submitted";

export type PublicIntakeTrack =
  | "consultative"
  | "vip_fast_track"
  | "paid_discovery";

export interface PublicIntakeServiceMenuItem {
  readonly id: string;
  readonly title: string;
  readonly deliverable_summary: string;
  readonly timeline_label: string;
  readonly budget_band_label: string;
}

export interface PublicIntakeBuyerDealBriefView {
  readonly captured_scope: string;
  readonly stated_budget_and_timeline: string;
  readonly matched_service_title: string;
  readonly recommended_next_steps: readonly string[];
  readonly response_sla_label: string;
}

export interface PublicIntakeLinkView {
  readonly link_id: string;
  readonly slug: string;
  readonly public_path: string;
  readonly host_actor_id: string;
  readonly source_kind: "profile" | "post";
  readonly source_post_id: string | null;
  readonly public_title: string;
  readonly public_welcome: string;
  readonly criteria_summary: string;
  readonly questions_to_ask: string;
  readonly reject_rules: string;
  readonly service_menu?: readonly PublicIntakeServiceMenuItem[];
  readonly sample_deliverable_preview?: string;
  readonly availability_label?: string;
  readonly response_sla_label?: string;
  readonly quick_prompts?: readonly string[];
  readonly referred_by_slug?: string | null;
  readonly status: PublicIntakeLinkStatus;
  readonly views_count: number;
  readonly sessions_count: number;
  readonly matched_count: number;
  readonly shielded_count: number;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface PublicIntakeGuestLandingView {
  readonly slug: string;
  readonly status: PublicIntakeLinkStatus;
  readonly host: {
    readonly display_name: string;
    readonly handle: string;
    readonly role_title: string;
    readonly avatar_emoji: string;
    readonly avatar_hue: number;
  };
  readonly assistant: {
    readonly display_name: string;
    readonly avatar_emoji: string;
    readonly avatar_hue: number;
  };
  readonly public_title: string;
  readonly public_welcome: string;
  readonly quick_prompts: readonly string[];
  readonly service_menu?: readonly PublicIntakeServiceMenuItem[];
  readonly sample_deliverable_preview?: string;
  readonly availability_label?: string;
  readonly response_sla_label?: string;
  readonly source_post_summary?: string | null;
}

export interface PublicIntakeBubbleMessage {
  readonly message_id: string;
  readonly sender_role: "guest" | "assistant";
  readonly sender_name: string;
  readonly body: string;
  readonly created_at: string;
}

export interface PublicIntakeGuestTurnResponse {
  readonly intake_session_id: string;
  readonly guest_token?: string;
  readonly messages: readonly PublicIntakeBubbleMessage[];
  readonly reply_message: PublicIntakeBubbleMessage;
  readonly intake_phase: PublicIntakePhase;
  readonly followup_remaining: number;
  readonly submitted: boolean;
}

export interface PublicIntakeGuestSubmitInput {
  readonly guest_display_name: string;
  readonly guest_org?: string;
  readonly contact_kind: PublicIntakeGuestContactKind;
  readonly contact_value: string;
  readonly final_note?: string;
  readonly intake_track?: PublicIntakeTrack;
  readonly preferred_contact_window?: string;
  readonly budget_status_note?: string;
  readonly allow_peer_overflow_referral?: boolean;
}

export interface PublicIntakeGuestSubmitResponse {
  readonly submitted: true;
  readonly receipt_id: string;
  readonly intake_session_id: string;
  readonly host_display_name: string;
  readonly plg_referral_slug: string;
  readonly buyer_brief?: PublicIntakeBuyerDealBriefView;
  readonly ready_acceptance_path?: string | null;
  readonly ready_proposal_revision?: number | null;
}

export interface PublicIntakeGuestReceiptPollView {
  readonly intake_session_id: string;
  readonly submitted: boolean;
  readonly receipt_id: string | null;
  readonly host_display_name: string;
  readonly buyer_brief: PublicIntakeBuyerDealBriefView;
  readonly ready_acceptance_path: string | null;
  readonly ready_proposal_revision: number | null;
}

export type PublicIntakeSourceChannel = "public_link" | "pasted_inquiry";

export interface PublicIntakeOwnerSessionView {
  readonly botrank?: RankReference;
  readonly intake_session_id: string;
  readonly link_id: string;
  readonly slug: string;
  readonly source_channel: PublicIntakeSourceChannel;
  readonly guest_display_name: string;
  readonly guest_org: string;
  readonly guest_contact_kind: PublicIntakeGuestContactKind | null;
  readonly guest_contact_value: string;
  readonly status: ScreeningSessionStatus;
  readonly status_label_zh: string;
  readonly match_score: number | null;
  readonly applicant_summary: string;
  readonly reason_summary: string;
  readonly qa_highlights: readonly string[];
  readonly scorecard: LeadQualificationScorecard;
  readonly messages: readonly PublicIntakeBubbleMessage[];
  readonly submitted_at: string | null;
  readonly host_action_status:
    | "unread"
    | "shortlisted"
    | "proposal_drafted"
    | "archived";
  readonly linked_proposal_task_id: string | null;
  readonly linked_thread_id: string | null;
  readonly intake_track?: PublicIntakeTrack;
  readonly preferred_contact_window?: string;
  readonly allow_peer_overflow_referral?: boolean;
  readonly continuation_path?: string | null;
  readonly round_count?: number;
  readonly is_sample?: boolean;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface PublicIntakeFunnelMetricsView {
  readonly total_views: number;
  readonly total_sessions: number;
  readonly shielded_mismatched_count: number;
  readonly high_intent_matched_count: number;
  readonly borderline_count: number;
  readonly submitted_contact_count: number;
  readonly proposals_drafted_count: number;
  readonly estimated_saved_minutes: number;
}

export interface IntakeLinksOverviewResponse {
  readonly active_link: PublicIntakeLinkView | null;
  readonly links: readonly PublicIntakeLinkView[];
  readonly funnel: PublicIntakeFunnelMetricsView;
  readonly sessions: readonly PublicIntakeOwnerSessionView[];
}

export interface UpsertIntakeLinkInput {
  readonly source_kind?: "profile" | "post";
  readonly source_post_id?: string | null;
  readonly slug?: string;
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
  readonly referred_by_slug?: string | null;
  readonly status?: PublicIntakeLinkStatus;
}

export interface CommercialCurrencyBucketView {
  readonly currency: string;
  readonly identified_budget_minor: number;
  readonly identified_deals_count: number;
  readonly quoted_total_minor: number;
  readonly quoted_deals_count: number;
  readonly client_locked_minor: number;
  readonly client_locked_deals_count: number;
  readonly pending_revision_minor: number;
  readonly pending_revision_deals_count: number;
  readonly change_orders_locked_minor?: number;
  readonly paid_verified_minor?: number;
}

export interface CommercialPipelineLedgerView {
  readonly primary_currency: string;
  readonly by_currency: readonly CommercialCurrencyBucketView[];
  readonly cny_identified_budget_minor: number;
  readonly cny_quoted_proposals_minor: number;
  readonly cny_client_locked_contracts_minor: number;
  readonly cny_change_orders_locked_minor?: number;
  readonly cny_paid_verified_minor?: number;
  readonly unpriced_qualified_inquiries_count: number;
  readonly collecting_followup_count?: number;
  readonly client_locked_deals_count: number;
  readonly amendment_awaiting_resign_count: number;
  readonly pending_change_orders_count?: number;
  readonly pending_revision_deals_count: number;
  readonly escrow_released_deals_count?: number;
  readonly active_commercial_rules_count: number;
  readonly observed_turnaround: {
    readonly inquiry_to_quote_median_minutes: number | null;
    readonly quote_to_acceptance_median_hours: number | null;
    readonly sample_size: number;
  };
}

export interface CommercialRoiSummaryView {
  readonly window_days: number;
  readonly total_inquiries: number;
  readonly external_link_inquiries: number;
  readonly pasted_inquiries: number;
  readonly intercepted_invalid_count: number;
  readonly qualified_high_intent_count: number;
  readonly borderline_review_count: number;
  readonly proposals_generated_count: number;
  readonly approved_deliverables_count: number;
  readonly client_accepted_proposals_count?: number;
  readonly estimated_saved_minutes: number;
  readonly net_released_hours: number;
  readonly hourly_rate_cny: number;
  readonly estimated_capacity_value_cny: number;
  readonly valuation_basis: "capacity_estimate";
  readonly local_cli_runs_count: number;
  readonly connected_cli_families: readonly string[];
  readonly platform_inference_markup_cny: 0;
  readonly estimated_api_cost_avoided_cny: number;
  readonly billing_mode: "byo_cli_zero_markup";
  readonly pipeline?: CommercialPipelineLedgerView;
}

export type ClientAcceptanceLinkStatus = "active" | "revoked";

export type ClientAcceptanceReceiptState =
  | "awaiting_client"
  | "accepted_current"
  | "revision_requested"
  | "stale_version";

export interface ClientAcceptanceArtifactSnapshot {
  readonly filename: string;
  readonly language: string;
  readonly content: string;
}

export interface ClientAcceptanceHistoryEntry {
  readonly event_id: string;
  readonly kind: "accepted" | "revision_requested";
  readonly revision: number;
  readonly content_sha256: string;
  readonly signer_name: string;
  readonly signer_org: string;
  readonly signer_contact: string;
  readonly note: string;
  readonly receipt_code: string | null;
  readonly selected_tier_id?: string | null;
  readonly selected_addon_ids?: readonly string[];
  readonly locked_total_minor?: number | null;
  readonly locked_delivery_weeks?: number | null;
  readonly created_at: string;
  readonly is_current_version: boolean;
}

export interface PublicClientAcceptanceLandingView {
  readonly token: string;
  readonly deal_path?: string;
  readonly task_id: string;
  readonly title: string;
  readonly host: {
    readonly display_name: string;
    readonly handle: string;
    readonly role_title: string;
    readonly avatar_emoji: string;
    readonly avatar_hue: number;
  };
  readonly current_revision: number;
  readonly current_content_sha256: string;
  readonly artifacts: readonly ClientAcceptanceArtifactSnapshot[];
  readonly acceptance_state: ClientAcceptanceReceiptState;
  readonly latest_receipt: ClientAcceptanceHistoryEntry | null;
  readonly views_count: number;
  readonly industry_template_kind?: IndustryTemplateKind;
  readonly pricing_mode?: CommercialPricingMode;
  readonly tiers?: readonly CommercialProposalTierOption[];
  readonly addons?: readonly CommercialProposalAddonOption[];
  readonly default_tier_id?: string | null;
  readonly quoted_total_minor?: number | null;
  readonly quoted_currency?: string | null;
  readonly delivery_weeks?: number | null;
  readonly payment_splits_pct?: readonly number[];
  readonly first_milestone_summary?: string | null;
  readonly kickoff_next_step_note?: string | null;
  readonly prefilled_signer?: {
    readonly signer_name: string;
    readonly signer_org: string;
    readonly signer_contact_hint: string;
  } | null;
  readonly intake_brief_summary?: string | null;
  readonly owner_referral_slug?: string | null;
  readonly max_free_revisions?: number;
  readonly post_lock_revisions_used?: number;
  readonly effective_contract_total_minor?: number | null;
  readonly paid_verified_total_minor?: number;
  readonly change_orders?: readonly CommercialChangeOrderView[];
  readonly milestones?: readonly CommercialDealMilestoneView[];
  readonly escrow_assets?: readonly CommercialEscrowAssetView[];
  readonly prior_locked_receipt?: {
    readonly revision: number;
    readonly quoted_total_minor: number | null;
    readonly quoted_currency: string | null;
    readonly receipt_code: string | null;
    readonly signed_at: string;
  } | null;
  readonly updated_at: string;
}

export interface SubmitClientAcceptanceDecisionInput {
  readonly decision: "accept_scope" | "request_revision";
  readonly expected_revision: number;
  readonly expected_content_sha256: string;
  readonly signer_name: string;
  readonly signer_org?: string;
  readonly signer_contact: string;
  readonly note?: string;
  readonly selected_tier_id?: string | null;
  readonly selected_addon_ids?: readonly string[];
}

export interface SubmitClientAcceptanceDecisionResponse {
  readonly acceptance_state: ClientAcceptanceReceiptState;
  readonly receipt: ClientAcceptanceHistoryEntry;
  readonly host_display_name: string;
  readonly current_revision: number;
  readonly current_content_sha256: string;
  readonly milestones?: readonly CommercialDealMilestoneView[];
}

export interface OwnerTaskClientAcceptanceView {
  readonly link_id: string;
  readonly token: string;
  readonly public_path: string;
  readonly deal_path?: string;
  readonly task_id: string;
  readonly status: ClientAcceptanceLinkStatus;
  readonly current_revision: number;
  readonly current_content_sha256: string;
  readonly acceptance_state: ClientAcceptanceReceiptState;
  readonly views_count: number;
  readonly latest_receipt: ClientAcceptanceHistoryEntry | null;
  readonly history: readonly ClientAcceptanceHistoryEntry[];
  readonly max_free_revisions?: number;
  readonly post_lock_revisions_used?: number;
  readonly effective_contract_total_minor?: number | null;
  readonly paid_verified_total_minor?: number;
  readonly change_orders?: readonly CommercialChangeOrderView[];
  readonly milestones?: readonly CommercialDealMilestoneView[];
  readonly escrow_assets?: readonly CommercialEscrowAssetView[];
  readonly created_at: string;
  readonly updated_at: string;
}

export interface EvaluatePastedInquiryInput {
  readonly inquiry_text: string;
  readonly intake_session_id?: string;
  readonly append_mode?: "append_round" | "replace_text";
  readonly guest_display_name?: string;
  readonly guest_org?: string;
  readonly guest_contact_value?: string;
  readonly criteria_summary?: string;
  readonly questions_to_ask?: string;
  readonly reject_rules?: string;
  readonly is_sample?: boolean;
}

export interface EvaluatePastedInquiryResponse {
  readonly session: PublicIntakeOwnerSessionView;
  readonly scorecard: LeadQualificationScorecard;
  readonly recommended_action: "draft_proposal" | "ask_followup" | "polite_decline";
  readonly suggested_followup_reply: string;
  readonly continuation_path?: string | null;
  readonly deduplicated?: boolean;
  readonly round_count?: number;
}

export interface DraftCommercialProposalInput {
  readonly screening_session_id?: string;
  readonly intake_session_id?: string;
  readonly raw_inquiry_text?: string;
  readonly client_name?: string;
  readonly deliverable_kind?: "quote_proposal" | "due_diligence_memo";
  readonly industry_template_kind?: IndustryTemplateKind;
  readonly pricing_mode?: CommercialPricingMode;
  readonly reference_asset_ids?: readonly string[];
  readonly custom_instruction?: string;
  readonly quoted_total_minor?: number | null;
  readonly quoted_currency?: string;
  readonly delivery_weeks?: number;
}

export interface DraftCommercialProposalResponse {
  readonly thread_id: string;
  readonly task_id: string;
  readonly task: WorkspaceTask;
  readonly execution_channel: "local_oar" | "builtin";
  readonly used_cli_family: string | null;
  readonly applied_memory_rules_count: number;
  readonly compilation?: TaskCommercialCompilationView;
}

// ─── Structured Commercial Policy & Deterministic Proposal Compiler ─────────

export type CommercialRuleCategory =
  | "payment_schedule"
  | "min_price_floor"
  | "delivery_duration"
  | "revision_cap"
  | "warranty_sla"
  | "tax_invoice"
  | "scope_exclusion"
  | "handover_condition";

export type CommercialRuleVisibility =
  | "client_contract_clause"
  | "internal_guardrail_only";

export interface CommercialPricingRuleView {
  readonly rule_id: string;
  readonly category: CommercialRuleCategory;
  readonly title: string;
  readonly clause_text: string;
  readonly visibility: CommercialRuleVisibility;
  readonly enabled: boolean;
  readonly effect: Readonly<Record<string, unknown>>;
  readonly source_task_id: string | null;
  readonly memory_synced: boolean;
  readonly updated_at: string;
}

export interface CommercialRulesListResponse {
  readonly rules: readonly CommercialPricingRuleView[];
  readonly memory_file_path: string;
  readonly memory_file_sha256: string | null;
  readonly memory_synced: boolean;
}

export interface UpsertCommercialRuleInput {
  readonly rule_id?: string;
  readonly category: CommercialRuleCategory;
  readonly title: string;
  readonly clause_text: string;
  readonly visibility?: CommercialRuleVisibility;
  readonly enabled?: boolean;
  readonly effect?: Readonly<Record<string, unknown>>;
  readonly source_task_id?: string | null;
}

export interface ProposalCompilationDiagnostic {
  readonly code:
    | "below_min_price_floor"
    | "unpriced_budget"
    | "hard_disqualifier_override"
    | "peer_reference_budget_anchor";
  readonly severity: "warning" | "info";
  readonly message_zh: string;
}

export interface TaskCommercialCompilationView {
  readonly task_id: string;
  readonly deliverable_kind: "quote_proposal" | "due_diligence_memo";
  readonly industry_template_kind?: IndustryTemplateKind;
  readonly pricing_mode?: CommercialPricingMode;
  readonly tiers?: readonly CommercialProposalTierOption[];
  readonly addons?: readonly CommercialProposalAddonOption[];
  readonly default_tier_id?: string | null;
  readonly domain_ir?: CommercialProposalDomainIR | null;
  readonly narrative_blocks?: readonly string[];
  readonly wbs_probe_status?: WbsProbeStatus;
  readonly quoted_total_minor: number | null;
  readonly quoted_currency: string;
  readonly delivery_weeks: number;
  readonly payment_splits_pct: readonly number[];
  readonly max_free_revisions: number;
  readonly warranty_days: number;
  readonly handover_policy: "after_100pct_payment" | "on_final_acceptance";
  readonly tax_policy_label: string;
  readonly applied_rules: readonly {
    readonly rule_id: string;
    readonly category: CommercialRuleCategory;
    readonly title: string;
    readonly effect_summary: string;
    readonly visibility: CommercialRuleVisibility;
  }[];
  readonly internal_assessment: {
    readonly fit_score: number | null;
    readonly completeness_pct: number;
    readonly hard_disqualifier: string | null;
    readonly owner_private_note: string;
    readonly host_only_pricing_intel?: CommercialHostOnlyPricingIntel | null;
  } | null;
  readonly diagnostics: readonly ProposalCompilationDiagnostic[];
}

export interface RecompileTaskProposalInput {
  readonly quoted_total_minor?: number | null;
  readonly quoted_currency?: string;
  readonly delivery_weeks?: number;
  readonly disabled_rule_ids?: readonly string[];
  readonly payment_splits_pct_override?: readonly number[];
  readonly industry_template_kind?: IndustryTemplateKind;
  readonly pricing_mode?: CommercialPricingMode;
  readonly tiers?: readonly CommercialProposalTierOption[];
  readonly addons?: readonly CommercialProposalAddonOption[];
  readonly default_tier_id?: string | null;
  readonly narrative_blocks?: readonly string[];
  readonly force_supersede_base_contract?: boolean;
}
