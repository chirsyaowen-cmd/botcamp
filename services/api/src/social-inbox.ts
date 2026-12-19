import { initVisitorQuestions } from "./visitor-target.js";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import type { PlatformStore } from "./platform-store.js";
import { visibleSender } from "./group-interactions.js";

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
  constructor(store: PlatformStore, db: DatabaseSync) {
    this.store = store;
    this.db = db;
    // Reopening an opted-in database from the CLI must keep its membership
    // restrictions, even when no browser or integrated server is running.
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'im_room_policy'").get()) {
      this.enable();
    }
  }

  enable() {
    initVisitorQuestions(this.db);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS im_contacts (
        a TEXT NOT NULL, b TEXT NOT NULL, sender TEXT NOT NULL, accepted INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(a,b));
      CREATE TABLE IF NOT EXISTS im_invitations (
        room TEXT NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL, PRIMARY KEY(room,recipient));
      CREATE TABLE IF NOT EXISTS im_direct_declines (
        room TEXT PRIMARY KEY REFERENCES im_threads(thread_id) ON DELETE CASCADE,
        sender TEXT NOT NULL, recipient TEXT NOT NULL, CHECK(sender<>recipient));
      CREATE TABLE IF NOT EXISTS im_room_policy (
        room TEXT PRIMARY KEY, restricted INTEGER NOT NULL DEFAULT 0, pin TEXT, token TEXT UNIQUE, issuer TEXT);
      CREATE TABLE IF NOT EXISTS im_introduction_rooms (
        opportunity TEXT PRIMARY KEY, room TEXT NOT NULL UNIQUE REFERENCES im_threads(thread_id) ON DELETE CASCADE,
        first_actor TEXT NOT NULL, second_actor TEXT NOT NULL, first_human_message TEXT);
      CREATE TABLE IF NOT EXISTS im_introduction_prechat (
        room TEXT NOT NULL REFERENCES im_introduction_rooms(room) ON DELETE CASCADE,
        actor TEXT NOT NULL, spoke INTEGER NOT NULL, PRIMARY KEY(room,actor));
      CREATE TABLE IF NOT EXISTS im_room_preferences (
        room TEXT NOT NULL, actor TEXT NOT NULL, alerts TEXT NOT NULL DEFAULT 'all', hidden TEXT,
        PRIMARY KEY(room,actor));
      CREATE TABLE IF NOT EXISTS im_stars (
        actor TEXT NOT NULL, room TEXT NOT NULL, message TEXT NOT NULL, PRIMARY KEY(actor,message));
    `);
    // Existing stars keep their order and ownership. Never expose source IDs
    // for unavailable rows, even when two people starred the same message.
    this.store.runAtomicTransaction(() => {
      if (!this.db.prepare("PRAGMA table_info(im_stars)").all().some(c=>c["name"]==="star_id")) {
        this.db.exec("ALTER TABLE im_stars ADD COLUMN star_id TEXT");
      }
      this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS im_stars_id ON im_stars(star_id)");
      // Backfill once with the same opaque handles as new stars on either storage driver.
      const missing = this.db.prepare("SELECT actor,message FROM im_stars WHERE star_id IS NULL LIMIT 500");
      const assign = this.db.prepare("UPDATE im_stars SET star_id=? WHERE actor=? AND message=? AND star_id IS NULL");
      for (;;) {
        const rows = missing.all();
        for (const row of rows) assign.run(randomUUID(), String(row.actor), String(row.message));
        if (rows.length < 500) break;
      }
      this.restoreIntroductions();
      if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='br_group_rooms'").get()) {
        this.captureIntroductionPrechat();
      }
    });
    this.active = true;
  }

  // Older installations linked a room to its match, without recording the
  // first human reply. Never infer membership from the room title, invitations
  // or current participants. A retracted first reply still counts.
  private restoreIntroductions() {
    const tables = this.db.prepare(`SELECT name FROM sqlite_master WHERE type='table'
      AND name IN ('br_group_rooms','br_group_choices')`).all();
    if (tables.length !== 2) return;
    this.db.exec(`INSERT INTO im_introduction_rooms(opportunity,room,first_actor,second_actor,first_human_message)
      SELECT 'legacy:' || g.pair, g.room, a.owner, b.owner, (
        SELECT msg.message_id FROM im_messages msg WHERE msg.thread_id=g.room
          AND msg.sender_actor_id IN (a.owner,b.owner) AND msg.message_kind IN ('text','forward')
          AND msg.streaming_state='final' ORDER BY msg.seq LIMIT 1
      ) FROM br_group_rooms g
      JOIN im_room_policy p ON p.room=g.room
      JOIN im_threads t ON t.thread_id=g.room AND t.thread_kind='group' AND t.is_public=0
      JOIN br_group_choices a ON a.pair=g.pair AND a.answer IN ('agree','ready')
      JOIN br_group_choices b ON b.pair=g.pair AND b.answer IN ('agree','ready')
        AND a.owner<b.owner AND a.scope=b.scope
      JOIN platform_actors x ON x.actor_id=a.owner AND x.kind='human'
      JOIN platform_actors y ON y.actor_id=b.owner AND y.kind='human'
      WHERE t.created_by_actor_id IN (a.owner,b.owner)
        AND NOT EXISTS (SELECT 1 FROM im_introduction_rooms i WHERE i.room=g.room)
        AND NOT EXISTS (SELECT 1 FROM br_group_choices c WHERE c.pair=g.pair AND c.owner NOT IN (a.owner,b.owner))
      ON CONFLICT DO NOTHING`);
  }

  // Snapshot both answers (including silence) when the verified match is
  // linked to its room. On upgrade, only consider turns sent by room creation.
  // Never keep message bodies, grants or private instructions in the inbox.
  captureIntroductionPrechat(room?: string) {
    if (!this.db.isTransaction) denied();
    const pending = this.db.prepare(`SELECT g.pair,g.room,t.created_at,i.first_actor,i.second_actor
      FROM br_group_rooms g JOIN im_introduction_rooms i ON i.room=g.room
      JOIN im_threads t ON t.thread_id=g.room
      WHERE i.first_human_message IS NULL
        AND NOT EXISTS (SELECT 1 FROM im_introduction_prechat p WHERE p.room=g.room)
        ${room ? "AND g.room=?" : ""}`).all(...(room ? [room] : []));
    if (!pending.length) return;
    // Older installations and manual-only inboxes may lack either transcript.
    const tables = new Set(this.db.prepare(`SELECT name FROM sqlite_master WHERE type='table'
      AND name IN ('prechat_messages','br_prechats','br_prechat_messages','botrank_negotiations','br_intro_pairs')`)
      .all().map(r=>r.name));
    const profile = tables.has("prechat_messages") && this.db.prepare(
      "SELECT DISTINCT sender FROM prechat_messages WHERE match_id=? AND agent=0 AND created<=?");
    const scheduled = tables.has("br_prechats") && tables.has("br_prechat_messages") && this.db.prepare(
      `SELECT DISTINCT CASE WHEN m.side=0 THEN c.first_owner ELSE c.second_owner END AS sender
       FROM br_prechats c JOIN br_prechat_messages m ON m.session=c.id
       WHERE c.id=? AND m.side IN (0,1) AND m.source='human' AND m.sent<=?`);
    // The earlier alias-based social exchange stores its two-sided transcript
    // as rounds. Only a sent informal turn is a message, never a control action.
    const exchange = tables.has("botrank_negotiations") && tables.has("br_intro_pairs") && this.db.prepare(
      `SELECT n.first_owner,n.second_owner,json_extract(n.session_json,'$.rounds') AS rounds,p.created
       FROM br_intro_pairs p JOIN botrank_negotiations n ON n.match_id=p.match_id WHERE p.match_id=?`);
    const save = this.db.prepare(`INSERT INTO im_introduction_prechat(room,actor,spoke)
      VALUES(?,?,?) ON CONFLICT DO NOTHING`);
    for (const row of pending) {
      const end = Date.parse(String(row.created_at));
      const speakers = new Set<string>();
      for (const query of [profile, scheduled]) {
        if (query) for (const item of query.all(String(row.pair),end)) speakers.add(String(item.sender));
      }
      const conversation = exchange && exchange.get(String(row.pair));
      if (conversation) {
        for (const turn of JSON.parse(String(conversation.rounds))) {
          const at = Date.parse(turn.at);
          if (turn.source==="human" && turn.formal===false && at>=Number(conversation.created) && at<=end) {
            speakers.add(String(turn.side===0 ? conversation.first_owner : conversation.second_owner));
          }
        }
      }
      for (const actor of [row.first_actor,row.second_actor]) save.run(String(row.room),String(actor),Number(speakers.has(String(actor))));
    }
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

  private directPair(room:string) {
    const members = this.db.prepare(`SELECT m.actor_id FROM im_threads t
      JOIN im_members m ON t.thread_id=m.thread_id JOIN platform_actors p ON p.actor_id=m.actor_id
      WHERE t.thread_id=? AND t.thread_kind='direct' AND t.is_saved_messages=0 AND p.kind='human'`).all(room);
    const [first,second]=members;
    return members.length===2 && first && second ? [String(first.actor_id),String(second.actor_id)] as const : null;
  }

  // Only the two participants' actual messages count, including legacy history.
  // Reading, reacting, retracting or receiving an automated event does not change consent.
  private directState(room:string, first:string, second:string) {
    if (this.store.isBlockedEitherDirection(first,second)) return {status:"blocked"} as const;
    const closed = this.db.prepare("SELECT sender,recipient FROM im_direct_declines WHERE room=?").get(room);
    if (closed) return {status:"declined",sender:String(closed.sender),recipient:String(closed.recipient)} as const;
    if (this.friends(first,second)) return {status:"open"} as const;
    const row = this.db.prepare(`SELECT MIN(sender_actor_id) AS sender, COUNT(DISTINCT sender_actor_id) AS participants
      FROM im_messages WHERE thread_id=? AND message_kind IN ('text','forward') AND sender_actor_id IN (?,?)`)
      .get(room,first,second);
    if (!row?.sender) return {status:"new"} as const;
    if (Number(row.participants)>1) return {status:"open"} as const;
    const sender=String(row.sender);
    return {status:"pending",sender,recipient:sender===first ? second : first} as const;
  }

  // All message writers, including post forwards, check after idempotency lookup
  // and before insertion in the same write transaction as a competing decline.
  checkDirect(room:string, actor:string, operation:"message"|"task"|"artifact"="message") {
    if (!this.active) return;
    const pair=this.directPair(room);
    if (!pair) return;
    const state=this.directState(room,...pair);
    if (state.status==="blocked") denied();
    if (state.status==="declined") denied("私聊邀请已结束，无法继续发消息。");
    if (state.status==="open") return;
    if (operation==="artifact") denied("请先完成私聊邀请，再转发成果。");
    if (!pair.includes(actor) || operation==="task") denied("请在自己的助手会话中安排任务。");
    if (state.status==="pending" && state.sender===actor) denied("邀请已发送，等待对方回复。");
  }

  private directInvitation(me:string, room:string, decline:boolean) {
    const pair=this.directPair(room);
    if (!pair || !pair.includes(me)) denied();
    const state=this.directState(room,...pair);
    if ((state.status!=="pending" && state.status!=="declined") || state.recipient!==me) denied();
    if (decline && state.status==="pending") {
      this.db.prepare("INSERT INTO im_direct_declines(room,sender,recipient) VALUES(?,?,?)").run(room,state.sender,me);
      this.store.markThreadRead({threadId:room,actorId:me});
    }
    return {thread_id:room,status:decline?"declined":state.status};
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
    if(group.is_read_only)denied();
    const actor=this.human(inviter,id);
    if(group.members.some(m=>m.kind==="human" && this.store.isBlockedEitherDirection(id,m.actor_id))) denied();
    const bot=this.store.projectReviews.main(id);
    this.store.addMembersToThread({actorId:inviter,threadId:room,handles:[actor.handle,...(bot?[bot.handle]:[])],consent:this});
    this.db.prepare("DELETE FROM im_invitations WHERE room=? AND recipient=?").run(room,id);
  }

  // Internal only. The opportunity service checks both consents and calls
  // this in that same write transaction. Never accept it as an inbox action.
  createIntroduction(opportunityId: string, a: string, b: string): string {
    if (!this.active || !this.db.isTransaction || !opportunityId.trim()) denied();
    const first = this.human(b, a);
    const second = this.human(a, b);
    const prior = this.db.prepare(
      "SELECT room, first_actor, second_actor FROM im_introduction_rooms WHERE opportunity=?",
    ).get(opportunityId);
    if (prior) {
      if (![prior.first_actor, prior.second_actor].includes(a) || ![prior.first_actor, prior.second_actor].includes(b)) denied();
      const room = String(prior.room);
      this.group(a, room);
      this.group(b, room);
      return room;
    }
    const main = this.store.projectReviews.main(a);
    const peerMain = this.store.projectReviews.main(b);
    if (!main || !peerMain || this.store.isBlockedEitherDirection(main.actor_id, b) ||
        this.store.isBlockedEitherDirection(peerMain.actor_id, a) ||
        this.store.isBlockedEitherDirection(main.actor_id, peerMain.actor_id)) denied();

    const name = (text: string) => Array.from(text).slice(0, 18).join("");
    const result = this.store.createGroupThread({
      creatorActorId: a, consent: this, introduction: true,
      title: name(first.display_name) + " · " + name(second.display_name),
      memberHandles: [main.handle, second.handle, peerMain.handle],
    });
    if (!result.created) denied();
    const room = result.thread.thread_id;
    this.db.prepare("INSERT INTO im_room_policy(room) VALUES(?)").run(room);
    this.db.prepare(`INSERT INTO im_introduction_rooms(opportunity,room,first_actor,second_actor)
      VALUES(?,?,?,?)`).run(opportunityId, room, a, b);
    return room;
  }

  // Updating the marker in the send transaction makes it independent of
  // edits, retractions, read receipts and later changes in membership.
  recordIntroductionReply(room: string, sender: string, message: string) {
    this.db.prepare(`UPDATE im_introduction_rooms SET first_human_message=?
      WHERE room=? AND first_human_message IS NULL AND ? IN (first_actor, second_actor)`).run(message, room, sender);
  }

  newIntroductions(owner: string) {
    const rooms=new Map<string,string>();
    let unread=0;
    if (!this.active) return {rooms,unread};
    const rows=this.db.prepare(`SELECT i.room,t.title, EXISTS (SELECT 1 FROM im_messages msg
        WHERE msg.thread_id=m.thread_id AND msg.seq>m.last_read_seq
        AND msg.sender_actor_id<>m.actor_id AND msg.retracted_at IS NULL AND ${visibleSender("msg")}) AS unread
      FROM im_introduction_rooms i JOIN im_threads t ON t.thread_id=i.room
      JOIN im_members m ON m.thread_id=i.room
      LEFT JOIN im_introduction_prechat p ON p.room=i.room AND p.actor=m.actor_id
      WHERE m.actor_id=? AND m.actor_id IN (i.first_actor,i.second_actor)
        AND i.first_human_message IS NULL AND COALESCE(p.spoke,0)=0
      ORDER BY t.created_at DESC`).all(owner,owner,owner);
    for (const row of rows) {
      rooms.set(String(row.room),String(row.title));
      if (row.unread) unread++;
    }
    return {rooms,unread};
  }

  unreadIntroductions(owner: string): number {
    return this.newIntroductions(owner).unread;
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
    const fresh=this.newIntroductions(me);
    const settings=this.db.prepare(`SELECT p.room,p.restricted,p.pin,s.hidden,s.alerts FROM im_room_policy p
      JOIN im_members m ON m.thread_id=p.room LEFT JOIN im_room_preferences s ON s.room=p.room AND s.actor=m.actor_id
      WHERE m.actor_id=?`).all(me).map(r=>{
        const pin=r["pin"] && this.store.getMessageByIdForViewer(String(r["pin"]),me);
        return {...r,room:String(r.room),new_match:fresh.rooms.has(String(r.room)),pin:pin && !pin.is_retracted ? pin:null};
      });
    const stars=this.visibleStars(me).map(row=>row.message);
    const pending:Record<string,string>={};
    const declined:Record<string,string>={};
    // The visible thread list excludes blocked direct chats. Retain just the
    // closing marker for the original participants, even on a stale client.
    const closed=this.db.prepare(`SELECT d.room,d.sender FROM im_members m
      JOIN im_direct_declines d ON d.room=m.thread_id
      WHERE m.actor_id=? AND m.actor_id IN (d.sender,d.recipient)`).all(me);
    for(const d of closed) declined[String(d.room)]=String(d.sender);
    for(const t of threads) {
      const peer=t.peer_actor;
      if(t.thread_kind!=="direct" || peer?.kind!=="human" || declined[t.thread_id]) continue;
      const state=this.directState(t.thread_id,me,peer.actor_id);
      if(state.status==="pending") pending[t.thread_id]=state.sender;
    }
    return {contacts,invites,settings,stars,pending,declined,unread_new_matches:fresh.unread};
  }

  apply(me:string,input:Record<string,unknown>) {
    if(!this.active || this.store.getActorById(me)?.kind!=="human") denied();
    const field=(key:string)=>String(input[key]??"").trim();
    const action=field("action"),id=field("actor_id"),msg=field("message_id");
    let room=field("thread_id");
    if(action==="direct_status" || action==="decline_direct"){
      if(input["action"]!==action || input["thread_id"]!==room || !room ||
        Object.keys(input).some(key=>key!=="action" && key!=="thread_id")) denied();
      return this.directInvitation(me,room,action==="decline_direct");
    }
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
      if(group.is_read_only)denied();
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
        if(this.store.isBlockedEitherDirection(me,message.sender.actor_id))denied();
        this.db.prepare("INSERT INTO im_stars(actor,room,message,star_id) VALUES(?,?,?,?) ON CONFLICT(actor,message) DO NOTHING")
          .run(me,room,msg,randomUUID());
        return {ok:true};
      }
    }
    const group=this.group(me,room);
    if(group.is_read_only && action!=="hide" && action!=="alerts")denied();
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
