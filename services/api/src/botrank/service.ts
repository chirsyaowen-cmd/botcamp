import { beginSearch, changePause, checkRevision, clearExpiredGrants, decideSearch, expireSearches,
  projectSearches, searchHistory, searchStatus, searchWindow } from "./search.js";
import { sweepSearches } from "./search-sweep.js";
import { Introductions, peerIntroduction } from "./introductions.js";
import { contactAllowed, contactToken, grantedPrechat, initContactPolicy, isPaused, takenOver } from "./contact-policy.js";
import { recommendationEvidence } from "./evidence.js";
import { observeMatch, prepareWatchReplacement, replaceWatchIntent, watchState } from "./watch.js";
import { decideSuggestion } from "./suggestions.js";
import { currentIdentity, savePrivacy, validatePrivacy } from "./privacy-policy.js";
import { prechats } from "./prechat.js";
import { visibleDiscovery } from "./peer-discovery.js";
import { clearGrant, isPeerGrant, projectGrants, saveGrant } from "./prechat-grant.js";
import { keys } from "./market-validation.js";
import { parseIntent } from "./intent.js";
import {preferenceTurn} from "./private-preference.js";
import type {PersonalAction} from "@botcamp/contracts";
import {initRankPolicies,rankContext} from "../storage/pg-runtime.js";
import {isPostgres,pgNative} from "../storage/postgres.js";
import {forgetLearnedPreferences, matchingSource, personalRequest, messageMemory, sourceFor} from "./personal.js";
import {memorySyncRequest, receiveMemorySync, submitMemorySync} from "./memory-sync.js";
import {sampleProgress} from "./sampling.js";
import {agreementRequest} from "./agreements.js";
import { canUseCommerceRecommendation } from "./market-commerce.js";
import { normalizeTradeUnit } from "./intent-trade.js";
import { collaborationFor } from "../a2a/v55-projects.js";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { API_ERROR_CODES, BotCampApiError, collaborationTurn, type BotRankIntent, type BotRankTerms,
  type RankAction, type RankView, type RankTrace, type RankOutcome } from "@botcamp/contracts";
import type { PlatformStore } from "../platform-store.js";
import { clean, invalid } from "../circle-rules.js";
import { localModelSettings } from "../circle-local-model.js";
import { validField, evaluatePair } from "./constraints.js";
import { identity, issue, receive } from "./exchange.js";
import {rankPair} from "./ranking.js";
import { solveMarket } from "./market.js";
import { BotRankNegotiations } from "./negotiation.js";
import { checkedCapability, draftIntent, optionsFor } from "./preview.js";
import { applyFeedback, directionFor, migrateFeedback } from "./recommendation-rules.js";
import { assertAllowed, project, active, discoverySlate, recommendations, clarifyPublished, questions, resolveMatch, subjectFor, taskFor, organizationName } from "./recommend.js";
import { BotRankIndex } from "./retrieval.js";
import { stopUnsigned, access, atomic, blocked, decode, denied, digest, enforcePolicy, indexDocument, learning,
  migrate, onWithdrawal, publicFacts, stale, table, unavailable, withdraw, type Access, type IntentRow } from "./store.js";
import { canUsePlazaRecommendation } from "./plaza.js";

const day=86_400_000;
const empty=():RankView=>({cards:[],intents:[]});
const services=new WeakMap<PlatformStore,BotRankService>();
export function botRankFor(store:PlatformStore){
  let service=services.get(store);
  if(!service){service=new BotRankService(store);services.set(store,service);}
  return service;
}

function checkOffer(mine:BotRankIntent,peer:BotRankIntent,t:BotRankTerms) {
  const [seller,buyer]=structuredClone(mine.role==="supply"?[mine,peer] as const:[peer,mine] as const);
  if(buyer.domain==="trade"){
    if(buyer.facts.quantity!==undefined && t.quantity===undefined)return "UNKNOWN";
    if((buyer.facts.unit_price!==undefined || seller.facts.unit_price!==undefined || seller.tiers.length>0)
      && (t.priceMinor===undefined || !t.unit || !t.currency))return "UNKNOWN";
    if((buyer.facts.delivery_days!==undefined || seller.facts.delivery_days!==undefined) && t.deliveryDays===undefined)return "UNKNOWN";
  }
  if(buyer.domain==="agent" && (buyer.facts.call_cost!==undefined || seller.facts.call_cost!==undefined) && t.agentCostMinor===undefined)return "UNKNOWN";
  if(buyer.domain==="agent" && t.agentCostMinor!==undefined){
    if(seller.facts.currency && seller.facts.currency!==t.currency)return "VIOLATED";
    if(t.currency)seller.facts.currency=t.currency;
    if(!t.unit && seller.facts.price_basis && seller.facts.price_basis!=="call")return "UNKNOWN";
    if(t.priceMinor!==undefined && t.priceMinor!==t.agentCostMinor)return "UNKNOWN";
  }
  if(buyer.domain==="trade" && t.currency && seller.facts.currency && t.currency!==seller.facts.currency)return "VIOLATED";
  if(t.quantity!==undefined){
    if(buyer.facts.quantity!==undefined && t.quantity!==buyer.facts.quantity)return "VIOLATED";
    buyer.facts.quantity=t.quantity;
  }
  if(t.priceMinor!==undefined){
    seller.tiers=[];
    seller.facts.unit_price=t.priceMinor/100;
    if(t.currency)seller.facts.currency=t.currency;
  }
  if(t.agentCostMinor!==undefined)seller.facts.call_cost=t.agentCostMinor/100;
  if(t.deliveryDays!==undefined)seller.facts.delivery_days=t.deliveryDays;
  if(t.unit!==undefined){
    if(seller.facts.price_basis!==undefined && normalizeTradeUnit(t.unit)!==seller.facts.price_basis)return "UNKNOWN";
    seller.facts.price_basis=normalizeTradeUnit(t.unit);
  }
  return evaluatePair(buyer,seller).status;
}


