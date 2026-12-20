import type { DatabaseSync } from "node:sqlite";
import { initA2ASchema } from "../a2a/index.js";
import { ensureGoldenPathsSchema } from "../bc-golden-paths.js";
import { normalizePlaybookRuleTextForDedup } from "./values.js";

// Startup owns this connection. All table rebuilds must restore the connection
// pragmas even if acquiring the write transaction fails.
function rebuildTable(db: DatabaseSync, rebuild: () => void, legacyRename = false): void {
  db.exec("PRAGMA foreign_keys = OFF;");
  try {
    if (legacyRename) db.exec("PRAGMA legacy_alter_table = ON;");
    db.exec("BEGIN IMMEDIATE;");
    try {
      rebuild();
      db.exec("COMMIT;");
    } catch (error) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // The original migration error is more useful if SQLite already aborted.
      }
      throw error;
    }
  } finally {
    try {
      if (legacyRename) db.exec("PRAGMA legacy_alter_table = OFF;");
    } finally {
      db.exec("PRAGMA foreign_keys = ON;");
    }
  }
}

// For CHECK changes, keep columns added by later versions, user indexes and triggers.
function widenConstraint(
  db: DatabaseSync,
  table: "platform_actors" | "runner_bot_jobs",
  temporary: string,
  create: string,
): void {
  const dependencies = db
    .prepare("SELECT sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL")
    .all(table);
  const columns = db.prepare(`PRAGMA table_info(${table})`).all()
    .map(row => `"${String(row.name).replaceAll('"', '""')}"`).join(", ");
  rebuildTable(db, () => {
    db.exec(`
      DROP TABLE IF EXISTS ${temporary};
      ${create};
      INSERT INTO ${temporary} (${columns}) SELECT ${columns} FROM ${table};
      DROP TABLE ${table};
      ALTER TABLE ${temporary} RENAME TO ${table};
    `);
    for (const dep of dependencies) db.exec(`${dep.sql};`);
    db.exec(table === "platform_actors"
      ? "CREATE INDEX IF NOT EXISTS idx_actors_owner_kind_created ON platform_actors(owner_actor_id, kind, created_at);"
      : "CREATE INDEX IF NOT EXISTS idx_runner_bot_jobs_status ON runner_bot_jobs(status, created_at ASC);");
  }, true);
}

