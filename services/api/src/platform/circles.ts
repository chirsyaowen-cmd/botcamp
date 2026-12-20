import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  API_ERROR_CODES, BotCampApiError, type CircleHubView, type CircleMineralTone,
  type CirclePairingView, type CircleSummaryView, type ContentModality,
  type CreateCircleRequest,
} from "@botcamp/contracts";
import { CircleHub } from "../circle-hub.js";
import type { CloudSyncServiceHost } from "../cloud-sync-service.js";
import { DistributionService, type DistributionServiceHost } from "../distribution-service.js";
import type {
  CircleDetailView, PlatformMessageView, PlatformSocialPostView, PlatformThreadSummary,
  ScreeningSessionView, PlatformStore,
} from "../platform-store.js";
import type { PostRow } from "./social-post.js";
import { safeJsonParse } from "./values.js";

type DistributionPorts = Omit<DistributionServiceHost,
  "getScreeningMatchedCount" | "getPostUniqueRepliersCount" |
  "getScreeningThreadIdForSession" | "listFollowingActorIds"
>;

interface CirclePorts extends DistributionPorts {
  readonly runInTransaction: <T>(fn: () => T) => T;
  readonly prepareStmt: (sql: string) => StatementSync;
  readonly requireActorRowById: (actorId: string) => void;
  readonly hydratePostRow: (post: PostRow, viewerActorId: string) => PlatformSocialPostView;
  readonly assertNotBlockedEitherDirection: (a: string, b: string) => void;
  readonly assertCanAccessSocialPostChannel: (channel: string | null, viewer: string) => void;
  readonly resolveAutoAssistBotForAuthor: (author: string) => { readonly actor_id: string };
  readonly inquireSocialPost: PlatformStore["inquireSocialPost"];
}

/** One scope per database. Use the same distribution policy for human, agent
 * and synchronized writes. Only validated circle pairings may create an IM room. */
export class CircleService {
  readonly distribution: DistributionService;
  private readonly db: DatabaseSync;
  private readonly host: CirclePorts;
  private readonly hub: CircleHub;

  constructor(db: DatabaseSync, host: CirclePorts) {
    this.db = db;
    this.host = host;
    this.distribution = new DistributionService({
      db,
      runInTransaction: host.runInTransaction,
      host: {
        getActorSnapshot: host.getActorSnapshot,
        canViewerAccessChannel: host.canViewerAccessChannel,
        isActorBlocked: host.isActorBlocked,
        isPostModeratedRemoved: host.isPostModeratedRemoved,
        createStewardBotActor: host.createStewardBotActor,
        syncStewardBotPrompt: host.syncStewardBotPrompt,
        getPostRowSnapshot: host.getPostRowSnapshot,
        ...(host.resyncPostsFtsForCircle ? { resyncPostsFtsForCircle: host.resyncPostsFtsForCircle } : {}),
        getScreeningMatchedCount: (postId) => {
          const r = host.prepareStmt(
            `SELECT COUNT(*) AS cnt FROM screening_sessions
             WHERE source_kind = 'post' AND source_post_id = ? AND status IN ('matched', 'handed_off')`,
          ).get(postId) as { readonly cnt: number } | undefined;
          return r?.cnt ?? 0;
        },
        getPostUniqueRepliersCount: (postId) => {
          const r = host.prepareStmt(
            "SELECT COUNT(DISTINCT author_actor_id) AS cnt FROM social_comments WHERE post_id = ?",
          ).get(postId) as { readonly cnt: number } | undefined;
          return r?.cnt ?? 0;
        },
        getScreeningThreadIdForSession: (sessionId) => {
          const r = host.prepareStmt(
            "SELECT thread_id FROM screening_sessions WHERE session_id = ?",
          ).get(sessionId) as { readonly thread_id: string } | undefined;
          return r?.thread_id ?? null;
        },
        listFollowingActorIds: (viewerActorId) =>
          new Set<string>(
            (
              host.prepareStmt(
                "SELECT followee_actor_id FROM platform_follows WHERE follower_actor_id = ?",
              ).all(viewerActorId) as { readonly followee_actor_id: string }[]
            ).map((r) => r.followee_actor_id),
          ),
      },
    });
    this.hub = new CircleHub(db);
  }

