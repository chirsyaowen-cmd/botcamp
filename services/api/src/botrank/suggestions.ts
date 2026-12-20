import type { DatabaseSync } from "node:sqlite";
import {
  collaborationKey, collaborationSummary, collaborationTurn,
  type CollaborationFields, type CollaborationSuggestion, type RankAction, type RankView,
} from "@botcamp/contracts";
import type { PlatformStore } from "../platform-store.js";
import { clean, invalid } from "../circle-rules.js";
import { searchState } from "./search.js";
import type { IntentRow } from "./store.js";
import { getGrant, isPeerGrant, peerConsent, peerFirst } from "./prechat-grant.js";
import { currentIdentity } from "./privacy-policy.js";
import { denied, digest, stale, table } from "./store.js";

const fingerprint = (fields: CollaborationFields) => digest(collaborationKey(fields));

// A request can also have been entered manually, or paused from another client.
function existing(db: DatabaseSync, owner: string, key: string) {
  if (!table(db, "br_intents")) return false;
  return db.prepare(`SELECT summary FROM br_intents WHERE owner=? AND scope='members'
    AND status IN ('active','draft') AND fingerprint<>'' AND expires>?`).all(owner, Date.now()).some(row => {
      const fields = collaborationTurn(String(row.summary))?.fields;
      return fields && fingerprint(fields) === key;
    });
}

export function propose(db: DatabaseSync, owner: string, source: string, body: string,
  respond: (text: string) => string) {
  const turn = collaborationTurn(body);
  if (!turn) return;
  if (!turn.fields) return respond(turn.reply);
  const key = fingerprint(turn.fields);
  const previous = db.prepare(`SELECT reply FROM im_match_suggestions
    WHERE owner=? AND (need=? OR revised=?)`).get(owner, key, key);
  if (previous || existing(db, owner, key)) {
    return respond("这条需求之前聊过了，我不会重复添加。");
  }
  const reply = respond(turn.reply);
  db.prepare("INSERT INTO im_match_suggestions(owner,source,reply,need) VALUES(?,?,?,?)")
    .run(owner, source, reply, key);
  return reply;
}

// Re-read the owner's original turn. No copied chat body or memory in the suggestion table.
export function suggestionFor(store: PlatformStore, owner: string, id: string): CollaborationSuggestion | undefined {
  const db = store.getDatabaseHandle();
  const row = db.prepare(`SELECT s.intent,s.dismissed,m.body,r.sender_actor_id AS agent
    FROM im_match_suggestions s JOIN im_messages m ON m.message_id=s.source
    JOIN im_messages r ON r.message_id=s.reply AND r.thread_id=m.thread_id
    WHERE s.owner=? AND s.reply=? AND m.sender_actor_id=?
      AND m.edited_at IS NULL AND m.retracted_at IS NULL AND r.retracted_at IS NULL AND r.edited_at IS NULL`)
    .get(owner, id, owner);
  if (!row || store.projectReviews.main(owner)?.actor_id !== row.agent ||
      store.isBlockedEitherDirection(owner, String(row.agent))) return;
  const fields = collaborationTurn(String(row.body))?.fields;
  if (!fields) return;
  if (!row.intent) return {...fields, id, status:row.dismissed ? "dismissed" : "pending"};
  const intentId = String(row.intent);
  const listing = db.prepare(`SELECT *,json_extract(structured,'$.profileIdentity') AS managed FROM br_intents
    WHERE id=? AND owner=? AND scope='members' AND fingerprint<>''`).get(intentId, owner);
  if (!listing || listing.status === "withdrawn")return {...fields, id, status:"ended"};
  const {revision,longTerm,deadline,endReason}=searchState(db,listing as unknown as IntentRow);
  const times={revision,longTerm,...(longTerm?{}:{expiresAt:deadline})};
  if (endReason || Number(listing.expires) <= Date.now())
    return {...fields,id,intentId,...times,status:"ended",endReason:endReason??"expired"};
  const meeting=listing.managed && fields.goal==="交流经验";
  const first=!!meeting && peerFirst(db,intentId);
  const matchOnly=meeting && !first && db.prepare(`SELECT 1 FROM br_privacy p WHERE p.intent=? AND p.chat=0
    AND p.auto_group=0 AND NOT EXISTS (SELECT 1 FROM br_intro_grants g WHERE g.intent=p.intent)`).get(intentId);
  const receipt=first || matchOnly ? {peerSearch:true,peerFirst:first,
    peerChat:peerConsent(db,intentId),grantVersion:getGrant(db,intentId)?.version??0} : {};
  return {...fields, id, intentId,...times,...receipt, summary:String(listing.summary), alias:listing.managed?currentIdentity(db,owner).name:String(listing.alias),
    status:listing.status === "active" ? "matching" : "paused"};
}

export function decideSuggestion(store: PlatformStore, owner: string,
  action: Extract<RankAction,{kind:"suggestion"}>, start: (summary:string, alias:string) => RankView): RankView {
  const db = store.getDatabaseHandle();
  const id = clean(action.id, 128, "建议");
  const item = suggestionFor(store, owner, id);
  if (!item || action.circleId !== undefined) denied();
  if (item.status !== "pending") stale("这条建议已处理，请刷新查看。");
  if (action.decision === "dismiss") {
    const result = db.prepare(`UPDATE im_match_suggestions SET dismissed=1
      WHERE owner=? AND reply=? AND dismissed=0 AND intent IS NULL`).run(owner, id);
    if (!result.changes) stale();
    return {intents:[], cards:[], notice:"已忽略这条建议。"};
  }
  if (action.decision !== "confirm" || !action.fields) invalid("请先核对匹配信息。");
  const fields = {
    who:clean(action.fields.who,32,"合作对象"),
    goal:clean(action.fields.goal,64,"合作内容"),
    requirements:clean(action.fields.requirements,56,"具体要求",true),
    alias:action.privacy===undefined?clean(action.fields.alias,32,"化名"):currentIdentity(db,owner).name,
  };
  if (action.fields.peerSummary!==undefined || isPeerGrant(action.prechat)) {
    const chat=isPeerGrant(action.prechat);
    if (item.goal!=="交流经验" || fields.goal!==item.goal || !action.privacy ||
        action.privacy.chat!==chat || action.privacy.group || (!chat && (action.prechat || action.introduction)))
      denied("请分别确认本条意图的匹配和同行预聊。");
  }
  const key = fingerprint(fields);
  const summary = action.fields.peerSummary===undefined ? collaborationSummary(fields)
    : clean(action.fields.peerSummary,160,"对外介绍");
  if (summary.length > 160) invalid("请将匹配摘要缩短到 160 字以内。");
  // Claim once inside the same transaction as publication, including after edits.
  const claim = db.prepare(`UPDATE im_match_suggestions SET revised=?
    WHERE owner=? AND reply=? AND dismissed=0 AND intent IS NULL`).run(key, owner, id);
  if (!claim.changes) stale();
  if (existing(db,owner,key) || db.prepare(`SELECT 1 FROM im_match_suggestions
    WHERE owner=? AND reply<>? AND (need=? OR revised=?) AND dismissed=0`).get(owner,id,key,key))
    stale("已有相同需求，请查看原建议或我的意图。");
  const result = start(summary, fields.alias);
  if (!result.intentId) stale();
  db.prepare("UPDATE im_match_suggestions SET intent=? WHERE owner=? AND reply=?").run(result.intentId, owner, id);
  return result;
}