export function initPlatformSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS platform_actors (
      actor_id TEXT PRIMARY KEY,
      handle TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('human', 'bot')),
      avatar_hue INTEGER NOT NULL DEFAULT 210,
      avatar_emoji TEXT NOT NULL DEFAULT '🙂',
      bio TEXT NOT NULL DEFAULT '',
      role_title TEXT NOT NULL DEFAULT '',
      password_hash TEXT,
      is_demo_account INTEGER NOT NULL DEFAULT 0,
      owner_actor_id TEXT REFERENCES platform_actors(actor_id),
      bot_engine TEXT CHECK (bot_engine IS NULL OR bot_engine IN ('local_oar', 'cloud_api', 'builtin')),
      oar_runtime_family TEXT CHECK (oar_runtime_family IS NULL OR length(trim(oar_runtime_family)) > 0),
      connector_id TEXT,
      cloud_provider_id TEXT,
      cloud_model TEXT,
      system_prompt TEXT NOT NULL DEFAULT '',
      default_permission_profile TEXT CHECK (default_permission_profile IS NULL OR default_permission_profile IN ('read_only_probe', 'managed_workspace')),
      slash_commands_json TEXT NOT NULL DEFAULT '[]',
      online_state TEXT NOT NULL DEFAULT 'online' CHECK (online_state IN ('online', 'offline', 'busy')),
      bot_template_id TEXT DEFAULT NULL,
      bot_ask_questions TEXT NOT NULL DEFAULT '',
      bot_reject_rules TEXT NOT NULL DEFAULT '',
      gatekeeper_enabled INTEGER NOT NULL DEFAULT 0,
      gatekeeper_bot_actor_id TEXT DEFAULT NULL,
      gatekeeper_welcome_tip TEXT NOT NULL DEFAULT '',
      gatekeeper_rules TEXT NOT NULL DEFAULT '',
      villager_spec_json TEXT DEFAULT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS platform_sessions (
      session_token TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      revoked_at TEXT,
      expires_at TEXT DEFAULT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_platform_sessions_actor ON platform_sessions(actor_id);

    CREATE TABLE IF NOT EXISTS platform_follows (
      follower_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      followee_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (follower_actor_id, followee_actor_id)
    );
    CREATE INDEX IF NOT EXISTS idx_platform_follows_followee ON platform_follows(followee_actor_id);

    CREATE TABLE IF NOT EXISTS im_draft_agents (
      owner_actor_id TEXT PRIMARY KEY REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS im_threads (
      thread_id TEXT PRIMARY KEY,
      thread_kind TEXT NOT NULL CHECK (thread_kind IN ('direct', 'group', 'channel')),
      direct_pair_key TEXT UNIQUE,
      handle TEXT UNIQUE,
      title TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      avatar_hue INTEGER NOT NULL DEFAULT 205,
      avatar_emoji TEXT NOT NULL DEFAULT '💬',
      workspace_label TEXT,
      source_project_dir TEXT DEFAULT NULL,
      is_public INTEGER NOT NULL DEFAULT 0,
      is_saved_messages INTEGER NOT NULL DEFAULT 0,
      is_screening_thread INTEGER NOT NULL DEFAULT 0,
      screening_session_id TEXT DEFAULT NULL,
      pinned_message_id TEXT DEFAULT NULL,
      bot_mode TEXT NOT NULL DEFAULT 'smart' CHECK (bot_mode IN ('smart', 'mention_only')),
      collab_mode TEXT NOT NULL DEFAULT 'off' CHECK (collab_mode IN ('off', 'auto_review')),
      reviewer_bot_handle TEXT DEFAULT NULL,
      created_by_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_message_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_im_threads_last_msg ON im_threads(last_message_at DESC);

    CREATE TABLE IF NOT EXISTS im_group_creation_requests (
      actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      client_id TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      thread_id TEXT NOT NULL UNIQUE REFERENCES im_threads(thread_id) ON DELETE CASCADE,
      PRIMARY KEY (actor_id, client_id)
    );

    CREATE TABLE IF NOT EXISTS im_members (
      thread_id TEXT NOT NULL REFERENCES im_threads(thread_id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member', 'subscriber', 'bot')),
      pinned INTEGER NOT NULL DEFAULT 0,
      muted INTEGER NOT NULL DEFAULT 0,
      last_read_seq INTEGER NOT NULL DEFAULT 0,
      joined_at TEXT NOT NULL,
      PRIMARY KEY (thread_id, actor_id)
    );
    CREATE INDEX IF NOT EXISTS idx_im_members_actor ON im_members(actor_id);

    CREATE TABLE IF NOT EXISTS im_messages (
      message_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES im_threads(thread_id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      sender_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
      sender_snapshot_json TEXT DEFAULT NULL,
      message_kind TEXT NOT NULL DEFAULT 'text' CHECK (message_kind IN ('text', 'system', 'forward', 'task_event', 'bot_stream')),
      body TEXT NOT NULL,
      reply_to_message_id TEXT REFERENCES im_messages(message_id),
      forwarded_post_id TEXT,
      forwarded_message_id TEXT REFERENCES im_messages(message_id),
      mentions_json TEXT NOT NULL DEFAULT '[]',
      commands_json TEXT NOT NULL DEFAULT '[]',
      attachments_json TEXT NOT NULL DEFAULT '[]',
      task_id TEXT,
      streaming_state TEXT NOT NULL DEFAULT 'final' CHECK (streaming_state IN ('streaming', 'final', 'error')),
      client_message_id TEXT,
      client_intent_fingerprint TEXT DEFAULT NULL,
      edited_at TEXT DEFAULT NULL,
      retracted_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (thread_id, seq),
      UNIQUE (thread_id, sender_actor_id, client_message_id)
    );
    CREATE INDEX IF NOT EXISTS idx_im_messages_thread_seq ON im_messages(thread_id, seq);

    CREATE TABLE IF NOT EXISTS im_group_quiet (
      message TEXT NOT NULL REFERENCES im_messages(message_id) ON DELETE CASCADE,
      viewer TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      PRIMARY KEY (message, viewer)
    );

    CREATE TABLE IF NOT EXISTS im_match_suggestions (
      owner TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      source TEXT NOT NULL REFERENCES im_messages(message_id) ON DELETE CASCADE,
      reply TEXT PRIMARY KEY REFERENCES im_messages(message_id) ON DELETE CASCADE,
      need TEXT NOT NULL, revised TEXT, intent TEXT,
      dismissed INTEGER NOT NULL DEFAULT 0, UNIQUE(owner,need)
    );

    CREATE TABLE IF NOT EXISTS platform_uploads (
      upload_id TEXT PRIMARY KEY,
      uploader_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
      thread_id TEXT REFERENCES im_threads(thread_id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      byte_length INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      is_image INTEGER NOT NULL DEFAULT 0,
      text_excerpt TEXT DEFAULT NULL,
      data_base64 TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_platform_uploads_thread ON platform_uploads(thread_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_platform_uploads_uploader ON platform_uploads(uploader_actor_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS im_reactions (
      message_id TEXT NOT NULL REFERENCES im_messages(message_id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      emoji TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (message_id, actor_id, emoji)
    );
    CREATE INDEX IF NOT EXISTS idx_im_reactions_msg ON im_reactions(message_id);

    CREATE TABLE IF NOT EXISTS social_posts (
      post_id TEXT PRIMARY KEY,
      author_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
      channel_thread_id TEXT REFERENCES im_threads(thread_id),
      post_category TEXT NOT NULL DEFAULT 'general',
      title TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      explicit_tags_json TEXT DEFAULT NULL,
      artifact_json TEXT,
      source_task_id TEXT,
      forward_count INTEGER NOT NULL DEFAULT 0,
      screening_enabled INTEGER NOT NULL DEFAULT 0,
      screening_bot_actor_id TEXT DEFAULT NULL,
      screening_goal TEXT NOT NULL DEFAULT '',
      screening_questions TEXT NOT NULL DEFAULT '',
      screening_reject_rules TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_social_posts_created ON social_posts(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_social_posts_author ON social_posts(author_actor_id);
    CREATE INDEX IF NOT EXISTS idx_social_posts_channel ON social_posts(channel_thread_id);

    CREATE TABLE IF NOT EXISTS social_comments (
      comment_id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL REFERENCES social_posts(post_id) ON DELETE CASCADE,
      author_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
      parent_comment_id TEXT REFERENCES social_comments(comment_id),
      body TEXT NOT NULL,
      mentions_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_social_comments_post ON social_comments(post_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS social_post_reactions (
      post_id TEXT NOT NULL REFERENCES social_posts(post_id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      emoji TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (post_id, actor_id, emoji)
    );
    CREATE INDEX IF NOT EXISTS idx_social_post_reactions_post ON social_post_reactions(post_id);

    CREATE TABLE IF NOT EXISTS social_bookmarks (
      post_id TEXT NOT NULL REFERENCES social_posts(post_id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (post_id, actor_id)
    );
    CREATE INDEX IF NOT EXISTS idx_social_bookmarks_actor ON social_bookmarks(actor_id);

    CREATE TABLE IF NOT EXISTS workspace_tasks (
      task_id TEXT PRIMARY KEY,
      thread_id TEXT REFERENCES im_threads(thread_id),
      message_id TEXT,
      title TEXT NOT NULL,
      goal TEXT NOT NULL,
      requested_by_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
      assigned_bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
      permission_profile TEXT NOT NULL DEFAULT 'managed_workspace' CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
      status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'waiting_approval', 'stop_requested', 'delivered', 'accepted', 'failed', 'stopped', 'verification_required')),
      status_label_zh TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      source_project_dir TEXT DEFAULT NULL,
      active_job_id TEXT DEFAULT NULL,
      diff_sha256 TEXT DEFAULT NULL,
      apply_status TEXT NOT NULL DEFAULT 'not_applicable' CHECK (apply_status IN ('not_applicable', 'pending_apply', 'applying', 'applied', 'conflict', 'rolled_back')),
      apply_error TEXT DEFAULT NULL,
      applied_paths_json TEXT NOT NULL DEFAULT '[]',
      applied_at TEXT DEFAULT NULL,
      summary TEXT NOT NULL DEFAULT '',
      needs_user_decision INTEGER NOT NULL DEFAULT 0,
      pending_decision_summary TEXT,
      logs_json TEXT NOT NULL DEFAULT '[]',
      previous_artifacts_json TEXT NOT NULL DEFAULT '[]',
      last_annotations_json TEXT NOT NULL DEFAULT '[]',
      deliverable_meta_json TEXT NOT NULL DEFAULT '{}',
      published_post_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_workspace_tasks_thread ON workspace_tasks(thread_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS workspace_artifacts (
      artifact_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
      revision INTEGER NOT NULL DEFAULT 1,
      filename TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'text',
      content TEXT NOT NULL,
      unified_diff TEXT,
      summary TEXT NOT NULL DEFAULT '',
      change_kind TEXT DEFAULT NULL,
      base_sha256 TEXT DEFAULT NULL,
      next_sha256 TEXT DEFAULT NULL,
      base_content TEXT DEFAULT NULL,
      content_base64 TEXT DEFAULT NULL,
      base_content_base64 TEXT DEFAULT NULL,
      base_mode INTEGER DEFAULT NULL,
      next_mode INTEGER DEFAULT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_workspace_artifacts_task ON workspace_artifacts(task_id);

    CREATE TABLE IF NOT EXISTS workspace_task_reviews (
      review_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
      revision INTEGER NOT NULL DEFAULT 1,
      delegation_depth INTEGER NOT NULL DEFAULT 1 CHECK (delegation_depth = 1),
      reviewer_bot_actor_id TEXT REFERENCES platform_actors(actor_id) ON DELETE SET NULL,
      reviewer_snapshot_json TEXT DEFAULT NULL,
      triggered_by TEXT NOT NULL CHECK (triggered_by IN ('auto_handoff', 'manual_handoff', 'dual_mention')),
      status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed', 'stopped')),
      verdict TEXT CHECK (verdict IS NULL OR verdict IN ('approved', 'changes_requested', 'comment')),
      summary TEXT NOT NULL DEFAULT '',
      instructions TEXT NOT NULL DEFAULT '',
      job_id TEXT DEFAULT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_workspace_task_reviews_task ON workspace_task_reviews(task_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS cloud_llm_providers (
      provider_id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      protocol TEXT NOT NULL CHECK (protocol IN ('openai_compatible', 'anthropic_messages')),
      base_url TEXT NOT NULL,
      default_model TEXT NOT NULL,
      api_key TEXT,
      is_builtin_template INTEGER NOT NULL DEFAULT 0,
      created_by_actor_id TEXT REFERENCES platform_actors(actor_id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cloud_llm_provider_actor_configs (
      provider_id TEXT NOT NULL REFERENCES cloud_llm_providers(provider_id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      display_name TEXT,
      protocol TEXT CHECK (protocol IS NULL OR protocol IN ('openai_compatible', 'anthropic_messages')),
      base_url TEXT,
      default_model TEXT,
      api_key TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (provider_id, actor_id)
    );

    CREATE TABLE IF NOT EXISTS runner_bot_jobs (
      job_id TEXT PRIMARY KEY,
      job_kind TEXT NOT NULL DEFAULT 'execute' CHECK (job_kind IN ('execute', 'apply_changes', 'rollback_changes', 'memory_pulse', 'commercial_wbs_probe', 'a2a_execute', 'v55_text')),
      task_id TEXT REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
      thread_id TEXT REFERENCES im_threads(thread_id) ON DELETE CASCADE,
      bot_message_id TEXT REFERENCES im_messages(message_id) ON DELETE CASCADE,
      target_comment_post_id TEXT REFERENCES social_posts(post_id) ON DELETE CASCADE,
      parent_comment_id TEXT REFERENCES social_comments(comment_id) ON DELETE SET NULL,
      bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
      bot_handle TEXT NOT NULL,
      oar_runtime_family TEXT NOT NULL CHECK (length(trim(oar_runtime_family)) > 0),
      permission_profile TEXT NOT NULL DEFAULT 'managed_workspace' CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
      prompt TEXT NOT NULL,
      source_project_dir TEXT,
      target_attempt_id TEXT DEFAULT NULL,
      expected_diff_sha256 TEXT DEFAULT NULL,
      patch_manifest_json TEXT DEFAULT NULL,
      memory_pulse_payload_json TEXT DEFAULT NULL,
      wbs_probe_payload_json TEXT DEFAULT NULL,
      input_files_json TEXT NOT NULL DEFAULT '[]',
      delegation_depth INTEGER NOT NULL DEFAULT 0,
      review_id TEXT DEFAULT NULL,
      a2a_dag_node_id TEXT DEFAULT NULL,
      a2a_trace_id TEXT DEFAULT NULL,
      a2a_span_id TEXT DEFAULT NULL,
      status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'claimed', 'running', 'stop_requested', 'stopped', 'completed', 'failed')),
      claimed_by_device_id TEXT,
      owner_actor_id TEXT DEFAULT NULL,
      target_device_id TEXT DEFAULT NULL,
      lease_epoch INTEGER NOT NULL DEFAULT 0,
      lease_expires_at TEXT DEFAULT NULL,
      terminal_action TEXT DEFAULT NULL,
      terminal_receipt_sha256 TEXT DEFAULT NULL,
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_runner_bot_jobs_status ON runner_bot_jobs(status, created_at ASC);

    CREATE TABLE IF NOT EXISTS platform_task_scoped_grants (
      grant_id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES runner_bot_jobs(job_id) ON DELETE CASCADE,
      task_id TEXT,
      thread_id TEXT,
      device_id TEXT NOT NULL,
      permission_profile TEXT NOT NULL CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
      allowed_upload_ids_json TEXT NOT NULL DEFAULT '[]',
      token_sha256 TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      revoked_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_platform_task_scoped_grants_job ON platform_task_scoped_grants(job_id);
    CREATE INDEX IF NOT EXISTS idx_platform_task_scoped_grants_hash ON platform_task_scoped_grants(token_sha256);

    CREATE TABLE IF NOT EXISTS screening_sessions (
      session_id TEXT PRIMARY KEY,
      source_kind TEXT NOT NULL CHECK (source_kind IN ('post', 'profile')),
      source_post_id TEXT REFERENCES social_posts(post_id) ON DELETE SET NULL,
      host_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
      applicant_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
      assistant_bot_actor_id TEXT REFERENCES platform_actors(actor_id) ON DELETE SET NULL,
      assistant_bot_snapshot_json TEXT DEFAULT NULL,
      auto_screening_active INTEGER NOT NULL DEFAULT 1,
      followup_count INTEGER NOT NULL DEFAULT 0,
      thread_id TEXT NOT NULL REFERENCES im_threads(thread_id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      criteria_summary TEXT NOT NULL DEFAULT '',
      reject_rules TEXT NOT NULL DEFAULT '',
      questions_to_ask TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'collecting' CHECK (status IN ('collecting', 'matched', 'borderline', 'mismatched', 'handed_off', 'declined')),
      status_label_zh TEXT NOT NULL DEFAULT 'AI 正在了解情况',
      match_score INTEGER DEFAULT NULL,
      applicant_summary TEXT NOT NULL DEFAULT '',
      reason_summary TEXT NOT NULL DEFAULT '',
      qa_highlights_json TEXT NOT NULL DEFAULT '[]',
      linked_proposal_task_id TEXT DEFAULT NULL,
      handed_off_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_screening_sessions_host ON screening_sessions(host_actor_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_screening_sessions_applicant ON screening_sessions(applicant_actor_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_screening_sessions_post ON screening_sessions(source_post_id, applicant_actor_id);
    CREATE INDEX IF NOT EXISTS idx_screening_sessions_thread ON screening_sessions(thread_id);

    CREATE TABLE IF NOT EXISTS public_intake_links (
      link_id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      host_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      source_kind TEXT NOT NULL DEFAULT 'profile' CHECK (source_kind IN ('profile', 'post')),
      source_post_id TEXT DEFAULT NULL REFERENCES social_posts(post_id) ON DELETE SET NULL,
      public_title TEXT NOT NULL DEFAULT '',
      public_welcome TEXT NOT NULL DEFAULT '',
      criteria_summary TEXT NOT NULL DEFAULT '',
      questions_to_ask TEXT NOT NULL DEFAULT '',
      reject_rules TEXT NOT NULL DEFAULT '',
      service_menu_json TEXT NOT NULL DEFAULT '[]',
      sample_deliverable_preview TEXT NOT NULL DEFAULT '',
      availability_label TEXT NOT NULL DEFAULT '',
      response_sla_label TEXT NOT NULL DEFAULT '',
      quick_prompts_json TEXT NOT NULL DEFAULT '[]',
      referred_by_slug TEXT DEFAULT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'revoked')),
      views_count INTEGER NOT NULL DEFAULT 0,
      sessions_count INTEGER NOT NULL DEFAULT 0,
      matched_count INTEGER NOT NULL DEFAULT 0,
      shielded_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_public_intake_links_host ON public_intake_links(host_actor_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_public_intake_links_slug ON public_intake_links(slug);

    CREATE TABLE IF NOT EXISTS public_intake_sessions (
      intake_session_id TEXT PRIMARY KEY,
      link_id TEXT NOT NULL,
      slug TEXT NOT NULL,
      host_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      source_channel TEXT NOT NULL DEFAULT 'public_link' CHECK (source_channel IN ('public_link', 'pasted_inquiry')),
      guest_token_sha256 TEXT NOT NULL DEFAULT '',
      guest_display_name TEXT NOT NULL DEFAULT '',
      guest_org TEXT NOT NULL DEFAULT '',
      guest_contact_kind TEXT DEFAULT NULL CHECK (guest_contact_kind IS NULL OR guest_contact_kind IN ('wechat', 'email', 'phone')),
      guest_contact_value TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'collecting' CHECK (status IN ('collecting', 'matched', 'borderline', 'mismatched', 'handed_off', 'declined')),
      match_score INTEGER DEFAULT NULL,
      applicant_summary TEXT NOT NULL DEFAULT '',
      reason_summary TEXT NOT NULL DEFAULT '',
      qa_highlights_json TEXT NOT NULL DEFAULT '[]',
      scorecard_json TEXT NOT NULL DEFAULT '{}',
      messages_json TEXT NOT NULL DEFAULT '[]',
      followup_count INTEGER NOT NULL DEFAULT 0,
      counted_matched INTEGER NOT NULL DEFAULT 0,
      counted_shielded INTEGER NOT NULL DEFAULT 0,
      submitted_at TEXT DEFAULT NULL,
      host_action_status TEXT NOT NULL DEFAULT 'unread' CHECK (host_action_status IN ('unread', 'shortlisted', 'proposal_drafted', 'archived')),
      linked_proposal_task_id TEXT DEFAULT NULL,
      linked_thread_id TEXT DEFAULT NULL,
      intake_track TEXT NOT NULL DEFAULT 'consultative' CHECK (intake_track IN ('consultative', 'vip_fast_track', 'paid_discovery')),
      preferred_contact_window TEXT NOT NULL DEFAULT '',
      budget_status_note TEXT NOT NULL DEFAULT '',
      allow_peer_overflow_referral INTEGER NOT NULL DEFAULT 0,
      continuation_token TEXT DEFAULT NULL,
      last_inquiry_sha256 TEXT DEFAULT NULL,
      round_count INTEGER NOT NULL DEFAULT 1,
      is_sample INTEGER NOT NULL DEFAULT 0,
      sample_text_sha256 TEXT DEFAULT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_public_intake_sessions_host ON public_intake_sessions(host_actor_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_public_intake_sessions_link ON public_intake_sessions(link_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_public_intake_sessions_slug ON public_intake_sessions(slug, intake_session_id);

    CREATE TABLE IF NOT EXISTS commercial_pricing_rules (
      rule_id TEXT PRIMARY KEY,
      owner_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      category TEXT NOT NULL CHECK (category IN (
        'payment_schedule',
        'min_price_floor',
        'delivery_duration',
        'revision_cap',
        'warranty_sla',
        'tax_invoice',
        'scope_exclusion',
        'handover_condition'
      )),
      title TEXT NOT NULL,
      clause_text TEXT NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'client_contract_clause' CHECK (visibility IN ('client_contract_clause', 'internal_guardrail_only')),
      enabled INTEGER NOT NULL DEFAULT 1,
      effect_json TEXT NOT NULL DEFAULT '{}',
      source_task_id TEXT DEFAULT NULL,
      memory_synced INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_commercial_pricing_rules_owner ON commercial_pricing_rules(owner_actor_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS commercial_deal_ledger (
      deal_id TEXT PRIMARY KEY,
      host_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      source_screening_session_id TEXT UNIQUE DEFAULT NULL,
      source_intake_session_id TEXT UNIQUE DEFAULT NULL,
      proposal_task_id TEXT UNIQUE DEFAULT NULL,
      is_sample INTEGER NOT NULL DEFAULT 0,
      inquiry_status TEXT NOT NULL DEFAULT 'collecting',
      identified_currency TEXT DEFAULT NULL,
      identified_budget_minor INTEGER DEFAULT NULL,
      quoted_currency TEXT DEFAULT NULL,
      quoted_total_minor INTEGER DEFAULT NULL,
      locked_accepted_revision INTEGER DEFAULT NULL,
      locked_accepted_sha256 TEXT DEFAULT NULL,
      locked_accepted_currency TEXT DEFAULT NULL,
      locked_accepted_minor INTEGER DEFAULT NULL,
      locked_accepted_receipt_code TEXT DEFAULT NULL,
      locked_accepted_at TEXT DEFAULT NULL,
      inquiry_created_at TEXT DEFAULT NULL,
      first_quoted_at TEXT DEFAULT NULL,
      first_accepted_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_commercial_deal_ledger_host ON commercial_deal_ledger(host_actor_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_commercial_deal_ledger_task ON commercial_deal_ledger(proposal_task_id);

    CREATE TABLE IF NOT EXISTS task_commercial_compilations (
      task_id TEXT PRIMARY KEY REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
      host_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      source_screening_session_id TEXT DEFAULT NULL,
      source_intake_session_id TEXT DEFAULT NULL,
      client_name TEXT NOT NULL DEFAULT '',
      contact_line TEXT NOT NULL DEFAULT '',
      applicant_summary TEXT NOT NULL DEFAULT '',
      public_scope_summary TEXT NOT NULL DEFAULT '',
      public_questions_to_ask TEXT NOT NULL DEFAULT '',
      qa_highlights_json TEXT NOT NULL DEFAULT '[]',
      deliverable_kind TEXT NOT NULL DEFAULT 'quote_proposal' CHECK (deliverable_kind IN ('quote_proposal', 'due_diligence_memo')),
      industry_template_kind TEXT NOT NULL DEFAULT 'software_ai',
      pricing_mode TEXT NOT NULL DEFAULT 'single',
      tiers_json TEXT NOT NULL DEFAULT '[]',
      addons_json TEXT NOT NULL DEFAULT '[]',
      default_tier_id TEXT DEFAULT NULL,
      domain_ir_json TEXT DEFAULT NULL,
      narrative_blocks_json TEXT NOT NULL DEFAULT '[]',
      wbs_probe_status TEXT NOT NULL DEFAULT 'none',
      quoted_total_minor INTEGER DEFAULT NULL,
      quoted_currency TEXT NOT NULL DEFAULT 'CNY',
      delivery_weeks INTEGER NOT NULL DEFAULT 4,
      payment_splits_pct_json TEXT NOT NULL DEFAULT '[50,30,20]',
      payment_splits_override_json TEXT DEFAULT NULL,
      is_sample INTEGER NOT NULL DEFAULT 0,
      max_free_revisions INTEGER NOT NULL DEFAULT 2,
      warranty_days INTEGER NOT NULL DEFAULT 14,
      handover_policy TEXT NOT NULL DEFAULT 'on_final_acceptance' CHECK (handover_policy IN ('after_100pct_payment', 'on_final_acceptance')),
      tax_policy_label TEXT NOT NULL DEFAULT '',
      disabled_rule_ids_json TEXT NOT NULL DEFAULT '[]',
      applied_rules_json TEXT NOT NULL DEFAULT '[]',
      internal_assessment_json TEXT DEFAULT NULL,
      scorecard_snapshot_json TEXT NOT NULL DEFAULT '{}',
      diagnostics_json TEXT NOT NULL DEFAULT '[]',
      first_milestone_summary TEXT DEFAULT NULL,
      kickoff_next_step_note TEXT DEFAULT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_task_commercial_compilations_host ON task_commercial_compilations(host_actor_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS task_commercial_compilation_revisions (
      task_id TEXT NOT NULL REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      industry_template_kind TEXT NOT NULL DEFAULT 'software_ai',
      pricing_mode TEXT NOT NULL DEFAULT 'single',
      tiers_json TEXT NOT NULL DEFAULT '[]',
      addons_json TEXT NOT NULL DEFAULT '[]',
      default_tier_id TEXT DEFAULT NULL,
      domain_ir_json TEXT DEFAULT NULL,
      narrative_blocks_json TEXT NOT NULL DEFAULT '[]',
      wbs_probe_status TEXT NOT NULL DEFAULT 'none',
      quoted_total_minor INTEGER DEFAULT NULL,
      quoted_currency TEXT NOT NULL DEFAULT 'CNY',
      delivery_weeks INTEGER NOT NULL DEFAULT 4,
      payment_splits_pct_json TEXT NOT NULL DEFAULT '[50,30,20]',
      payment_splits_override_json TEXT DEFAULT NULL,
      max_free_revisions INTEGER NOT NULL DEFAULT 2,
      warranty_days INTEGER NOT NULL DEFAULT 14,
      handover_policy TEXT NOT NULL DEFAULT 'on_final_acceptance' CHECK (handover_policy IN ('after_100pct_payment', 'on_final_acceptance')),
      tax_policy_label TEXT NOT NULL DEFAULT '',
      disabled_rule_ids_json TEXT NOT NULL DEFAULT '[]',
      applied_rules_json TEXT NOT NULL DEFAULT '[]',
      diagnostics_json TEXT NOT NULL DEFAULT '[]',
      first_milestone_summary TEXT DEFAULT NULL,
      kickoff_next_step_note TEXT DEFAULT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (task_id, revision)
    );

    CREATE TABLE IF NOT EXISTS client_acceptance_links (
      link_id TEXT PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      host_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      task_id TEXT NOT NULL UNIQUE REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
      views_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_client_acceptance_links_host ON client_acceptance_links(host_actor_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_client_acceptance_links_token ON client_acceptance_links(token);
    CREATE INDEX IF NOT EXISTS idx_client_acceptance_links_task ON client_acceptance_links(task_id);

    CREATE TABLE IF NOT EXISTS client_acceptance_events (
      event_id TEXT PRIMARY KEY,
      link_id TEXT NOT NULL REFERENCES client_acceptance_links(link_id) ON DELETE CASCADE,
      task_id TEXT NOT NULL REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
      host_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('accepted', 'revision_requested')),
      revision INTEGER NOT NULL,
      content_sha256 TEXT NOT NULL,
      signer_name TEXT NOT NULL DEFAULT '',
      signer_org TEXT NOT NULL DEFAULT '',
      signer_contact TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      receipt_code TEXT DEFAULT NULL,
      selected_tier_id TEXT DEFAULT NULL,
      selected_addon_ids_json TEXT NOT NULL DEFAULT '[]',
      locked_total_minor INTEGER DEFAULT NULL,
      locked_currency TEXT DEFAULT NULL,
      locked_delivery_weeks INTEGER DEFAULT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_client_acceptance_events_link ON client_acceptance_events(link_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_client_acceptance_events_task ON client_acceptance_events(task_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS commercial_reference_assets (
      asset_id TEXT PRIMARY KEY,
      owner_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      alias TEXT NOT NULL,
      local_path TEXT NOT NULL DEFAULT '',
      local_dir_hint TEXT NOT NULL DEFAULT '',
      stack_tags_json TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_commercial_reference_assets_owner ON commercial_reference_assets(owner_actor_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS commercial_change_orders (
      change_order_id TEXT PRIMARY KEY,
      change_order_code TEXT NOT NULL,
      task_id TEXT NOT NULL REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
      host_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      base_locked_revision INTEGER NOT NULL,
      base_locked_receipt_code TEXT NOT NULL,
      sequence_no INTEGER NOT NULL,
      reason_kind TEXT NOT NULL CHECK (reason_kind IN ('scope_addition', 'exceeded_free_revisions', 'schedule_expedite', 'spec_reduction')),
      title TEXT NOT NULL,
      delta_items_json TEXT NOT NULL DEFAULT '[]',
      delta_amount_minor INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'CNY',
      delta_delivery_weeks INTEGER NOT NULL DEFAULT 0,
      settlement_policy TEXT NOT NULL DEFAULT 'upfront_100pct' CHECK (settlement_policy IN ('upfront_100pct', 'split_50_50', 'append_to_final_milestone')),
      content_sha256 TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'awaiting_client' CHECK (status IN ('draft', 'awaiting_client', 'accepted_locked', 'declined', 'revoked')),
      signer_name TEXT DEFAULT NULL,
      signer_org TEXT DEFAULT NULL,
      signer_contact TEXT DEFAULT NULL,
      note TEXT DEFAULT NULL,
      receipt_code TEXT DEFAULT NULL,
      signed_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_commercial_change_orders_task ON commercial_change_orders(task_id, sequence_no ASC);
    CREATE INDEX IF NOT EXISTS idx_commercial_change_orders_host ON commercial_change_orders(host_actor_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS commercial_deal_milestones (
      milestone_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
      host_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      source_change_order_id TEXT DEFAULT NULL REFERENCES commercial_change_orders(change_order_id) ON DELETE SET NULL,
      sequence_order INTEGER NOT NULL DEFAULT 0,
      stage_code TEXT NOT NULL,
      title TEXT NOT NULL,
      deliverable_summary TEXT NOT NULL DEFAULT '',
      split_pct INTEGER DEFAULT NULL,
      amount_minor INTEGER NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'CNY',
      planned_week_range TEXT NOT NULL DEFAULT '',
      preview_note_md TEXT NOT NULL DEFAULT '',
      delivery_status TEXT NOT NULL DEFAULT 'pending' CHECK (delivery_status IN ('pending', 'in_progress', 'preview_submitted', 'client_accepted')),
      payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'client_proof_submitted', 'paid_verified')),
      payment_channel TEXT DEFAULT NULL CHECK (payment_channel IS NULL OR payment_channel IN ('offline_bank_wire', 'stripe_checkout', 'wechat_pay', 'alipay')),
      payment_reference TEXT DEFAULT NULL,
      client_accepted_at TEXT DEFAULT NULL,
      client_acceptance_receipt_code TEXT DEFAULT NULL,
      paid_verified_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_commercial_deal_milestones_task ON commercial_deal_milestones(task_id, sequence_order ASC, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_commercial_deal_milestones_host ON commercial_deal_milestones(host_actor_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS commercial_escrow_assets (
      asset_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
      host_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      milestone_id TEXT DEFAULT NULL REFERENCES commercial_deal_milestones(milestone_id) ON DELETE SET NULL,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      byte_size INTEGER NOT NULL DEFAULT 0,
      blob_sha256 TEXT NOT NULL,
      content_text TEXT DEFAULT NULL,
      content_base64 TEXT DEFAULT NULL,
      file_manifest_preview_json TEXT NOT NULL DEFAULT '[]',
      unlock_policy TEXT NOT NULL DEFAULT 'after_100pct_payment' CHECK (unlock_policy IN ('after_100pct_payment', 'after_linked_milestone_paid', 'on_final_acceptance', 'manual_host_release')),
      unlocked_at TEXT DEFAULT NULL,
      handover_certificate_code TEXT DEFAULT NULL,
      download_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_commercial_escrow_assets_task ON commercial_escrow_assets(task_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS platform_onboarding_progress (
      actor_id TEXT PRIMARY KEY REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      guide_thread_id TEXT REFERENCES im_threads(thread_id) ON DELETE SET NULL,
      step1_demo_done INTEGER NOT NULL DEFAULT 0,
      step2_bot_adopted INTEGER NOT NULL DEFAULT 0,
      step3_post_published INTEGER NOT NULL DEFAULT 0,
      adopted_bot_handle TEXT DEFAULT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS platform_camp_harvests (
      harvest_id TEXT PRIMARY KEY,
      owner_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
      harvest_kind TEXT NOT NULL CHECK (harvest_kind IN ('matched_candidate', 'screened_guard', 'task_artifact', 'collab_review', 'camp_patrol')),
      badge_emoji TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      reward_leaves INTEGER NOT NULL DEFAULT 10,
      source_screening_session_id TEXT DEFAULT NULL,
      source_task_id TEXT DEFAULT NULL,
      source_task_revision INTEGER DEFAULT NULL,
      source_thread_id TEXT DEFAULT NULL,
      collected_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_camp_harvests_owner ON platform_camp_harvests(owner_actor_id, collected_at, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_camp_harvests_screening ON platform_camp_harvests(source_screening_session_id, harvest_kind);
    CREATE INDEX IF NOT EXISTS idx_camp_harvests_task ON platform_camp_harvests(source_task_id, harvest_kind);

    CREATE TABLE IF NOT EXISTS platform_camp_prosperity (
      actor_id TEXT PRIMARY KEY REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      leaves_points INTEGER NOT NULL DEFAULT 0,
      harvested_count INTEGER NOT NULL DEFAULT 0,
      last_briefing_date_key TEXT DEFAULT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS platform_bot_memories (
      memory_id TEXT PRIMARY KEY,
      bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      owner_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      rule_kind TEXT NOT NULL CHECK (rule_kind IN ('must_ask', 'pitfall_avoid', 'faq_answer', 'praise_pattern')),
      rule_text TEXT NOT NULL,
      normalized_rule_text TEXT DEFAULT NULL,
      source_session_id TEXT DEFAULT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_memories_bot ON platform_bot_memories(bot_actor_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_bot_memories_owner ON platform_bot_memories(owner_actor_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS platform_meta (
      meta_key TEXT PRIMARY KEY,
      meta_value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS platform_camp_escalations (
      escalation_id TEXT PRIMARY KEY,
      owner_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      visitor_name TEXT NOT NULL,
      question_text TEXT NOT NULL,
      options_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'resolved')),
      chosen_answer TEXT DEFAULT NULL,
      source_thread_id TEXT DEFAULT NULL,
      created_at TEXT NOT NULL,
      resolved_at TEXT DEFAULT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_camp_escalations_owner ON platform_camp_escalations(owner_actor_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_camp_escalations_bot ON platform_camp_escalations(bot_actor_id, status, created_at DESC);
  `);

  const ensureColumns = (
    tableName: string,
    additions: readonly { readonly name: string; readonly definition: string }[],
  ): void => {
    const existingCols = db
      .prepare(`PRAGMA table_info(${tableName})`)
      .all() as { readonly name: string }[];
    const names = new Set(existingCols.map((c) => c.name));
    for (const col of additions) {
      if (!names.has(col.name)) {
        db.exec(
          `ALTER TABLE ${tableName} ADD COLUMN ${col.name} ${col.definition};`,
        );
      }
    }
  };

  // Lossless idempotent column upgrades across v0.8 -> v0.9 -> v1.0 -> v1.1 SQLite DBs
  ensureColumns("platform_actors", [
    { name: "cloud_model", definition: "TEXT" },
    { name: "bot_template_id", definition: "TEXT DEFAULT NULL" },
    { name: "bot_ask_questions", definition: "TEXT NOT NULL DEFAULT ''" },
    { name: "bot_reject_rules", definition: "TEXT NOT NULL DEFAULT ''" },
    { name: "gatekeeper_enabled", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "gatekeeper_bot_actor_id", definition: "TEXT DEFAULT NULL" },
    { name: "gatekeeper_welcome_tip", definition: "TEXT NOT NULL DEFAULT ''" },
    { name: "gatekeeper_rules", definition: "TEXT NOT NULL DEFAULT ''" },
    { name: "villager_spec_json", definition: "TEXT DEFAULT NULL" },
    { name: "a2a_card_visibility", definition: "TEXT NOT NULL DEFAULT 'auto'" },
  ]);
  ensureColumns("social_posts", [
    { name: "post_category", definition: "TEXT NOT NULL DEFAULT 'general'" },
    { name: "screening_enabled", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "screening_bot_actor_id", definition: "TEXT DEFAULT NULL" },
    { name: "screening_goal", definition: "TEXT NOT NULL DEFAULT ''" },
    { name: "screening_questions", definition: "TEXT NOT NULL DEFAULT ''" },
    { name: "screening_reject_rules", definition: "TEXT NOT NULL DEFAULT ''" },
    { name: "sanitized_template_id", definition: "TEXT DEFAULT NULL" },
    { name: "overflow_lead_meta_json", definition: "TEXT DEFAULT NULL" },
    { name: "edited_at", definition: "TEXT DEFAULT NULL" },
  ]);
  ensureColumns("im_threads", [
    { name: "bot_mode", definition: "TEXT NOT NULL DEFAULT 'smart'" },
    { name: "source_project_dir", definition: "TEXT DEFAULT NULL" },
    { name: "collab_mode", definition: "TEXT NOT NULL DEFAULT 'off'" },
    { name: "reviewer_bot_handle", definition: "TEXT DEFAULT NULL" },
    { name: "is_saved_messages", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "is_screening_thread", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "screening_session_id", definition: "TEXT DEFAULT NULL" },
    { name: "pinned_message_id", definition: "TEXT DEFAULT NULL" },
  ]);
  ensureColumns("im_messages", [
    { name: "marked_revision", definition: "INTEGER DEFAULT NULL" },
    { name: "review_target_json", definition: "TEXT DEFAULT NULL" },
    { name: "draft_activity_json", definition: "TEXT DEFAULT NULL" },
    { name: "edited_at", definition: "TEXT DEFAULT NULL" },
    { name: "retracted_at", definition: "TEXT DEFAULT NULL" },
    { name: "client_intent_fingerprint", definition: "TEXT DEFAULT NULL" },
  ]);
  ensureColumns("workspace_tasks", [
    { name: "final_revision", definition: "INTEGER DEFAULT NULL" },
    { name: "revision", definition: "INTEGER NOT NULL DEFAULT 1" },
    { name: "source_project_dir", definition: "TEXT DEFAULT NULL" },
    { name: "active_job_id", definition: "TEXT DEFAULT NULL" },
    { name: "diff_sha256", definition: "TEXT DEFAULT NULL" },
    { name: "apply_status", definition: "TEXT NOT NULL DEFAULT 'not_applicable'" },
    { name: "apply_error", definition: "TEXT DEFAULT NULL" },
    { name: "applied_paths_json", definition: "TEXT NOT NULL DEFAULT '[]'" },
    { name: "applied_at", definition: "TEXT DEFAULT NULL" },
  ]);
  ensureColumns("workspace_artifacts", [
    { name: "revision", definition: "INTEGER NOT NULL DEFAULT 1" },
    { name: "change_kind", definition: "TEXT DEFAULT NULL" },
    { name: "base_sha256", definition: "TEXT DEFAULT NULL" },
    { name: "next_sha256", definition: "TEXT DEFAULT NULL" },
    { name: "base_content", definition: "TEXT DEFAULT NULL" },
    { name: "content_base64", definition: "TEXT DEFAULT NULL" },
    { name: "base_content_base64", definition: "TEXT DEFAULT NULL" },
    { name: "base_mode", definition: "INTEGER DEFAULT NULL" },
    { name: "next_mode", definition: "INTEGER DEFAULT NULL" },
  ]);
  ensureColumns("runner_bot_jobs", [
    { name: "job_kind", definition: "TEXT NOT NULL DEFAULT 'execute'" },
    { name: "target_attempt_id", definition: "TEXT DEFAULT NULL" },
    { name: "expected_diff_sha256", definition: "TEXT DEFAULT NULL" },
    { name: "patch_manifest_json", definition: "TEXT DEFAULT NULL" },
    { name: "memory_pulse_payload_json", definition: "TEXT DEFAULT NULL" },
    { name: "wbs_probe_payload_json", definition: "TEXT DEFAULT NULL" },
    { name: "input_files_json", definition: "TEXT NOT NULL DEFAULT '[]'" },
    { name: "delegation_depth", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "review_id", definition: "TEXT DEFAULT NULL" },
    { name: "a2a_dag_node_id", definition: "TEXT DEFAULT NULL" },
    { name: "a2a_trace_id", definition: "TEXT DEFAULT NULL" },
    { name: "a2a_span_id", definition: "TEXT DEFAULT NULL" },
    { name: "lease_epoch", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "lease_expires_at", definition: "TEXT DEFAULT NULL" },
    { name: "terminal_action", definition: "TEXT DEFAULT NULL" },
    { name: "terminal_receipt_sha256", definition: "TEXT DEFAULT NULL" },
  ]);
  ensureColumns("platform_camp_prosperity", [
    { name: "last_briefing_date_key", definition: "TEXT DEFAULT NULL" },
  ]);

  // Losslessly relax pre-v0.9 / pre-BC06 CHECK constraints on `workspace_tasks.status`
  // (adds 'stopped', 'stop_requested', 'verification_required')
  const wtSchema = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'workspace_tasks'",
    )
    .get() as { readonly sql?: string } | undefined;
  if (
    wtSchema?.sql &&
    /CHECK\s*\([^)]*status\s+IN\s*\(/i.test(wtSchema.sql) &&
    (!wtSchema.sql.includes("'stopped'") ||
      !wtSchema.sql.includes("'stop_requested'") ||
      !wtSchema.sql.includes("'verification_required'"))
  ) {
    rebuildTable(db, () => {
      db.exec(`
        CREATE TABLE workspace_tasks__v09_mig (
          task_id TEXT PRIMARY KEY,
          thread_id TEXT REFERENCES im_threads(thread_id),
          message_id TEXT,
          title TEXT NOT NULL,
          goal TEXT NOT NULL,
          requested_by_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
          assigned_bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
          permission_profile TEXT NOT NULL DEFAULT 'managed_workspace' CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
          status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'waiting_approval', 'stop_requested', 'delivered', 'accepted', 'failed', 'stopped', 'verification_required')),
          status_label_zh TEXT NOT NULL,
          revision INTEGER NOT NULL DEFAULT 1,
          source_project_dir TEXT DEFAULT NULL,
          active_job_id TEXT DEFAULT NULL,
          diff_sha256 TEXT DEFAULT NULL,
          apply_status TEXT NOT NULL DEFAULT 'not_applicable' CHECK (apply_status IN ('not_applicable', 'pending_apply', 'applying', 'applied', 'conflict', 'rolled_back')),
          apply_error TEXT DEFAULT NULL,
          applied_paths_json TEXT NOT NULL DEFAULT '[]',
          applied_at TEXT DEFAULT NULL,
          summary TEXT NOT NULL DEFAULT '',
          needs_user_decision INTEGER NOT NULL DEFAULT 0,
          pending_decision_summary TEXT,
          logs_json TEXT NOT NULL DEFAULT '[]',
          published_post_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO workspace_tasks__v09_mig (
          task_id, thread_id, message_id, title, goal,
          requested_by_actor_id, assigned_bot_actor_id, permission_profile,
          status, status_label_zh, revision, source_project_dir, active_job_id,
          diff_sha256, apply_status, apply_error, applied_paths_json, applied_at,
          summary, needs_user_decision, pending_decision_summary, logs_json,
          published_post_id, created_at, updated_at
        )
        SELECT
          task_id, thread_id, message_id, title, goal,
          requested_by_actor_id, assigned_bot_actor_id, permission_profile,
          status, status_label_zh, revision, source_project_dir, active_job_id,
          diff_sha256, apply_status, apply_error, applied_paths_json, applied_at,
          summary, needs_user_decision, pending_decision_summary, logs_json,
          published_post_id, created_at, updated_at
        FROM workspace_tasks;
        DROP TABLE workspace_tasks;
        ALTER TABLE workspace_tasks__v09_mig RENAME TO workspace_tasks;
        CREATE INDEX IF NOT EXISTS idx_workspace_tasks_thread ON workspace_tasks(thread_id, updated_at DESC);
      `);
    });
  }

  // Losslessly relax pre-v0.9 CHECK constraints on `runner_bot_jobs.status` (adds 'stop_requested' & 'stopped')
  const rjSchema = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'runner_bot_jobs'",
    )
    .get() as { readonly sql?: string } | undefined;
  if (
    rjSchema?.sql &&
    /CHECK\s*\([^)]*status\s+IN\s*\(/i.test(rjSchema.sql) &&
    (!rjSchema.sql.includes("'stop_requested'") || !rjSchema.sql.includes("'stopped'"))
  ) {
    rebuildTable(db, () => {
      db.exec(`
        CREATE TABLE runner_bot_jobs__v09_mig (
          job_id TEXT PRIMARY KEY,
          job_kind TEXT NOT NULL DEFAULT 'execute' CHECK (job_kind IN ('execute', 'apply_changes', 'rollback_changes', 'memory_pulse')),
          task_id TEXT REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
          thread_id TEXT REFERENCES im_threads(thread_id) ON DELETE CASCADE,
          bot_message_id TEXT REFERENCES im_messages(message_id) ON DELETE CASCADE,
          target_comment_post_id TEXT REFERENCES social_posts(post_id) ON DELETE CASCADE,
          parent_comment_id TEXT REFERENCES social_comments(comment_id) ON DELETE SET NULL,
          bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
          bot_handle TEXT NOT NULL,
          oar_runtime_family TEXT NOT NULL CHECK (length(trim(oar_runtime_family)) > 0),
          permission_profile TEXT NOT NULL DEFAULT 'managed_workspace' CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
          prompt TEXT NOT NULL,
          source_project_dir TEXT,
          target_attempt_id TEXT DEFAULT NULL,
          expected_diff_sha256 TEXT DEFAULT NULL,
          patch_manifest_json TEXT DEFAULT NULL,
          input_files_json TEXT NOT NULL DEFAULT '[]',
          delegation_depth INTEGER NOT NULL DEFAULT 0,
          review_id TEXT DEFAULT NULL,
          status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'claimed', 'running', 'stop_requested', 'stopped', 'completed', 'failed')),
          claimed_by_device_id TEXT,
          lease_epoch INTEGER NOT NULL DEFAULT 0,
          lease_expires_at TEXT DEFAULT NULL,
          terminal_action TEXT DEFAULT NULL,
          terminal_receipt_sha256 TEXT DEFAULT NULL,
          error_message TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO runner_bot_jobs__v09_mig (
          job_id, job_kind, task_id, thread_id, bot_message_id,
          target_comment_post_id, parent_comment_id, bot_actor_id, bot_handle,
          oar_runtime_family, permission_profile, prompt, source_project_dir,
          target_attempt_id, expected_diff_sha256, patch_manifest_json,
          input_files_json, delegation_depth, review_id,
          status, claimed_by_device_id, lease_epoch, lease_expires_at,
          terminal_action, terminal_receipt_sha256, error_message, created_at, updated_at
        )
        SELECT
          job_id, job_kind, task_id, thread_id, bot_message_id,
          target_comment_post_id, parent_comment_id, bot_actor_id, bot_handle,
          oar_runtime_family, permission_profile, prompt, source_project_dir,
          target_attempt_id, expected_diff_sha256, patch_manifest_json,
          input_files_json, delegation_depth, review_id,
          status, claimed_by_device_id, COALESCE(lease_epoch, 0), lease_expires_at,
          terminal_action, terminal_receipt_sha256, error_message, created_at, updated_at
        FROM runner_bot_jobs;
        DROP TABLE runner_bot_jobs;
        ALTER TABLE runner_bot_jobs__v09_mig RENAME TO runner_bot_jobs;
        CREATE INDEX IF NOT EXISTS idx_runner_bot_jobs_status ON runner_bot_jobs(status, created_at ASC);
      `);
    });
  }

  // Losslessly widen legacy 3-runtime `oar_runtime_family IN ('antigravity', 'claude', 'codex')` CHECK constraints
  // on existing `platform_actors` and `runner_bot_jobs` SQLite tables so all 18 mainstream Agent CLIs can be stored.
  for (const tableName of ["platform_actors", "runner_bot_jobs"] as const) {
    const tblSchema = db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(tableName) as { readonly sql?: string } | undefined;
    if (
      tblSchema?.sql &&
      /oar_runtime_family[^,\n)]*IN\s*\(\s*'antigravity'\s*,\s*'claude'\s*,\s*'codex'\s*\)/i.test(
        tblSchema.sql,
      )
    ) {
      const migName = `${tableName}__v15_oar_mig`;
      const rewrittenCreateSql = tblSchema.sql
        .replace(
          new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?["'\`]?${tableName}["'\`]?`, "i"),
          `CREATE TABLE ${migName}`,
        )
        .replace(
          /oar_runtime_family\s+IN\s*\(\s*'antigravity'\s*,\s*'claude'\s*,\s*'codex'\s*\)/gi,
          "length(trim(oar_runtime_family)) > 0",
        );
      widenConstraint(db, tableName, migName, rewrittenCreateSql);
    }
  }

  // Preserve existing jobs and grants when widening the Runner job kind constraint.
  const rjJobKindSchema = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'runner_bot_jobs'",
    )
    .get() as { readonly sql?: string } | undefined;
  if (
    rjJobKindSchema?.sql &&
    /job_kind[^,\n)]*IN\s*\(/i.test(rjJobKindSchema.sql) &&
    (!rjJobKindSchema.sql.includes("'memory_pulse'") ||
      !rjJobKindSchema.sql.includes("'commercial_wbs_probe'") ||
      !rjJobKindSchema.sql.includes("'a2a_execute'") ||
      !rjJobKindSchema.sql.includes("'v55_text'"))
  ) {
    const migName = "runner_bot_jobs__v54_a2a_mig";
    const renamedSql = rjJobKindSchema.sql.replace(
      /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?runner_bot_jobs["'`]?/i,
      `CREATE TABLE ${migName}`,
    );
    const finalCreateSql = renamedSql.replace(
      /job_kind\s+IN\s*\([^)]*\)/gi,
      "job_kind IN ('execute', 'apply_changes', 'rollback_changes', 'memory_pulse', 'commercial_wbs_probe', 'a2a_execute', 'v55_text')",
    );
    widenConstraint(db, "runner_bot_jobs", migName, finalCreateSql);
  }

  ensureColumns("platform_uploads", [
    { name: "storage_mode", definition: "TEXT NOT NULL DEFAULT 'inline_base64'" },
    { name: "blob_relpath", definition: "TEXT DEFAULT NULL" },
  ]);
  ensureColumns("platform_sessions", [
    { name: "expires_at", definition: "TEXT DEFAULT NULL" },
  ]);
  ensureColumns("workspace_tasks", [
    { name: "previous_artifacts_json", definition: "TEXT NOT NULL DEFAULT '[]'" },
    { name: "last_annotations_json", definition: "TEXT NOT NULL DEFAULT '[]'" },
    { name: "deliverable_meta_json", definition: "TEXT NOT NULL DEFAULT '{}'" },
  ]);
  ensureColumns("platform_camp_harvests", [
    { name: "source_task_revision", definition: "INTEGER DEFAULT NULL" },
  ]);
  // Migrate legacy `workspace_task_reviews` so `reviewer_bot_actor_id` is nullable (ON DELETE SET NULL)
  // and preserves `reviewer_snapshot_json` audit records even after a custom reviewer Bot is deleted.
  const reviewColInfo = db
    .prepare("PRAGMA table_info(workspace_task_reviews)")
    .all() as { readonly name: string; readonly notnull: number }[];
  const reviewerCol = reviewColInfo.find(
    (c) => c.name === "reviewer_bot_actor_id",
  );
  const hasReviewerSnapshotCol = reviewColInfo.some(
    (c) => c.name === "reviewer_snapshot_json",
  );
  if (reviewerCol && reviewerCol.notnull === 1) {
    rebuildTable(db, () => {
      db.exec(`
        CREATE TABLE workspace_task_reviews__audit_mig (
          review_id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
          revision INTEGER NOT NULL DEFAULT 1,
          delegation_depth INTEGER NOT NULL DEFAULT 1 CHECK (delegation_depth = 1),
          reviewer_bot_actor_id TEXT REFERENCES platform_actors(actor_id) ON DELETE SET NULL,
          reviewer_snapshot_json TEXT DEFAULT NULL,
          triggered_by TEXT NOT NULL CHECK (triggered_by IN ('auto_handoff', 'manual_handoff', 'dual_mention')),
          status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed', 'stopped')),
          verdict TEXT CHECK (verdict IS NULL OR verdict IN ('approved', 'changes_requested', 'comment')),
          summary TEXT NOT NULL DEFAULT '',
          instructions TEXT NOT NULL DEFAULT '',
          job_id TEXT DEFAULT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO workspace_task_reviews__audit_mig (
          review_id, task_id, revision, delegation_depth, reviewer_bot_actor_id,
          reviewer_snapshot_json, triggered_by, status, verdict, summary,
          instructions, job_id, created_at, updated_at
        )
        SELECT
          review_id, task_id, revision, delegation_depth, reviewer_bot_actor_id,
          ${hasReviewerSnapshotCol ? "reviewer_snapshot_json" : "NULL"},
          triggered_by, status, verdict, summary,
          instructions, job_id, created_at, updated_at
        FROM workspace_task_reviews;
        DROP TABLE workspace_task_reviews;
        ALTER TABLE workspace_task_reviews__audit_mig RENAME TO workspace_task_reviews;
        CREATE INDEX IF NOT EXISTS idx_workspace_task_reviews_task ON workspace_task_reviews(task_id, created_at ASC);
      `);
    });
  } else if (!hasReviewerSnapshotCol) {
    ensureColumns("workspace_task_reviews", [
      { name: "reviewer_snapshot_json", definition: "TEXT DEFAULT NULL" },
    ]);
  }
  ensureColumns("runner_bot_jobs", [
    { name: "owner_actor_id", definition: "TEXT DEFAULT NULL" },
    { name: "target_device_id", definition: "TEXT DEFAULT NULL" },
    { name: "terminal_action", definition: "TEXT DEFAULT NULL" },
    { name: "terminal_receipt_sha256", definition: "TEXT DEFAULT NULL" },
    { name: "memory_pulse_payload_json", definition: "TEXT DEFAULT NULL" },
    { name: "wbs_probe_payload_json", definition: "TEXT DEFAULT NULL" },
    { name: "a2a_dag_node_id", definition: "TEXT DEFAULT NULL" },
    { name: "a2a_trace_id", definition: "TEXT DEFAULT NULL" },
    { name: "a2a_span_id", definition: "TEXT DEFAULT NULL" },
  ]);
  ensureColumns("screening_sessions", [
    { name: "linked_proposal_task_id", definition: "TEXT DEFAULT NULL" },
  ]);
  ensureColumns("public_intake_links", [
    { name: "service_menu_json", definition: "TEXT NOT NULL DEFAULT '[]'" },
    { name: "sample_deliverable_preview", definition: "TEXT NOT NULL DEFAULT ''" },
    { name: "availability_label", definition: "TEXT NOT NULL DEFAULT ''" },
    { name: "response_sla_label", definition: "TEXT NOT NULL DEFAULT ''" },
    { name: "quick_prompts_json", definition: "TEXT NOT NULL DEFAULT '[]'" },
    { name: "referred_by_slug", definition: "TEXT DEFAULT NULL" },
  ]);
  ensureColumns("public_intake_sessions", [
    { name: "intake_track", definition: "TEXT NOT NULL DEFAULT 'consultative'" },
    { name: "preferred_contact_window", definition: "TEXT NOT NULL DEFAULT ''" },
    { name: "budget_status_note", definition: "TEXT NOT NULL DEFAULT ''" },
    { name: "allow_peer_overflow_referral", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "continuation_token", definition: "TEXT DEFAULT NULL" },
    { name: "last_inquiry_sha256", definition: "TEXT DEFAULT NULL" },
    { name: "round_count", definition: "INTEGER NOT NULL DEFAULT 1" },
    { name: "is_sample", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "sample_text_sha256", definition: "TEXT DEFAULT NULL" },
  ]);
  ensureColumns("task_commercial_compilations", [
    { name: "public_questions_to_ask", definition: "TEXT NOT NULL DEFAULT ''" },
    { name: "payment_splits_override_json", definition: "TEXT DEFAULT NULL" },
    { name: "is_sample", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "industry_template_kind", definition: "TEXT NOT NULL DEFAULT 'software_ai'" },
    { name: "pricing_mode", definition: "TEXT NOT NULL DEFAULT 'single'" },
    { name: "tiers_json", definition: "TEXT NOT NULL DEFAULT '[]'" },
    { name: "addons_json", definition: "TEXT NOT NULL DEFAULT '[]'" },
    { name: "default_tier_id", definition: "TEXT DEFAULT NULL" },
    { name: "domain_ir_json", definition: "TEXT DEFAULT NULL" },
    { name: "narrative_blocks_json", definition: "TEXT NOT NULL DEFAULT '[]'" },
    { name: "wbs_probe_status", definition: "TEXT NOT NULL DEFAULT 'none'" },
  ]);
  ensureColumns("task_commercial_compilation_revisions", [
    { name: "industry_template_kind", definition: "TEXT NOT NULL DEFAULT 'software_ai'" },
    { name: "pricing_mode", definition: "TEXT NOT NULL DEFAULT 'single'" },
    { name: "tiers_json", definition: "TEXT NOT NULL DEFAULT '[]'" },
    { name: "addons_json", definition: "TEXT NOT NULL DEFAULT '[]'" },
    { name: "default_tier_id", definition: "TEXT DEFAULT NULL" },
    { name: "domain_ir_json", definition: "TEXT DEFAULT NULL" },
    { name: "narrative_blocks_json", definition: "TEXT NOT NULL DEFAULT '[]'" },
    { name: "wbs_probe_status", definition: "TEXT NOT NULL DEFAULT 'none'" },
  ]);
  ensureColumns("client_acceptance_events", [
    { name: "selected_tier_id", definition: "TEXT DEFAULT NULL" },
    { name: "selected_addon_ids_json", definition: "TEXT NOT NULL DEFAULT '[]'" },
    { name: "locked_total_minor", definition: "INTEGER DEFAULT NULL" },
    { name: "locked_currency", definition: "TEXT DEFAULT NULL" },
    { name: "locked_delivery_weeks", definition: "INTEGER DEFAULT NULL" },
  ]);
  db.exec(`
    UPDATE client_acceptance_events
    SET locked_currency = COALESCE(
      (
        SELECT r.quoted_currency
        FROM task_commercial_compilation_revisions r
        WHERE r.task_id = client_acceptance_events.task_id
          AND r.revision = client_acceptance_events.revision
        LIMIT 1
      ),
      (
        SELECT COALESCE(d.locked_accepted_currency, d.quoted_currency)
        FROM commercial_deal_ledger d
        WHERE d.proposal_task_id = client_acceptance_events.task_id
        LIMIT 1
      ),
      (
        SELECT c.quoted_currency
        FROM task_commercial_compilations c
        WHERE c.task_id = client_acceptance_events.task_id
        LIMIT 1
      )
    )
    WHERE kind = 'accepted' AND locked_currency IS NULL;
  `);
  const hasCliStateTable =
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'platform_cli_memory_state'",
      )
      .get() !== undefined;
  if (hasCliStateTable) {
    ensureColumns("platform_cli_memory_state", [
      {
        name: "commercial_rules_memory_synced",
        definition: "INTEGER NOT NULL DEFAULT 1",
      },
    ]);
  }
  // Backfill legacy pre-migration `task_commercial_compilations` rows for `is_sample` and `payment_splits_override_json`
  // preserving exact saved deal payment splits unconditionally across schema upgrades!
  db.exec(`
    UPDATE task_commercial_compilations
    SET is_sample = 1
    WHERE COALESCE(is_sample, 0) = 0
      AND (
        source_intake_session_id IN (
          SELECT intake_session_id FROM public_intake_sessions WHERE COALESCE(is_sample, 0) = 1
        )
        OR task_id IN (
          SELECT proposal_task_id FROM commercial_deal_ledger WHERE is_sample = 1 AND proposal_task_id IS NOT NULL
        )
      );
    UPDATE task_commercial_compilations
    SET payment_splits_override_json = payment_splits_pct_json
    WHERE payment_splits_override_json IS NULL;
  `);
  ensureGoldenPathsSchema(db);
  ensureColumns("platform_paired_device_credentials", [
    { name: "revoked_at", definition: "TEXT DEFAULT NULL" },
    { name: "last_seen_at", definition: "TEXT DEFAULT NULL" },
  ]);
  ensureColumns("platform_bot_schedules", [
    { name: "cron_expr", definition: "TEXT DEFAULT NULL" },
    { name: "interval_minutes", definition: "INTEGER DEFAULT NULL" },
    { name: "next_run_at", definition: "TEXT DEFAULT NULL" },
  ]);
  ensureColumns("social_posts", [
    { name: "explicit_tags_json", definition: "TEXT DEFAULT NULL" },
  ]);
  ensureColumns("im_messages", [
    { name: "sender_snapshot_json", definition: "TEXT DEFAULT NULL" },
  ]);
  ensureColumns("platform_bot_memories", [
    { name: "normalized_rule_text", definition: "TEXT DEFAULT NULL" },
  ]);
  // Migrate legacy `screening_sessions` so `assistant_bot_actor_id` is nullable (ON DELETE SET NULL)
  // and preserves historical sessions + bot snapshot identity even after a custom gatekeeper Bot is deleted.
  const scrColInfo = db
    .prepare("PRAGMA table_info(screening_sessions)")
    .all() as { readonly name: string; readonly notnull: number }[];
  const scrBotCol = scrColInfo.find(
    (c) => c.name === "assistant_bot_actor_id",
  );
  const hasScrSnapshotCol = scrColInfo.some(
    (c) => c.name === "assistant_bot_snapshot_json",
  );
  const hasScrAutoActiveCol = scrColInfo.some(
    (c) => c.name === "auto_screening_active",
  );
  const hasScrFollowupCol = scrColInfo.some(
    (c) => c.name === "followup_count",
  );
  const hasScrLinkedProposalCol = scrColInfo.some(
    (c) => c.name === "linked_proposal_task_id",
  );
  if (scrBotCol && scrBotCol.notnull === 1) {
    rebuildTable(db, () => {
      db.exec(`
        CREATE TABLE screening_sessions__history_mig (
          session_id TEXT PRIMARY KEY,
          source_kind TEXT NOT NULL CHECK (source_kind IN ('post', 'profile')),
          source_post_id TEXT REFERENCES social_posts(post_id) ON DELETE SET NULL,
          host_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
          applicant_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
          assistant_bot_actor_id TEXT REFERENCES platform_actors(actor_id) ON DELETE SET NULL,
          assistant_bot_snapshot_json TEXT DEFAULT NULL,
          auto_screening_active INTEGER NOT NULL DEFAULT 1,
          followup_count INTEGER NOT NULL DEFAULT 0,
          thread_id TEXT NOT NULL REFERENCES im_threads(thread_id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          criteria_summary TEXT NOT NULL DEFAULT '',
          reject_rules TEXT NOT NULL DEFAULT '',
          questions_to_ask TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'collecting' CHECK (status IN ('collecting', 'matched', 'borderline', 'mismatched', 'handed_off', 'declined')),
          status_label_zh TEXT NOT NULL DEFAULT 'AI 正在了解情况',
          match_score INTEGER DEFAULT NULL,
          applicant_summary TEXT NOT NULL DEFAULT '',
          reason_summary TEXT NOT NULL DEFAULT '',
          qa_highlights_json TEXT NOT NULL DEFAULT '[]',
          linked_proposal_task_id TEXT DEFAULT NULL,
          handed_off_at TEXT DEFAULT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO screening_sessions__history_mig (
          session_id, source_kind, source_post_id, host_actor_id, applicant_actor_id,
          assistant_bot_actor_id, assistant_bot_snapshot_json, auto_screening_active, followup_count,
          thread_id, title, criteria_summary, reject_rules, questions_to_ask,
          status, status_label_zh, match_score, applicant_summary, reason_summary,
          qa_highlights_json, linked_proposal_task_id, handed_off_at, created_at, updated_at
        )
        SELECT
          session_id, source_kind, source_post_id, host_actor_id, applicant_actor_id,
          assistant_bot_actor_id,
          ${hasScrSnapshotCol ? "assistant_bot_snapshot_json" : "NULL"},
          ${hasScrAutoActiveCol ? "COALESCE(auto_screening_active, 1)" : "CASE WHEN status IN ('handed_off', 'declined') THEN 0 ELSE 1 END"},
          ${hasScrFollowupCol ? "COALESCE(followup_count, 0)" : "0"},
          thread_id, title, criteria_summary, reject_rules, questions_to_ask,
          status, status_label_zh, match_score, applicant_summary, reason_summary,
          qa_highlights_json,
          ${hasScrLinkedProposalCol ? "linked_proposal_task_id" : "NULL"},
          handed_off_at, created_at, updated_at
        FROM screening_sessions;
        DROP TABLE screening_sessions;
        ALTER TABLE screening_sessions__history_mig RENAME TO screening_sessions;
        CREATE INDEX IF NOT EXISTS idx_screening_sessions_host ON screening_sessions(host_actor_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_screening_sessions_applicant ON screening_sessions(applicant_actor_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_screening_sessions_post ON screening_sessions(source_post_id, applicant_actor_id);
        CREATE INDEX IF NOT EXISTS idx_screening_sessions_thread ON screening_sessions(thread_id);
      `);
    });
  } else {
    ensureColumns("screening_sessions", [
      { name: "assistant_bot_snapshot_json", definition: "TEXT DEFAULT NULL" },
      {
        name: "auto_screening_active",
        definition: "INTEGER NOT NULL DEFAULT 1",
      },
      { name: "followup_count", definition: "INTEGER NOT NULL DEFAULT 0" },
      { name: "linked_proposal_task_id", definition: "TEXT DEFAULT NULL" },
    ]);
  }
  ensureColumns("public_intake_sessions", [
    { name: "counted_matched", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "counted_shielded", definition: "INTEGER NOT NULL DEFAULT 0" },
    { name: "linked_proposal_task_id", definition: "TEXT DEFAULT NULL" },
    { name: "linked_thread_id", definition: "TEXT DEFAULT NULL" },
  ]);
  // Backfill normalized_rule_text for existing bot playbook memories and create dedup index
  const unnormalizedMemories = db
    .prepare(
      "SELECT memory_id, owner_actor_id, bot_actor_id, rule_kind, rule_text FROM platform_bot_memories WHERE normalized_rule_text IS NULL ORDER BY created_at ASC",
    )
    .all() as {
    readonly memory_id: string;
    readonly owner_actor_id: string;
    readonly bot_actor_id: string;
    readonly rule_kind: string;
    readonly rule_text: string;
  }[];
  if (unnormalizedMemories.length > 0) {
    const seenKeys = new Set<string>(
      (
        db
          .prepare(
            "SELECT owner_actor_id, bot_actor_id, rule_kind, normalized_rule_text FROM platform_bot_memories WHERE normalized_rule_text IS NOT NULL",
          )
          .all() as {
          readonly owner_actor_id: string;
          readonly bot_actor_id: string;
          readonly rule_kind: string;
          readonly normalized_rule_text: string;
        }[]
      ).map(
        (r) =>
          `${r.owner_actor_id}::${r.bot_actor_id}::${r.rule_kind}::${r.normalized_rule_text}`,
      ),
    );
    const updMem = db.prepare(
      "UPDATE platform_bot_memories SET normalized_rule_text = ? WHERE memory_id = ?",
    );
    const delDupMem = db.prepare(
      "DELETE FROM platform_bot_memories WHERE memory_id = ?",
    );
    for (const m of unnormalizedMemories) {
      const norm = normalizePlaybookRuleTextForDedup(m.rule_text);
      const key = `${m.owner_actor_id}::${m.bot_actor_id}::${m.rule_kind}::${norm}`;
      if (seenKeys.has(key)) {
        delDupMem.run(m.memory_id);
      } else {
        seenKeys.add(key);
        updMem.run(norm, m.memory_id);
      }
    }
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_memories_dedup
      ON platform_bot_memories(owner_actor_id, bot_actor_id, rule_kind, normalized_rule_text)
      WHERE normalized_rule_text IS NOT NULL;
  `);

  // 10k-50k single-node composite indexes covering hot EXPLAIN QUERY PLAN paths
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_actors_owner_kind_created ON platform_actors(owner_actor_id, kind, created_at);
    CREATE INDEX IF NOT EXISTS idx_tasks_requester_updated ON workspace_tasks(requested_by_actor_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tasks_thread_decision ON workspace_tasks(thread_id, needs_user_decision);
    CREATE INDEX IF NOT EXISTS idx_im_messages_task_seq ON im_messages(task_id, seq DESC);
    CREATE INDEX IF NOT EXISTS idx_im_threads_kind_public ON im_threads(thread_kind, is_public);
    CREATE INDEX IF NOT EXISTS idx_screening_kind_post_status ON screening_sessions(source_kind, source_post_id, status);
    CREATE INDEX IF NOT EXISTS idx_social_posts_author_created ON social_posts(author_actor_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_social_posts_channel_created ON social_posts(channel_thread_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_runner_jobs_task_status ON runner_bot_jobs(task_id, status);
    CREATE INDEX IF NOT EXISTS idx_runner_jobs_owner_status ON runner_bot_jobs(owner_actor_id, status);
    CREATE INDEX IF NOT EXISTS idx_runner_jobs_msg_status ON runner_bot_jobs(bot_message_id, status);
    CREATE INDEX IF NOT EXISTS idx_runner_jobs_due ON runner_bot_jobs(status, lease_expires_at)
      WHERE status IN ('claimed', 'running', 'stop_requested') AND lease_expires_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_platform_uploads_sha256 ON platform_uploads(sha256);
    CREATE INDEX IF NOT EXISTS idx_bot_schedules_due ON platform_bot_schedules(status, next_run_at);

    CREATE VIRTUAL TABLE IF NOT EXISTS im_messages_fts USING fts5(
      message_id UNINDEXED,
      thread_id,
      body_tok,
      attachment_tok,
      tokenize = "unicode61 tokenchars '_-'"
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS social_comments_fts USING fts5(
      comment_id UNINDEXED,
      post_id UNINDEXED,
      body_tok,
      tokenize = "unicode61 tokenchars '_-'"
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS actors_fts USING fts5(
      actor_id UNINDEXED,
      handle_tok,
      display_name_tok,
      role_title_tok,
      bio_tok,
      tokenize = "unicode61 tokenchars '_-'"
    );

    -- Drop raw untokenized insert/update triggers so syncMessageFtsIndex / syncCommentFtsIndex
    -- do not incur double FTS write amplification on every message/comment write.
    DROP TRIGGER IF EXISTS trg_im_messages_fts_ai;
    DROP TRIGGER IF EXISTS trg_im_messages_fts_au_body;
    DROP TRIGGER IF EXISTS trg_social_comments_fts_ai;

    CREATE TRIGGER IF NOT EXISTS trg_im_messages_fts_au_retract
    AFTER UPDATE OF retracted_at ON im_messages
    WHEN NEW.retracted_at IS NOT NULL
    BEGIN
      DELETE FROM im_messages_fts WHERE message_id = OLD.message_id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_im_messages_fts_ad
    AFTER DELETE ON im_messages
    BEGIN
      DELETE FROM im_messages_fts WHERE message_id = OLD.message_id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_social_comments_fts_ad
    AFTER DELETE ON social_comments
    BEGIN
      DELETE FROM social_comments_fts WHERE comment_id = OLD.comment_id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_actors_fts_ad
    AFTER DELETE ON platform_actors
    BEGIN
      DELETE FROM actors_fts WHERE actor_id = OLD.actor_id;
    END;
  `);

  // Migrate shared system bots owned by `act_alice` in upgraded workspaces so they stay unowned (`owner_actor_id = NULL`)
  db.exec(`
    UPDATE platform_actors
    SET owner_actor_id = NULL
    WHERE kind = 'bot'
      AND handle IN ('doc_helper', 'data_helper', 'screening_helper', 'guide', 'agy_architect', 'agy_reviewer', 'claude_reviewer')
      AND owner_actor_id = 'act_alice';
  `);
  initA2ASchema(db);
}