  syncAdapter(): Pick<CloudSyncServiceHost,
    "createSyncedCircle" | "joinExistingCircle" | "syncStewardBotPromptForCircle"
  > {
    return {
      createSyncedCircle: ({
        creatorActorId,
        item,
        memberActorId,
        memberRole,
        memberJoinedAt,
        useStewardAsCreator,
      }) =>
        this.distribution.createCircle({
          creatorActorId,
          slug: item.slug,
          title: item.title,
          manifesto: item.manifesto,
          steward_rules_zh: item.steward_rules_zh,
          mineral_tone: item.mineral_tone,
          geo_city: item.geo_city,
          ...(item.domain_tags !== undefined
            ? { domain_tags: item.domain_tags }
            : {}),
          ...(item.steward_custom_blacklist !== undefined
            ? { explicitBlacklist: item.steward_custom_blacklist }
            : {}),
          ...(memberActorId !== undefined ? { memberActorId } : {}),
          ...(memberRole !== undefined ? { memberRole } : {}),
          ...(memberJoinedAt !== undefined ? { memberJoinedAt } : {}),
          ...(useStewardAsCreator !== undefined
            ? { useStewardAsCreator }
            : {}),
          createdAt: item.updated_at,
        }),
      joinExistingCircle: ({
        circleIdOrSlug,
        actorId,
        role,
        joinedAt,
        preserveCircleUpdatedAt,
      }) =>
        this.distribution.joinCircle(
          circleIdOrSlug,
          actorId,
          role ?? "member",
          {
            ...(joinedAt !== undefined ? { joinedAt } : {}),
            ...(preserveCircleUpdatedAt !== undefined
              ? { preserveCircleUpdatedAt }
              : {}),
          },
        ),
      syncStewardBotPromptForCircle: this.host.syncStewardBotPrompt,
    };
  }

  circleHubRequest(actorId: string, input: unknown): Promise<CircleHubView> {
    return this.hub.request(actorId, input);
  }

  circleHub(actorId: string, input: unknown): CircleHubView {
    return this.hub.execute(actorId, input);
  }

  listCircles(params: {
    readonly viewerActorId: string;
    readonly q?: string;
    readonly geoCity?: string;
    readonly joinedOnly?: boolean;
    readonly limit?: number;
    readonly cursor?: string;
  }): {
    readonly joined: readonly CircleSummaryView[];
    readonly discover: readonly CircleSummaryView[];
    readonly total: number;
    readonly has_more: boolean;
    readonly next_cursor: string | null;
  } {
    this.host.requireActorRowById(params.viewerActorId);
    return this.distribution.listCircles(params);
  }

  createCircle(
    params: CreateCircleRequest & {
      readonly creatorActorId: string;
      readonly explicitBlacklist?: readonly string[];
    },
  ): { readonly circle: CircleSummaryView } {
    this.host.requireActorRowById(params.creatorActorId);
    const circle = this.distribution.createCircle(params);
    return Object.freeze({ circle });
  }

  getCircleDetail(params: {
    readonly circleIdOrSlug: string;
    readonly viewerActorId: string;
    readonly modality?: "all" | ContentModality;
    readonly sort?: "editorial" | "latest";
    readonly limit?: number;
    readonly cursor?: string;
  }): CircleDetailView {
    this.host.requireActorRowById(params.viewerActorId);
    const data = this.distribution.getCircleDetailIds(
      params.circleIdOrSlug,
      params.viewerActorId,
      {
        ...(params.modality !== undefined ? { modality: params.modality } : {}),
        ...(params.sort !== undefined ? { sort: params.sort } : {}),
        ...(params.limit !== undefined ? { limit: params.limit } : {}),
        ...(params.cursor !== undefined ? { cursor: params.cursor } : {}),
      },
    );

    const hydrateIds = (ids: readonly string[]): readonly PlatformSocialPostView[] => {
      const views: PlatformSocialPostView[] = [];
      for (const postId of ids) {
        const row = this.db
          .prepare("SELECT * FROM social_posts WHERE post_id = ?")
          .get(postId) as PostRow | undefined;
        if (!row) continue;
        views.push(this.host.hydratePostRow(row, params.viewerActorId));
      }
      return Object.freeze(views);
    };

    return Object.freeze({
      circle: data.circle,
      facets: data.facets,
      pinned_posts: hydrateIds(data.pinned_post_ids),
      stream_posts: hydrateIds(data.stream_post_ids),
      essence_posts: hydrateIds(data.essence_post_ids),
      pairings: data.pairings,
      has_more: data.has_more,
      next_cursor: data.next_cursor,
    });
  }

  joinCircle(params: {
    readonly circleIdOrSlug: string;
    readonly actorId: string;
  }): { readonly circle: CircleSummaryView; readonly joined: boolean } {
    this.host.requireActorRowById(params.actorId);
    return this.distribution.joinCircle(params.circleIdOrSlug, params.actorId);
  }

  leaveCircle(params: {
    readonly circleIdOrSlug: string;
    readonly actorId: string;
  }): { readonly circle: CircleSummaryView; readonly joined: boolean } {
    this.host.requireActorRowById(params.actorId);
    return this.distribution.leaveCircle(params.circleIdOrSlug, params.actorId);
  }

