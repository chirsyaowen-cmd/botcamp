import { createHash } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  API_ERROR_CODES, BotCampApiError, type ContentModality,
  type DistributionMilestoneNotice, type FeedPaginationAction,
} from "@botcamp/contracts";
import type { DistributionService } from "../distribution-service.js";
import type { PlatformSocialPostView, SocialFeedTab, SocialPostCategory } from "../platform-store.js";
import type { PostRow } from "../platform/social-post.js";
import { safeJsonParse } from "../platform/values.js";
import { PlazaRanking, type PlazaReference } from "./plaza.js";
import { FeedCursors, decodeFeedCursor, encodeFeedCursor } from "./feed-cursors.js";
import { feedSelection, fetchAccessibleOrderedFeedPostRows } from "./feed-selection.js";

interface FeedPorts {
  readonly prepareStmt: (sql: string) => StatementSync;
  readonly getActorRowByHandle: (handle: string) => { readonly actor_id: string } | null;
  readonly hydratePostRow: (row: PostRow, viewer: string, rank?: PlazaReference) => PlatformSocialPostView;
}

/** Orchestrate discovery and chronological reads without owning account
 * data or opening another connection. The caller owns transaction scope. */
export class PlazaFeed {
  private readonly db: DatabaseSync;
  private readonly distribution: DistributionService;
  private readonly host: FeedPorts;
  private readonly cursors: FeedCursors;

  constructor(db: DatabaseSync, distribution: DistributionService, host: FeedPorts) {
    this.db = db;
    this.distribution = distribution;
    this.host = host;
    this.cursors = new FeedCursors(db);
  }

  close(): void {
    this.cursors.clear();
  }

