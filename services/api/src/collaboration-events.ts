import { randomUUID } from "node:crypto";
import { containsOtherSpeaker, maskMemoryText, personalText } from "@botcamp/contracts";
import { digest } from "./botrank/store.js";
import type { CollaborationRecord } from "./collaboration-records.js";
import type { PlatformMessageView, PlatformStore } from "./platform-store.js";

interface Source {
  message_id: string; sender_actor_id: string; thread_id: string; seq: number; created_at: string;
  updated_at: string; edited_at: string | null; body: string; reply_to_message_id: string | null; task_id: string | null;
}
interface Entry {
  id: string; room: string; owner: string; peer: string; main: string; created_at: string; matter: string;
  origin: string; response: string; origin_version: string; response_version: string;
}
const normalize = (v:string) => v.normalize("NFKC").replace(/\s+/gu,"").toLowerCase();
const topicType = /宣传片|纪录片|短片|广告片|短视频|官网|网站|小程序|海报|公众号|发布会|展览|课程|播客|路演|活动页/u;
function subject(s:string) {
  const named=/《([^《》\n]{1,45})》/u.exec(s)?.[1];
  if (named) return named;
  const type=topicType.exec(s);
  if (type) {
    const label=/(?:[A-Za-z0-9_-]{1,24}|第[一二三四五六七八九十\d]+[支条部个]?|[甲乙丙丁春夏秋冬]季?|产品|品牌|校园|企业|招聘|招生)\s*(?:的)?$/u
      .exec(s.slice(0,type.index))?.[0];
    return (label ?? "")+type[0];
  }
  return /[A-Za-z][A-Za-z0-9_-]+(?: [A-Za-z0-9_-]+){0,3}/u.exec(s)?.[0];
}
function compatible(a:string,b:string) {
  return normalize(a)===normalize(b) || [a,b].some(v=>topicType.exec(v)?.[0]===v && a.endsWith(v) && b.endsWith(v));
}
const artifact = /演示顺序|演示流程|顺序|流程|分镜|脚本|口播|拍摄方案|方案|开场|片头|视频|配音|旁白|配乐|素材|初稿|终稿|成片|设计稿|线框图|原型|草图|海报|首页|页面|文案|代码|接口|表格|数据|报告|提纲|大纲|文稿|文档|清单|演示稿|课件|图纸|模型|稿件|图片|图表|图标|图/gu;
const objects = (s:string) => [...s.matchAll(artifact)].map(([key])=>
  key.replace(/^(?:演示)?(?:顺序|流程)$/u,"流程").replace("片头","开场").replace("拍摄方案","方案"));
const privateDetail = /保密|私[人下]|预算|上限|底价|报价|金额|客户|账号|电话|地址|密码|口令|密钥|令牌/u;
const action = "整理|梳理|列|编排|排|画|绘制|设计|写|编写|提交|上传|发送|发|制作|做|完成|实现|搭建|开发|接入|拍摄|剪辑|剪|录制|更新|改定|修改|调整|改|调|补充|补|交付|定稿|提供|给出|修订|完善|测试|分析";
const finished = new RegExp("(?:"+action+")(?:完毕|[好完出定成清]了?|了|为|到)|(?:已(?:经)?|刚刚?)(?:"+action+")(?:好|完|出|定|成|了)?","u");

