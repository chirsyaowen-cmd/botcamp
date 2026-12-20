import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { ContentModality } from "@botcamp/contracts";
import type { PostRow } from "../platform/social-post.js";

interface FeedSelection {
  readonly viewerActorId: string;
  readonly includeOwnStewardFiltered: boolean;
  readonly excludeNotInterested: boolean;
  readonly query: string;
  readonly circleId: string | null;
  readonly modality: ContentModality | "actionable" | null;
  readonly geoFilter: string;
  readonly botShowcase?: boolean;
}

/** Apply channel, block, moderation, admission and search filters on every read,
 * including reads of previously ranked IDs. Only bound values enter the SQL. */
export function feedSelection(params: FeedSelection) {
  const { query, circleId, modality, geoFilter } = params;
  const needsActorJoin = params.botShowcase || query.length > 0;
  const needsCircleJoin = geoFilter.length > 0 || query.length > 0;
  const joins: string[] = [
    "LEFT JOIN im_threads ch ON ch.thread_id = p.channel_thread_id",
    "LEFT JOIN dist_post_enrichments e ON e.post_id = p.post_id",
  ];
  if (needsActorJoin) {
    joins.push("JOIN platform_actors pa ON pa.actor_id = p.author_actor_id");
  }
  if (needsCircleJoin) {
    joins.push("LEFT JOIN dist_circles dc ON dc.circle_id = e.primary_circle_id");
  }
  const clauses: string[] = [
    `(
       p.channel_thread_id IS NULL
       OR ch.thread_id IS NULL
       OR ch.is_public = 1
       OR EXISTS (
         SELECT 1 FROM im_members mem
         WHERE mem.thread_id = p.channel_thread_id AND mem.actor_id = ?
       )
     )`,
    `NOT EXISTS (
       SELECT 1 FROM bc_actor_blocks blk
       WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = p.author_actor_id)
          OR (blk.blocker_actor_id = p.author_actor_id AND blk.blocked_actor_id = ?)
     )`,
    `COALESCE((
       SELECT ma.action FROM bc_moderation_actions ma
       WHERE ma.target_kind = 'post' AND ma.target_id = p.post_id
       ORDER BY ma.rowid DESC LIMIT 1
     ), '') != 'admin_remove'`,
  ];
  const args: SQLInputValue[] = [
    params.viewerActorId,
    params.viewerActorId,
    params.viewerActorId,
  ];
  if (!params.includeOwnStewardFiltered) {
    clauses.push(
      `COALESCE(e.circle_admission, 'admitted') != 'steward_filtered'`,
    );
  }
  if (params.excludeNotInterested) {
    clauses.push(
      `NOT EXISTS (
         SELECT 1 FROM dist_feedback_logs df
         WHERE df.viewer_actor_id = ?
           AND df.post_id = p.post_id
           AND df.signal_kind = 'not_interested'
       )`,
    );
    args.push(params.viewerActorId);
  }
  if (circleId) {
    clauses.push("e.primary_circle_id = ?");
    args.push(circleId);
  }
  if (modality) {
    if (modality === "actionable") {
      clauses.push(
        "(COALESCE(e.content_modality, 'story') IN ('supply', 'demand', 'event') OR p.screening_enabled = 1)",
      );
    } else {
      clauses.push("COALESCE(e.content_modality, 'story') = ?");
      args.push(modality);
    }
  }
  if (geoFilter.length > 0) {
    const escapedGeo = geoFilter.replace(/[\\%_]/g, (c) => `\\${c}`);
    const geoLike = `%${escapedGeo}%`;
    clauses.push(
      `(unicode_lower(COALESCE(e.geo_city, '')) = ?
        OR unicode_lower(COALESCE(dc.geo_city, '')) = ?
        OR unicode_lower(COALESCE(e.geo_district, '')) = ?
        OR unicode_lower(p.title) LIKE ? ESCAPE '\\'
        OR unicode_lower(p.body) LIKE ? ESCAPE '\\')`,
    );
    args.push(geoFilter, geoFilter, geoFilter, geoLike, geoLike);
  }
  if (query.length > 0) {
    const tokens = Array.from(
      new Set(
        query
          .split(/\s+/)
          .map((t) => t.trim())
          .filter((t) => t.length > 0),
      ),
    ).slice(0, 8);
    const tokenClauses: string[] = [];
    const tokenArgs: SQLInputValue[] = [];
    for (const tok of tokens) {
      const escapedTok = tok.replace(/[\\%_]/g, (c) => `\\${c}`);
      const pat = `%${escapedTok}%`;
      tokenClauses.push(
        `(unicode_lower(p.title) LIKE ? ESCAPE '\\'
          OR unicode_lower(p.body) LIKE ? ESCAPE '\\'
          OR unicode_lower(pa.handle) LIKE ? ESCAPE '\\'
          OR unicode_lower(pa.display_name) LIKE ? ESCAPE '\\'
          OR EXISTS (
            SELECT 1 FROM json_each(p.tags_json) je
            WHERE unicode_lower(je.value) LIKE ? ESCAPE '\\'
          )
          OR unicode_lower(COALESCE(p.artifact_json, '')) LIKE ? ESCAPE '\\'
          OR unicode_lower(COALESCE(e.keywords_json, '')) LIKE ? ESCAPE '\\'
          OR unicode_lower(COALESCE(dc.title, '')) LIKE ? ESCAPE '\\'
          OR unicode_lower(COALESCE(dc.slug, '')) LIKE ? ESCAPE '\\'
          OR unicode_lower(COALESCE(e.geo_city, '')) LIKE ? ESCAPE '\\'
          OR unicode_lower(COALESCE(e.geo_district, '')) LIKE ? ESCAPE '\\')`,
      );
      tokenArgs.push(pat, pat, pat, pat, pat, pat, pat, pat, pat, pat, pat);
    }
    if (tokenClauses.length > 0) {
      clauses.push(`(${tokenClauses.join(" AND ")})`);
      args.push(...tokenArgs);
    }
  }
  return { joins, clauses, args };
}

export function fetchAccessibleOrderedFeedPostRows(
  db: DatabaseSync,
  params: FeedSelection & { readonly postIds: readonly string[] },
): readonly PostRow[] {
  if (params.postIds.length === 0) return [];
  const { joins, clauses, args } = feedSelection(params);
  const placeholders = params.postIds.map(() => "?").join(", ");
  clauses.unshift(`p.post_id IN (${placeholders})`);
  args.unshift(...params.postIds);
  const fetchedRows = db
    .prepare(
      `SELECT p.*
       FROM social_posts p
       ${joins.join("\n         ")}
       WHERE ${clauses.join("\n           AND ")}`,
    )
    .all(...args) as unknown as PostRow[];
  const byId = new Map<string, PostRow>();
  for (const row of fetchedRows) {
    byId.set(row.post_id, row);
  }
  const ordered: PostRow[] = [];
  for (const postId of params.postIds) {
    const row = byId.get(postId);
    if (row) {
      ordered.push(row);
    }
  }
  return ordered;
}