export class BotRankService {
  readonly db:DatabaseSync;
  private readonly store:PlatformStore;
  private readonly index:BotRankIndex;
  private readonly talks:BotRankNegotiations;
  readonly introductions:Introductions;
  constructor(store:PlatformStore) {
    this.store=store;
    this.db=store.getDatabaseHandle();
    migrate(this.db);
    migrateFeedback(this.db);
    // Create the schema outside any request that might roll back.
    prechats(store);
    onWithdrawal(this.db, id => {
      this.introductions.stopIntent(id);
      if (clearGrant(this.db, id)) prechats(this.store).changed(id, "revoked");
    });
    initRankPolicies(this.db);
    learning(this.db);
    this.index=new BotRankIndex(this.db);
    this.talks=new BotRankNegotiations(this.db);
    initContactPolicy(this.db);
    this.introductions=new Introductions(store,this.index,this.talks);
  }

  sweep(now:number) {
    return sweepSearches(this.store,this.index,now);
  }

  preference(owner:string,main:string,input:string,clientId:string) {
    return preferenceTurn(this.store,this.index,owner,main,input,clientId).preference;
  }

  personal(owner:string,input:unknown){
    if (input && typeof input==="object" && "kind" in input && input.kind==="confirm-preference") {
      const a=input as Extract<PersonalAction,{kind:"confirm-preference"}>;
      return preferenceTurn(this.store,this.index,owner,a.main,a.input,a.clientId,a);
    }
    if (input && typeof input === "object" && "kind" in input &&
        (input.kind === "get-message" || input.kind === "save-message")) {
      return messageMemory(this.store, this.index, owner, input);
    }
    return personalRequest(this.db,this.index,owner,input);
  }

  memorySync(owner:string,input:unknown) {
    return memorySyncRequest(this.db,this.index,owner,input);
  }

  receiveMemorySync(key:string,packet:unknown) {
    return receiveMemorySync(this.db,key,packet);
  }

  submitMemorySync(owner:string,circleId:string|undefined,packet:unknown,alive:()=>boolean) {
    return submitMemorySync(this.db,owner,circleId,packet,alive);
  }

  private agent(owner:string,id:unknown){
    const key=clean(id,128,"助手");
    if(!this.db.prepare("SELECT 1 FROM platform_actors WHERE actor_id=? AND owner_actor_id=? AND kind='bot'").get(key,owner))denied();
    return key;
  }

