/** The row shared by feed retrieval, circle access checks and post hydration. */
export interface PostRow {
  readonly post_id: string;
  readonly author_actor_id: string;
  readonly channel_thread_id: string | null;
  readonly post_category?: string;
  readonly title: string;
  readonly body: string;
  readonly tags_json: string;
  readonly explicit_tags_json?: string | null;
  readonly artifact_json: string | null;
  readonly source_task_id: string | null;
  readonly forward_count: number;
  readonly screening_enabled?: number;
  readonly screening_bot_actor_id?: string | null;
  readonly screening_goal?: string;
  readonly screening_questions?: string;
  readonly screening_reject_rules?: string;
  readonly sanitized_template_id?: string | null;
  readonly overflow_lead_meta_json?: string | null;
  readonly edited_at?: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}
