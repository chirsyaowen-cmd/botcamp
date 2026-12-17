import { randomUUID } from "node:crypto";
import { maskMemoryText } from "@botcamp/contracts";
import type { PlatformStore } from "./platform-store.js";
import type { CloudLlmDriver } from "./cloud-llm-driver.js";
import { denied, digest, stale } from "./botrank/store.js";
import { invalid } from "./circle-rules.js";
import { extract, generalStyles, learn, mergeStyle } from "./specialist-learning.js";
import { executeSpecialist, specialistEngine } from "./specialist-execution.js";
import { revokeSpecialistShares, specialistShare, type SpecialistSnapshot } from "./specialist-share.js";

type Fields = Record<string, unknown>;
interface Profile extends SpecialistSnapshot {
  id: string;
  version: number;
  general: boolean;
  enabled: boolean;
  auto: boolean;
  engineId: string | null;
  memories: string[];
  since: number;
  deleted?: boolean;
}
type Status = "running" | "done" | "failed" | "cancelled" | "context" | "preference";
interface Turn {
  id: string;
  input: string;
  output: string;
  status: Status;
  author: string;
  created: number;
  summary: string;
  previous?: string;
  engine?: string;
  auto: boolean;
}
function string(value: unknown, max=160) {
  if (typeof value !== "string" || !value.trim() || value.length > max ||
      !maskMemoryText(value)) invalid("请检查输入长度并移除凭证。");
  return value.trim();
}
function lines(value: unknown, max=500, count=20) {
  if (!Array.isArray(value) || value.length>count) invalid("请检查清单条数。");
  return value.map((s:unknown)=>string(s,max));
}
function check(fields: Fields, keys: string) {
  const allowed = keys.split(" ");
  if (Object.keys(fields).some(k=>!allowed.includes(k))) invalid("请求中包含不支持的字段。");
}
function confirmed(fields: Fields) {
  if (fields.confirmed!==true) denied("请由本人核对并确认。");
}
function unpack<T>(value: unknown): T {
  return JSON.parse(String(value)) as T;
}
function header(a: Profile) {
  return {id:a.id,name:a.name,description:a.description,enabled:a.enabled,deleted:!!a.deleted,version:a.version};
}
function empty(id: string,name: string): Profile {
  return {id,name,description:"",methods:[],references:[],examples:[],version:1,enabled:false,
    general:false,auto:false,engineId:null,memories:[],since:0};
}

function source(store: PlatformStore, owner: string, data: Fields) {
  if (data.turn_id!==undefined) {
    const turn=store.getDatabaseHandle().prepare("SELECT data FROM specialist_turns WHERE owner=? AND id=? AND state='done'")
      .get(owner,string(data.turn_id));
    if (!turn) denied();
    const t=unpack<Turn>(turn.data);
    return extract(t.output,[t.author,t.input]);
  }
  const task = store.assertCanReadWorkspaceTask(string(data.task_id),owner);
  const file = task.artifacts.find(a=>a.artifact_id===data.artifact_id);
  if (!task.thread_id || task.requested_by.actor_id!==owner || task.source_project_dir ||
      !store.getThreadSummaryForActor(task.thread_id,owner).is_agent_task ||
      !["delivered","accepted"].includes(task.status) || !file?.content || file.content_base64!=null ||
      task.revision!==data.revision || file.revision!==task.revision) denied("请重新选择本人已交付的私人稿件。");
  const messages=store.listThreadMessages({threadId:task.thread_id,viewerActorId:owner,limit:100}).messages;
  const feedback=messages.filter(m=>m.sender.actor_id===owner&&!m.is_retracted&&!m.edited_at)
    .map(m=>m.body.replace(/^🔄 .*?提出修订要求：/u,""));
  return extract(file.content,[task.title,task.goal,...feedback]);
}

const subject = /公众号|小红书|短视频|口播|新闻稿|产品介绍|面试邀请|周报|演讲稿|拍摄清单|邮件|脚本|营销文案/u;
export function specialistIntent(text:string) {
  if (maskMemoryText(text)?.count!==0 || /https?:|www\.|私密|机密|私人|病史|诊断|病历|项目目录|手机号|身份证|他人|转述|引用|如果|不想|不需要|别写|不要|禁止|[\r\n]/iu.test(text)) return;
  if (/^(?:请|帮我|告诉我|看看|我)?(?:今天|最近).{0,8}(?:做了什么|做了哪些|有什么进展|完成了什么|有哪些成果)[?？。!！]*$/u.test(text.trim())) return "summary";
  if (/不(?:用|要)|取消|提醒|分享|发送|发布|转发|@|授权|联系|核实|复核|检查|读取|文件|代码|密钥|密码|聊天记录|记住|喜欢|偏好|「.*说|他说|她说/u.test(text)) return;
  if (/写|起草|撰写|创作|拟一|生成|整理/u.test(text)) return text.match(subject)?.[0];
}

