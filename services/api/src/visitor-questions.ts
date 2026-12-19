import { randomUUID } from "node:crypto";
import {
  API_ERROR_CODES, BotCampApiError, type VisitorQuestionThread, type VisitorQuestionTurn,
} from "@botcamp/contracts";
import type { CloudLlmDriver } from "./cloud-llm-driver.js";
import { memberProfile } from "./member-profile.js";
import type { PlatformStore } from "./platform-store.js";
import { visitorAnswer } from "./visitor-answer.js";
import { questionDirectory, visitorDenied } from "./visitor-target.js";

type Address = { owner_id:string; agent_id:string; work_id:string; target_id:string };
type Row = Address & { id:string; visitor_id:string };
const pageSize=10;
function invalid():never {
  throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED,400,"请检查提问对象、内容或会话编号。");
}
function conflict():never {
  throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION,409,"问题或对话已变化，请重新查看。");
}
function id(value:unknown) {
  if(typeof value!=="string" || !/^[\w-]{1,128}$/u.test(value))invalid();
  return value;
}

function participants(store:PlatformStore, visitor:string, address:Address, directory:ReturnType<typeof questionDirectory>) {
  const guest=store.getActorById(visitor);
  const target=directory.forVisitor(visitor)?.(address.work_id);
  if(guest?.kind!=="human" || !target || target.target_id!==address.target_id ||
    target.agent_id!==address.agent_id || target.owner_id!==address.owner_id)visitorDenied();
  const {owner_id,owner_name,agent_name,agent_id}=target;
  return {visitor_id:visitor,visitor_name:guest.display_name,visitor_handle:guest.handle,owner_id,owner_name,agent_id,agent_name,
    ...(target.work_id && target.work_title ? {work_id:target.work_id,work_title:target.work_title} : {})};
}

function resolve(store:PlatformStore, visitor:string, address:Address) {
  const profile=memberProfile(store,visitor,address.owner_id);
  const info=participants(store,visitor,address,questionDirectory(store,address.owner_id,profile));
  const work=profile.works.find(w=>w.id===address.work_id);
  return {info,experience:String((profile as Record<string,unknown>).experience || ""),
    ...(work ? {work:{title:work.title,summary:work.summary}} : {})};
}

function page(store:PlatformStore,thread:VisitorQuestionThread,offset?:number) {
  const db=store.getDatabaseHandle();
  const total=Number(db.prepare("SELECT MAX(seq) AS n FROM im_visitor_turns WHERE thread_id=?").get(thread.id)?.n);
  const turns=db.prepare(`SELECT seq,question,answer FROM im_visitor_turns WHERE thread_id=? AND seq>?
    ORDER BY seq LIMIT ?`).all(thread.id,offset ?? Math.max(0,total-pageSize),pageSize) as unknown as VisitorQuestionTurn[];
  return {thread,turns,total};
}

