import type { DatabaseSync, StatementSync } from "node:sqlite";
import { tokenizeForFts5 } from "@botcamp/content";
import { isPostgres, pgNative } from "../storage/postgres.js";
import type { PlatformMessageAttachment, PlatformPostArtifact, PlatformStreamingState } from "../platform-store.js";
import { safeJsonParse } from "./values.js";

export function tokenizeForIndexedFts(text: string): string {
  if (!text || text.trim().length === 0) {
    return "";
  }
  const base = tokenizeForFts5(text);
  const normalized = text.normalize("NFKC").toLowerCase();
  const rawIdents = normalized.match(/[a-z0-9]+(?:[_-][a-z0-9]+)+/g);
  if (!rawIdents || rawIdents.length === 0) {
    return base;
  }
  const extra = Array.from(new Set(rawIdents)).join(" ");
  return base.length > 0 ? `${base} ${extra}` : extra;
}

interface IndexHost {
  tokenize(text: string): string;
  prepare(sql: string): StatementSync;
  transaction<T>(work: () => T): T;
  removed(postId: string): boolean;
}

interface MessageFtsInput {
  readonly messageId: string;
  readonly threadId: string;
  readonly body: string;
  readonly attachmentsJson: string;
  readonly retractedAt?: string | null;
  readonly streamingState?: PlatformStreamingState;
}

type PostDocument = {
  readonly post_id: string;
  readonly title: string;
  readonly body: string;
  readonly tags_json: string;
  readonly artifact_json: string | null;
  readonly author_handle: string | null;
  readonly author_display_name: string | null;
  readonly keywords_json: string | null;
  readonly geo_city: string | null;
  readonly geo_district: string | null;
  readonly circle_title: string | null;
  readonly circle_slug: string | null;
};

type MessageDocument = {
  readonly message_id: string;
  readonly thread_id: string;
  readonly body: string;
  readonly attachments_json: string;
};

type UploadExcerpt = {
  readonly filename: string;
  readonly text_excerpt: string | null;
};

type ActorDocument = {
  readonly actor_id: string;
  readonly handle: string;
  readonly display_name: string;
  readonly role_title: string;
  readonly bio: string;
};

type CommentDocument = {
  readonly comment_id: string;
  readonly post_id: string;
  readonly body: string;
};

/** Search is derived state. All index changes use the writer's connection
 * and transaction so a failed message write also rolls back its tokens. */
export class PlatformSearchIndex {
  private readonly db: DatabaseSync;
  private readonly host: IndexHost;
  private needsMigration = false;

  constructor(db: DatabaseSync, host: IndexHost) {
    this.db = db;
    this.host = host;
  }

  inspectMigration(): void {
    const unigramMigrated = this.db
      .prepare(
        "SELECT meta_value FROM platform_meta WHERE meta_key = 'fts_unigram_v14_migrated'",
      )
      .get() as { readonly meta_value: string } | undefined;
    if (unigramMigrated?.meta_value !== "1") {
      const hasExistingRows =
        this.db.prepare("SELECT 1 FROM im_messages LIMIT 1").get() !==
          undefined ||
        this.db.prepare("SELECT 1 FROM social_posts LIMIT 1").get() !==
          undefined ||
        this.db.prepare("SELECT 1 FROM social_comments LIMIT 1").get() !==
          undefined ||
        this.db.prepare("SELECT 1 FROM platform_actors LIMIT 1").get() !==
          undefined;
      if (!hasExistingRows) {
        this.markMigrated();
        this.needsMigration = false;
      } else {
        this.needsMigration = true;
      }
    } else {
      this.needsMigration = false;
    }
  }

  backfillIfEmpty(): void {
    if (this.needsMigration) return;
    const messages = !this.db.prepare("SELECT 1 FROM im_messages_fts LIMIT 1").get() &&
      this.db.prepare("SELECT 1 FROM im_messages WHERE retracted_at IS NULL LIMIT 1").get();
    const comments = !this.db.prepare("SELECT 1 FROM social_comments_fts LIMIT 1").get() &&
      this.db.prepare("SELECT 1 FROM social_comments LIMIT 1").get();
    if (!messages && !comments) return;
    this.host.transaction(() => {
      // A parallel opener may already have populated these indexes.
      if (messages && !this.db.prepare("SELECT 1 FROM im_messages_fts LIMIT 1").get()) this.indexMessages();
      if (comments && !this.db.prepare("SELECT 1 FROM social_comments_fts LIMIT 1").get()) this.indexComments();
    });
  }