// A built-in, deliberately conservative report parser. A completed action
// must have an attributable result. Intent, attendance and reported speech
// aren't evidence. A second independent report must also link to this result.
function report(source: Source) {
  const s=source.body.normalize("NFKC").trim();
  if (!s || s.length>1800 || /[?“”「」『』‘’'»>"\x60]|引用|转述|转发|代发|原话|别人的|他说|她说|听说|说[:过]|据说|建议|设想|假设|打算|想法|不妨|要是|最好|似乎|之后再|再发给|等到|准备|决定要|要不要|应该|请你|能否|是否|可以|如果|假如|也许|可能|计划|等我|我会|我想|我让|我叫|了再|的话|没|未|不|取消|吗|我们|咱们一起|一起做过/u.test(s)) return;
  if (containsOtherSpeaker(s) || /(?:我看你|我听你|别人|同事|他人|人家|他做的|她做的|你(?:做|画|写|排|整理|设计)(?:好|完|出)?的.{0,16}(?:发|上传|提交|分享)|就(?:发|交|给|去)|再给你)/u.test(s)) return;
  const sentence=s.split(/[。；;!\n]/u,1)[0]?.trim() ?? "";
  const parts=sentence.split(",");
  const head=parts.shift() ?? "";
  // Keep a second clause only when it describes the result. A budget,
  // contact detail, secret or unrelated sentence must not escape in a search.
  const extra=parts[0]?.trim();
  const detail=extra && /^(?:第[一二三四五六七八九十\d]+镜|画了|加入|补了|改为|改成|开场|片头|我(?:已|把|写|改|画|做|排|完成|根据|按))/u.test(extra) &&
    !privateDetail.test(extra);
  const first=detail ? head+"，"+extra : head;
  if (privateDetail.test(first) || maskMemoryText(first)?.count!==0) return;
  try { personalText(first,160); } catch { return; }
  const done=finished.exec(first);
  const presented=/^(?:这是我(?:的|整理的|写的|排的)|我(?:的|整理的|写的|排的))?[^:,]{1,32}:[^:]{2,}$/u.test(first);
  if (!done && !presented) return;
  const before=done ? first.slice(0,done.index) : first.split(":")[0] ?? "";
  const lead=normalize(before);
  if (done && lead && !/^(?:我(?!们)|按|依照|参照|根据|基于|照着|据此|接着|把|已经|已|刚|又|再|也|重新|《)/u.test(lead) &&
      !/我(?:已|已经|刚|也|又|重新)?$/u.test(lead) && !objects(lead).includes(lead)) return;
  if (/(?:他|她|别人|同事|对方|大家|[让请叫]|合作过|一起|共同|但愿|想法|希望|比如|例如|建议|最好|或许|应该|明天|后天|下周|下个|稍后|将[会要]|会按|等下|届时|到时|以为|看到|发现|听到|感觉|觉得|认为|知道|我[和跟与]|[\p{Script=Han}]{2,5}说)/u.test(before)) return;
  const basis=/(?:按照?|根据|基于|依照|参照|照着|据此|接着|沿用|把你)([^,，把将]{0,56})/u.exec(before);
  // “把你提交的流程改成了分镜” describes the transformation, not
  // ownership of the input. A mere resend of a peer’s work isn't a result.
  if (basis?.[0].startsWith("把你") && !/^(?:改|编|调|完善|补|修)/u.test(done?.[0] ?? "")) return;
  const result=done ? before.replace(basis?.[0] ?? "","") + first.slice(done.index+done[0].length) : before;
  const made=objects(result);
  const topic=subject(first);
  if (!made.length && !topic) return;
  if (presented && !done && !made.length) return;
  const summary=Array.from(first.replace(/^我/u,"")).slice(0,100).join("");
  return {source, topic, made, summary, basis:basis?.[0], version:digest(source.edited_at ?? source.created_at,s)};
}
type Fact = NonNullable<ReturnType<typeof report>>;

function linked(a:Fact,b:Fact) {
  if (a.source.sender_actor_id===b.source.sender_actor_id || a.source.seq>=b.source.seq ||
      a.source.thread_id!==b.source.thread_id || (a.topic && b.topic && !compatible(a.topic,b.topic))) return false;
  if (a.source.task_id && b.source.task_id && a.source.task_id!==b.source.task_id) return false;
  if (b.source.reply_to_message_id) return b.source.reply_to_message_id===a.source.message_id;
  if (a.source.task_id && b.source.task_id===a.source.task_id) return true;
  if (!b.basis || /自己的|我的/u.test(b.basis) || (/的/u.test(b.basis) && !/你|这|上面|刚才/u.test(b.basis))) return false;
  const used=objects(b.basis);
  return used.length ? used.some(item=>a.made.includes(item)) : /你|据此|上述|这份/u.test(b.basis);
}

const matter = (a:Fact,b:Fact) => digest(a.source.task_id || b.source.task_id || "",
  normalize(a.topic || b.topic || a.source.message_id));

// Do not copy bodies, actor names or searchable summaries into the history.
// Source references are private to an owner. Losing room membership erases
// those bindings, including before a later rejoin.
export class CollaborationEvents {
  private readonly store:PlatformStore;
  private get db() { return this.store.getDatabaseHandle(); }
  constructor(store:PlatformStore) {
    this.store=store;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS im_collaborations (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, peer TEXT NOT NULL, room TEXT NOT NULL,
        main TEXT NOT NULL, created_at TEXT NOT NULL, matter TEXT NOT NULL,
        origin TEXT NOT NULL REFERENCES im_messages(message_id) ON DELETE CASCADE,
        response TEXT NOT NULL REFERENCES im_messages(message_id) ON DELETE CASCADE,
        origin_version TEXT NOT NULL, response_version TEXT NOT NULL,
        FOREIGN KEY(room,owner) REFERENCES im_members(thread_id,actor_id) ON DELETE CASCADE,
        FOREIGN KEY(room,peer) REFERENCES im_members(thread_id,actor_id) ON DELETE CASCADE,
        UNIQUE(owner,room,peer,matter));
      CREATE INDEX IF NOT EXISTS im_collaborations_room ON im_collaborations(room,peer);
      CREATE INDEX IF NOT EXISTS im_collaborations_original ON im_collaborations(origin);
      CREATE INDEX IF NOT EXISTS im_collaborations_response ON im_collaborations(response);
      CREATE TABLE IF NOT EXISTS im_collaboration_windows (
        owner TEXT NOT NULL, room TEXT NOT NULL, peer TEXT NOT NULL, cutoff INTEGER NOT NULL,
        FOREIGN KEY(room,owner) REFERENCES im_members(thread_id,actor_id) ON DELETE CASCADE,
        PRIMARY KEY(owner,room,peer));
      CREATE TABLE IF NOT EXISTS im_collaboration_updates (
        record TEXT REFERENCES im_collaborations(id) ON DELETE CASCADE, author TEXT,
        message TEXT NOT NULL REFERENCES im_messages(message_id) ON DELETE CASCADE,
        version TEXT NOT NULL, PRIMARY KEY(record,author));
      CREATE INDEX IF NOT EXISTS im_collaboration_messages ON im_collaboration_updates(message);
    `);
  }

  // Check the current source, including forwarding metadata even if an old
  // client submitted a "text" kind. Only same-room task references can link.
  private source(id:string) {
    const row=this.db.prepare(`SELECT m.message_id,m.thread_id,m.sender_actor_id,m.body,m.seq,
      m.created_at,m.updated_at,m.edited_at,m.reply_to_message_id,t.task_id
      FROM im_messages m JOIN platform_actors a ON a.actor_id=m.sender_actor_id AND a.kind='human'
      JOIN im_threads r ON r.thread_id=m.thread_id AND r.thread_kind='group' AND r.is_public=0
      LEFT JOIN workspace_tasks t ON t.task_id=m.task_id AND t.thread_id=m.thread_id
      WHERE m.message_id=? AND m.retracted_at IS NULL AND m.streaming_state='final'
        AND m.message_kind='text' AND m.forwarded_post_id IS NULL AND m.forwarded_message_id IS NULL`)
      .get(id) as Source|undefined;
    return row && report(row);
  }

  // A shared built-in bot can remain a member on behalf of another person.
  // Changing assistants must still invalidate the old binding for this owner
  // and prevent a late reply to a pre-change source from silently restoring it.
  revoke(owner:string, peer="") {
    if (!this.store.inbox.enabled) return;
    this.db.prepare("UPDATE im_collaborations SET main='' WHERE owner=? AND (?='' OR peer=?)")
      .run(owner,peer,peer);
    this.db.prepare(`INSERT INTO im_collaboration_windows(owner,room,peer,cutoff)
      SELECT m.actor_id,m.thread_id,?, COALESCE((SELECT MAX(s.seq) FROM im_messages s WHERE s.thread_id=m.thread_id),0)
      FROM im_members m JOIN im_room_policy p ON m.thread_id=p.room WHERE m.actor_id=?
        AND (?='' OR EXISTS (SELECT 1 FROM im_members x WHERE x.thread_id=m.thread_id AND x.actor_id=?))
      ON CONFLICT(owner,room,peer) DO UPDATE SET cutoff=excluded.cutoff`).run(peer,owner,peer,peer);
  }

  blocked(a:string,b:string) {
    if (!this.store.inbox.enabled) return;
    for (const [owner,peer] of [[a,b],[b,a]] as const) {
      if (this.store.getActorById(owner)?.kind!=="human") continue;
      if (this.store.getActorById(peer)?.kind==="human") this.revoke(owner,peer);
      else if ((this.store.draftAgents(owner).selected ?? "act_bot_doc_writer")===peer) this.revoke(owner);
    }
  }

  private access(room:string,owner:string,peer:string,since:string,seq:number) {
    if (!this.store.inbox.managed(room) || this.store.isBlockedEitherDirection(owner,peer)) return;
    if (this.db.prepare(`SELECT 1 FROM im_collaboration_windows WHERE owner=? AND room=?
      AND peer IN ('',?) AND cutoff>=?`).get(owner,room,peer,seq)) return;
    const main=this.store.projectReviews.main(owner)?.actor_id;
    if (!main || this.store.isBlockedEitherDirection(main,peer)) return;
    const row=this.db.prepare(`SELECT 1 FROM im_members WHERE thread_id=? AND actor_id IN (?,?,?)
      AND joined_at<=? GROUP BY thread_id HAVING COUNT(*)=3`).get(room,owner,peer,main,since);
    return row && main;
  }

  private resolve(row:Entry, assistant=true, edit?:string) {
    if (!this.store.inbox.managed(row.room) || this.store.isBlockedEitherDirection(row.owner,row.peer)) return;
    if (!this.db.prepare(`SELECT 1 FROM im_members WHERE thread_id=? AND actor_id IN (?,?)
      AND joined_at<=? GROUP BY thread_id HAVING COUNT(*)=2`).get(row.room,row.owner,row.peer,row.created_at)) return;
    if (assistant && (!row.main || this.store.projectReviews.main(row.owner)?.actor_id!==row.main)) return;
    const a=this.source(row.origin), b=this.source(row.response);
    if (!a || !b || !linked(a,b) || a.source.thread_id!==row.room || matter(a,b)!==row.matter ||
        ![a.source.sender_actor_id,b.source.sender_actor_id].every(id=>id===row.owner || id===row.peer) ||
        (row.origin!==edit && row.origin_version!==a.version) || (row.response!==edit && row.response_version!==b.version) ||
        (assistant && this.access(row.room,row.owner,row.peer,a.source.created_at,a.source.seq)!==row.main)) return;
    return {a,b};
  }

  private update(row:Entry, fact:Fact) {
    const src=fact.source;
    if (row.origin===src.message_id || row.response===src.message_id) return;
    this.db.prepare(`INSERT INTO im_collaboration_updates(record,author,message,version) VALUES(?,?,?,?)
      ON CONFLICT(record,author) DO UPDATE SET message=excluded.message,version=excluded.version`)
      .run(row.id,src.sender_actor_id,src.message_id,fact.version);
  }

  // A revision can only extend an already evidenced pair. Do not attach a
  // bare follow-up when several matters or partners could be intended.
  private amend(fact:Fact) {
    const src=fact.source;
    if (!/改|调|重排|补|交付|终稿|定稿|新版|修订|更新|完善/u.test(fact.summary)) return false;
    const entries=this.db.prepare("SELECT * FROM im_collaborations WHERE room=? AND (owner=? OR peer=?)")
      .all(src.thread_id,src.sender_actor_id,src.sender_actor_id) as unknown as Entry[];
    const matches=entries.filter(row=>{
      const pair=this.resolve(row);
      if (!pair || pair.b.source.seq>=src.seq) return false;
      if (src.reply_to_message_id && ![row.origin,row.response].includes(src.reply_to_message_id)) return false;
      if (src.task_id && ![pair.a.source.task_id,pair.b.source.task_id].includes(src.task_id)) return false;
      const topic=pair.a.topic || pair.b.topic;
      if (fact.topic && (!topic || !compatible(topic,fact.topic))) return false;
      return src.reply_to_message_id || src.task_id || fact.topic ||
        fact.made.some(k=>pair.a.made.includes(k) || pair.b.made.includes(k)) ||
        (fact.made.includes("开场") && pair.b.made.includes("分镜"));
    });
    if (new Set(matches.map(r=>[r.owner,r.peer].sort().join(":")+r.matter)).size!==1) return false;
    for (const row of matches) this.update(row,fact);
    return true;
  }

  observe(message:PlatformMessageView) {
    // Called after IM deduplication, in the send transaction. Ignore stale
    // callbacks and never use a caller-provided body as the source of truth.
    if (!this.db.isTransaction || !this.store.inbox.managed(message.thread_id)) return;
    const b=this.source(message.message_id);
    if (!b || b.source.updated_at!==message.updated_at || b.source.thread_id!==message.thread_id || this.amend(b)) return;
    const {thread_id:room,sender_actor_id:actor,reply_to_message_id:reply,task_id:task}=b.source;
    if (!reply && !task && !b.basis) return;
    const refs=this.db.prepare(`SELECT m.message_id,m.sender_actor_id,m.created_at,m.seq FROM im_messages m
      JOIN platform_actors p ON p.actor_id=m.sender_actor_id AND p.kind='human'
      WHERE m.thread_id=? AND m.sender_actor_id<>? AND m.seq<? AND m.message_kind='text'
        AND m.retracted_at IS NULL AND COALESCE(m.edited_at,m.created_at)<=?
        AND (?='' OR m.message_id=?) ORDER BY m.seq DESC LIMIT 64`)
      .all(room,actor,b.source.seq,b.source.updated_at,reply??"",reply??"");
    const candidates=new Map<string,Fact>();
    for (const ref of refs) {
      const peer=String(ref.sender_actor_id), since=String(ref.created_at);
      if (!this.access(room,actor,peer,since,Number(ref.seq)) && !this.access(room,peer,actor,since,Number(ref.seq))) continue;
      const a=this.source(String(ref.message_id));
      if (!a || !linked(a,b)) continue;
      const key=digest(peer,matter(a,b));
      if (!candidates.has(key)) candidates.set(key,a);
      if (candidates.size>1) return;
    }
    const a=[...candidates.values()][0];
    if (!a) return;
    const other=a.source.sender_actor_id, key=matter(a,b);
    for (const [owner,peer] of [[actor,other],[other,actor]] as const) {
      const main=this.access(room,owner,peer,a.source.created_at,a.source.seq);
      if (!main) continue;
      const old=this.db.prepare("SELECT * FROM im_collaborations WHERE owner=? AND room=? AND peer=? AND matter=?")
        .get(owner,room,peer,key) as Entry|undefined;
      if (old) {
        if (this.resolve(old)) this.update(old,b);
        continue;
      }
      this.db.prepare(`INSERT INTO im_collaborations
        (id,owner,peer,room,main,created_at,matter,origin,response,origin_version,response_version)
        VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(owner,room,peer,matter) DO NOTHING`)
        .run(randomUUID(),owner,peer,room,main,new Date().toISOString(),key,
          a.source.message_id,b.source.message_id,a.version,b.version);
    }
  }

  edited(message:PlatformMessageView) {
    if (!this.store.inbox.managed(message.thread_id)) return;
    this.store.runAtomicTransaction(()=>{
      const id=message.message_id;
      const entries=this.db.prepare("SELECT * FROM im_collaborations WHERE origin=? OR response=?")
        .all(id,id) as unknown as Entry[];
      for (const row of entries) {
        const pair=this.resolve(row,true,id);
        if (!pair) this.db.prepare("DELETE FROM im_collaborations WHERE id=?").run(row.id);
        else this.db.prepare("UPDATE im_collaborations SET origin_version=?,response_version=? WHERE id=?")
          .run(pair.a.version,pair.b.version,row.id);
      }
      this.db.prepare("DELETE FROM im_collaboration_updates WHERE message=?").run(id);
      if (!entries.length) this.observe(message);
    });
  }

  retracted(id:string) {
    this.db.prepare("DELETE FROM im_collaborations WHERE origin=? OR response=?").run(id,id);
    this.db.prepare("DELETE FROM im_collaboration_updates WHERE message=?").run(id);
  }

  // A match may consult only one identified partner and the current main
  // assistant's sources. Never grant it access to private history or reviews.
  sharedWork(owner:string,peer:string,main:string,record?:string) {
    const rows=this.db.prepare(`SELECT * FROM im_collaborations WHERE owner=? AND peer=? AND main=?
      AND (? IS NULL OR id=?) ORDER BY created_at DESC,id`).all(owner,peer,main,record??null,record??null) as unknown as Entry[];
    for(const row of rows){
      const pair=this.resolve(row,true);
      if(!pair)continue;
      const {a,b}=pair;
      // Use the shared subject and a short noun, never the conversation.
      const subject=a.topic || b.topic || "";
      const result=b.made[0] || a.made[0] || "";
      const work=subject+(result && !subject.endsWith(result)?result:"");
      if(work)return {id:row.id,work};
    }
  }

  list(owner:string,assistant=false):CollaborationRecord[] {
    const rows=this.db.prepare("SELECT * FROM im_collaborations WHERE owner=? ORDER BY created_at DESC")
      .all(owner) as unknown as Entry[];
    return rows.flatMap(row=>{
      const pair=this.resolve(row,assistant);
      const partner=pair && this.store.getActorById(row.peer);
      if (!partner || !pair) return [];
      const {a,b}=pair;
      const byActor=new Map([a,b].map(f=>[f.source.sender_actor_id,f.summary]));
      for (const ref of this.db.prepare("SELECT * FROM im_collaboration_updates WHERE record=?").all(row.id)) {
        const fact=this.source(String(ref.message));
        if (!fact || fact.version!==ref.version || fact.source.thread_id!==row.room ||
            fact.source.sender_actor_id!==ref.author || !byActor.has(fact.source.sender_actor_id)) continue;
        const before=byActor.get(fact.source.sender_actor_id);
        if (before!==fact.summary) byActor.set(fact.source.sender_actor_id,before+"；"+fact.summary);
      }
      const room=this.db.prepare("SELECT title FROM im_threads WHERE thread_id=?").get(row.room);
      const roomName=String(room?.title ?? "");
      const fallback=privateDetail.test(roomName) || maskMemoryText(roomName)?.count!==0 ? undefined : subject(roomName);
      return [{id:row.id,partnerKey:"actor:"+row.peer,partner:partner.display_name,actorId:row.peer,
        title:a.topic || b.topic || fallback || a.made[0] || "协作",
        date:row.created_at,chat:row.room,contribution:byActor.get(owner) ?? "",partnerWork:byActor.get(row.peer) ?? ""}];
    });
  }
}