  /** sessionCheck must re-resolve the authenticated actor after any asynchronous extraction. */
  async request(owner:string,input:unknown,sessionCheck:()=>boolean=()=>true,delegated=false):Promise<RankView> {
    if(!input || typeof input!=="object" || Array.isArray(input) || JSON.stringify(input).length>256_000)invalid("无效的匹配请求。");
    const a=input as RankAction;
    if(a.kind==="search" && a.op==="status"){
      if(!sessionCheck() || a.circleId!==undefined)denied();
      keys(a,["kind","op","intentId"]);
      const id=clean(a.intentId,128,"意图"),g=access(this.db,owner);
      return atomic(this.db,()=>rankContext(this.db,owner,g.scope,()=>searchStatus(this.store,owner,id)));
    }
    const write=!["evidence","list","feedback","trace","identity","withdraw","consent","revokeExport","allocate","arrange"].includes(a.kind);
    if(delegated && !["introductions","evidence","list","preview","ask","feedback","negotiate","allocate","arrange"].includes(a.kind)
      && !(a.kind==="prechat" && a.op==="status"))denied();
    if((a.kind==="prechat" || a.kind==="prechatGrant" || ("prechat" in a && a.prechat!==undefined))
      && a.circleId!==undefined)denied();
    if(!sessionCheck())denied();
    try{
      if(a.kind==="agreements" || a.kind==="agreement" || a.kind==="attest" || a.kind==="revokeAttestation" || a.kind==="credentials"){
        if(delegated || a.circleId!==undefined)denied();
        access(this.db,owner);
        return atomic(this.db,()=>agreementRequest(this.db,this.talks,this.index,owner,a));
      }
      const g=access(this.db,owner,a.circleId,write);
      let result:RankView;
      if(a.kind==="preview"){
        if(delegated && (a.personalRef!==undefined || a.model || a.capability || a.previousId || a.agentId || a.organization))denied();
        if(a.organization!==undefined && (a.organization!==true || !g.circle || a.capability || a.agentId ||
          !organizationName(this.db,owner,g.scope)))denied("仅圈主本人可以代表本圈组织提供服务。");
        const previous=a.previousId?decode(active(this.db,owner,g,clean(a.previousId,128,"原需求"))):undefined;
        const inherited=a.previousId ? sourceFor(this.db,owner,a.previousId) : undefined;
        if(inherited && a.personalRef!==undefined &&
          (a.personalRef?.id!==inherited.id || a.personalRef?.version!==inherited.version))stale("请单独创建新需求。");
        const source=a.personalRef===undefined ? inherited : a.personalRef;
        if(source!==undefined){
          if(a.organization || a.agentId)denied("个人资料仅用于本人的需求。");
          matchingSource(this.db,owner,source,g.circle);
        }
        // A correction cannot inherit a private credential without a fresh selection.
        if(previous && previous.role==="supply" && previous.facts.verified===true){
          delete previous.facts.verified;
          previous.evidence=previous.evidence.filter(e=>e.field!=="verified");
        }
        const cap=a.capability?checkedCapability(this.db,owner,a.capability):undefined;
        // A reviewed chat listing is a complete replacement, never a delta
        // that silently carries removed details into the next match.
        const fromChat = a.previousId && this.db.prepare(
          "SELECT 1 FROM im_match_suggestions WHERE owner=? AND intent=?").get(owner,a.previousId);
        const options=optionsFor(owner,a,fromChat || previous?.profileIdentity ? undefined : previous,cap);
        // A social request is still a peer exchange when the owner only
        // authorizes discovery now, or later revises the reviewed wording.
        if(fromChat && previous?.role==="buddy" && previous.domain==="custom"){
          options.role="buddy";
          options.domain="custom";
        }else if(fromChat)options.role="demand";
        else if(!previous && !a.role && !a.domain && typeof a.text==="string" &&
          collaborationTurn(a.text)?.fields?.goal==="交流经验"){
          options.role="buddy";
          options.domain="custom";
        }
        if(a.agentId!==undefined)options.agentId=this.agent(owner,a.agentId);
        const draft=await draftIntent(this.store,owner,a,options);
        if(!sessionCheck())denied();
        if(access(this.db,owner,a.circleId,true).version!==g.version)stale();
        if(a.organization){
          const name=organizationName(this.db,owner,g.scope);
          if(!name || draft.role!=="supply" || draft.domain==="agent")denied("请以本圈组织身份发布供给。");
          draft.organizationName=name;
        }
        if(delegated){
          delete draft.actorId;
          result={...empty(),draft,notice:"仅供本人核对，未发布。"};
        }else{
          const draftId=randomUUID();
          const now=Date.now();
          atomic(this.db,()=>rankContext(this.db,owner,g.scope,()=>{
            if(source!==undefined)matchingSource(this.db,owner,source,g.circle,true);
            if(a.previousId)active(this.db,owner,g,a.previousId);
            this.db.prepare("DELETE FROM br_intents WHERE status='draft' AND fingerprint='' AND (expires<=? OR id IN (SELECT id FROM br_intents WHERE owner=? AND status='draft' AND fingerprint='' ORDER BY created DESC LIMIT -1 OFFSET 19))").run(now,owner);
            this.db.prepare(`INSERT INTO br_intents(id,owner,scope,version,status,expires,structured,capability,previous,form,created)
              VALUES(?,?,?,?,'draft',?,?,?,?,?,?)`).run(draftId,owner,g.scope,g.version,now+30*60_000,JSON.stringify(draft),
              cap?JSON.stringify(cap):"",a.previousId??"",JSON.stringify(a.fields??{}),now);
            if(source!==undefined)this.db.prepare("INSERT INTO br_personal_links(intent,owner,memory,version) VALUES(?,?,?,?)")
              .run(draftId,owner,source.id,source.version);
          }));
          result={...empty(),draftId,draft,...(cap?{draftCapability:cap}:{})};
          if(a.model&&!draft.evidence.some(e=>e.source==="agent"))result.notice="模型没有补充可核验字段，已保留规则结果。";
        }
      }else{
        const work=()=>{
          if(!sessionCheck() || access(this.db,owner,g.circle,write).version!==g.version)denied();
          return rankContext(this.db,owner,g.scope,()=>{
            if(!delegated && g.scope==="members" && (a.kind==="searchHistory"||a.kind==="introductions"||a.kind==="prechatGrant"||a.kind==="list")){
              clearExpiredGrants(this.store,Date.now(),owner);
              if(a.kind==="searchHistory")expireSearches(this.store,this.index,Date.now(),owner);
            }
            const view=this.execute(owner,g,a,delegated);
            if(!delegated && a.kind==="list"){
              const paused=this.db.prepare(`SELECT * FROM br_intents WHERE owner=? AND scope=? AND version=?
                AND status='draft' AND fingerprint<>'' AND expires>? ORDER BY created DESC`)
                .all(owner,g.scope,g.version,Date.now()) as unknown as IntentRow[];
              if(paused.length)view.paused=paused.map(project);
            }
            if(!delegated && g.scope==="members"){
              const listings=[...view.intents,...view.paused??[]];
              projectSearches(this.db,listings);
              projectGrants(this.db,owner,listings);
              if(["list","publish","suggestion","prechatGrant","resume"].includes(a.kind))
                prechats(this.store).discover(owner,discoverySlate(view),undefined,Date.now(),a.kind==="list" && a.readOnly===true);
            }
            return view;
          });
        };
        const introducing=a.kind==="introductions" ||
          ((a.kind==="publish" || a.kind==="suggestion") && (a.introduction!==undefined || isPeerGrant(a.prechat)));
        if(introducing && g.circle)denied();
        result=a.kind==="search" || introducing || a.kind==="prechat" || a.kind==="prechatGrant"
          ? this.store.runAtomicTransaction(work) : atomic(this.db,work);
      }
      if(delegated){
        delete result.history;
        for(const card of result.cards){
          delete card.direction;
          delete card.canGiveFeedback;
        }
      }
      if(g.circle)result.circleId=g.circle;
      if(result.intents.some(i=>i.managed)||result.paused?.some(i=>i.managed)){
        const {name}=currentIdentity(this.db,owner);
        for(const item of [...result.intents,...(result.paused??[])])if(item.managed)item.alias=name;
      }
      if(!delegated && (result.intents.length || a.kind==="list"||a.kind==="publish")){
        if(result.intents.length){
          const bound=new Set(this.db.prepare(`SELECT p.intent FROM br_personal_links p JOIN br_intents i ON i.id=p.intent
            WHERE p.owner=? AND i.scope=? AND i.status='active'`).all(owner,g.scope).map(r=>r.intent));
          for(const item of result.intents)if(bound.has(item.intentId))item.personalBound=true;
        }
        result.localModel=!!localModelSettings();
        result.cloudModel=!!this.store.getFirstConfiguredCloudProviderForActor(owner)?.api_key;
      }
      return result;
    }catch(error){
      if(error instanceof TypeError || error instanceof RangeError)invalid("请检查匹配字段、数值和条件。");
      if(error instanceof Error && /SQLITE_BUSY|database is locked/.test(error.message))
        throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION,409,"数据已更新，请重试。",true);
      throw error;
    }
  }

  private publish(owner:string,g:Access,a:Extract<RankAction,{kind:"publish"}>) {
    const db=this.db,now=Date.now();
    const row=db.prepare("SELECT * FROM br_intents WHERE id=? AND scope=? AND owner=? AND version=?")
      .get(clean(a.draftId,128,"草稿"),g.scope,owner,g.version) as unknown as IntentRow|undefined;
    if(!row || row.expires<=now || row.status==="withdrawn")stale();
    const source=sourceFor(db,owner,row.id);
    const sourceExpiry=source?matchingSource(db,owner,source,g.circle,true).expiresAt:undefined;
    if(row.status==="draft" && row.fingerprint)stale("请通过恢复操作继续匹配。");
    if(row.status==="active")return recommendations(this.store,this.index,owner,g,row.id);
    const restart=db.prepare("SELECT original FROM br_search_restarts WHERE draft=? AND owner=?").get(row.id,owner);
    let i=decode(row);
    const summary=clean(a.summary,180,"公开简介");
    if(restart){
      const prior=db.prepare(`SELECT 1 FROM br_searches s JOIN br_intents i ON i.id=s.intent
        WHERE s.intent=? AND i.owner=? AND i.status='draft' AND i.fingerprint<>'' AND s.end_reason<>''`)
        .get(String(restart.original),owner);
      if(!prior)stale("上次的条件已不可用。");
      // Parse the newly approved copy. No previous facts, disclosure or agent authority.
      i=parseIntent(summary,{actorId:owner,role:i.role});
    }
    if(a.privacy!==undefined){
      if(g.circle || source || row.capability || i.agentId || i.organizationName ||
        (a.prechat!==undefined ? a.privacy?.chat!==true : a.autonomy!==undefined && a.autonomy!=="none") ||
        !Array.isArray(a.disclosed) || a.disclosed.length)
        denied("只允许使用本次确认的对外简介，预聊需单独授权。");
      // Rebuild from the approved public copy. Never reuse draft evidence,
      // unapproved custom fields or a previous revision's private conditions.
      i=parseIntent(summary,{actorId:owner,domain:i.domain,role:i.role});
      i.profileIdentity=true;
      row.form="{}";
    }
    if(i.agentId)this.agent(owner,i.agentId);
    if(i.organizationName && i.organizationName!==organizationName(this.db,owner,g.scope))denied();
    if(row.capability)checkedCapability(db,owner,JSON.parse(row.capability));
    if(!Array.isArray(a.disclosed) || a.disclosed.length>48 ||
      !a.disclosed.every(k=>validField(k)&&Object.hasOwn(i.facts,k)))invalid("只能选择已核实的披露字段。");
    const deadline=searchWindow(a,now);
    if(g.circle && deadline>now+90*day)invalid("圈内有效期必须在未来 90 天以内。");
    let expires=deadline;
    if(sourceExpiry!==undefined){
      expires=Math.min(expires,sourceExpiry);
      if(expires<now+1000)stale("资料临近到期，请重新核对。");
    }
    if(a.autonomy!==undefined && !["none","clarify","propose"].includes(a.autonomy))invalid("请核对助手权限。");
    if(a.prechat!==undefined && a.autonomy!=="clarify" && a.autonomy!=="propose")invalid("请明确授权预聊范围。");
    // Do not let the legacy missing-condition and trade channels inherit this grant.
    i.expiresAt=expires;i.autonomy=a.prechat===undefined ? a.autonomy??"none" : "none";i.disclosure="scope";i.confirmed=true;
    row.alias=i.profileIdentity?currentIdentity(db,owner).name:clean(a.alias,32,"化名");
    row.summary=summary;
    row.disclosed=JSON.stringify([...new Set(a.disclosed)].sort());
    row.expires=expires;row.structured=JSON.stringify(i);
    const direction=directionFor(row);
    if(direction){
      i.collaborationDirection=direction;
      row.structured=JSON.stringify(i);
    }
    enforcePolicy(row,g);
    const fingerprint=digest(g.scope,String(g.version),row.summary,i.profileIdentity?owner:row.alias,row.disclosed,row.capability,
      JSON.stringify({...i,expiresAt:a.longTerm ? deadline : a.expiresAt}));
    if(!g.circle)expireSearches(this.store,this.index,now,owner);
    for(const old of db.prepare("SELECT * FROM br_intents WHERE owner=? AND scope<>'members' AND status='active' AND expires<=?").all(owner,now))
      withdraw(db,this.index,old as unknown as IntentRow);
    const duplicate=db.prepare("SELECT id FROM br_intents WHERE status='active' AND owner=? AND scope=? AND fingerprint=?")
      .get(owner,g.scope,fingerprint);
    if(duplicate && restart)stale("已有相同的活动需求，请核对后再开始新一轮。");
    if(duplicate && source) {
      const existing=sourceFor(db,owner,String(duplicate.id));
      if(existing?.id!==source.id || existing.version!==source.version)
        stale("已有来自其他资料的相同需求，请先核对原需求。");
    }
    // Only replaying the very same draft can reuse its private grants.
    // A replacement starts a new grant scope even if only private text changed.
    if(duplicate && !i.profileIdentity && a.prechat!==undefined)stale("已有相同的需求，请在原意图修改预聊授权。");
    if(duplicate && !i.profileIdentity && (!row.previous || row.previous===duplicate.id))
      return recommendations(this.store,this.index,owner,g,String(duplicate.id));
    if(duplicate && row.previous!==duplicate.id)stale("已有相同的需求。");
    if(row.previous){
      const previous=active(db,owner,g,row.previous);
      if(!g.circle)checkRevision(db,previous,a.previousSearchRevision);
      if(!g.circle && (a.introduction?.autoGroup || a.introduction?.prechat || isPeerGrant(a.prechat))){
        const grant=isPostgres(db)
          ? pgNative(db,"SELECT revision FROM br_intro_grants WHERE intent=$1 FOR UPDATE",[previous.id]).rows[0]
          : db.prepare("SELECT revision FROM br_intro_grants WHERE intent=?").get(previous.id);
        if((a.previousIntroductionRevision??0)!==Number(grant?.revision??0))
          stale("介绍权限已改变，请重新核对。");
      }
      if(decode(previous).profileIdentity){
        if(!i.profileIdentity)denied("请重新核对隐私设置。");
        // Editing public text must not restore permissions revoked from a
        // second session. Serialize the revision check with policy changes.
        const policy=isPostgres(db)
          ? pgNative(db,"SELECT revision FROM br_privacy WHERE intent=$1 FOR UPDATE",[previous.id]).rows[0]
          : db.prepare("SELECT revision FROM br_privacy WHERE intent=?").get(previous.id);
        if(!policy || a.previousRevision!==policy.revision)stale("隐私设置已变化，请刷新后重新核对。");
      }
      if(!g.circle)prechats(this.store).replacing(row.id,previous.id,a.prechat===undefined?undefined:a.previousGrantVersion??0);
      prepareWatchReplacement(this.store,previous.id);
      withdraw(db,this.index,previous);
    }
    const updated=db.prepare(`UPDATE br_intents SET status='active',expires=?,structured=?,alias=?,summary=?,disclosed=?,fingerprint=?,created=?,form=?
      WHERE id=? AND status='draft'`).run(expires,row.structured,row.alias,row.summary,row.disclosed,fingerprint,now,row.form,row.id);
    if(updated.changes!==1)stale();
    if(!g.circle)beginSearch(db,row,a.longTerm!==undefined||a.expiresAt!==undefined,a.longTerm===true,deadline,now);
    if(a.privacy!==undefined)savePrivacy(db,row.id,a.privacy);
    if(a.prechat!==undefined)saveGrant(this.store,row,0,a.autonomy??"none",a.prechat);
    if(row.previous)db.prepare("UPDATE im_match_suggestions SET intent=? WHERE owner=? AND intent=?")
      .run(row.id,owner,row.previous);
    this.index.put(indexDocument(row));
    if(row.previous)replaceWatchIntent(this.store,row.previous,row.id);
    const introduction=a.introduction??(isPeerGrant(a.prechat)?peerIntroduction:undefined);
    if(introduction!==undefined)this.introductions.start(owner,row.id,introduction);
    const view=recommendations(this.store,this.index,owner,g,row.id);
    if(introduction===undefined && i.autonomy!=="none")clarifyPublished(db,owner,g,view.cards);
    return view;
  }

  private authorizeTrace(owner:string,g:Access,trace:RankTrace) {
    const {scope,domain,candidateId,matchId,intentId}=trace;
    if(scope!==g.scope)denied();
    const db=this.db;
    if(domain==="commerce"){
      if(scope!=="members"||!canUseCommerceRecommendation(db,owner,candidateId))unavailable();
    }else if(domain==="plaza"){
      if(scope!=="members"||!canUsePlazaRecommendation(db,owner,candidateId))unavailable();
    }else if(domain==="circle"){
      const card=db.prepare(`SELECT p.owner FROM circle_cards p JOIN circle_cards m ON m.circle=p.circle
        JOIN circle_suggestions s ON s.circle=p.circle AND ((s.a=p.id AND s.b=m.id) OR (s.b=p.id AND s.a=m.id))
        JOIN dist_circle_members d ON p.owner=d.actor_id AND d.circle_id=p.circle
        WHERE m.id=? AND m.owner=? AND p.id=? AND p.circle=? AND p.state='active' AND m.state='active'`)
        .get(intentId,owner,candidateId,g.circle??"");
      if(!card||blocked(db,owner,String(card.owner),scope))unavailable();
    }else if(domain==="opportunity"){
      if(!table(db,"v55_discovery_pairs"))unavailable();
      if(!collaborationFor(this.store).discovery.canRead(owner,matchId,g.circle??""))unavailable();
    }else if(candidateId.startsWith("intro_")){
      active(db,owner,g,intentId);
      if(!db.prepare("SELECT issuer,id FROM br_exchange WHERE scope=? AND owner=? AND expires>? AND revoked=0")
        .all(scope,owner,Date.now()).some(r=>"intro_"+digest(String(r.issuer),String(r.id))===candidateId))unavailable();
    }else{
      const {mine,peer}=resolveMatch(db,owner,g,matchId);
      if(visibleDiscovery(this.store,mine,peer,matchId)===null)unavailable();
    }
  }

  private execute(owner:string,g:Access,a:Exclude<RankAction,{kind:"preview"}>,delegated:boolean):RankView {
    const db=this.db,scope=g.scope,ledger=learning(db);
    if(a.kind==="searchHistory"){
      if(delegated||g.circle)denied();
      keys(a,["kind"]);
      return searchHistory(this.store,owner);
    }
    if(a.kind==="search"){
      if(delegated||g.circle||a.confirmed!==true)denied("请由本人确认寻找决定。");
      return decideSearch(this.store,this.index,owner,a);
    }
    if(a.kind==="feedbackList" || a.kind==="feedbackSet" || a.kind==="feedbackRestore"){
      if(delegated)denied();
      return applyFeedback(db,owner,a);
    }
    if(a.kind==="prechat"){
      if(a.op!=="list" && a.op!=="status" && (!("confirmed" in a) || a.confirmed!==true))denied("请先由本人确认。");
      return prechats(this.store).request(owner,a,delegated);
    }
    if(a.kind==="introductions")return this.introductions.request(owner,a,delegated);
    if(a.kind==="watchPrechat"){
      if(delegated || g.circle || a.confirmed!==true || Object.keys(a).some(k=>!["kind","matchId","confirmed"].includes(k)))denied();
      const matchId=clean(a.matchId,128,"匹配");
      prechats(this.store).watch(owner,matchId);
      return {...empty(),evidence:recommendationEvidence(this.store,owner,g,{kind:"evidence",matchId},false)};
    }
    if(a.kind==="evidence" || a.kind==="favorite")
      return {...empty(),evidence:recommendationEvidence(this.store,owner,g,a,delegated)};
    if(a.kind==="list")return recommendations(this.store,this.index,owner,g,a.intentId===undefined?undefined:clean(a.intentId,128,"意图"),a.weights,undefined,delegated);
    if(a.kind==="sample"){
      if(delegated || (a.op!=="view" && a.confirmed!==true))denied();
      return {...empty(),sample:sampleProgress(db,owner,clean(a.matchId,128,"匹配"),a.op,scope)};
    }
    if(a.kind==="arrange"){
      if(!Array.isArray(a.matchIds)||!a.matchIds.length||a.matchIds.length>24||!Number.isSafeInteger(a.capacity)||a.capacity<1||a.capacity>24)
        invalid("请选择最多 24 人的可用匹配。");
      const choices=new Map<string,{id:string;score:number}>();
      let intent="";
      for(const id of [...new Set(a.matchIds)].sort()){
        const {mine,peer,decision}=resolveMatch(db,owner,g,clean(id,128,"匹配"));
        if(visibleDiscovery(this.store,mine,peer,id,delegated)===null)unavailable();
        assertAllowed(db,mine,peer);
        if(decision.status!=="SATISFIED" || (intent && intent!==mine.id))stale("只能预排同一需求下已经满足条件的对象。");
        intent=mine.id;
        const score=Math.round(rankPair(decode(mine),decode(peer),g.policy?.botRank?.strategy?{strategy:g.policy.botRank.strategy}:{}).score*100);
        if(score>(choices.get(peer.owner)?.score??-1))choices.set(peer.owner,{id,score});
      }
      const candidates=[...choices.values()];
      return {...empty(),allocation:solveMarket({mode:"capacity",left:[{id:"slots",capacity:a.capacity}],
        right:candidates.map(c=>({id:c.id})),edges:candidates.map(c=>({left:"slots",right:c.id,weight:c.score,status:"SATISFIED"}))})};
    }
    if(a.kind==="allocate")return {...empty(),allocation:solveMarket(a.input)};
    if(a.kind==="feedback"||a.kind==="trace"){
      const trace=ledger.trace(owner,clean(a.recommendationId,128,"推荐"));
      if(!trace)unavailable();
      this.authorizeTrace(owner,g,trace);
      if(a.kind==="feedback"){
        if(delegated && !["viewed","useful","mismatch"].includes(a.feedback))denied();
        ledger.recordFeedback(owner,a.recommendationId,a.feedback,delegated?"mcp-assistant":undefined);
        if (!delegated && scope==="members" && (a.feedback==="mismatch" || a.feedback==="later"))
          prechats(this.store).stopMatch(owner,trace.matchId);
        return {...empty(),notice:"已记录反馈。"};
      }
      return {...empty(),trace};
    }
    if((a.kind==="export"||a.kind==="identity") && g.policy?.botRank?.allowExchange===false)denied("本圈不开放外部介绍。");
    if(a.kind==="identity")return {...empty(),issuer:identity(db,owner,scope).issuer};
    if(!delegated && !(a.kind==="negotiate"&&a.action?.op==="view") && (!("confirmed" in a)||a.confirmed!==true))
      denied("请先由本人确认。");
    if(a.kind==="prechatGrant"){
      keys(a,["kind","intentId","version","confirmed","autonomy","prechat","privacy","previousRevision"]);
      const id=clean(a.intentId,128,"意图");
      // Revocation must still work when the listing is paused or its original agent is no longer available.
      const row=a.autonomy==="none" && a.privacy===undefined
        ? db.prepare(`SELECT * FROM br_intents WHERE id=? AND owner=? AND scope='members' AND version=?
            AND status IN ('draft','active') AND fingerprint<>''`).get(id,owner,g.version) as unknown as IntentRow|undefined
        : active(db,owner,g,id);
      if(!row)unavailable();
      if(decode(row).profileIdentity){
        // A policy edit and the narrower agent grant commit together. A bare
        // revocation also closes the manual channel, leaving other settings alone.
        if(a.privacy===undefined){
          if(a.autonomy!=="none" || a.previousRevision!==undefined)denied("请同时核对本条意图的隐私设置。");
          db.prepare("UPDATE br_privacy SET chat=0,revision=revision+1 WHERE intent=?").run(id);
        }else{
          const policy=validatePrivacy(a.privacy);
          if(!policy.chat && a.autonomy!=="none")denied("请先允许本条意图预聊。");
          if(typeof a.previousRevision!=="number" || !Number.isSafeInteger(a.previousRevision))stale("请核对隐私设置版本。");
          const updated=db.prepare(`UPDATE br_privacy SET chat=?,auto_group=?,project=?,ceiling=?,notes=?,revision=revision+1
            WHERE intent=? AND revision=?`).run(Number(policy.chat),Number(policy.group),policy.project,policy.ceiling,
              policy.notes,id,a.previousRevision);
          if(!updated.changes)stale("隐私设置已变化，请刷新后重新核对。");
        }
        row.alias=currentIdentity(db,owner).name;
      }else if(a.privacy!==undefined || a.previousRevision!==undefined)denied("请先核对匹配身份。");
      saveGrant(this.store,row,a.version,a.autonomy,a.prechat);
      if(a.autonomy!=="none" || a.privacy?.chat || a.privacy?.group){
        db.prepare("UPDATE br_searches SET grant_until=? WHERE intent=? AND grant_until<=?")
          .run(Math.min(row.expires,Date.now()+90*day),id,Date.now());
      }
      stopUnsigned(db,id);
      prechats(this.store).changed(id,a.autonomy==="none"?"revoked":"grant");
      this.introductions.prechatChanged(owner,id,a.autonomy!=="none");
      if(a.autonomy==="none")return {...empty(),notice:"已撤销自动预聊授权。"};
      return recommendations(this.store,this.index,owner,g,id);
    }
    if(a.kind==="suggestion"){
      if(a.prechat===undefined && a.autonomy!==undefined && a.autonomy!=="none")invalid("请明确授权预聊范围。");
      return decideSuggestion(this.store,owner,a,(summary,alias)=>{
        const draftId=randomUUID(), now=Date.now();
        const exchange=!!a.introduction?.topic || a.fields?.goal?.trim()==="交流经验";
        const draft=parseIntent(summary,exchange ?
          {actorId:owner,role:"buddy",domain:"custom"} : {actorId:owner,role:"demand"});
        db.prepare(`INSERT INTO br_intents(id,owner,scope,version,status,expires,structured,created)
          VALUES(?,?,?,?,'draft',?,?,?)`).run(draftId,owner,g.scope,g.version,now+30*60_000,JSON.stringify(draft),now);
        return this.publish(owner,g,{kind:"publish",draftId,summary,alias,confirmed:true,disclosed:[],
          ...(a.expiresAt===undefined?{}:{expiresAt:a.expiresAt}),...(a.longTerm===undefined?{}:{longTerm:a.longTerm}),
          autonomy:a.autonomy??"none",...(a.prechat!==undefined?{prechat:a.prechat}:{}),
          ...(a.introduction!==undefined?{introduction:a.introduction}:{}),
          ...(a.privacy===undefined?{}:{privacy:a.privacy})});
      });
    }
    if(a.kind==="publish")return this.publish(owner,g,a);
    if(a.kind==="consent"){
      if(typeof a.enabled!=="boolean")invalid("请核对授权。");
      if(!a.enabled)forgetLearnedPreferences(db,owner,g.circle);
      ledger.setConsent(owner,scope,a.enabled);
      return recommendations(this.store,this.index,owner,g);
    }
    // A paused listing is a private draft retaining its confirmed fingerprint.
    // All matching, lookup and export paths continue to require active status.
    if(a.kind==="pause" || a.kind==="resume"){
      if(delegated || a.confirmed!==true || g.circle)denied();
      const id=clean(a.intentId,128,"意图");
      if(a.kind==="pause"){
        const listing=active(db,owner,g,id);
        changePause(db,listing,a.revision);
        this.store.notices.pauseSearch(id);
        this.introductions.stopIntent(id);
        stopUnsigned(db,id);
        if(decode(listing).profileIdentity)clearGrant(db,id);
        prechats(this.store).changed(id,"paused");
        this.index.remove("rank:"+scope,id);
        db.prepare("UPDATE br_privacy SET chat=0,auto_group=0,revision=revision+1 WHERE intent=?").run(id);
        db.prepare("UPDATE br_intents SET status='draft' WHERE id=? AND owner=?").run(id,owner);
      }else{
        const row=db.prepare(`SELECT * FROM br_intents WHERE id=? AND owner=? AND scope=? AND version=?
          AND status='draft' AND fingerprint<>'' AND expires>?`).get(id,owner,scope,g.version,Date.now()) as unknown as IntentRow|undefined;
        if(!row)unavailable();
        changePause(db,row,a.revision);
        const source=sourceFor(db,owner,id);
        if(source)matchingSource(db,owner,source,g.circle,true);
        if(row.capability)checkedCapability(db,owner,JSON.parse(row.capability));
        enforcePolicy(row,g);
        if(db.prepare("SELECT 1 FROM br_intents WHERE status='active' AND owner=? AND scope=? AND fingerprint=?").get(owner,scope,row.fingerprint))stale();
        db.prepare("UPDATE br_intents SET status='active' WHERE id=? AND owner=?").run(id,owner);
        this.index.put(indexDocument(active(db,owner,g,id)));
      }
      return recommendations(this.store,this.index,owner,g,a.kind==="resume"?id:undefined);
    }
    if(a.kind==="withdraw"){
      if(!g.circle)expireSearches(this.store,this.index,Date.now(),owner);
      const row=db.prepare("SELECT * FROM br_intents WHERE id=? AND owner=? AND scope=?").get(clean(a.intentId,128,"意图"),owner,scope);
      if(!row)unavailable();
      if(!g.circle && row.fingerprint)checkRevision(db,row as unknown as IntentRow,a.revision);
      withdraw(db,this.index,row as unknown as IntentRow);
      return recommendations(this.store,this.index,owner,g);
    }
    if(a.kind==="export"||a.kind==="revokeExport"){
      const ident=identity(db,owner,scope);
      const id=clean(a.intentId,128,"意图");
      const audience=clean(a.audience,80,"接收码");
      const prior=db.prepare("SELECT ref FROM br_outbox WHERE intent=? AND audience=?").get(id,audience);
      if(a.kind==="revokeExport"){
        if(!prior||!db.prepare("SELECT 1 FROM br_intents WHERE id=? AND owner=? AND scope=?").get(id,owner,scope))unavailable();
        const revoked=issue(ident,audience,{alias:"撤销",summary:"已撤销",domain:"custom",role:"buddy",facts:{},expiresAt:Date.now()+day},String(prior.ref));
        return {...empty(),envelope:revoked.envelope,issuer:ident.issuer};
      }
      const row=active(db,owner,g,id),i=decode(row);
      if(i.profileIdentity)denied("本人资料只用于平台内匹配。");
      const letter=issue(ident,audience,{alias:row.alias,summary:row.summary,domain:i.domain,role:i.role,facts:publicFacts(row),expiresAt:row.expires});
      if(prior)stale("已为该接收方签发过介绍信，请先更新意图。");
      db.prepare("INSERT INTO br_outbox VALUES(?,?,?)").run(id,audience,letter.id);
      return {...empty(),envelope:letter.envelope,issuer:ident.issuer};
    }
    if(a.kind==="import"){
      const doc=receive(identity(db,owner,scope).issuer,a.issuer,a.envelope);
      if(!doc.revoked && g.policy?.botRank?.allowExchange===false)denied("本圈不开放外部介绍。");
      db.prepare(`INSERT INTO br_exchange VALUES(?,?,?,?,?,?,?) ON CONFLICT(owner,scope,issuer,id)
        DO UPDATE SET revoked=1,doc='{}' WHERE excluded.revoked=1`)
        .run(owner,scope,doc.issuer,doc.id,JSON.stringify(doc),doc.expiresAt,Number(doc.revoked));
      return {...recommendations(this.store,this.index,owner,g),notice:doc.revoked?"介绍信已撤销。":"仅本人可见，外部条件尚待确认。"};
    }
    if(a.kind==="negotiate"||a.kind==="ask"){
      const matchId=clean(a.matchId,128,"匹配");
      const {mine,peer,decision}=resolveMatch(db,owner,g,matchId);
      if(a.kind==="ask" || a.action?.op==="open" || a.action?.op==="delegate" ||
          (delegated && a.action?.op!=="view"))assertAllowed(db,mine,peer);
      const left=decode(mine),right=decode(peer);
      if(left.profileIdentity||right.profileIdentity)denied("请通过已授权的预聊沟通。");
      if((a.kind==="ask" || !["view","stop","takeover","complete"].includes(a.action?.op)) &&
        db.prepare("SELECT 1 FROM br_prechat_grants WHERE intent IN (?,?)").get(mine.id,peer.id))
        denied("请在对应的预聊中沟通。");
      if(a.kind==="ask"){
        if((delegated && left.autonomy==="none") || !contactAllowed(db,mine,peer) || takenOver(db,matchId,owner))denied();
        if(a.contactToken!==contactToken(db,matchId,owner,peer.owner))stale();
        if(decision.status!=="UNKNOWN")stale("没有需要补充的问题。");
        questions(db,matchId,peer.owner,decision.missing,delegated?{owner,peer}:undefined);
        return {...empty(),notice:"已收到核对请求，将按双方当前设置处理。"};
      }
      if(!a.action || (delegated&&a.action.op!=="view"&&left.autonomy!=="propose"))denied();
      const op=a.action.op;
      // Reading the transcript and taking back control do not send a turn.
      if((op==="open" || op==="offer") && (isPaused(db,owner) || isPaused(db,peer.owner)))denied();
      if((op==="delegate" || op==="handback" || (op==="policy" && a.action.policy?.alternatives?.length)) &&
        !contactAllowed(db,mine,peer))denied();
      if(op==="handback" && left.autonomy==="none" && !grantedPrechat(db,mine))denied();
      // A shared topic can qualify an existing conversation, never a formal contract.
      const byTopic=decision.status==="UNKNOWN" && op!=="view" && op!=="takeover" && op!=="stop";
      if(byTopic && (op==="confirm" || (op==="offer" && a.action.formal) ||
        !db.prepare("SELECT 1 FROM br_intro_pairs WHERE match_id=?").get(matchId) ||
        !this.introductions.compatible(mine,peer)))stale("请先核对缺失条件。");
      if(a.action.op==="confirm" && g.policy?.botRank?.requireSample && left.domain==="trade" &&
         !sampleProgress(db,owner,matchId,"view",scope).received)stale("本圈要求双方核对寄样后再确认方案。");
      if(a.action.op==="delegate" && g.policy?.botRank?.requireReceiptHistory){
        const offer=left.role==="supply"?mine:peer;
        const supplier=decode(offer);
        const target={scope,...subjectFor(supplier,offer.owner,offer.id,scope),domain:supplier.domain,task:taskFor(supplier)};
        if(supplier.role!=="supply" || !db.prepare(`SELECT 1 FROM botrank_proofs WHERE scope=? AND subject=? AND peer=? AND domain=? AND task=?
            AND dimension='reliability' AND source='bilateral' AND success=1 LIMIT 1`).get(
            scope,target.subjectKind,target.peerId,target.domain,target.task))denied("本圈要求供方有双方验收记录才可由助手试报，请本人协商。");
      }
      const n=this.talks.act({actorId:owner,peerId:peer.owner,matchId,human:!delegated,
        socialExchange:byTopic,checkTerms:t=>byTopic?"SATISFIED":checkOffer(left,right,t)},a.action);
      if(a.action.op!=="view"){
        db.prepare("UPDATE br_matches SET negotiation=? WHERE id=?").run(n.negotiationId,matchId);
        if(a.action.op==="delegate" && !delegated)watchState(this.store,owner,matchId,{delegated:true},g.circle);
        observeMatch(this.store,matchId);
        const kind:RankOutcome|undefined=n.state==="completed"?"delivered":n.state==="confirmed"?"confirmed":
          n.state==="stopped"?"cancelled":a.action.op==="open"?"negotiating":a.action.op==="offer"&&a.action.formal?"quoted":undefined;
        if(kind)for(const viewerId of [owner,peer.owner]){
          ledger.outcome({viewerId,scope,matchId,kind,negotiationId:n.negotiationId,transactionId:n.negotiationId,
            source:kind==="confirmed"||kind==="delivered"?"bilateral":"platform",
            evidenceId:n.receiptHash??n.negotiationId+":"+n.version});
        }
      }
      return {...empty(),negotiation:n};
    }
    invalid("暂不支持该操作。");
  }
}
