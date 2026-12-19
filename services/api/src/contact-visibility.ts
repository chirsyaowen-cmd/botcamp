import type { DatabaseSync } from "node:sqlite";
import type { PublicActorView } from "./platform-store.js";
import { BotRankNegotiations } from "./botrank/negotiation.js";
import { table } from "./botrank/store.js";

// The system copies a post title into forwards and saved items. Keep group
// comments readable, but never expose that copy via previews or search.
// CASE short-circuits before the lookup for ordinary chat messages.
export const visiblePostSummary = `CASE
  WHEN m.forwarded_post_id IS NULL THEN TRUE
  WHEN m.body NOT LIKE '转发动态：%' AND m.body NOT LIKE '⭐ 收藏动态：%' THEN TRUE
  ELSE EXISTS (
    SELECT 1 FROM social_posts p
    JOIN platform_actors author ON author.actor_id=p.author_actor_id
    JOIN platform_actors viewer ON viewer.actor_id=?
    LEFT JOIN im_threads ch ON ch.thread_id=p.channel_thread_id
    LEFT JOIN dist_post_enrichments e ON e.post_id=p.post_id
    WHERE p.post_id=m.forwarded_post_id
      AND (ch.thread_id IS NULL OR ch.is_public=1 OR EXISTS (
        SELECT 1 FROM im_members mem WHERE mem.thread_id=ch.thread_id AND mem.actor_id=viewer.actor_id))
      AND (p.author_actor_id=viewer.actor_id OR COALESCE(e.circle_admission,'')<>'steward_filtered')
      AND COALESCE((SELECT action FROM bc_moderation_actions
        WHERE target_kind='post' AND target_id=p.post_id ORDER BY rowid DESC LIMIT 1),'')<>'admin_remove'
      AND NOT EXISTS (SELECT 1 FROM bc_actor_blocks b
        WHERE (b.blocker_actor_id IN (viewer.actor_id,viewer.owner_actor_id)
          AND b.blocked_actor_id IN (author.actor_id,author.owner_actor_id))
           OR (b.blocked_actor_id IN (viewer.actor_id,viewer.owner_actor_id)
          AND b.blocker_actor_id IN (author.actor_id,author.owner_actor_id)))
  ) END`;
export const messageSummary = `CASE WHEN ${visiblePostSummary} THEN m.body ELSE '转发了一条动态' END AS body`;

// A blocked direct conversation must disappear as a whole, including the
// viewer's own messages and the peer identity in saved search results.
export const visibleThread = `((t.thread_kind<>'direct' AND t.is_screening_thread=0) OR NOT EXISTS (
  SELECT 1 FROM im_members peer JOIN platform_actors p ON p.actor_id=peer.actor_id
  JOIN bc_actor_blocks blk ON
    (blk.blocker_actor_id=m.actor_id AND blk.blocked_actor_id IN (p.actor_id,p.owner_actor_id))
    OR (blk.blocked_actor_id=m.actor_id AND blk.blocker_actor_id IN (p.actor_id,p.owner_actor_id))
  WHERE peer.thread_id=t.thread_id AND peer.actor_id<>m.actor_id))`;

// Shared messages retain their author attribution. A member entry must
// not provide the rest of a blocked contact's profile or agent settings.
export function identityOnly(actor: PublicActorView): PublicActorView {
  return Object.freeze({
    ...actor, bio:"", role_title:"", gatekeeper:null, online_state:"offline",
    bot_engine:null, oar_runtime_family:null, connector_id:null, cloud_provider_id:null,
    cloud_model:null, default_permission_profile:null, slash_commands:Object.freeze([]),
    owner_handle:null, bot_template_id:null, bot_ask_questions:"", bot_reject_rules:"", villager:null,
  });
}

// Run in the block transaction. Suppression at read time alone would let
// undelivered items reappear if the block were lifted before the next tick.
export function cancelPendingContact(db:DatabaseSync, a:string, b:string) {
  if (table(db,"im_invitations")) {
    db.prepare("DELETE FROM im_invitations WHERE (sender=? AND recipient=?) OR (sender=? AND recipient=?)")
      .run(a,b,b,a);
    db.prepare("DELETE FROM im_contacts WHERE a=? AND b=? AND accepted=0").run(...[a,b].sort());
  }
  if (table(db,"botrank_negotiations")) {
    const rows=db.prepare(`SELECT match_id FROM botrank_negotiations
      WHERE (first_owner=? AND second_owner=?) OR (first_owner=? AND second_owner=?)`).all(a,b,b,a);
    if (rows.length) {
      const talks=new BotRankNegotiations(db);
      for (const row of rows) talks.stopPending(String(row.match_id));
    }
  }
  for (const [owner,peer] of [[a,b],[b,a]] as const) {
    db.prepare(`UPDATE im_notice_items SET state='cancelled'
      WHERE owner=? AND state='open' AND (
        (kind='progress' AND source IN (SELECT message_id FROM im_messages WHERE sender_actor_id=?))
        OR (kind='change' AND room IN (SELECT id FROM br_watches WHERE owner=? AND other=?)))`)
      .run(owner,peer,owner,peer);
    if (table(db,"br_matches")) {
      db.prepare(`UPDATE im_notice_items SET state='cancelled'
        WHERE owner=? AND state='open' AND kind IN ('match','reconnect')
          AND COALESCE(NULLIF(room,''),substr(source,7)) IN (
            SELECT pair.id FROM br_matches pair JOIN br_intents i ON i.id IN (pair.a,pair.b)
            WHERE i.owner=?)`).run(owner,peer);
    }
  }
}
