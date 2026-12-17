import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import type { PlatformStore } from "./platform-store.js";

function denied(message = "没有操作权限或邀请已失效。"): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, message);
}

// An opt-in policy for deployments where human DMs require a reply and
// group membership requires consent. Messages and membership stay in IM.
export class SocialInbox {
  private active = false;
  get enabled() { return this.active; }
  private readonly store: PlatformStore;
  private readonly db: DatabaseSync;
  constructor(store: PlatformStore, db: DatabaseSync) { this.store=store; this.db=db; }

  enable() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS im_contacts (
        a TEXT NOT NULL, b TEXT NOT NULL, sender TEXT NOT NULL, accepted INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(a,b));
      CREATE TABLE IF NOT EXISTS im_invitations (
        room TEXT NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL, PRIMARY KEY(room,recipient));
      CREATE TABLE IF NOT EXISTS im_room_policy (
        room TEXT PRIMARY KEY, restricted INTEGER NOT NULL DEFAULT 0, pin TEXT, token TEXT UNIQUE, issuer TEXT);
      CREATE TABLE IF NOT EXISTS im_room_preferences (
        room TEXT NOT NULL, actor TEXT NOT NULL, alerts TEXT NOT NULL DEFAULT 'all', hidden TEXT,
        PRIMARY KEY(room,actor));
      CREATE TABLE IF NOT EXISTS im_stars (
        actor TEXT NOT NULL, room TEXT NOT NULL, message TEXT NOT NULL, PRIMARY KEY(actor,message));
    `);
    // Existing stars keep their order and ownership. Never expose source IDs
    // for unavailable rows, even when two people starred the same message.
    if (!this.db.prepare("PRAGMA table_info(im_stars)").all().some(c=>c["name"]==="star_id")) {
      this.db.exec("ALTER TABLE im_stars ADD COLUMN star_id TEXT");
    }
    this.db.exec(`
      UPDATE im_stars SET star_id=lower(hex(randomblob(16))) WHERE star_id IS NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS im_stars_id ON im_stars(star_id);
    `);
    this.active = true;
  }

  friendIds(owner:string) {
    if (!this.active) return [];
    return this.db.prepare("SELECT a,b FROM im_contacts WHERE accepted=1 AND (a=? OR b=?) ORDER BY a,b")
      .all(owner,owner).map(row=>String(row["a"]===owner?row["b"]:row["a"]))
      .filter(id=>!this.store.isBlockedEitherDirection(owner,id));
  }

  friends(a:string,b:string) {
    return !!this.db.prepare("SELECT 1 FROM im_contacts WHERE a=? AND b=? AND accepted=1").get(...[a,b].sort());
  }

  // Called in the send transaction after deduplication. Throwing rolls back
  // the message, sequence cursor and attachment bindings together.
  checkDirect(room:string, actor:string) {
    const peer = this.db.prepare(`SELECT m.actor_id FROM im_members m JOIN platform_actors p ON p.actor_id=m.actor_id
      WHERE m.thread_id=? AND m.actor_id<>? AND p.kind='human'`).get(room,actor)?.["actor_id"];
    if (typeof peer !== "string" || this.store.getActorById(actor)?.kind!=="human" || this.friends(actor,peer)) return;
    if (this.db.prepare(`SELECT COUNT(*) FROM im_messages WHERE thread_id=? AND message_kind<>'system'
      HAVING COUNT(*)>1 AND COUNT(DISTINCT sender_actor_id)=1`).get(room)) {
      denied("邀请已发送，等待对方回复。");
    }
  }

  private human(me:string,id:string) {
    const actor=this.store.getActorById(id);
    if(!actor || actor.kind!=="human" || me===id || this.store.isBlockedEitherDirection(me,id)) denied();
    return actor;
  }

  private group(me:string,room:string) {
    const group=this.store.getThreadSummaryForActor(room,me);
    if(group.thread_kind!=="group" || group.is_public || !this.managed(room)) denied();
    return group;
  }

  managed(room:string) {
    return this.active && !!this.db.prepare("SELECT 1 FROM im_room_policy WHERE room=?").get(room);
  }

  removed(room:string,actor:string) {
    this.db.prepare("DELETE FROM im_invitations WHERE room=? AND (sender=? OR recipient=?)").run(room,actor,actor);
    this.db.prepare("UPDATE im_room_policy SET token=NULL,issuer=NULL WHERE room=?").run(room);
    this.db.prepare("DELETE FROM im_room_preferences WHERE room=? AND actor=?").run(room,actor);
  }

  private join(room:string,inviter:string,id:string) {
    const group=this.group(inviter,room);
    const actor=this.human(inviter,id);
    if(group.members.some(m=>m.kind==="human" && this.store.isBlockedEitherDirection(id,m.actor_id))) denied();
    const bot=this.store.projectReviews.main(id);
    this.store.addMembersToThread({actorId:inviter,threadId:room,handles:[actor.handle,...(bot?[bot.handle]:[])],consent:this});
    this.db.prepare("DELETE FROM im_invitations WHERE room=? AND recipient=?").run(room,id);
  }

  private starRows(me:string, filter:{starId?:string;messageId?:string}={}) {
    const {starId,messageId}=filter;
    const rows=this.db.prepare(`SELECT s.star_id,s.room,s.message,m.actor_id,i.sender_actor_id,i.retracted_at,t.title
      FROM im_stars s
      LEFT JOIN im_members m ON s.room=m.thread_id AND s.actor=m.actor_id
      LEFT JOIN im_messages i ON i.thread_id=m.thread_id AND i.message_id=s.message
      LEFT JOIN im_threads t ON t.thread_id=m.thread_id
      WHERE s.actor=? ${starId===undefined?"":"AND s.star_id=?"}
        ${messageId===undefined?"":"AND s.message=?"} ORDER BY s.rowid DESC`)
      .all(me,...(starId===undefined?[]:[starId]),...(messageId===undefined?[]:[messageId]));
    return rows.map(row=>{
      const sender=row["sender_actor_id"];
      // Losing access takes precedence over any later change to the message.
      const status=!row["actor_id"] || typeof sender!=="string" || this.store.isBlockedEitherDirection(me,sender)
        ? "forbidden" : row["retracted_at"] ? "retracted" : "available";
      return {star_id:String(row["star_id"]),status,message:String(row["message"]),room:String(row["room"]),title:row["title"]};
    });
  }

  private favorites(me:string, starId?:string) {
    const items=this.starRows(me,starId===undefined?{}:{starId}).map(({star_id,status,message,room,title})=>{
      if(status!=="available")return {star_id,status};
      const m=this.store.getMessageByIdForViewer(message,me);
      if(!m || m.thread_id!==room)return {star_id,status:"forbidden"};
      return {star_id,status,thread_id:room,message_id:message,body:m.body,
        source:[title,m.sender.display_name].filter(Boolean).join(" · "),
        attachments:m.attachments.filter(f=>f.upload_id).map(f=>({upload_id:f.upload_id,filename:f.filename||f.title}))};
    });
    return {items};
  }

  private visibleStars(me:string, messageId?:string) {
    return this.starRows(me,messageId===undefined?{}:{messageId}).filter(row=>row.status==="available");
  }

  // Resolve the viewer's current rendering, never the stored raw body or quoted context.
  private starText(me:string,id:string,room:string) {
    const message=this.store.getMessageByIdForViewer(id,me);
    if(!message || message.thread_id!==room || message.is_retracted || message.message_kind==="system" ||
       message.streaming_state!=="final" || !message.body.trim()) return null;
    return {message_id:id,thread_id:room,updated_at:message.updated_at,body:message.body};
  }

  state(me:string) {
    const threads=this.store.listThreadsForActor(me);
    const contacts=this.db.prepare("SELECT * FROM im_contacts WHERE a=? OR b=?").all(me,me)
      .map(r=>({id:String(r["a"]===me?r["b"]:r["a"]),sender:r["sender"],friends:!!r["accepted"]}))
      .filter(r=>!this.store.isBlockedEitherDirection(me,r.id));
    const invites=this.db.prepare(`SELECT i.*,t.title FROM im_invitations i JOIN im_threads t ON t.thread_id=i.room
      WHERE i.recipient=? OR i.sender=?`).all(me,me).filter(i=>!this.store.isBlockedEitherDirection(String(i["sender"]),String(i["recipient"])));
    const settings=this.db.prepare(`SELECT p.room,p.restricted,p.pin,s.hidden,s.alerts FROM im_room_policy p
      JOIN im_members m ON m.thread_id=p.room LEFT JOIN im_room_preferences s ON s.room=p.room AND s.actor=m.actor_id
      WHERE m.actor_id=?`).all(me).map(r=>{
        const pin=r["pin"] && this.store.getMessageByIdForViewer(String(r["pin"]),me);
        return {...r,pin:pin && !pin.is_retracted ? pin:null};
      });
    const stars=this.visibleStars(me).map(row=>row.message);
    const pending:Record<string,string>={};
    for(const t of threads) {
      const peer=t.peer_actor;
      if(t.thread_kind!=="direct" || peer?.kind!=="human" || this.friends(me,peer.actor_id)) continue;
      const row=this.db.prepare(`SELECT MIN(sender_actor_id) AS sender FROM im_messages
        WHERE thread_id=? AND message_kind<>'system' HAVING COUNT(DISTINCT sender_actor_id)=1`).get(t.thread_id);
      if(row) pending[t.thread_id]=String(row["sender"]);
    }
    return {contacts,invites,settings,stars,pending};
  }

  apply(me:string,input:Record<string,unknown>) {
    if(!this.active || this.store.getActorById(me)?.kind!=="human") denied();
    const field=(key:string)=>String(input[key]??"").trim();
    const action=field("action"),id=field("actor_id"),msg=field("message_id");
    let room=field("thread_id");
    if(action==="list_starred_text"){
      const items=this.visibleStars(me).flatMap(({message,room})=>{
        const item=this.starText(me,message,room);
        if(!item)return [];
        const {body,...ref}=item;
        return [{...ref,preview:Array.from(body).slice(0,160).join("")}];
      });
      return {items};
    }
    if(action==="read_starred_text"){
      const star=this.visibleStars(me,msg)[0];
      const item=star && this.starText(me,msg,star.room);
      if(!item || item.thread_id!==room || item.updated_at!==input["updated_at"]) denied("收藏已变更或不可用。");
      return {body:item.body};
    }
    if(["request","accept","reject","unfriend"].includes(action)){
      this.human(me,id);
      const pair=[me,id].sort();
      if(action==="request") this.db.prepare("INSERT INTO im_contacts(a,b,sender) VALUES(?,?,?) ON CONFLICT DO NOTHING").run(...pair,me);
      else if(action==="unfriend") this.db.prepare("DELETE FROM im_contacts WHERE a=? AND b=? AND accepted=1").run(...pair);
      else {
        const sql=action==="accept"?"UPDATE im_contacts SET accepted=1":"DELETE FROM im_contacts";
        if(!this.db.prepare(sql+" WHERE a=? AND b=? AND sender=? AND accepted=0").run(...pair,id).changes) denied();
      }
      return {ok:true};
    }
    if(action==="create" || action==="invite"){
      const ids=input["members"];
      if(!Array.isArray(ids) || ids.length>100 || !ids.every(i=>typeof i==="string")) denied();
      if(action==="create"){
        const bot=this.store.projectReviews.main(me);
        const result=this.store.createGroupThread({creatorActorId:me,title:field("title"),clientThreadId:field("client_thread_id"),
          memberHandles:bot?[bot.handle]:[],consent:this});
        room=result.thread.thread_id;
        if(!result.created) return {room};
        this.db.prepare("INSERT INTO im_room_policy(room) VALUES(?)").run(room);
      }
      const group=this.group(me,room);
      for(const target of new Set<string>(ids)){
        this.human(me,target);
        if(group.members.some(m=>m.actor_id===target))continue;
        if(this.friends(me,target))this.join(room,me,target);
        else this.db.prepare("INSERT INTO im_invitations(room,sender,recipient) VALUES(?,?,?) ON CONFLICT DO NOTHING").run(room,me,target);
      }
      return {room};
    }
    if(action==="join"){
      const link=this.db.prepare("SELECT room,issuer FROM im_room_policy WHERE token=?").get(field("token"));
      if(!link)denied();
      room=String(link["room"]);
      this.join(room,String(link["issuer"]),me);
      return {room};
    }
    if(action==="agree" || action==="decline"){
      const invite=this.db.prepare("DELETE FROM im_invitations WHERE room=? AND recipient=? RETURNING sender").get(room,me);
      if(!invite)denied();
      if(action==="agree")this.join(room,String(invite["sender"]),me);
      return {room};
    }
    const starId=input["star_id"]===undefined?undefined:field("star_id");
    if(action==="favorites")return this.favorites(me,starId);
    if(action==="unstar"){
      // No source read, membership check or existence oracle on removal.
      if(starId!==undefined)this.db.prepare("DELETE FROM im_stars WHERE actor=? AND star_id=?").run(me,starId);
      else this.db.prepare("DELETE FROM im_stars WHERE actor=? AND room=? AND message=?").run(me,room,msg);
      return {ok:true};
    }
    if(action==="star" || action==="pin"){
      this.store.getThreadSummaryForActor(room,me);
      const message=this.store.getMessageByIdForViewer(msg,me);
      if(!message || message.thread_id!==room || message.is_retracted)denied();
      if(action==="star"){
        this.db.prepare("INSERT INTO im_stars(actor,room,message,star_id) VALUES(?,?,?,?) ON CONFLICT(actor,message) DO NOTHING")
          .run(me,room,msg,randomUUID());
        return {ok:true};
      }
    }
    const group=this.group(me,room);
    const admin=group.members.some(m=>m.actor_id===me && (m.role==="admin" || m.role==="owner"));
    if(action==="link"){
      const token=randomUUID();
      this.db.prepare("UPDATE im_room_policy SET token=?,issuer=? WHERE room=?").run(token,me,room);
      return {token};
    }
    if(action==="restrict" && admin){
      this.db.prepare("UPDATE im_room_policy SET restricted=? WHERE room=?").run(input["restricted"]===true?1:0,room);
    } else if(action==="pin" || action==="unpin"){
      if(!admin && this.db.prepare("SELECT restricted FROM im_room_policy WHERE room=?").get(room)?.["restricted"]) denied();
      this.db.prepare("UPDATE im_room_policy SET pin=? WHERE room=?").run(action==="pin"?msg:null,room);
      this.db.prepare("UPDATE im_room_preferences SET hidden=NULL WHERE room=?").run(room);
    } else if(action==="hide" || action==="alerts"){
      this.db.prepare("INSERT INTO im_room_preferences(room,actor) VALUES(?,?) ON CONFLICT DO NOTHING").run(room,me);
      if(action==="hide")this.db.prepare("UPDATE im_room_preferences SET hidden=? WHERE room=? AND actor=?").run(msg,room,me);
      else if(["all","mentions","mute"].includes(field("alerts")))
        this.db.prepare("UPDATE im_room_preferences SET alerts=? WHERE room=? AND actor=?").run(field("alerts"),room,me);
      else denied();
    } else denied();
    return {ok:true};
  }
}
