import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { BotCampApiError } from "@botcamp/contracts";
import { clean, invalid } from "./circle-rules.js";
import type { PlatformStore } from "./platform-store.js";
import { contactAllowed, contactToken } from "./botrank/contact-policy.js";
import { suppressionFilter } from "./botrank/recommendation-rules.js";
import { active, assertAllowed, resolveMatch } from "./botrank/recommend.js";
import { currentIdentity, validatePrivacy } from "./botrank/privacy-policy.js";
import { prechats } from "./botrank/prechat.js";
import { authorizedGrant, clearGrant } from "./botrank/prechat-grant.js";
import { access, atomic, decode, denied, digest, stale, table, unavailable } from "./botrank/store.js";
import { statementConditions, termsReply } from "./botrank/condition-sources.js";
import { observeMatch, watchState } from "./botrank/watch.js";
import { botRankFor } from "./botrank/service.js";
import { listPrivacyFiles, privacyFiles, privacyFileVisible } from "./privacy-files.js";
import { introductionPause, matchedGroups, privacyGroup } from "./privacy-group.js";

type Input = Record<string,unknown>;
type Policy = {intent:string; revision:number; chat:number; auto_group:number; project:string; ceiling:string; notes:string};
type Prompt = {id:string; owner:string; recipient:string; intent:string; match_id:string; revision:number;
  peer_revision:number; status:string; scope:string; expires:number; main:string};
const day=86_400_000;