  updateCircle(params: {
    readonly circleIdOrSlug: string;
    readonly actorId: string;
    readonly title?: string;
    readonly manifesto?: string;
    readonly geo_city?: string | null;
    readonly domain_tags?: readonly string[];
    readonly mineral_tone?: CircleMineralTone;
    readonly steward_rules_zh?: string;
    readonly steward_blacklist?: readonly string[];
  }): { readonly circle: CircleSummaryView } {
    this.host.requireActorRowById(params.actorId);
    const circle = this.distribution.updateCircle(
      params.circleIdOrSlug,
      params.actorId,
      {
        ...(params.title !== undefined ? { title: params.title } : {}),
        ...(params.manifesto !== undefined
          ? { manifesto: params.manifesto }
          : {}),
        ...(params.geo_city !== undefined ? { geo_city: params.geo_city } : {}),
        ...(params.domain_tags !== undefined
          ? { domain_tags: params.domain_tags }
          : {}),
        ...(params.mineral_tone !== undefined
          ? { mineral_tone: params.mineral_tone }
          : {}),
        ...(params.steward_rules_zh !== undefined
          ? { steward_rules_zh: params.steward_rules_zh }
          : {}),
        ...(params.steward_blacklist !== undefined
          ? { steward_blacklist: params.steward_blacklist }
          : {}),
      },
    );
    return Object.freeze({ circle });
  }

  updateCircleSteward(params: {
    readonly circleIdOrSlug: string;
    readonly actorId: string;
    readonly manifesto?: string;
    readonly steward_rules_zh?: string;
    readonly mineral_tone?: CircleMineralTone;
    readonly steward_blacklist?: readonly string[];
  }): { readonly circle: CircleSummaryView } {
    this.host.requireActorRowById(params.actorId);
    const circle = this.distribution.updateCircleSteward(
      params.circleIdOrSlug,
      params.actorId,
      {
        ...(params.manifesto !== undefined ? { manifesto: params.manifesto } : {}),
        ...(params.steward_rules_zh !== undefined
          ? { steward_rules_zh: params.steward_rules_zh }
          : {}),
        ...(params.mineral_tone !== undefined
          ? { mineral_tone: params.mineral_tone }
          : {}),
        ...(params.steward_blacklist !== undefined
          ? { steward_blacklist: params.steward_blacklist }
          : {}),
      },
    );
    return Object.freeze({ circle });
  }

