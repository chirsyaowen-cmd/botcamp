import { BotCampApiError } from "@botcamp/contracts";
import type { PlatformStore } from "../platform-store.js";
import { visibleDiscovery } from "./peer-discovery.js";
import { hasMatchRoom, hiddenOpportunity, resolveMatch } from "./recommend.js";
import { access, digest, table, unavailable } from "./store.js";

// Only a real, currently readable member match identifies the selected person.
// A name (possibly shared), room id, or a third party's intent is not sufficient.
export function selectedCandidate(store: PlatformStore, owner: string, intentId: string, matchId: string) {
  const db=store.getDatabaseHandle();
  const {mine,peer}=resolveMatch(db,owner,access(db,owner),matchId);
  if (mine.id!==intentId || hiddenOpportunity(db,mine,peer,matchId) ||
    (!hasMatchRoom(db,matchId) && visibleDiscovery(store,mine,peer,matchId)===null)) unavailable();
  return peer;
}

export function searchCandidates(store: PlatformStore, owner: string, intentId: string) {
  const db=store.getDatabaseHandle();
  const rows=db.prepare(`SELECT id FROM br_matches WHERE scope='members' AND (a=? OR b=?) ORDER BY id`)
    .all(intentId,intentId);
  return rows.flatMap(row=>{
    const matchId=String(row.id);
    try {
      const {alias,summary}=selectedCandidate(store,owner,intentId,matchId);
      return [{matchId,alias,summary}];
    } catch (error) {
      if (error instanceof BotCampApiError) return [];
      throw error;
    }
  });
}

function agreement(raw: string) {
  const text=raw.normalize("NFKC").trim();
  if (text.length>180 || /[?「」“”"\n]|不|别|没|取消|未定|未确认|可能|暂定|如果|假如|要是|能否|是否|的话|吗|听说|转述|他说|她说/u.test(text)) return false;
  return /就定|定在|定下|定好|敲定|说定|谈妥|确认合作|确定合作|就这么定|交给你|就你了/u.test(text) &&
    /今天|明天|后天|上午|下午|晚上|周[一二三四五六日天末]|星期[一二三四五六日天]|\d+(?:月|号|点|:\d)|合作|拍摄|剪辑|交稿|到场/u.test(text);
}

// Resolve again at delivery and when projecting the private notice. Nothing
// from the group transcript is stored in a notice or sent to another agent.
export function settlementHint(store: PlatformStore, owner: string, intentId: string, since: number) {
  const db=store.getDatabaseHandle();
  if (!table(db,"br_group_rooms")) return;
  const main=store.projectReviews.main(owner)?.actor_id;
  if (!main || store.isBlockedEitherDirection(owner,main)) return;
  const rows=db.prepare(`SELECT g.pair,g.room,m.message_id,m.updated_at
    FROM br_group_rooms g JOIN br_matches p ON g.pair=p.id
    JOIN im_members me ON me.thread_id=g.room AND me.actor_id=?
    JOIN im_members agent ON agent.thread_id=g.room AND agent.actor_id=?
    JOIN im_messages m ON m.thread_id=g.room AND m.sender_actor_id=me.actor_id
    WHERE (p.a=? OR p.b=?) AND p.scope='members' AND m.message_kind='text'
      AND m.retracted_at IS NULL AND m.forwarded_message_id IS NULL AND m.forwarded_post_id IS NULL
      AND m.created_at>=me.joined_at AND m.created_at>=agent.joined_at AND m.updated_at>?
      AND m.seq=(SELECT MAX(seq) FROM im_messages WHERE thread_id=g.room AND sender_actor_id=me.actor_id)
    ORDER BY m.updated_at DESC`).all(owner,main,intentId,intentId,new Date(since).toISOString());
  for (const row of rows) {
    const matchId=String(row.pair);
    try {
      const peer=selectedCandidate(store,owner,intentId,matchId);
      const people=db.prepare(`SELECT m.actor_id FROM im_members m JOIN platform_actors a
        ON a.actor_id=m.actor_id WHERE m.thread_id=? AND a.kind='human'`).all(String(row.room));
      if (people.length!==2 || !people.some(p=>p.actor_id===peer.owner)) continue;
      const m=store.getMessageByIdForViewer(String(row.message_id),main);
      if (!m || m.is_retracted || m.updated_at!==row.updated_at || !agreement(m.body)) continue;
      return {matchId,alias:peer.alias,at:Date.parse(m.updated_at),linkId:digest(m.message_id,m.updated_at)};
    } catch (error) {
      if (!(error instanceof BotCampApiError)) throw error;
    }
  }
}
