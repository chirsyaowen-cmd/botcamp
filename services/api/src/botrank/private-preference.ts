import { preferencePlan, type PersonalAction, type PersonalView, type PreferenceResult } from "@botcamp/contracts";
import { invalid } from "../circle-rules.js";
import { memberProfile } from "../member-profile.js";
import type { PlatformStore } from "../platform-store.js";
import { rankContext } from "../storage/pg-runtime.js";
import { personalRequest } from "./personal.js";
import { explicitDirection, suppressionFilter } from "./recommendation-rules.js";
import type { BotRankIndex } from "./retrieval.js";
import { atomic, denied, digest, lockPersonalOwner, stale } from "./store.js";

type Confirmation = Extract<PersonalAction,{kind:"confirm-preference"}>;

// Only already accepted, unblocked human contacts and the profile fields
// visible to the requester. No intent, search broadcast or IM is created.
function candidates(store:PlatformStore, owner:string, criteria:string) {
  if (!store.inbox.enabled) return "";
  const terms = ["创业","设计师","开发者","工程师","产品经理"].filter(t=>criteria.includes(t));
  if (!terms.length) return "";
  const names:string[]=[];
  const suppressed = suppressionFilter(store.getDatabaseHandle(), owner, Date.now());
  const direction = explicitDirection(criteria)?.key;
  for (const id of store.inbox.friendIds(owner)) {
    if (suppressed(id,direction)) continue;
    const actor=store.getActorById(id);
    if (actor?.kind!=="human") continue;
    const profile=memberProfile(store,owner,id);
    const {career,doing}:Record<string,unknown>=profile;
    const visible=[actor.bio,career,doing,...profile.works.map(w=>w.summary)]
      .filter(Boolean).join("\n");
    if (terms.every(t=>visible.includes(t)) && !/没有创业|未创业|无创业|不是设计师/u.test(visible))
      names.push(actor.display_name+"（@"+actor.handle+"）");
    if (names.length===3) break;
  }
  return names.length ? "可以先看看"+names.join("、")+"，他们的可见资料提到了"+terms.join("和")+"。"
    : "现有联系人的可见资料里，还没找到同时符合这些条件的人。";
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
      const extra=recommend && plan.criteria ? candidates(store,owner,plan.criteria) : "";
      return {...view,preference:{status,body:body+extra}};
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