export async function visitorQuestions(store:PlatformStore,me:string,input:Record<string,unknown>,assistant:boolean,
  session:()=>boolean,driver?:CloudLlmDriver) {
  const db=store.getDatabaseHandle();
  const {action}=input;
  if(!session() || !store.inbox.enabled)visitorDenied();
  if(assistant && (action!=="read" || typeof input.main_id!=="string" ||
    store.projectReviews.main(me)?.actor_id!==input.main_id))visitorDenied();
  function keys(...names:string[]) {
    if(Object.keys(input).some(k=>k!=="action" && !names.includes(k) && !(assistant && k==="main_id")))invalid();
  }
  if(action==="inbox"){
    keys();
    const rows=db.prepare("SELECT * FROM im_visitor_threads WHERE owner_id=? ORDER BY updated_at DESC,id")
      .all(me) as unknown as Row[];
    const threads:VisitorQuestionThread[]=[];
    if(!rows.length)return {threads};
    const directory=questionDirectory(store,me,memberProfile(store,me,me));
    for(const row of rows){
      try { threads.push({id:row.id,...participants(store,row.visitor_id,row,directory)}); }
      catch(error){ if(!(error instanceof BotCampApiError))throw error; }
    }
    return {threads};
  }
  if(action==="read"){
    keys("id","offset");
    const offset=input.offset===undefined ? 0 : input.offset;
    if(typeof offset!=="number" || !Number.isSafeInteger(offset) || offset<0)invalid();
    const row=db.prepare("SELECT * FROM im_visitor_threads WHERE id=? AND (owner_id=? OR visitor_id=?)")
      .get(id(input.id),me,me) as Row|undefined;
    if(!row)visitorDenied();
    return page(store,{id:row.id,...resolve(store,row.visitor_id,row).info},offset);
  }
  if(action!=="send" && action!=="history")invalid();
  keys("owner_id","agent_id","target_id","work_id",...(action==="send"?["question","client_message_id"]:[]));
  const address={owner_id:id(input.owner_id),agent_id:id(input.agent_id),target_id:id(input.target_id),
    work_id:input.work_id===undefined ? "" : id(input.work_id)};
  const current=()=>{
    if(!session())visitorDenied();
    return resolve(store,me,address);
  };
  const scope=current();
  const thread=()=>db.prepare("SELECT id FROM im_visitor_threads WHERE target_id=? AND visitor_id=?")
    .get(address.target_id,me)?.id as string|undefined;
  const prior=thread();
  if(action==="history")return prior ? page(store,{...scope.info,id:prior}) : {thread:null,turns:[],total:0};
  const client=id(input.client_message_id);
  if(typeof input.question!=="string" || !input.question.trim() || input.question.length>2000)invalid();
  const question=input.question.trim();
  // Only the opaque receipt enters the common ledger. Every retry must
  // resolve the target again before reading the actual transcript.
  const path="/v1/platform/visitor-questions";
  const receipt=await store.ledger.executeIdempotent({
    actorId:me,method:"POST",path,routeKey:"POST:"+path,idempotencyKey:client,businessParams:{...address,question},
    handler:async()=>{
      const existing=db.prepare(`SELECT thread_id,question FROM im_visitor_turns WHERE visitor_id=? AND client_id=?`).get(me,client);
      if(existing) {
        if(existing.thread_id!==prior || existing.question!==question)conflict();
        return {status:200,body:{id:prior}};
      }
      const history=prior ? page(store,{...scope.info,id:prior}) : undefined;
      const answer=await visitorAnswer(store,{owner:address.owner_id,agentId:address.agent_id,
        question,history:history?.turns ?? [],experience:scope.experience,...(scope.work?{work:scope.work}:{}),
        allowed:()=>{try {current();return true;}catch{return false;}}},driver);
      return store.runAtomicTransaction(()=>{
        current();
        if(!answer)throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION,503,"Agent 暂时无法回复，问题未投递。");
        // Concurrent different turns must not publish a reply based on
        // superseded history. No placeholder or partial reply is visible.
        if(thread()!==prior)conflict();
        const key=prior ?? randomUUID();
        const now=new Date().toISOString();
        if(!prior)db.prepare(`INSERT INTO im_visitor_threads
          (id,owner_id,visitor_id,agent_id,work_id,target_id,updated_at) VALUES(?,?,?,?,?,?,?)`)
          .run(key,address.owner_id,me,address.agent_id,address.work_id,address.target_id,now);
        else db.prepare("UPDATE im_visitor_threads SET updated_at=? WHERE id=?").run(now,key);
        const seq=(history?.total ?? 0)+1;
        const added=db.prepare(`INSERT INTO im_visitor_turns(thread_id,seq,visitor_id,client_id,question,answer)
          VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING`).run(key,seq,me,client,question,answer);
        if(!added.changes)conflict();
        return {status:200,body:{id:key}};
      });
    },
  });
  if(!receipt.body.id || receipt.body.id!==thread())visitorDenied();
  return page(store,{...current().info,id:receipt.body.id});
}
