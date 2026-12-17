/**
 * BotCamp Multi-Platform Cloud Sync & Client-Server Contracts.
 * 100% Clean-Room universal TypeScript contracts (browser + Node safe, zero node:* imports).
 */

import type { CircleMineralTone } from "./distribution.js";

export type SyncDeploymentMode = "saas" | "private";

export interface SyncUpstreamState {
  readonly configured: boolean;
  readonly upstream_url: string | null;
  readonly remote_handle: string | null;
  readonly remote_server_instance_id?: string | null;
  readonly auto_sync: boolean;
  readonly last_pulled_seq: number;
  readonly last_pushed_seq: number;
  readonly last_synced_at: string | null;
  readonly last_error: string | null;
  readonly partial_sync_has_more?: boolean;
}

export interface SyncEntityCounts {
  readonly saved_messages: number;
  readonly bookmarks: number;
  readonly custom_bots: number;
  readonly tasks: number;
  readonly circles_joined: number;
}

export interface SyncStatusView {
  readonly deployment_mode: SyncDeploymentMode;
  readonly server_instance_id: string;
  readonly latest_sync_seq: number;
  readonly actor_handle: string;
  readonly upstream: SyncUpstreamState;
  readonly counts: SyncEntityCounts;
  readonly skipped_oversized_uploads_count?: number;
  readonly skipped_oversized_upload_ids?: readonly string[];
}

export interface SyncPreferencesItem {
  readonly display_name: string;
  readonly bio: string;
  readonly role_title: string;
  readonly avatar_hue?: number;
  readonly avatar_emoji?: string;
  readonly updated_at: string;
}

export interface SyncSavedNoteItem {
  readonly client_sync_id: string;
  readonly content_hash: string;
  readonly body: string;
  readonly message_kind?: "text" | "forward";
  readonly created_at: string;
  readonly updated_at: string;
  readonly deleted?: boolean;
  readonly deleted_at?: string | null;
}

export type SyncedSavedNoteItem = SyncSavedNoteItem;

export interface SyncBookmarkItem {
  readonly post_id: string;
  readonly author_handle?: string;
  readonly created_at?: string;
  readonly updated_at: string;
  readonly deleted?: boolean;
  readonly deleted_at?: string | null;
}

export type SyncedBookmarkItem = SyncBookmarkItem;

export type SyncBotMemoryRuleKind =
  | "must_ask"
  | "pitfall_avoid"
  | "faq_answer"
  | "praise_pattern";

export interface SyncBotMemoryRuleItem {
  readonly rule_kind: SyncBotMemoryRuleKind;
  readonly rule_text: string;
  readonly created_at: string;
}

export interface SyncDeletedBotMemoryRuleItem {
  readonly rule_kind: SyncBotMemoryRuleKind;
  readonly rule_text: string;
  readonly deleted_at: string;
}

export interface SyncBotSlashCommandItem {
  readonly cmd: string;
  readonly desc: string;
}

export interface SyncCustomBotItem {
  readonly handle: string;
  readonly display_name: string;
  readonly bio: string;
  readonly role_title: string;
  readonly avatar_emoji: string;
  readonly avatar_hue: number;
  readonly system_prompt: string;
  readonly ask_questions: string;
  readonly reject_rules: string;
  readonly slash_commands?: readonly SyncBotSlashCommandItem[];
  readonly template_id?: string | null;
  readonly memory_rules: readonly SyncBotMemoryRuleItem[];
  readonly deleted_memory_rules?: readonly SyncDeletedBotMemoryRuleItem[];
  readonly updated_at: string;
  readonly deleted?: boolean;
  readonly deleted_at?: string | null;
}

export type SyncBotPlaybookItem = SyncCustomBotItem;

export type SyncCollabExecutionMode = "single" | "compare_two" | "split_roles";

export type SyncWorkspaceTaskStatus =
  | "queued"
  | "running"
  | "waiting_approval"
  | "stop_requested"
  | "delivered"
  | "accepted"
  | "failed"
  | "stopped"
  | "verification_required";

export interface SyncTaskArtifactItem {
  readonly filename: string;
  readonly language: string;
  readonly content: string;
  readonly unified_diff: string | null;
  readonly summary: string;
  readonly revision?: number;
}

export interface SyncTaskVariantCandidateItem {
  readonly variant_id: string;
  readonly label: string;
  readonly author_bot_handle: string;
  readonly author_display_name: string;
  readonly summary: string;
  readonly filename: string;
  readonly language: string;
  readonly content: string;
}