// Messages reference grants, never copies of private facts. Only the owner's
// policy row holds the source value. Neither prompts nor notes enter IM search.
function migrate(db:DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS prechat_prompts(
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, recipient TEXT NOT NULL, intent TEXT NOT NULL,
    match_id TEXT NOT NULL REFERENCES br_matches(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, peer_revision INTEGER NOT NULL, main TEXT NOT NULL,
    status TEXT NOT NULL, scope TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS prechat_decisions ON prechat_prompts(owner,intent,revision,status);
    CREATE TABLE IF NOT EXISTS prechat_messages(
    id TEXT PRIMARY KEY, match_id TEXT NOT NULL REFERENCES br_matches(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL, sender TEXT NOT NULL, agent INTEGER NOT NULL, body TEXT NOT NULL,
    permission TEXT, token TEXT, created INTEGER NOT NULL, UNIQUE(match_id,seq));
    CREATE TABLE IF NOT EXISTS prechat_conditions(
    message_id TEXT NOT NULL REFERENCES prechat_messages(id) ON DELETE CASCADE,
    field TEXT NOT NULL, authority TEXT NOT NULL, PRIMARY KEY(message_id,field));
    CREATE TABLE IF NOT EXISTS prechat_controls(
    match_id TEXT NOT NULL REFERENCES br_matches(id) ON DELETE CASCADE, owner TEXT NOT NULL,
    takeover INTEGER NOT NULL DEFAULT 0, guidance TEXT NOT NULL DEFAULT '', PRIMARY KEY(match_id,owner));
    CREATE TABLE IF NOT EXISTS prechat_receipts(
    owner TEXT NOT NULL, client TEXT NOT NULL, fingerprint TEXT NOT NULL, PRIMARY KEY(owner,client));`);
}

function policy(db:DatabaseSync,id:string) {
  const row=db.prepare("SELECT * FROM br_privacy WHERE intent=?").get(id) as Policy|undefined;
  if(!row)unavailable();
  return row;
}

function pair(store:PlatformStore,owner:string,matchId:string) {
  const db=store.getDatabaseHandle();
  const {mine,peer}=resolveMatch(db,owner,access(db,owner),matchId);
  if(!decode(mine).profileIdentity || !decode(peer).profileIdentity)unavailable();
  const self=policy(db,mine.id),other=policy(db,peer.id);
  const control=(actor:string)=>db.prepare("SELECT * FROM prechat_controls WHERE match_id=? AND owner=?").get(matchId,actor);
  const ours=control(owner),theirs=control(peer.owner);
  const automatic=db.prepare("SELECT session_json FROM br_prechats WHERE id=?").get(matchId);
  const session=automatic?JSON.parse(String(automatic.session_json)) as {
    expires:number; state:string; parties:{owner:string;human:boolean}[]
  }:undefined;
  const started=db.prepare("SELECT created FROM prechat_messages WHERE match_id=? AND seq=1").get(matchId);
  const text=mine.summary+" "+peer.summary;
  const horizon=/今天|今晚|尽快|急需/u.test(text)?day:/本周|周[一二三四五六日天]|这周/u.test(text)?7*day:30*day;
  const expires=Math.min(session?.expires??Infinity,mine.expires,peer.expires,Number(started?.created??Date.now())+horizon);
  const enabled=!!(self.chat && other.chat && expires>Date.now() && (!session || session.state==="open") &&
    contactAllowed(db,mine,peer));
  return {mine,peer,self,other,expires,enabled,automatic:!!session,
    takeover:session?.parties.find(p=>p.owner===owner)?.human??!!ours?.takeover,
    peerTaken:session?.parties.find(p=>p.owner===peer.owner)?.human??!!theirs?.takeover,
    guidance:String(ours?.guidance??"")};
}
type Pair = ReturnType<typeof pair>;

function append(db:DatabaseSync,match:string,sender:string,agent:boolean,body:string,permission?:string,token?:string) {
  const id=randomUUID();
  db.prepare(`INSERT INTO prechat_messages(id,match_id,seq,sender,agent,body,permission,token,created)
    SELECT ?,?,COALESCE(MAX(seq),0)+1,?,?,?,?,?,? FROM prechat_messages WHERE match_id=?`)
    .run(id,match,sender,Number(agent),body,permission??null,token??null,Date.now(),match);
  return id;
}

function authority(m:Pair) {
  return digest(...[m.mine.id+":"+m.self.revision,m.peer.id+":"+m.other.revision].sort());
}

// Only an actual send can bind a statement to a source. Store no excerpts.
// The field marker survives retraction so an older answer cannot resurface.
function statement(db:DatabaseSync,matchId:string,m:Pair,agent:boolean,text:string) {
  const sender=agent?m.peer.owner:m.mine.owner;
  const body=agent?termsReply(text):text;
  const id=append(db,matchId,sender,agent,body);
  const keys=new Set(statementConditions(body,agent).map(f=>f.key));
  // An agreement to take a job was tied to the previous time window.
  if(keys.has("schedule"))keys.add("scope");
  for(const key of keys){
    db.prepare("INSERT INTO prechat_conditions(message_id,field,authority) VALUES(?,?,?)")
      .run(id,key,authority(m));
  }
}

function transcriptVersion(db:DatabaseSync,matchId:string) {
  const row=db.prepare(`SELECT COUNT(*)+COUNT(CASE WHEN body='' AND permission IS NULL AND token IS NULL
    THEN 1 END) AS version FROM prechat_messages WHERE match_id=?`).get(matchId);
  return Number(row?.version);
}

function retract(store:PlatformStore,owner:string,input:Input) {
  const db=store.getDatabaseHandle();
  const matchId=clean(input.matchId,128,"匹配");
  pair(store,owner,matchId);
  const id=clean(input.messageId,128,"消息编号");
  const row=db.prepare(`SELECT body FROM prechat_messages WHERE id=? AND match_id=? AND sender=?
    AND permission IS NULL AND token IS NULL`).get(id,matchId,owner);
  if(!row)unavailable();
  if(row.body){
    db.prepare("UPDATE prechat_messages SET body='' WHERE id=? AND match_id=? AND sender=?").run(id,matchId,owner);
    observeMatch(store,matchId,true);
  }
  return {ok:true};
}

// Share exactly the two reviewed public summaries. Preserve takeover and
// already delivered turns. There is no automatic follow-up to a silent peer.
export function introduceProfiles(store:PlatformStore,owner:string,matchId:string) {
  const db=store.getDatabaseHandle();
  migrate(db);
  const m=pair(store,owner,matchId);
  if (m.automatic || !m.enabled || m.takeover || m.peerTaken ||
      db.prepare("SELECT 1 FROM prechat_messages WHERE match_id=?").get(matchId)) return;
  for (const side of [m.mine,m.peer]) {
    mainId(store,side.owner);
    append(db,matchId,side.owner,true,side.summary);
  }
}

function mainId(store:PlatformStore,owner:string) {
  const main=store.projectReviews.main(owner);
  if(!main||store.isBlockedEitherDirection(owner,main.actor_id))denied("请先检查主 Agent 设置。");
  return main.actor_id;
}

function eligible(p:Prompt,pair:Pair) {
  return p.owner===pair.mine.owner && p.intent===pair.mine.id && p.revision===pair.self.revision &&
    p.recipient===pair.peer.owner && p.peer_revision===pair.other.revision && p.expires>Date.now() &&
    pair.enabled && !pair.takeover && !!pair.self.project;
}

function decision(store:PlatformStore,owner:string,input:Input) {
  const db=store.getDatabaseHandle();
  const id=clean(input.id,128,"确认编号");
  const row=db.prepare("SELECT * FROM prechat_prompts WHERE id=? AND owner=?").get(id,owner) as Prompt|undefined;
  if(!row)unavailable();
  if(input.op==="cancel") {
    db.prepare("UPDATE prechat_prompts SET status='cancelled' WHERE id=?").run(id);
    return {status:"cancelled"};
  }
  const match=pair(store,owner,row.match_id);
  if(!eligible(row,match)||mainId(store,owner)!==row.main)stale();
  if(input.op==="deliver"){
    if(row.status==="sent")return {status:"sent"};
    if(row.status!=="approved")denied();
    const claim=db.prepare("UPDATE prechat_prompts SET status='sent' WHERE id=? AND status='approved'").run(id);
    if(!claim.changes)stale();
    // An intent-wide answer supersedes open questions about the same field.
    // A stale confirmation card must no longer claim to narrow that grant.
    if(row.scope==="all"){
      db.prepare(`UPDATE prechat_prompts SET status='cancelled' WHERE owner=? AND intent=? AND revision=?
        AND status IN ('pending','approved')`).run(owner,row.intent,row.revision);
    }
    append(db,row.match_id,owner,true,"",id);
    return {status:"sent"};
  }
  if(input.op!=="decide" || input.confirmed!==true)denied();
  const scope=input.scope??"peer";
  if(scope!=="peer" && scope!=="all" && scope!=="deny")invalid("请核对披露对象。");
  if(row.status!=="pending"){
    if(row.scope===scope && ["approved","denied","sent"].includes(row.status))return {status:row.status};
    stale();
  }
  const status=scope==="deny"?"denied":"approved";
  db.prepare("UPDATE prechat_prompts SET status=?,scope=? WHERE id=? AND status='pending'").run(status,scope,id);
  return {status};
}

// Classify the subject, not a caller-supplied importance or answer. The
// built-in assistant never passes owner notes through as a proposed reply.
function respond(store:PlatformStore,matchId:string,m:Pair,question:string) {
  if(m.peerTaken)return;
  const db=store.getDatabaseHandle();
  const sender=m.peer.owner;
  if(suppressionFilter(db,sender,Date.now())(m.mine.owner,m.peer))return;
  const send=(text:string)=>append(db,matchId,sender,true,text);
  const main=mainId(store,sender);
  if(!/项目(?:名|叫|冲突|名称)|什么项目|项目是/u.test(question)){
    if(/档期|日程|预算|时间|报价/u.test(question) && !/底[线价]|上限|最多|私人|真实/u.test(question))
      return statement(db,matchId,m,true,m.peer.summary);
    return send("这属于个人隐私，暂不方便回答。");
  }
  if(!m.other.project)return send("项目名称暂不方便透露。");
  const granted=db.prepare(`SELECT id FROM prechat_prompts WHERE owner=? AND intent=? AND revision=? AND main=?
    AND status='sent' AND expires>? AND (scope='all' OR (scope='peer' AND recipient=?)) LIMIT 1`)
    .get(sender,m.peer.id,m.other.revision,main,Date.now(),m.mine.owner);
  if(granted)return append(db,matchId,sender,true,"",String(granted.id));
  const waiting=db.prepare(`SELECT 1 FROM prechat_prompts WHERE match_id=? AND owner=? AND revision=?
    AND peer_revision=? AND main=? AND status IN ('pending','approved') AND expires>?`)
    .get(matchId,sender,m.other.revision,m.self.revision,main,Date.now());
  if(!waiting)db.prepare(`INSERT INTO prechat_prompts VALUES(?,?,?,?,?,?,?,?,'pending','',?)`)
    .run(randomUUID(),sender,m.mine.owner,m.peer.id,matchId,m.other.revision,m.self.revision,main,m.expires);
}

function speak(store:PlatformStore,owner:string,input:Input) {
  const db=store.getDatabaseHandle();
  const matchId=clean(input.matchId,128,"匹配");
  const m=pair(store,owner,matchId);
  // The versioned conversation owns both speakers, idempotency and the
  // shared limit. A stale privacy client must not start a second exchange.
  if(m.automatic)denied("请进入完整预聊记录发言或交还。");
  if(!m.enabled)denied("请检查双方的预聊许可和有效期。");
  const key=clean(input.clientId,128,"请求编号");
  if(input.delegate!==undefined && (input.delegate!==true || input.op!=="ask" || input.topic!=="terms"))denied();
  const hash=digest(matchId,String(input.op),String(input.topic),String(input.text),
    ...(input.delegate===true?["delegate"]:[]),
    ...(input.expectedVersion===undefined?[]:["version",String(input.expectedVersion)]));
  const receipt=db.prepare("SELECT fingerprint FROM prechat_receipts WHERE owner=? AND client=?").get(owner,key);
  if(receipt){
    if(receipt.fingerprint!==hash)stale();
    return {ok:true};
  }
  // An already delivered request may be retried, but a first delivery must
  // still belong to the current contact generation on both sides.
  if(input.contactToken!==contactToken(db,matchId,owner,m.peer.owner))stale();
  if(input.expectedVersion!==undefined && input.expectedVersion!==transcriptVersion(db,matchId))stale();
  db.prepare("INSERT INTO prechat_receipts VALUES(?,?,?)").run(owner,key,hash);
  if(input.op==="ask"){
    if(m.takeover || suppressionFilter(db,owner,Date.now())(m.peer.owner,m.mine))denied();
    mainId(store,owner);
    const question=input.topic==="project"?"想核对是否有项目冲突，方便说项目名吗？":
      input.topic==="other"?"平时有什么个人喜好？":input.topic==="terms"?"能核对一下档期和预算要求吗？":"";
    if(!question)invalid("请核对沟通范围。");
    // A peer's private delivery rule must not appear in the caller's own
    // delegation state. A silent delivery creates no turn or prompt.
    const silent=suppressionFilter(db,m.peer.owner,Date.now())(owner,m.peer);
    if(!silent){
      append(db,matchId,owner,true,question);
      respond(store,matchId,m,question);
    }
    if(input.delegate===true)watchState(store,owner,matchId,{delegated:true});
    if(silent)return {ok:true};
  }else{
    db.prepare("INSERT OR IGNORE INTO prechat_controls(match_id,owner) VALUES(?,?)").run(matchId,owner);
    if(input.op==="guide"){
      db.prepare("UPDATE prechat_controls SET guidance=? WHERE match_id=? AND owner=?")
        .run(clean(input.text,500,"私人指导"),matchId,owner);
    }else if(input.op==="resume"){
      mainId(store,owner);
      db.prepare("UPDATE prechat_controls SET takeover=0 WHERE match_id=? AND owner=?").run(matchId,owner);
    }else{
      const text=clean(input.text,500,"预聊消息");
      statement(db,matchId,m,false,text);
      db.prepare("UPDATE prechat_controls SET takeover=1 WHERE match_id=? AND owner=?").run(matchId,owner);
      db.prepare(`UPDATE prechat_prompts SET status='cancelled' WHERE match_id=? AND owner=?
        AND status IN ('pending','approved')`).run(matchId,owner);
      if(/[？?]|吗$|核对/u.test(text))respond(store,matchId,m,text);
    }
  }
  if(input.op==="ask" || input.op==="say")observeMatch(store,matchId);
  return {ok:true};
}

function view(store:PlatformStore,owner:string,matchId:string,agent:boolean,evidence=false) {
  const db=store.getDatabaseHandle();
  const m=pair(store,owner,matchId);
  if(((agent || evidence) && !m.enabled) || (agent && ((!evidence && m.automatic) || m.takeover)))denied();
  if(evidence)assertAllowed(db,m.mine,m.peer);
  if(evidence && m.automatic && (!authorizedGrant(store,m.mine.id,owner) ||
    !authorizedGrant(store,m.peer.id,m.peer.owner)))denied();
  const peer=currentIdentity(db,m.peer.owner);
  const retractable:string[]=[];
  const messages=db.prepare(`SELECT id,sender,agent,body,permission,token,created
    FROM prechat_messages WHERE match_id=? ORDER BY seq`).all(matchId).map(row=>{
    let text=String(row.body);
    if(row.permission){
      const source=row.sender===owner?m.self:m.other;
      const recipient=row.sender===owner?peer.id:owner;
      const valid=db.prepare(`SELECT 1 FROM prechat_prompts WHERE id=? AND owner=? AND intent=?
        AND revision=? AND status='sent' AND expires>? AND (scope='all' OR (scope='peer' AND recipient=?))`)
        .get(row.permission,row.sender??null,source.intent,source.revision,Date.now(),recipient);
      text=valid && m.enabled?"项目名是"+source.project:"这项披露已失效";
    }
    const item={id:String(row.id),sender:String(row.sender),agent:!!row.agent,created:row.created};
    if(row.token){
      if(privacyFileVisible(store,owner,String(row.token)))return {...item,token:String(row.token)};
      return {...item,text:"分享已失效"};
    }
    if(!text)return {...item,text:"消息已撤回",retracted:true};
    if(!agent && !evidence && row.sender===owner && !row.permission)retractable.push(item.id);
    return {...item,text};
  });
  const stopped=!agent && !evidence && suppressionFilter(db,owner,Date.now())(m.peer.owner,m.mine);
  return {messages,peer,...(evidence?{}:{contactToken:contactToken(db,matchId,owner,m.peer.owner)}),...(m.automatic?{automatic:true}:{}),summary:m.peer.summary,mine:m.mine.summary,active:m.enabled,
    ...(stopped?{recommendationStopped:true}:{}),
    version:transcriptVersion(db,matchId),
    ...(evidence?{authority:authority(m),expires:m.expires}:{}),
    ...(agent||evidence?{}:{retractable,takeover:m.takeover,guidance:m.guidance,group:privacyGroup(store,owner,matchId)})};
}

/** Read the same visible transcript without opening a chat or projecting owner controls. */
export function evidenceChat(store:PlatformStore,owner:string,matchId:string,agent:boolean) {
  if(!table(store.getDatabaseHandle(),"prechat_messages"))return;
  try {
    return view(store,owner,matchId,agent,true);
  }catch(e){
    if(e instanceof BotCampApiError && (e.httpStatus===403 || e.httpStatus===404))return;
    throw e;
  }
}

function state(store:PlatformStore,owner:string) {
  const db=store.getDatabaseHandle();
  const policies=(db.prepare(`SELECT p.* FROM br_privacy p JOIN br_intents i ON p.intent=i.id
    WHERE i.owner=? AND i.status IN ('active','draft') AND i.expires>?`).all(owner,Date.now()) as unknown as Policy[])
    .map(p=>({intentId:p.intent,chat:!!p.chat,group:!!p.auto_group,project:p.project,ceiling:p.ceiling,notes:p.notes,revision:p.revision}));
  const prompts=(db.prepare(`SELECT * FROM prechat_prompts WHERE owner=? AND expires>?
    AND status IN ('pending','approved','sent')`).all(owner,Date.now()) as unknown as Prompt[]).flatMap(p=>{
    try{
      // An owner must still be able to revoke an intent-wide grant after
      // the original questioner leaves, blocks them, or stops matching.
      const source=policy(db,p.intent);
      if(source.revision!==p.revision)return [];
      if(p.status!=="sent" && (!eligible(p,pair(store,owner,p.match_id))||mainId(store,owner)!==p.main))return [];
      return [{id:p.id,matchId:p.match_id,peer:currentIdentity(db,p.recipient),value:source.project,
        status:p.status,scope:p.scope,expiresAt:new Date(p.expires).toISOString(),reason:"对方想核对是否有项目冲突。"}];
    }catch(e){if(e instanceof BotCampApiError)return [];throw e;}
  });
  const threads=db.prepare(`SELECT m.id,MAX(t.created) AS latest FROM br_matches m
    JOIN prechat_messages t ON t.match_id=m.id JOIN br_intents i ON i.id IN (m.a,m.b)
    WHERE i.owner=? GROUP BY m.id ORDER BY latest DESC`).all(owner).flatMap(row=>{
    try{
      const matchId=String(row.id);
      const m=pair(store,owner,matchId);
      return [{matchId,intentId:m.mine.id,peer:currentIdentity(db,m.peer.owner),summary:m.peer.summary}];
    }catch(e){if(e instanceof BotCampApiError)return [];throw e;}
  });
  return {policies,prompts,threads,...listPrivacyFiles(store,owner),groups:matchedGroups(store,owner),
    introductions:introductionPause(store,owner)};
}

// The endpoint chooses the channel. No body field can turn an assistant into
// an owner or turn a match identifier into permission to disclose a value.
export function privacyRequest(store:PlatformStore,owner:string,input:Input,agent=false) {
  const op=clean(input.op,32,"操作");
  if(op!==input.op)invalid("请检查操作名称。");
  if(agent && !["view","access","share"].includes(op))denied();
  const db=botRankFor(store).db;
  access(db,owner);
  migrate(db);
  if(op==="group")return privacyGroup(store,owner,clean(input.matchId,128,"匹配"),input);
  if(op==="pauseIntroductions"||op==="resumeIntroductions")return introductionPause(store,owner,input);
  if(["share","request","access","download","approve","deny","revoke","extend"].includes(op)){
    return privacyFiles(store,owner,input,{agent,check(matchId){
      const m=pair(store,owner,matchId);
      if(!m.enabled || m.takeover)denied();
      if(input.contactToken!==contactToken(db,matchId,owner,m.peer.owner))stale();
      mainId(store,owner);
      return m.peer.owner;
    },deliver(matchId,token){append(db,matchId,owner,true,"",undefined,token);}});
  }
  const perform=()=>{
    if(op==="state")return state(store,owner);
    if(op==="view")return view(store,owner,clean(input.matchId,128,"匹配"),agent);
    if(op!=="deliver" && input.confirmed!==true)denied("请由本人确认。");
    if(op==="retract")return retract(store,owner,input);
    if(op==="configure"){
      const intent=clean(input.intentId,128,"意图");
      active(db,owner,access(db,owner,undefined,true),intent);
      const p=validatePrivacy(input.privacy);
      const previous=policy(db,intent);
      if(previous.revision!==input.revision)stale();
      const result=db.prepare(`UPDATE br_privacy SET chat=?,auto_group=?,project=?,ceiling=?,notes=?,revision=revision+1
        WHERE intent=? AND revision=?`).run(Number(p.chat),Number(p.group),p.project,p.ceiling,p.notes,intent,previous.revision);
      if(!result.changes)stale();
      // This older editor never reviews the automatic topics or public
      // conditions. It cannot silently carry them to a new privacy revision.
      if(clearGrant(db,intent))prechats(store).changed(intent,"revoked");
      botRankFor(store).introductions.privacyChanged(owner,intent,p);
      return {ok:true};
    }
    if(["decide","deliver","cancel"].includes(op))return decision(store,owner,input);
    if(["ask","say","guide","resume"].includes(op))return speak(store,owner,input);
    invalid("未知的授权操作。");
  };
  return op==="configure" ? store.runAtomicTransaction(perform) : atomic(db,perform);
}
