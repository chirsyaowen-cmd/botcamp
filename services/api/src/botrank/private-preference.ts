import { contactAnswer, preferencePlan, suggestContacts, type ContactEvidence, type PersonalAction, type PersonalView, type PreferenceResult } from "@botcamp/contracts";
import { invalid } from "../circle-rules.js";
import { memberProfile } from "../member-profile.js";
import type { PlatformStore } from "../platform-store.js";
import { rankContext } from "../storage/pg-runtime.js";
import { personalRequest } from "./personal.js";
import { explicitDirection, suppressionFilter } from "./recommendation-rules.js";
import type { BotRankIndex } from "./retrieval.js";
import { atomic, denied, digest, lockPersonalOwner, stale } from "./store.js";

type Confirmation = Extract<PersonalAction,{kind:"confirm-preference"}>;

// The follow graph is a discovery source only. It grants no access to
// hidden fields, private work, conversations or confirmed matching.
function* candidates(store:PlatformStore, owner:string, criteria:string):Generator<ContactEvidence> {
  const ids = new Set([...store.inbox.friendIds(owner), ...store.listFollowingActorIds(owner)]);
  const suppressed = suppressionFilter(store.getDatabaseHandle(), owner, Date.now());
  const direction = explicitDirection(criteria)?.key;
  for (const id of ids) {
    if (id===owner || suppressed(id,direction) || store.isBlockedEitherDirection(owner,id)) continue;
    const actor=store.getActorById(id);
    if (actor?.kind!=="human") continue;
    const profile=memberProfile(store,owner,id);
    const value=(field:string)=>String((profile as Record<string,unknown>)[field]??"");
    yield {id,name:actor.display_name,handle:actor.handle,role:actor.role_title,bio:actor.bio,
      career:value("career"),doing:value("doing"),experience:value("experience"),works:profile.works};
  }
}

export function preferenceTurn(store:PlatformStore,index:BotRankIndex,owner:string,
  main:string,input:string,clientId:string,confirmation?:Confirmation):PersonalView & {preference:PreferenceResult} {
  if (confirmation && confirmation.confirmed!==true) denied("请本人确认本次操作。");
  if (typeof input!=="string" || typeof clientId!=="string" || !clientId.trim() || clientId.length>160)
    invalid("请核对偏好内容与请求编号。");
  const db=store.getDatabaseHandle();
  return atomic(db,()=>rankContext(db,owner,"members",()=>{
    lockPersonalOwner(db,owner);
    if (store.getActorById(owner)?.kind!=="human" || store.projectReviews.main(owner)?.actor_id!==main) denied();
    const read=(action:PersonalAction)=>personalRequest(db,index,owner,action);
    const view=read({kind:"list"});
    const plan=preferencePlan(input,view.items);
    if (!plan) invalid("请重新说明这条偏好。");
    const {change,target,status,body,recommend}=plan;
    const revision=digest(owner,main,clientId,input,view.revision);
    const receipt=digest(owner,main,clientId);
    // Never keep old wording in the replay guard. Replaying after a delete
    // or correction cannot reinstate it, even across service restarts.
    const record=(id:string,version:number,created:boolean)=>db.prepare(
      "INSERT INTO br_preference_receipts(owner,request_id,memory,version,created) VALUES(?,?,?,?,?)")
      .run(owner,receipt,id,version,Number(created));
    const prior=db.prepare("SELECT memory,version,created FROM br_preference_receipts WHERE owner=? AND request_id=?")
      .get(owner,receipt);
    if (prior) {
      const item=view.items.find(i=>i.id===prior["memory"] && i.version===prior["version"]);
      if (!item || status!=="unchanged" || target?.id!==item.id) stale("这次请求已处理，记忆已变化，请重新查看。");
      return {...view,preference:prior["created"] ? {status:"saved",item,body:"已保存这条偏好。"} : {status,body}};
    }
    if (confirmation) {
      if (confirmation.revision!==revision || status!=="confirmation" ||
          Object.keys(confirmation).some(k=>!["kind","main","input","clientId","revision","confirmed"].includes(k)))
        stale("请重新核对偏好和当前主 Agent。");
    } else if (status==="confirmation") return {...view,preference:{status,body,revision}};
    if (!change) {
      if (target && status==="unchanged") record(target.id,target.version,false);
      if (recommend && plan.criteria) {
        const suggestions=suggestContacts(plan.criteria,candidates(store,owner,plan.criteria));
        return {...view,preference:{status,body:body+contactAnswer(suggestions),suggestions}};
      }
      return {...view,preference:{status,body}};
    }
    const next=read(target ? {kind:"replace",id:target.id,version:target.version,item:change,confirmed:true}
      : {kind:"save",items:[change],confirmed:true});
    const item=next.items.find(i=>i.source===change.source && i.text===change.text && i.scope==="private" &&
      i.kind==="preference" && (!target || i.id===target.id));
    if (!item) stale();
    record(item.id,item.version,!target);
    return {...next,preference:{status:target?"updated":"saved",item,...(target?{previous:target}:{}),
      body:confirmation?"已存入私人记忆。":body}};
  }));
}