  toggleCircleEssence(params: {
    readonly circleIdOrSlug: string;
    readonly postId: string;
    readonly actorId: string;
    readonly is_essence?: boolean;
    readonly is_pinned?: boolean;
    readonly admit_filtered?: boolean;
    readonly steward_action?: "approve";
  }): { readonly post: PlatformSocialPostView; readonly circle: CircleSummaryView } {
    this.host.requireActorRowById(params.actorId);
    const res = this.distribution.toggleCircleEssence(
      params.circleIdOrSlug,
      params.postId,
      params.actorId,
      {
        ...(params.is_essence !== undefined
          ? { is_essence: params.is_essence }
          : {}),
        ...(params.is_pinned !== undefined ? { is_pinned: params.is_pinned } : {}),
        ...(params.admit_filtered !== undefined
          ? { admit_filtered: params.admit_filtered }
          : {}),
        ...(params.steward_action !== undefined
          ? { steward_action: params.steward_action }
          : {}),
      },
    );
    const row = this.db
      .prepare("SELECT * FROM social_posts WHERE post_id = ?")
      .get(res.postId) as PostRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Post "${res.postId}" not found.`,
      );
    }
    return Object.freeze({
      post: this.host.hydratePostRow(row, params.actorId),
      circle: res.circle,
    });
  }

  connectCirclePairing(params: {
    readonly circleIdOrSlug: string;
    readonly pairingId: string;
    readonly actorId: string;
  }): {
    readonly pairing: CirclePairingView;
    readonly session: ScreeningSessionView | null;
    readonly hostSession?: ScreeningSessionView | null;
    readonly thread: PlatformThreadSummary;
    readonly created: boolean;
    readonly welcomeMessage: PlatformMessageView | null;
    readonly initialMessageRecord: PlatformMessageView | null;
    readonly memberActorIds: readonly string[];
  } {
    return this.host.runInTransaction(() => {
      this.host.requireActorRowById(params.actorId);
      const { circle, pairing } = this.distribution.getPairingRowForConnect(
        params.circleIdOrSlug,
        params.pairingId,
      );
      if (pairing.status === "dismissed") {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Pairing "${params.pairingId}" is no longer available.`,
        );
      }
      if (
        params.actorId !== pairing.actor_a_id &&
        params.actorId !== pairing.actor_b_id
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          "Only the two matched post authors can initiate a pairing connection.",
        );
      }

      const targetPostId =
        params.actorId === pairing.actor_a_id
          ? pairing.post_b_id
          : pairing.post_a_id;
      const myPostId =
        params.actorId === pairing.actor_a_id
          ? pairing.post_a_id
          : pairing.post_b_id;

      // Validate BOTH posts' existence, moderation state, Steward admission, bilateral blocks,
      // and channel access BEFORE mutating any screening flags, sessions, or pairing status!
      const targetPostRow = this.db
        .prepare("SELECT * FROM social_posts WHERE post_id = ?")
        .get(targetPostId) as PostRow | undefined;
      const myPostRow = this.db
        .prepare("SELECT * FROM social_posts WHERE post_id = ?")
        .get(myPostId) as PostRow | undefined;

      if (!targetPostRow || !myPostRow) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Paired post "${!targetPostRow ? targetPostId : myPostId}" not found.`,
        );
      }

      if (
        this.host.isPostModeratedRemoved(targetPostRow.post_id) ||
        this.host.isPostModeratedRemoved(myPostRow.post_id)
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Pairing "${params.pairingId}" is no longer accessible because a paired post was removed.`,
        );
      }

      const targetBundle = this.distribution.getPostDistributionBundle(
        targetPostRow.post_id,
      );
      const myBundle = this.distribution.getPostDistributionBundle(
        myPostRow.post_id,
      );
      if (
        targetBundle.circleAdmission !== "admitted" ||
        myBundle.circleAdmission !== "admitted" ||
        targetBundle.primaryCircleId !== circle.circle_id ||
        myBundle.primaryCircleId !== circle.circle_id
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Pairing "${params.pairingId}" is no longer valid in circle "${circle.slug}".`,
        );
      }

      this.host.assertNotBlockedEitherDirection(
        pairing.actor_a_id,
        pairing.actor_b_id,
      );
      this.host.assertCanAccessSocialPostChannel(
        targetPostRow.channel_thread_id,
        params.actorId,
      );
      this.host.assertCanAccessSocialPostChannel(
        myPostRow.channel_thread_id,
        params.actorId,
      );

      const highlights = safeJsonParse<string[]>(pairing.highlights_json, []);
      const initialMessage = [
        `您好！我从「${circle.title}」的守圈撮合推荐（契合度 ${pairing.match_score_100} 分）看到您的帖子。`,
        myPostRow.title ? `我的对应帖：《${myPostRow.title}》。` : "",
        `撮合摘要：${pairing.reason_zh}`,
        highlights.length > 0 ? `关键匹配点：${highlights.join(" · ")}` : "",
      ]
        .filter((s) => s.length > 0)
        .join("\n");

      // Ensure target post has AI screening enabled so 1-click pairing always bridges into
      // a real 3-party `screening_sessions` reception thread guided by the Circle Steward Bot
      if (targetPostRow.screening_enabled !== 1) {
        const distMeta = targetBundle.distribution;
        const stewardRow = circle.steward_bot_actor_id
          ? this.host.getActorSnapshot(circle.steward_bot_actor_id)
          : null;
        const botRow =
          stewardRow && stewardRow.kind === "bot"
            ? stewardRow
            : this.host.resolveAutoAssistBotForAuthor(targetPostRow.author_actor_id);
        const goal = (
          distMeta?.implicit_criteria?.goal_summary ||
          targetPostRow.title ||
          targetPostRow.body.slice(0, 180)
        ).slice(0, 600);
        const questions = (
          distMeta?.implicit_criteria?.auto_questions ||
          "方便确认一下您的核心要求、预算范围和方便衔接的时间吗？"
        ).slice(0, 600);
        const rejectRules = (
          distMeta?.implicit_criteria?.dealbreakers.join("、") ||
          circle.steward_rules_zh
        ).slice(0, 600);

        this.db
          .prepare(
            `UPDATE social_posts
             SET screening_enabled = 1,
                 screening_bot_actor_id = ?,
                 screening_goal = ?,
                 screening_questions = ?,
                 screening_reject_rules = ?,
                 updated_at = ?
             WHERE post_id = ?`,
          )
          .run(
            botRow.actor_id,
            goal,
            questions,
            rejectRules,
            new Date().toISOString(),
            targetPostId,
          );
      }

      const inquireRes = this.host.inquireSocialPost({
        postId: targetPostId,
        applicantActorId: params.actorId,
        initialMessage,
      });

      const updatedPairing = this.distribution.markPairingConnected(
        pairing.pairing_id,
        inquireRes.session?.session_id ?? null,
        params.actorId,
      );

      return Object.freeze({
        pairing: updatedPairing,
        session: inquireRes.session,
        hostSession: inquireRes.hostSession ?? null,
        thread: inquireRes.thread,
        created: inquireRes.created,
        welcomeMessage: inquireRes.welcomeMessage,
        initialMessageRecord: inquireRes.initialMessageRecord,
        memberActorIds: inquireRes.memberActorIds,
      });
    });
  }
}