export interface SyncTaskRevisionSnapshot {
  readonly source_revision?: number;
  readonly byline?: string;
  readonly revision: number;
  readonly summary: string;
  readonly artifacts: readonly SyncTaskArtifactItem[];
  readonly variant_candidates?: readonly SyncTaskVariantCandidateItem[];
  readonly selected_variant_id?: string | null;
  readonly updated_at: string;
}

export interface SyncTaskItem {
  readonly task_id: string;
  readonly title: string;
  readonly goal: string;
  readonly status: SyncWorkspaceTaskStatus;
  readonly revision: number;
  readonly summary: string;
  readonly assigned_bot_handle?: string | null;
  readonly collab_execution_mode?: SyncCollabExecutionMode;
  readonly artifacts: readonly SyncTaskArtifactItem[];
  readonly variant_candidates?: readonly SyncTaskVariantCandidateItem[];
  readonly selected_variant_id?: string | null;
  readonly revision_history?: readonly SyncTaskRevisionSnapshot[];
  readonly last_annotations?: readonly unknown[];
  readonly created_at?: string;
  readonly updated_at: string;
  readonly deleted?: boolean;
  readonly deleted_at?: string | null;
}

export type SyncCircleMemberRole = "founder" | "steward" | "member";

export interface SyncCircleItem {
  readonly slug: string;
  readonly title: string;
  readonly manifesto: string;
  readonly steward_rules_zh: string;
  readonly steward_custom_blacklist?: readonly string[];
  readonly mineral_tone: CircleMineralTone;
  readonly geo_city: string | null;
  readonly domain_tags?: readonly string[];
  readonly joined?: boolean;
  readonly member_changed_at?: string;
  readonly member_role?: SyncCircleMemberRole;
  readonly founder_handle?: string;
  readonly updated_at: string;
  readonly deleted?: boolean;
  readonly deleted_at?: string | null;
}

export type SyncedCircleMembershipItem = SyncCircleItem;

export interface SyncReadCursorItem {
  readonly thread_id: string;
  readonly last_read_seq: number;
  readonly updated_at?: string;
}

export interface SyncUploadItem {
  readonly upload_id: string;
  readonly filename: string;
  readonly mime_type: string;
  readonly byte_size: number;
  readonly sha256: string;
  readonly content_base64: string;
  readonly thread_id?: string | null;
  readonly created_at: string;
}

export interface SyncBookmarkedPostItem {
  readonly post_id: string;
  readonly author_handle: string;
  readonly author_display_name: string;
  readonly circle_id?: string | null;
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
  readonly created_at: string;
  readonly updated_at: string;
  readonly is_own_post?: boolean;
}

export interface SyncDeltaBundle {
  readonly preferences: SyncPreferencesItem | null;
  readonly saved_notes: readonly SyncSavedNoteItem[];
  readonly bookmarks?: readonly SyncBookmarkItem[];
  readonly custom_bots: readonly SyncCustomBotItem[];
  readonly tasks: readonly SyncTaskItem[];
  readonly circles: readonly SyncCircleItem[];
  readonly read_cursors: readonly SyncReadCursorItem[];
  readonly uploads?: readonly SyncUploadItem[];
  readonly bookmarked_posts?: readonly SyncBookmarkedPostItem[];
}

export type SyncBundle = SyncDeltaBundle;

export interface SyncPullResponse {
  readonly server_instance_id: string;
  readonly from_seq: number;
  readonly latest_seq: number;
  readonly has_more: boolean;
  readonly bundle: SyncDeltaBundle;
  readonly skipped_oversized_uploads_count?: number;
  readonly skipped_oversized_upload_ids?: readonly string[];
  readonly unreadable_uploads_count?: number;
  readonly unreadable_upload_ids?: readonly string[];
}

export interface SyncPushRequest {
  readonly client_device_id: string;
  readonly idempotency_key: string;
  readonly bundle: SyncDeltaBundle;
}

export interface SyncPushResponse {
  readonly accepted: boolean;
  readonly applied_count: number;
  readonly latest_seq: number;
}

export interface ConfigureSyncUpstreamRequest {
  readonly upstream_url: string;
  readonly remote_handle?: string;
  readonly password?: string;
  readonly remote_token?: string;
  readonly register_if_missing?: boolean;
  readonly display_name?: string;
  readonly auto_sync?: boolean;
}

export interface SyncReplicateResult {
  readonly status: SyncStatusView;
  readonly pulled_items: number;
  readonly pushed_items: number;
  readonly synced_at: string;
  readonly partial_sync_has_more?: boolean;
  readonly skipped_oversized_uploads_count?: number;
  readonly skipped_oversized_upload_ids?: readonly string[];
  readonly unreadable_uploads_count?: number;
}