// Specialist profiles have no public handle, IM memberships, provider keys or
// project grants. Immutable receipts outlive the private profile and its rules.
export function specialistService(store: PlatformStore, owner: string, driver: CloudLlmDriver | undefined,
  current:()=>boolean) {
  if (store.getActorById(owner)?.kind!=="human" || !current()) denied();
  const db=store.getDatabaseHandle();
  db.exec(`CREATE TABLE IF NOT EXISTS specialist_profiles(
      owner TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(owner,id));
    CREATE TABLE IF NOT EXISTS specialist_receipts(
      owner TEXT NOT NULL,request_id TEXT NOT NULL,signature TEXT NOT NULL,profile TEXT NOT NULL,
      PRIMARY KEY(owner,request_id));
    CREATE TABLE IF NOT EXISTS specialist_turns(
      owner TEXT NOT NULL,profile TEXT NOT NULL,id TEXT NOT NULL,request_id TEXT NOT NULL,
      signature TEXT NOT NULL,created BIGINT NOT NULL,state TEXT NOT NULL,data TEXT NOT NULL,
      PRIMARY KEY(owner,id),UNIQUE(owner,request_id));
    CREATE INDEX IF NOT EXISTS specialist_history ON specialist_turns(owner,profile,created)`);
  const atomic=<T>(fn:()=>T)=>store.runAtomicTransaction(fn);
  function get(id: string, history=false) {
    const row=db.prepare("SELECT data FROM specialist_profiles WHERE owner=? AND id=?").get(owner,id);
    if (!row) denied("无法访问该助手。");
    const a=unpack<Profile>(row.data);
    if (a.deleted&&!history) denied("助手已删除。");
    return a;
  }
  function put(a:Profile) {
    db.prepare(`INSERT INTO specialist_profiles(owner,id,data) VALUES(?,?,?)
      ON CONFLICT(owner,id) DO UPDATE SET data=excluded.data`).run(owner,a.id,JSON.stringify(a));
  }
  function list() {
    return db.prepare("SELECT data FROM specialist_profiles WHERE owner=?").all(owner).map(r=>unpack<Profile>(r.data));
  }
  function history(id:string) {
    return db.prepare("SELECT data FROM specialist_turns WHERE owner=? AND profile=? ORDER BY created,id")
      .all(owner,id).map(r=>unpack<Turn>(r.data));
  }
  function view(a:Profile) {
    return {...a,turns:history(a.id)};
  }
  function complete(turn:Turn,status:Status,summary:string,output="") {
    const done={...turn,status,summary,output};
    db.prepare("UPDATE specialist_turns SET state=?,data=? WHERE owner=? AND id=? AND state='running'")
      .run(status,JSON.stringify(done),owner,turn.id);
  }
  function stop(id:string) {
    for (const turn of history(id)) if (turn.status==="running") complete(turn,"cancelled","已停止 · 授权或配置已变化");
  }
  // A dead worker never causes a replay of a paid request.
  for (const row of db.prepare("SELECT data FROM specialist_turns WHERE owner=? AND state='running' AND created<?")
    .all(owner,Date.now()-130000)) complete(unpack<Turn>(row.data),"failed","执行中断 · 未收到完整回执");
  function saveOnce(key:string,signature:string,create:()=>Profile) {
    const prior=db.prepare("SELECT * FROM specialist_receipts WHERE owner=? AND request_id=?").get(owner,key);
    if (prior) {
      if (prior.signature!==signature) stale("请求编号已被使用。");
      return view(get(String(prior.profile)));
    }
    const a=create();
    put(a);
    db.prepare("INSERT INTO specialist_receipts(owner,request_id,signature,profile) VALUES(?,?,?,?)")
      .run(owner,key,signature,a.id);
    return view(a);
  }
  function save(f:Fields) {
    confirmed(f);
    check(f,"id name description version enabled general auto engineId methods references examples memories confirmed client_id source");
    return saveOnce("save:"+string(f.client_id),digest(JSON.stringify(f)),()=>{
      if (f.source!==undefined) {
        if (!f.source || typeof f.source!=="object") invalid("稿件来源不正确。");
        source(store,owner,f.source as Fields);
      }
      const old=f.id===undefined?null:get(string(f.id));
      if (old&&old.version!==f.version) stale();
      const engineId=f.enabled!==true||f.engineId==null?null:string(f.engineId);
      if (engineId && engineId!==specialistEngine(store,owner).id) denied("模型已变化，请重新授权。");
      const memories=lines(f.memories);
      if (!old&&memories.length) denied("新助手不能继承专业记忆。");
      if (old) stop(old.id);
      return {id:old?.id??randomUUID(),version:(old?.version??0)+1,name:string(f.name,40),
        description:f.description===""&&old? "":string(f.description,240),methods:lines(f.methods),references:lines(f.references,12000,10),
        examples:lines(f.examples,1000,10),memories,engineId,enabled:f.enabled===true,auto:f.auto===true,
        general:f.general===true,since:Date.now()};
    });
  }
  function report(a:Profile,t:Turn) {
    return {id:a.id,name:t.author,turn_id:t.id,created:t.created,status:t.status,summary:t.summary};
  }
  function summaries(since:number) {
    return db.prepare("SELECT data,profile FROM specialist_turns WHERE owner=? AND created>=? ORDER BY created DESC LIMIT 100")
      .all(owner,since).map(r=>report(get(String(r.profile),true),unpack<Turn>(r.data)));
  }
  function prior(id:string,profile?:string) {
    const row=db.prepare("SELECT profile,data FROM specialist_turns WHERE owner=? AND id=?").get(owner,id);
    if (!row || (profile && row.profile!==profile)) denied();
    const t=unpack<Turn>(row.data);
    if (t.status!=="done") denied();
    return t;
  }
  function begin(f: Fields,action:string) {
    const delegated=action==="delegated";
    const auto=action==="route"||delegated, handoff=action==="handoff";
    if (handoff) {
      confirmed(f);
      check(f,"id client_id items previous confirmed");
    } else if(delegated) check(f,"id text client_id");
    else check(f,auto?"text client_id":"id text previous consent client_id background");
    const key=action+":"+string(f.client_id);
    const signature=digest(JSON.stringify(f));
    const old=db.prepare("SELECT * FROM specialist_turns WHERE owner=? AND request_id=?").get(owner,key);
    if (old) {
      if (old.signature!==signature) stale("请使用新的请求编号。");
      const a=get(String(old.profile));
      if (!a.enabled || (auto&&!a.auto)) denied();
      return {a,t:unpack<Turn>(old.data)};
    }
    const items=handoff?lines(f.items,32000,10):[];
    const text=handoff?string(items.join("\n\n"),32000):string(f.text,12000);
    const domain=auto?specialistIntent(text):null;
    const a=auto&&!delegated?list().find(p=>p.enabled&&p.auto&&domain&&domain!=="summary"&&(p.name+p.description).includes(domain)):get(string(f.id));
    if (!a) return {handled:false};
    if (delegated && (!a.auto || !domain || domain==="summary" || !(a.name+a.description).includes(domain))) denied();
    if (!a.enabled || !current()) denied("助手已停用。");
    const turns=history(a.id);
    if (turns.some(t=>t.status==="running")) stale("上一项任务正在执行，请稍后重试。");
    const selected=f.previous?prior(string(f.previous),handoff?undefined:a.id):undefined;
    if (handoff&&selected&&selected.output!==text) stale("请重新选择原稿。");
    const context=turns.findLast(t=>t.status==="context");
    const latest=turns.findLast(t=>t.status==="done");
    const follow=!auto&&!handoff&&(!context||!!context.previous||(!!latest&&latest.created>context.created))&&!/新写|另写|写一篇|重新起草/u.test(text)&&
      /改|换成|替换|删|结尾|标题|开头|缩|减|短一|精简|表情|续写|扩写|润色|补充|加上|增加|继续|重点|结论/u.test(text);
    const previous=selected??(follow?(context?.previous&&(!latest||context.created>latest.created)
      ?prior(context.previous):latest):undefined);
    if (handoff && (maskMemoryText(text)?.count!==0 || /密钥|密码|口令|Bearer |sk-|https?:|file:\/\//iu.test(text)))
      denied("请先移除密钥、隐私信息和外部链接。");
    const decision=handoff||auto?{sensitive:false}:learn(text,turns.filter(t=>
      !t.auto&&t.created>a.since&&t.status!=="context"&&t.status!=="cancelled").map(t=>t.input));
    if (decision.sensitive) {
      if (!decision.method) denied("请先移除隐私信息或凭证。");
      if (f.consent!=="save"&&f.consent!=="skip") return {proposal:decision.method};
    }
    const method=decision.method;
    if (method&&f.consent!=="skip") {
      a.memories=mergeStyle(a.memories,method).slice(-20);
      a.version++;
      put(a);
    }
    const preference=!!method&&(!previous||decision.sensitive);
    const created=Math.max(Date.now(),(turns.at(-1)?.created??0)+1);
    const t:Turn={id:randomUUID(),author:a.name,created,auto,input:text,
      ...(previous?{previous:previous.id}:{}),status:handoff?"context":preference?"preference":"running",
      summary:handoff?"已交接背景":preference?"已处理偏好":"正在撰写",
      output:handoff?"已收到确认的背景。":preference?(f.consent==="skip"?"未保存偏好。":"已记住这条专业经验。"):""};
    db.prepare(`INSERT INTO specialist_turns(owner,profile,id,request_id,signature,created,state,data)
      VALUES(?,?,?,?,?,?,?,?)`).run(owner,a.id,t.id,key,signature,created,t.status,JSON.stringify(t));
    // Automatic assignment never imports a previous chat, source draft or manual handoff.
    const references=[...(!auto&&context&&!context.previous&&!selected&&(!latest||latest.created<context.created)?[context.input]:[]),...a.references];
    return {a,t,work:t.status==="running"?{previous:previous?.output,references}:undefined};
  }
  async function perform(a:Profile,t:Turn,work:{previous:string|undefined;references:string[]}) {
    const general=generalStyles(store,owner,a.general);
    const allowed=()=>{
      const row=db.prepare("SELECT state FROM specialist_turns WHERE owner=? AND id=?").get(owner,t.id);
      return current()&&row?.state==="running"&&get(a.id,true).version===a.version&&
        JSON.stringify(general)===JSON.stringify(generalStyles(store,owner,a.general));
    };
    try {
      const result=await executeSpecialist(store,driver,{owner,text:t.input,description:a.description,
        methods:a.memories.reduce(mergeStyle,a.methods),general,engineId:a.engineId,allowed,...work});
      atomic(()=>{
        if (!allowed()) {complete(t,"cancelled","授权已变化 · 未采用回执");return;}
        const count=history(a.id).filter(r=>r.status==="done").length+1;
        const topic=(a.name+a.description).match(subject)?.[0]??"文章";
        const summary=topic+(t.previous?"修订稿":"初稿")+" V"+count+" · "+Array.from(result.text).length+" 字 · "+
          ({builtin:"内置规则",cloud_api:"云端模型",local_oar:"本机模型"})[result.engine];
        complete({...t,engine:result.engine},"done",summary,result.text);
      });
    } catch(error) {
      const reason=error instanceof Error&&/^(?:请|未|没有|任务已|专属助手|内置|资料过长|主 Agent)/u.test(error.message)
        ?error.message:"请检查模型、设备或使用额度。";
      complete(t,"failed","未完成",reason);
    }
  }
  async function request(input: Fields) {
    const {action,...f}=input;
    if (!current()) denied();
    switch(action) {
      case "list": return {assistants:list().map(header),engine:specialistEngine(store,owner)};
      case "read": return {assistant:view(get(string(f.id),true))};
      case "extract": return source(store,owner,f);
      case "save": return {assistant:atomic(()=>save(f))};
      case "delete": return atomic(()=>{
        confirmed(f);
        const a=get(string(f.id),true);
        if (!a.deleted) {
          if (a.version!==f.version) stale();
          stop(a.id);
          revokeSpecialistShares(store,owner,a.id);
          put({...empty(a.id,a.name),version:a.version+1,deleted:true});
        }
        return {deleted:true};
      });
      case "summary": return {items:summaries(typeof f.since==="number"?f.since:0)};
      case "cancel": return atomic(()=>{
        confirmed(f);
        const a=get(string(f.id));
        const t=history(a.id).find(turn=>turn.id===f.turn_id);
        if (!t) denied();
        complete(t,"cancelled","已取消");
        return {assistant:view(a)};
      });
      case "share": case "preview": case "add": case "unshare":
        return specialistShare(store,owner,action,f,id=>view(get(id)),(snapshot,id)=>
          saveOnce("copy:"+id,digest(id),()=>({...empty(randomUUID(),snapshot.name),...snapshot,enabled:true})));
      case "delegated": case "route": case "turn": case "handoff": {
        const result=atomic(()=>begin(f,action));
        if (!result.a) return result;
        const {a,t,work}=result;
        if (work) {
          const pending=perform(a,t,work);
          if (f.background!==true) await pending;
          else void pending.catch(()=>{/* A stopped service will expire the receipt on reopen. */});
        }
        if (!current()) denied();
        const assistant=view(get(a.id,true));
        const turn=assistant.turns.find(r=>r.id===t.id);
        if (!turn) stale("未能读取任务回执。");
        if (action==="route"||action==="delegated") return {handled:true,items:[report(a,turn)]};
        return {assistant,turn};
      }
      default: return invalid("不支持该助手操作。");
    }
  }
  return {request,summaries};
}