  finishStartup(): void {
    if (!this.needsMigration) {
      this.syncMissingActorsFts();
      return;
    }
    this.host.transaction(() => {
      this.db.exec("DELETE FROM im_messages_fts;");
      this.indexMessages();
      this.db.exec("DELETE FROM social_comments_fts;");
      this.indexComments();
      this.db.exec("DELETE FROM actors_fts;");
      this.indexActors();
      if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'dist_posts_fts'").get()) {
        this.db.exec("DELETE FROM dist_posts_fts;");
        this.indexPosts();
      }
      this.markMigrated();
    });
    this.needsMigration = false;
  }

  private markMigrated(): void {
    this.db.prepare(
      `INSERT OR REPLACE INTO platform_meta (meta_key, meta_value, updated_at)
       VALUES ('fts_unigram_v14_migrated', '1', ?)`,
    ).run(new Date().toISOString());
  }

  private buildMessageAttachmentSearchText(
    atts: readonly PlatformMessageAttachment[],
    uploadExcerptMap?: ReadonlyMap<string, UploadExcerpt>,
  ): string {
    const parts: string[] = [];
    for (const att of atts) {
      if (att.title) parts.push(att.title);
      if (att.filename) parts.push(att.filename);
      if (att.content) parts.push(att.content);
      if (att.bot_handle) parts.push(att.bot_handle);
      if (att.bot_display_name) parts.push(att.bot_display_name);
      if (att.bot_role_title) parts.push(att.bot_role_title);
      if (att.upload_id) {
        const up = uploadExcerptMap
          ? uploadExcerptMap.get(att.upload_id)
          : (this.host.prepare(
              "SELECT filename, text_excerpt FROM platform_uploads WHERE upload_id = ?",
            ).get(att.upload_id) as UploadExcerpt | undefined);
        if (up) {
          if (up.filename) parts.push(up.filename);
          if (up.text_excerpt) parts.push(up.text_excerpt);
        }
      }
    }
    return parts.join(" ");
  }

  syncMessageFtsIndex(params: MessageFtsInput): void {
    this.deleteMessageFtsIndex(params.messageId);
    this.insertMessageFtsEntry(params);
  }

  private insertMessageFtsEntry(
    params: MessageFtsInput,
    attachments: readonly PlatformMessageAttachment[] = safeJsonParse(params.attachmentsJson, []),
    uploads?: ReadonlyMap<string, UploadExcerpt>,
  ): void {
    if (params.retractedAt || params.streamingState === "streaming") {
      return;
    }
    const bodyTok = this.host.tokenize(params.body);
    const attachmentText = this.buildMessageAttachmentSearchText(attachments, uploads);
    const attachmentTok = this.host.tokenize(attachmentText);
    this.host.prepare(
      `INSERT INTO im_messages_fts (message_id, thread_id, body_tok, attachment_tok)
       VALUES (?, ?, ?, ?)`,
    ).run(params.messageId, params.threadId, bodyTok, attachmentTok);
  }

  deleteMessageFtsIndex(messageId: string): void {
    this.host.prepare("DELETE FROM im_messages_fts WHERE message_id = ?").run(
      messageId,
    );
  }

  syncCommentFtsIndex(params: {
    readonly commentId: string;
    readonly postId: string;
    readonly body: string;
  }): void {
    this.host.prepare("DELETE FROM social_comments_fts WHERE comment_id = ?").run(
      params.commentId,
    );
    this.insertComment(params.commentId, params.postId, params.body);
  }

  private insertComment(id: string, postId: string, body: string): void {
    this.host.prepare(
      `INSERT INTO social_comments_fts (comment_id, post_id, body_tok)
       VALUES (?, ?, ?)`,
    ).run(id, postId, this.host.tokenize(body));
  }

  syncPostFtsIndexById(postId: string): void {
    this.host.prepare("DELETE FROM dist_posts_fts WHERE post_id = ?").run(postId);
    if (this.host.removed(postId)) {
      return;
    }
    const row = this.host.prepare(
      `SELECT p.post_id, p.title, p.body, p.tags_json, p.artifact_json,
              a.handle AS author_handle, a.display_name AS author_display_name,
              e.keywords_json, e.geo_city, e.geo_district,
              c.title AS circle_title, c.slug AS circle_slug
       FROM social_posts p
       LEFT JOIN platform_actors a ON a.actor_id = p.author_actor_id
       LEFT JOIN dist_post_enrichments e ON e.post_id = p.post_id
       LEFT JOIN dist_circles c ON c.circle_id = e.primary_circle_id
       WHERE p.post_id = ?
       LIMIT 1`,
    ).get(postId) as PostDocument | undefined;
    if (row) this.insertPost(row);
  }

  private insertPost(row: PostDocument): void {
    const tags =
      row.tags_json && row.tags_json !== "[]"
        ? safeJsonParse<string[]>(row.tags_json, [])
        : [];
    const keywords =
      row.keywords_json && row.keywords_json !== "[]"
        ? safeJsonParse<string[]>(row.keywords_json, [])
        : [];
    const artifact = row.artifact_json
      ? safeJsonParse<PlatformPostArtifact | null>(row.artifact_json, null)
      : null;
    const keywordParts: string[] = [];
    if (keywords.length > 0) keywordParts.push(...keywords);
    if (tags.length > 0) keywordParts.push(...tags);
    if (row.author_handle) keywordParts.push(row.author_handle);
    if (row.author_display_name) keywordParts.push(row.author_display_name);
    if (artifact) {
      if (artifact.title) keywordParts.push(artifact.title);
      if (artifact.filename) keywordParts.push(artifact.filename);
      if (artifact.content) {
        keywordParts.push(artifact.content.slice(0, 1200));
      }
    }
    const circleText =
      row.circle_title || row.circle_slug
        ? `${row.circle_title ?? ""} ${row.circle_slug ?? ""}`.trim()
        : "";
    const geoText =
      row.geo_city || row.geo_district
        ? `${row.geo_city ?? ""} ${row.geo_district ?? ""}`.trim()
        : "";
    this.host.prepare(
      `INSERT INTO dist_posts_fts (
         post_id, title_tok, body_tok, keywords_tok, circle_tok, geo_tok
       ) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      row.post_id,
      tokenizeForFts5(row.title),
      tokenizeForFts5(row.body),
      keywordParts.length > 0 ? tokenizeForFts5(keywordParts.join(" ")) : "",
      circleText.length > 0 ? tokenizeForFts5(circleText) : "",
      geoText.length > 0 ? tokenizeForFts5(geoText) : "",
    );
  }

  syncPostFtsIndexesForAuthor(actorId: string): void {
    const postRows = this.host.prepare(
      "SELECT post_id FROM social_posts WHERE author_actor_id = ?",
    ).all(actorId) as { readonly post_id: string }[];
    for (const r of postRows) {
      this.syncPostFtsIndexById(r.post_id);
    }
  }

  syncPostFtsIndexesForCircle(circleId: string): void {
    const postRows = this.host.prepare(
      "SELECT post_id FROM dist_post_enrichments WHERE primary_circle_id = ?",
    ).all(circleId) as { readonly post_id: string }[];
    for (const r of postRows) {
      this.syncPostFtsIndexById(r.post_id);
    }
  }

  syncActorFtsIndex(params: {
    readonly actorId: string;
    readonly handle: string;
    readonly displayName: string;
    readonly roleTitle: string;
    readonly bio: string;
  }): void {
    this.host.prepare("DELETE FROM actors_fts WHERE actor_id = ?").run(
      params.actorId,
    );
    this.insertActor({
      actor_id: params.actorId, handle: params.handle, display_name: params.displayName,
      role_title: params.roleTitle, bio: params.bio,
    });
  }

  private insertActor(row: ActorDocument): void {
    this.host.prepare(
      `INSERT INTO actors_fts (actor_id, handle_tok, display_name_tok, role_title_tok, bio_tok)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(
      row.actor_id, this.host.tokenize(row.handle), this.host.tokenize(row.display_name),
      this.host.tokenize(row.role_title), this.host.tokenize(row.bio),
    );
  }

  syncActorFtsIndexById(actorId: string): void {
    const row = this.host.prepare(
      `SELECT actor_id, handle, display_name, role_title, bio
       FROM platform_actors
       WHERE actor_id = ?`,
    ).get(actorId) as ActorDocument | undefined;
    this.host.prepare("DELETE FROM actors_fts WHERE actor_id = ?").run(actorId);
    if (row) this.insertActor(row);
  }

  private syncMissingActorsFts(): void {
    if(isPostgres(this.db)){
      // Bound both process memory and SQL round trips on first boot following
      // a bulk import. Lock just this page of source rows before tokenizing.
      let cursor="";
      for(;;){
        const page=this.host.transaction(()=>{
          const rows=pgNative(this.db,`SELECT a.actor_id,a.handle,a.display_name,a.role_title,a.bio
            FROM platform_actors a WHERE a.actor_id>$1 AND NOT EXISTS
              (SELECT 1 FROM actors_fts f WHERE f.actor_id=a.actor_id)
            ORDER BY a.actor_id LIMIT 512 FOR UPDATE OF a`,[cursor]).rows;
          if(!rows.length)return 0;
          const values=rows.map(a=>[a.actor_id,...[a.handle,a.display_name,a.role_title,a.bio]
            .map(v=>this.host.tokenize(String(v??"")))]);
          pgNative(this.db,`INSERT INTO actors_fts(actor_id,handle_tok,display_name_tok,role_title_tok,bio_tok)
            SELECT item->>0,item->>1,item->>2,item->>3,item->>4
            FROM jsonb_array_elements($1::jsonb) AS b(item)
            WHERE NOT EXISTS (SELECT 1 FROM actors_fts f WHERE f.actor_id=item->>0)`,[JSON.stringify(values)]);
          cursor=String(rows.at(-1)?.actor_id);
          return rows.length;
        });
        if(page<512)return;
      }
    }
    // Existing SQLite FTS tables have no index on actor_id. Resolve missing
    // ids with one set operation instead of probing every source row.
    const hasIndex = this.db.prepare("SELECT 1 FROM actors_fts LIMIT 1").get();
    if (!hasIndex) {
      if (this.db.prepare("SELECT 1 FROM platform_actors LIMIT 1").get()) {
        this.host.transaction(() => this.indexActors());
      }
      return;
    }
    const missing = this.db.prepare(
      "SELECT actor_id FROM platform_actors EXCEPT SELECT actor_id FROM actors_fts",
    ).all() as { actor_id: string }[];
    if (missing.length === 0) return;
    this.host.transaction(() => {
      const read = this.host.prepare(
        "SELECT actor_id, handle, display_name, role_title, bio FROM platform_actors WHERE actor_id = ?",
      );
      for (const {actor_id} of missing) {
        const row = read.get(actor_id) as ActorDocument | undefined;
        if (row) this.insertActor(row);
      }
    });
  }

  syncMissingFtsAfterCloudSync(actorId: string): void {
    // Re-sync this actor & any custom bots owned by this actor into actors_fts
    const actorRows = this.db
      .prepare(
        `SELECT actor_id, handle, display_name, role_title, bio
         FROM platform_actors
         WHERE actor_id = ? OR owner_actor_id = ?`,
      )
      .all(actorId, actorId) as ActorDocument[];
    for (const row of actorRows) {
      this.host.prepare("DELETE FROM actors_fts WHERE actor_id = ?").run(row.actor_id);
      this.insertActor(row);
    }

    // Re-sync saved messages thread into im_messages_fts (cloud-sync inserts saved notes directly)
    const savedThread = this.db
      .prepare(
        `SELECT t.thread_id
         FROM im_threads t
         JOIN im_members m ON m.thread_id = t.thread_id
         WHERE t.is_saved_messages = 1 AND m.actor_id = ?
         LIMIT 1`,
      )
      .get(actorId) as { readonly thread_id: string } | undefined;
    if (savedThread) {
      // FTS5 stores message_id UNINDEXED. Clear this thread once rather
      // than scanning the whole index on each message.
      this.host.prepare("DELETE FROM im_messages_fts WHERE thread_id = ?").run(savedThread.thread_id);
      this.indexMessages(savedThread.thread_id);
    }
  }

  // PG's synchronous compatibility layer materializes iterate() results.
  // Seek by the unique non-empty source id instead. Each pass holds at
  // most one page and the attachments actually referenced by that page.
  private *pages<Row>(
    sql: string,
    key: (row: Row) => string,
    ...params: string[]
  ): Generator<Row[]> {
    const select = this.db.prepare(sql);
    let cursor = "";
    for (;;) {
      const rows = select.all(...params, cursor, 256) as Row[];
      const last = rows.at(-1);
      if (!last) return;
      yield rows;
      if (rows.length < 256) return;
      cursor = key(last);
    }
  }

  private loadExcerpts(ids: readonly string[]): ReadonlyMap<string, UploadExcerpt> {
    const result = new Map<string, UploadExcerpt>();
    for (let start = 0; start < ids.length; start += 256) {
      const batch = ids.slice(start, start + 256);
      const placeholders = batch.map(() => "?").join(",");
      const rows = this.db.prepare(
        `SELECT upload_id, filename, text_excerpt FROM platform_uploads WHERE upload_id IN (${placeholders})`,
      ).all(...batch) as (UploadExcerpt & { upload_id: string })[];
      for (const row of rows) result.set(row.upload_id, row);
    }
    return result;
  }

  private indexMessages(threadId?: string): void {
    const source = threadId === undefined
      ? `SELECT message_id, thread_id, body, attachments_json FROM im_messages
         WHERE retracted_at IS NULL AND streaming_state != 'streaming'
           AND message_id > ? ORDER BY message_id LIMIT ?`
      : `SELECT message_id, thread_id, body, attachments_json FROM im_messages
         WHERE thread_id = ? AND retracted_at IS NULL AND streaming_state != 'streaming'
           AND message_id > ? ORDER BY message_id LIMIT ?`;
    const pages = this.pages<MessageDocument>(
      source, row => row.message_id, ...(threadId === undefined ? [] : [threadId]),
    );
    for (const rows of pages) {
      const ids = new Set<string>();
      const parsed = rows.map(row => {
        const attachments = safeJsonParse<PlatformMessageAttachment[]>(row.attachments_json, []);
        for (const a of attachments) if (a.upload_id) ids.add(a.upload_id);
        return {row, attachments};
      });
      const excerpts = this.loadExcerpts([...ids]);
      for (const {row, attachments} of parsed) {
        this.insertMessageFtsEntry({
          messageId: row.message_id, threadId: row.thread_id,
          body: row.body, attachmentsJson: row.attachments_json,
        }, attachments, excerpts);
      }
    }
  }

  private indexComments(): void {
    const pages = this.pages<CommentDocument>(
      `SELECT c.comment_id, c.post_id, c.body FROM social_comments c
       WHERE c.comment_id > ? AND COALESCE((
         SELECT ma.action FROM bc_moderation_actions ma
         WHERE ma.target_kind = 'comment' AND ma.target_id = c.comment_id
         ORDER BY ma.rowid DESC LIMIT 1
       ), '') != 'admin_remove' ORDER BY c.comment_id LIMIT ?`,
      row => row.comment_id,
    );
    for (const rows of pages) {
      for (const row of rows) this.insertComment(row.comment_id, row.post_id, row.body);
    }
  }

  private indexActors(): void {
    const pages = this.pages<ActorDocument>(
      `SELECT actor_id, handle, display_name, role_title, bio FROM platform_actors
       WHERE actor_id > ? ORDER BY actor_id LIMIT ?`,
      row => row.actor_id,
    );
    for (const rows of pages) for (const row of rows) this.insertActor(row);
  }

  private indexPosts(): void {
    const pages = this.pages<PostDocument>(
      `SELECT p.post_id, p.title, p.body, p.tags_json, p.artifact_json,
              a.handle AS author_handle, a.display_name AS author_display_name,
              e.keywords_json, e.geo_city, e.geo_district,
              c.title AS circle_title, c.slug AS circle_slug
       FROM social_posts p
       LEFT JOIN platform_actors a ON a.actor_id = p.author_actor_id
       LEFT JOIN dist_post_enrichments e ON e.post_id = p.post_id
       LEFT JOIN dist_circles c ON c.circle_id = e.primary_circle_id
       WHERE p.post_id > ? AND COALESCE((
         SELECT ma.action FROM bc_moderation_actions ma
         WHERE ma.target_kind = 'post' AND ma.target_id = p.post_id
         ORDER BY ma.rowid DESC LIMIT 1
       ), '') != 'admin_remove' ORDER BY p.post_id LIMIT ?`,
      row => row.post_id,
    );
    for (const rows of pages) for (const row of rows) this.insertPost(row);
  }
}