  private computeAvailableTagsFromRows(
    rows: readonly { readonly tags_json: string }[],
  ): readonly string[] {
    const tagFrequency = new Map<string, { label: string; count: number }>();
    for (const row of rows) {
      for (const tag of safeJsonParse<string[]>(row.tags_json, [])) {
        const key = tag.toLowerCase();
        const existing = tagFrequency.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          tagFrequency.set(key, { label: tag, count: 1 });
        }
      }
    }
    return Object.freeze(
      [...tagFrequency.values()]
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
        .slice(0, 20)
        .map((entry) => entry.label),
    );
  }

  private sampleRecentAccessibleFeedTags(
    viewerActorId: string,
    circleId?: string,
  ): readonly string[] {
    const { joins, clauses, args } = feedSelection({
      viewerActorId,
      circleId: circleId ?? null,
      includeOwnStewardFiltered: false,
      excludeNotInterested: false,
      modality: null,
      query: "",
      geoFilter: "",
    });
    const tagRows = this.host.prepareStmt(
      `SELECT p.tags_json
       FROM social_posts p
       ${joins.join("\n       ")}
       WHERE ${clauses.join("\n         AND ")}
       ORDER BY p.created_at DESC, p.post_id DESC
       LIMIT 200`,
    ).all(...args) as { readonly tags_json: string }[];
    return this.computeAvailableTagsFromRows(tagRows);
  }

  getSocialFeed(params: {
    readonly viewerActorId: string;
    readonly tab?: SocialFeedTab;
    readonly category?: SocialPostCategory;
    readonly tag?: string;
    readonly channelThreadId?: string;
    readonly authorHandle?: string;
    readonly q?: string;
    readonly circleId?: string;
    readonly modality?: ContentModality | "actionable";
    readonly geoCity?: string;
    readonly action?: FeedPaginationAction;
    readonly cursor?: string;
    readonly bookmarkedOnly?: boolean;
    readonly limit?: number;
  }): {
    readonly tab: SocialFeedTab;
    readonly tag: string | null;
    readonly category: SocialPostCategory | null;
    readonly available_tags: readonly string[];
    readonly items: readonly PlatformSocialPostView[];
    readonly has_more: boolean;
    readonly next_cursor: string | null;
    readonly notifications: readonly DistributionMilestoneNotice[];
  } {
    const tab: SocialFeedTab = params.tab ?? "for_you";
    const normalizedTag = params.tag
      ? params.tag.trim().replace(/^#+/, "").trim().normalize("NFKC").toLowerCase()
      : null;
    const rawQuery = (params.q ?? "").trim();
    const query = rawQuery.normalize("NFKC").toLowerCase();
    if (query.length > 256) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Feed search query must be at most 256 characters.",
      );
    }
    const limit = Math.min(Math.max(params.limit ?? 50, 1), 150);
    const CANDIDATE_WINDOW_LIMIT = 400;

    const resolvedCircleFilter = params.circleId?.trim()
      ? this.distribution.resolveCircleRow(params.circleId)
      : null;
    const sampleTags = () => params.circleId?.trim() && !resolvedCircleFilter
      ? [] : this.sampleRecentAccessibleFeedTags(params.viewerActorId, resolvedCircleFilter?.circle_id);
    const notifications = this.distribution.buildMilestoneNotices(
      params.viewerActorId, params.circleId,
    );

    const authorFilterActor = params.authorHandle
      ? this.host.getActorRowByHandle(params.authorHandle)
      : null;
    if (params.authorHandle && !authorFilterActor) {
      return Object.freeze({
        tab,
        tag: normalizedTag,
        category: params.category ?? null,
        available_tags: sampleTags(),
        items: Object.freeze([]),
        has_more: false,
        next_cursor: null,
        notifications,
      });
    }

    if (
      params.circleId &&
      params.circleId.trim().length > 0 &&
      !resolvedCircleFilter
    ) {
      return Object.freeze({
        tab,
        tag: normalizedTag,
        category: params.category ?? null,
        available_tags: sampleTags(),
        items: Object.freeze([]),
        has_more: false,
        next_cursor: null,
        notifications,
      });
    }

    const geoFilter = (params.geoCity ?? "").trim().normalize("NFKC").toLowerCase();
    const includeOwnStewardFiltered =
      authorFilterActor !== null &&
      authorFilterActor.actor_id === params.viewerActorId;
    const excludeNotInterested =
      tab === "for_you" && !params.bookmarkedOnly && !params.authorHandle;

    const isNarrowLegacyFilter = Boolean(
      params.channelThreadId ||
        params.authorHandle ||
        params.bookmarkedOnly ||
        (normalizedTag && normalizedTag.length > 0) ||
        params.category,
    );
    const isChronological = tab !== "for_you" || isNarrowLegacyFilter;

    const filterKeyPayload = JSON.stringify({
      tab,
      category: params.category ?? null,
      tag: normalizedTag && normalizedTag.length > 0 ? normalizedTag : null,
      channel: params.channelThreadId ?? null,
      author: authorFilterActor?.actor_id ?? null,
      q: query.length > 0 ? query : null,
      circle: resolvedCircleFilter?.circle_id ?? null,
      modality: params.modality ?? null,
      geo: geoFilter.length > 0 ? geoFilter : null,
      bookmarked: Boolean(params.bookmarkedOnly),
    });
    const filterHash = createHash("sha256")
      .update(filterKeyPayload, "utf8")
      .digest("hex")
      .slice(0, 32);

    const rawCursor = params.cursor?.trim() || undefined;
    const botrank = isChronological ? undefined : new PlazaRanking(this.db, params.viewerActorId, rawCursor);
    let decodedKeysetCursor: { readonly ca: string; readonly id: string } | null =
      null;

    // 1. Discovery-ranked pagination via `cursor` OR `action=load_more` (isolated per filterHash!)
    if (!isChronological && rawCursor !== undefined) {
      const decoded = decodeFeedCursor(rawCursor);
      if (
        decoded["v"] !== 1 ||
        decoded["mode"] !== "session" ||
        decoded["fk"] !== filterHash ||
        typeof decoded["sid"] !== "string" ||
        typeof decoded["off"] !== "number" ||
        !Number.isInteger(decoded["off"]) ||
        decoded["off"] < 0
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          "Invalid or mismatched pagination cursor for social feed.",
        );
      }
      const snap = this.cursors.get({
        sid: decoded["sid"],
        viewerActorId: params.viewerActorId,
        filterKey: filterHash,
      });
      if (snap) {
        let cursorOff = decoded["off"];
        let nextCursorOff = cursorOff;
        let hasMore = false;
        const collected: PostRow[] = [];
        while (cursorOff < snap.orderedIds.length) {
          const needed = collected.length < limit ? limit - collected.length : 1;
          const batchSize = Math.max(needed, 4);
          const batchStart = cursorOff;
          const batchIds = snap.orderedIds.slice(cursorOff, cursorOff + batchSize);
          cursorOff += batchIds.length;
          const batchRows = fetchAccessibleOrderedFeedPostRows(this.db, {
            postIds: batchIds,
            viewerActorId: params.viewerActorId,
            includeOwnStewardFiltered,
            excludeNotInterested,
            query,
            circleId: resolvedCircleFilter?.circle_id ?? null,
            modality: params.modality ?? null,
            geoFilter,
          });
          const visibleRows = botrank?.filter(batchRows) ?? batchRows;
          const rowById = new Map(visibleRows.map((r) => [r.post_id, r]));
          for (let i = 0; i < batchIds.length; i += 1) {
            const id = batchIds[i];
            if (!id) continue;
            const matchedRow = rowById.get(id);
            if (!matchedRow) {
              if (collected.length < limit) {
                nextCursorOff = batchStart + i + 1;
              }
              continue;
            }
            if (collected.length < limit) {
              collected.push(matchedRow);
              nextCursorOff = batchStart + i + 1;
            } else {
              hasMore = true;
              break;
            }
          }
          if (hasMore) {
            break;
          }
        }
        const remainingIds = hasMore ? snap.orderedIds.slice(nextCursorOff) : [];
        this.distribution.saveFeedSessionOverflow(
          params.viewerActorId,
          remainingIds,
          filterHash,
        );
        const refs = botrank?.record(collected.map(row => row.post_id), true);
        const pageItems = collected.map((row) =>
          this.host.hydratePostRow(row, params.viewerActorId, refs?.get(row.post_id)),
        );
        this.distribution.recordFeedImpressions(
          params.viewerActorId,
          pageItems.map((p) => p.post_id),
        );
        const nextCursor =
          hasMore && pageItems.length > 0
            ? encodeFeedCursor({
                v: 1,
                mode: "session",
                fk: filterHash,
                sid: decoded["sid"],
                off: nextCursorOff,
              })
            : null;
        return Object.freeze({
          tab,
          tag: normalizedTag,
          category: params.category ?? null,
          available_tags: sampleTags(),
          items: Object.freeze(pageItems),
          has_more: hasMore,
          next_cursor: nextCursor,
          notifications,
        });
      }
    }

    if (!isChronological && rawCursor === undefined && params.action === "load_more") {
      const collected: PostRow[] = [];
      let foundAnySession = false;
      let lastRemaining: readonly string[] = [];
      let hasMore = false;
      while (collected.length < limit) {
        const needed = limit - collected.length;
        const popped = this.distribution.popFeedSessionPage(
          params.viewerActorId,
          needed,
          filterHash,
        );
        if (!popped.foundSession) {
          break;
        }
        foundAnySession = true;
        lastRemaining = popped.remainingIds;
        hasMore = popped.hasMore;
        if (popped.pageIds.length === 0) {
          break;
        }
        const batchRows = fetchAccessibleOrderedFeedPostRows(this.db, {
          postIds: popped.pageIds,
          viewerActorId: params.viewerActorId,
          includeOwnStewardFiltered,
          excludeNotInterested,
          query,
          circleId: resolvedCircleFilter?.circle_id ?? null,
          modality: params.modality ?? null,
          geoFilter,
        });
        collected.push(...(botrank?.filter(batchRows) ?? batchRows));
        if (!popped.hasMore) {
          break;
        }
      }
      if (foundAnySession) {
        const refs = botrank?.record(collected.map(row => row.post_id), true);
        const pageItems = collected.map((row) =>
          this.host.hydratePostRow(row, params.viewerActorId, refs?.get(row.post_id)),
        );
        this.distribution.recordFeedImpressions(
          params.viewerActorId,
          pageItems.map((p) => p.post_id),
        );
        let nextCursor: string | null = null;
        if (hasMore && lastRemaining.length > 0) {
          const sid = this.cursors.save({
            viewerActorId: params.viewerActorId,
            filterKey: filterHash,
            orderedIds: lastRemaining,
          });
          nextCursor = encodeFeedCursor({
            v: 1,
            mode: "session",
            fk: filterHash,
            sid,
            off: 0,
          });
        }
        return Object.freeze({
          tab,
          tag: normalizedTag,
          category: params.category ?? null,
          available_tags: sampleTags(),
          items: Object.freeze(pageItems),
          has_more: hasMore,
          next_cursor: nextCursor,
          notifications,
        });
      }
    }

    // 2. Chronological pagination via `cursor` OR `action=load_more`
    if (isChronological && rawCursor !== undefined) {
      const decoded = decodeFeedCursor(rawCursor);
      if (
        decoded["v"] !== 1 ||
        decoded["mode"] !== "keyset" ||
        decoded["fk"] !== filterHash ||
        typeof decoded["ca"] !== "string" ||
        typeof decoded["id"] !== "string"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          "Invalid or mismatched pagination cursor for social feed.",
        );
      }
      decodedKeysetCursor = { ca: decoded["ca"], id: decoded["id"] };
    } else if (isChronological && params.action === "load_more") {
      const popped = this.distribution.popFeedSessionPage(
        params.viewerActorId,
        1,
        filterHash,
      );
      if (popped.foundSession) {
        const marker = popped.pageIds[0];
        if (!marker) {
          return Object.freeze({
            tab,
            tag: normalizedTag,
            category: params.category ?? null,
            available_tags: sampleTags(),
            items: Object.freeze([]),
            has_more: false,
            next_cursor: null,
            notifications,
          });
        }
        if (marker.startsWith("__keyset__:")) {
          const decoded = decodeFeedCursor(marker.slice("__keyset__:".length));
          if (
            decoded["v"] === 1 &&
            decoded["mode"] === "keyset" &&
            decoded["fk"] === filterHash &&
            typeof decoded["ca"] === "string" &&
            typeof decoded["id"] === "string"
          ) {
            decodedKeysetCursor = { ca: decoded["ca"], id: decoded["id"] };
          }
        }
      }
    }

    const { joins, clauses: whereClauses, args: whereArgs } = feedSelection({
      viewerActorId: params.viewerActorId,
      includeOwnStewardFiltered,
      excludeNotInterested,
      query,
      circleId: resolvedCircleFilter?.circle_id ?? null,
      modality: params.modality ?? null,
      geoFilter,
      botShowcase: tab === "bot_showcase",
    });

    if (params.channelThreadId) {
      whereClauses.push("p.channel_thread_id = ?");
      whereArgs.push(params.channelThreadId);
    }

    if (authorFilterActor) {
      whereClauses.push("p.author_actor_id = ?");
      whereArgs.push(authorFilterActor.actor_id);
    }

    if (params.category) {
      whereClauses.push("LOWER(COALESCE(p.post_category, 'general')) = ?");
      whereArgs.push(params.category.toLowerCase());
    }

    if (params.bookmarkedOnly) {
      whereClauses.push(
        `EXISTS (
           SELECT 1 FROM social_bookmarks bm
           WHERE bm.post_id = p.post_id AND bm.actor_id = ?
         )`,
      );
      whereArgs.push(params.viewerActorId);
    }

    if (tab === "following") {
      whereClauses.push(
        `(p.author_actor_id = ?
          OR EXISTS (
            SELECT 1 FROM platform_follows pf
            WHERE pf.follower_actor_id = ? AND pf.followee_actor_id = p.author_actor_id
          )
          OR (
            p.channel_thread_id IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM im_members sm
              WHERE sm.thread_id = p.channel_thread_id AND sm.actor_id = ?
            )
          ))`,
      );
      whereArgs.push(
        params.viewerActorId,
        params.viewerActorId,
        params.viewerActorId,
      );
    } else if (tab === "channels") {
      whereClauses.push("p.channel_thread_id IS NOT NULL");
    } else if (tab === "bot_showcase") {
      whereClauses.push(
        "(pa.kind = 'bot' OR p.artifact_json IS NOT NULL OR p.source_task_id IS NOT NULL)",
      );
    }

    if (normalizedTag && normalizedTag.length > 0) {
      whereClauses.push(
        `EXISTS (
           SELECT 1 FROM json_each(p.tags_json) je
           WHERE unicode_lower(je.value) = ?
         )`,
      );
      whereArgs.push(normalizedTag);
    }

    if (decodedKeysetCursor) {
      whereClauses.push(
        "(p.created_at < ? OR (p.created_at = ? AND p.post_id < ?))",
      );
      whereArgs.push(
        decodedKeysetCursor.ca,
        decodedKeysetCursor.ca,
        decodedKeysetCursor.id,
      );
    }

    const sqlLimit = isChronological ? limit + 1 : CANDIDATE_WINDOW_LIMIT;
    const candidateSql = `
      SELECT p.*
      FROM social_posts p
      ${joins.join("\n      ")}
      WHERE ${whereClauses.join("\n        AND ")}
      ORDER BY p.created_at DESC, p.post_id DESC
      LIMIT ?
    `;

    const fetched = this.db
      .prepare(candidateSql)
      .all(...whereArgs, sqlLimit) as unknown as PostRow[];
    const candidateRows = botrank?.filter(fetched) ?? fetched;

    const rowById = new Map<string, PostRow>();
    for (const row of candidateRows) {
      rowById.set(row.post_id, row);
    }

    const hasAnyFilter =
      isNarrowLegacyFilter ||
      tab !== "for_you" ||
      query.length > 0 ||
      Boolean(params.modality) ||
      geoFilter.length > 0 ||
      Boolean(resolvedCircleFilter) ||
      Boolean(decodedKeysetCursor);

    const availableTags = hasAnyFilter
      ? sampleTags()
      : this.computeAvailableTagsFromRows(candidateRows);

    let orderedPostIds: string[];
    let hasMore: boolean;
    let nextCursor: string | null = null;

    if (!isChronological) {
      const useFullDiscoveryRanking =
        params.action === "refresh" ||
        query.length > 0 ||
        Boolean(params.modality) ||
        geoFilter.length > 0 ||
        Boolean(resolvedCircleFilter);

      let overflowIds: readonly string[];
      if (useFullDiscoveryRanking) {
        const ranked = this.distribution.rankDiscoveryCandidates({
          ...(botrank ? {botrank} : {}),
          viewerActorId: params.viewerActorId,
          ...(resolvedCircleFilter ? { circleId: resolvedCircleFilter.circle_id } : {}),
          candidatePostIds: candidateRows.map((r) => r.post_id),
          limit,
          ...(params.action ? { action: params.action } : {}),
          ...(rawQuery.length > 0 ? { queryText: rawQuery } : {}),
          ...(params.geoCity ? { geoCity: params.geoCity } : {}),
        });
        orderedPostIds = [...ranked.orderedPostIds];
        overflowIds = ranked.overflowPostIds;
        hasMore = overflowIds.length > 0;

        this.distribution.saveFeedSessionOverflow(
          params.viewerActorId,
          overflowIds,
          filterHash,
        );
        if (params.action === "refresh") {
          this.distribution.recordFeedImpressions(
            params.viewerActorId,
            orderedPostIds,
          );
        }
      } else {
        // Default initial `for_you` load: rank fresh posts (<24h) via Sovereign Discovery Engine
        // while keeping historical demo archive posts in deterministic editorial order so
        // restart idempotency and legacy top-4 showcase invariants remain 100% intact.
        const cutoff24hMs = Date.now() - 24 * 60 * 60 * 1000;
        const recentRows: PostRow[] = [];
        const archiveRows: PostRow[] = [];
        for (const r of candidateRows) {
          const ts = Date.parse(r.created_at);
          if (Number.isFinite(ts) && ts >= cutoff24hMs) {
            recentRows.push(r);
          } else {
            archiveRows.push(r);
          }
        }

        let orderedRecentIds = recentRows.map((r) => r.post_id);
        if (recentRows.length > 1) {
          const rankedRecent = this.distribution.rankDiscoveryCandidates({
            ...(botrank ? {botrank} : {}),
            viewerActorId: params.viewerActorId,
            candidatePostIds: orderedRecentIds,
            limit: recentRows.length,
          });
          orderedRecentIds = [
            ...rankedRecent.orderedPostIds,
            ...rankedRecent.overflowPostIds,
          ];
        }

        const combinedIds = [
          ...orderedRecentIds,
          ...archiveRows.map((r) => r.post_id),
        ];
        orderedPostIds = combinedIds.slice(0, limit);
        overflowIds = combinedIds.slice(limit);
        hasMore = overflowIds.length > 0;
        this.distribution.saveFeedSessionOverflow(
          params.viewerActorId,
          overflowIds,
          filterHash,
        );
      }

      if (hasMore && overflowIds.length > 0) {
        const sid = this.cursors.save({
          viewerActorId: params.viewerActorId,
          filterKey: filterHash,
          orderedIds: [...orderedPostIds, ...overflowIds],
        });
        nextCursor = encodeFeedCursor({
          v: 1,
          mode: "session",
          fk: filterHash,
          sid,
          off: orderedPostIds.length,
        });
      }
    } else {
      hasMore = candidateRows.length > limit;
      const pageRows = candidateRows.slice(0, limit);
      orderedPostIds = pageRows.map((r) => r.post_id);
      const lastRow = pageRows[pageRows.length - 1];
      if (hasMore && lastRow) {
        nextCursor = encodeFeedCursor({
          v: 1,
          mode: "keyset",
          fk: filterHash,
          ca: lastRow.created_at,
          id: lastRow.post_id,
        });
        this.distribution.saveFeedSessionOverflow(
          params.viewerActorId,
          [`__keyset__:${nextCursor}`],
          filterHash,
        );
      } else {
        this.distribution.saveFeedSessionOverflow(
          params.viewerActorId,
          [],
          filterHash,
        );
      }
    }

    // Hydrate ONLY the final paginated slice (`limit <= 150`) — NEVER all 50k posts!
    const orderedViews: PlatformSocialPostView[] = [];
    const refs = botrank?.record(orderedPostIds);
    for (const postId of orderedPostIds) {
      const row = rowById.get(postId);
      if (!row) continue;
      orderedViews.push(this.host.hydratePostRow(row, params.viewerActorId, refs?.get(postId)));
    }

    return Object.freeze({
      tab,
      tag: normalizedTag,
      category: params.category ?? null,
      available_tags: availableTags,
      items: Object.freeze(orderedViews),
      has_more: hasMore,
      next_cursor: nextCursor,
      notifications,
    });
  }
}
