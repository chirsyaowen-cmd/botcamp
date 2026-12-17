import { circleDecision } from "./botrank/ranking.js";
import { contactEvent, scoredLegacy } from "./botrank/bridge.js";
import { learning, leaveRankScope, pairKey } from "./botrank/store.js";
import { explicitDirection, suppressionFilter } from "./botrank/recommendation-rules.js";
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { CircleRetrieval } from "./botrank/retrieval-circle.js";
import {
  API_ERROR_CODES, BotCampApiError, matchesCircleQuery, type CircleDirectoryItem, type CircleDraft, type CircleHubAction,
  type CircleHubView, type CircleListing, type CirclePolicy, type CircleProfile, type CircleRecommendation,
} from "@botcamp/contracts";
import { localModelSettings, supplementDraft } from "./circle-local-model.js";
import { CircleGovernance } from "./circle-governance.js";
import { cityKey, clean, draftEmbeddings, invalid, matchDrafts, parseDraft, reviewDraft, suggest } from "./circle-rules.js";

type Card = { id: string; owner: string; draft: string; state: CircleListing["state"]; reason: string;
  created: string; pinned: number; featured: number };
type Candidate = { id:string; owner:string; draft:CircleDraft };
type Mutation = Extract<CircleHubAction,{confirmed:true;circleId:string}>;
// Increment when the meaning of a previously stored match changes.
const matcherVersion = 2;
const administrator = (circle: CircleDirectoryItem) => circle.role === "founder" || circle.role === "moderator";
const week = () => new Date(Date.now() - 7 * 86400000).toISOString();
function deny(reason = "请先加入圈子。"): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,reason);
}
function missing(): never {
  throw new BotCampApiError(API_ERROR_CODES.NOT_FOUND,404,"圈子或内容不可用。");
}
function conflict(): never {
  throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION,409,"状态已更新，请重新查看。");
}
const empty = (): CircleHubView => ({circles:[], listings:[], recommendations:[], notices:[]});
const safeAlias = (circle: string, actor: string) =>
  "圈友 " + createHash("sha256").update(circle + "/" + actor).digest("hex").slice(0,8);

/** Member-only listings never enter social posts, the public search index or sync payloads. */
export class CircleHub {
  private readonly db: DatabaseSync;
  private readonly governance: CircleGovernance;
  private readonly retrieval: CircleRetrieval;

  constructor(db: DatabaseSync) {
    this.db = db;
    learning(db);
    this.governance = new CircleGovernance(db, (circle,actor) => this.depart(circle,actor));
    db.exec(`
      CREATE TABLE IF NOT EXISTS circle_profiles(
        circle TEXT NOT NULL REFERENCES circle_policies(circle_id) ON DELETE CASCADE,
        actor TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        alias TEXT NOT NULL, bio TEXT NOT NULL, alerts INTEGER NOT NULL, PRIMARY KEY(circle,actor)
      );
      CREATE TABLE IF NOT EXISTS circle_cards(
        id TEXT PRIMARY KEY, circle TEXT NOT NULL REFERENCES circle_policies(circle_id) ON DELETE CASCADE,
        owner TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        draft TEXT NOT NULL, created TEXT NOT NULL, state TEXT NOT NULL, reason TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0, featured INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS circle_cards_feed ON circle_cards(circle,state,created DESC);
      CREATE INDEX IF NOT EXISTS circle_cards_actor ON circle_cards(circle,owner);
      CREATE TABLE IF NOT EXISTS circle_suggestions(
        circle TEXT NOT NULL, a TEXT NOT NULL REFERENCES circle_cards(id) ON DELETE CASCADE,
        b TEXT NOT NULL REFERENCES circle_cards(id) ON DELETE CASCADE, score INTEGER NOT NULL, reasons TEXT NOT NULL,
        PRIMARY KEY(circle,a,b)
      );
      CREATE INDEX IF NOT EXISTS circle_suggestions_b ON circle_suggestions(circle,b);
      CREATE TABLE IF NOT EXISTS circle_card_feedback(
        card TEXT NOT NULL REFERENCES circle_cards(id) ON DELETE CASCADE,
        actor TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        kind TEXT NOT NULL, reason TEXT NOT NULL, PRIMARY KEY(card,actor,kind)
      );
      CREATE TABLE IF NOT EXISTS circle_contacts(
        id TEXT PRIMARY KEY, card TEXT NOT NULL REFERENCES circle_cards(id) ON DELETE CASCADE,
        sender TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        status TEXT NOT NULL, UNIQUE(card,sender)
      );
      CREATE TABLE IF NOT EXISTS circle_match_meta(
        name TEXT PRIMARY KEY, version INTEGER NOT NULL
      );
    `);
    this.retrieval = new CircleRetrieval(db);
    this.refreshDerivedMatches();
  }

  // A matcher upgrade is not a change of audience, moderation or sharing terms.
  // Recompute only the derived pairs, atomically with the version marker.
  private refreshDerivedMatches() {
    const db=this.db;
    if (db.prepare("SELECT 1 FROM circle_match_meta WHERE name='matcher' AND version>=?").get(matcherVersion)) return;
    db.exec("SAVEPOINT circle_rematch");
    try {
      const changed=db.prepare(`INSERT INTO circle_match_meta(name,version) VALUES ('matcher',?)
        ON CONFLICT(name) DO UPDATE SET version=excluded.version WHERE version<excluded.version`).run(matcherVersion);
      if (changed.changes) {
        db.exec("DELETE FROM circle_suggestions");
        const cards=db.prepare(`SELECT id,owner,draft FROM circle_cards
          WHERE circle=? AND state='active' ORDER BY created,rowid`);
        for (const row of db.prepare("SELECT circle_id,policy_json,archived FROM circle_policies").all()) {
          const id=String(row.circle_id);
          this.retrieval.clear(id);
          if (row.archived) continue;
          const policy=JSON.parse(String(row.policy_json)) as CirclePolicy;
          if (!policy.autoMatch) continue;
          const embed=draftEmbeddings();
          for (const card of cards.iterate(id)) {
            const next={id:String(card.id),owner:String(card.owner),draft:JSON.parse(String(card.draft)) as CircleDraft};
            this.addToIndex({id,policy},next,embed);
          }
        }
      }
      db.exec("RELEASE circle_rematch");
    } catch (error) {
      db.exec("ROLLBACK TO circle_rematch; RELEASE circle_rematch");
      throw error;
    }
  }

  // Discovery is initialized lazily. A global partner opt-out excludes both
  // directions from recommendations, without hiding posts or revoking contacts.
  // Keep each directional join anchored to the viewer's cards. A single OR
  // between (a,b) makes SQLite scan every pairing in a busy circle.
  private memberMatches(inDirectory=false) {
    const hasFeedback=this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='v55_discovery_feedback'").get();
    const filter=hasFeedback ? `AND NOT EXISTS (SELECT 1 FROM v55_discovery_feedback f
      WHERE f.reason='block' AND f.until_ms>unixepoch('subsec')*1000 AND
        ((f.owner=mine.owner AND f.peer=peer.owner) OR (f.owner=peer.owner AND f.peer=mine.owner)))` : "";
    const direction=(mine:"a"|"b",peer:"a"|"b")=>`
      SELECT ${inDirectory ? "peer.id AS peer" :
        "mine.id AS mine,mine.draft AS draft,peer.id AS peer,peer.owner AS author,s.score,s.reasons,MAX(mine.created,peer.created) AS created"}
      FROM circle_cards mine
      CROSS JOIN circle_suggestions s ${mine==="b"?"INDEXED BY circle_suggestions_b":""}
        ON s.circle=mine.circle AND s.${mine}=mine.id
      CROSS JOIN circle_cards peer ON peer.circle=s.circle AND peer.id=s.${peer}
      JOIN dist_circle_members member ON member.circle_id=s.circle AND member.actor_id=peer.owner
      WHERE mine.circle=${inDirectory?"c.circle_id":"?"} AND mine.owner=${inDirectory?"m.actor_id":"?"}
        AND mine.state='active' AND peer.state='active'
        AND NOT EXISTS(SELECT 1 FROM circle_card_feedback f
          WHERE f.actor=mine.owner AND f.kind='dismiss' AND f.card=peer.id)
        AND NOT EXISTS(SELECT 1 FROM bc_actor_blocks b WHERE
          (b.blocker_actor_id=mine.owner AND b.blocked_actor_id=peer.owner)
          OR (b.blocker_actor_id=peer.owner AND b.blocked_actor_id=mine.owner))
        ${filter}`;
    return `(${direction("a","b")} UNION ALL ${direction("b","a")})`;
  }

  // A contact or a listing is still accessible. Only the recommendation and
  // its notification count use the viewer's private choices.
  private eligibleMatches(actor:string,id:string,excluded=suppressionFilter(this.db,actor,Date.now())) {
    const directions=new Map<string,string|undefined>();
    return this.db.prepare(`SELECT * FROM ${this.memberMatches()}
      ORDER BY score DESC,created DESC,mine,peer`).all(id,actor,id,actor).filter(row=>{
      if(!excluded.active)return true;
      const mine=String(row.mine);
      if(!directions.has(mine)){
        const draft=JSON.parse(String(row.draft)) as CircleDraft;
        directions.set(mine,explicitDirection(draft.title+" "+draft.body)?.key);
      }
      return !excluded(String(row.author),directions.get(mine));
    });
  }

  async request(actor:string,input:unknown):Promise<CircleHubView> {
    if (!input || typeof input!=="object" || !("kind" in input) || input.kind!=="suggest"
        || !("useModel" in input) || input.useModel!==true) return this.execute(actor,input);
    if (!("confirmed" in input) || input.confirmed!==true) invalid("请先确认本机模型可以处理此次输入。");
    const action={...input,useModel:false};
    const initial=this.execute(actor,action);
    if (!initial.suggestion || !initial.circle) missing();
    const suggestion=await supplementDraft(initial.suggestion,initial.circle.policy,initial.circle.name);
    // No open transaction over a model call. Re-check membership and policy after inference.
    const current=this.execute(actor,action);
    if (initial.circle.version!==current.circle?.version) conflict();
    return {...current,suggestion};
  }

  execute(actor: string, input: unknown): CircleHubView {
    if (!input || typeof input !== "object" || Array.isArray(input)) invalid("请指定圈子操作。");
    const action = input as CircleHubAction;
    if (!this.db.prepare("SELECT 1 FROM platform_actors WHERE actor_id=? AND kind='human'").get(actor)) deny("请使用个人账号。");
    if (action.kind === "discover") return {...empty(), circles:this.directory(actor,action)};
    if (action.kind === "view" || action.kind === "suggest") {
      const circle = this.find(actor,clean(action.circleId,128,"圈子"));
      if (action.kind === "view") return this.view(actor,circle);
      if (action.useModel) invalid("请使用支持本地模型并确认授权的请求入口。");
      if (!this.governance.canPost(actor,circle.id)) deny("当前无法在本圈起草。");
      return {...empty(), circle, suggestion:suggest(action.text,circle.policy,circle.name)};
    }
    if (action.confirmed !== true) invalid("请本人确认此次操作。");
    this.db.exec("SAVEPOINT circle_operation");
    try {
      let id: string;
      if (action.kind === "create") id = this.governance.handle(actor,action);
      else {
        id = clean(action.circleId,128,"圈子");
        if (id!==action.circleId) invalid("请提供准确的圈子标识。");
        const circle = this.find(actor,id);
        switch (action.kind) {
          case "join": case "leave": case "invite": case "approve": case "reject": case "revokeInvite":
          case "promote": case "demote": case "mute": case "unmute": case "remove": case "restore":
          case "transfer": case "acceptTransfer": case "cancelTransfer": case "archive": case "configure":
            this.governance.handle(actor,action);
            if (action.kind === "configure") this.rebuild(this.find(actor,id),circle.policy);
            if (action.kind === "archive") this.retrieval.clear(id);
            break;
          default:
            if (!circle.role || circle.archived) deny();
            this.mutate(actor,circle,action);
        }
      }
      const result = this.view(actor,this.find(actor,id));
      this.db.exec("RELEASE circle_operation");
      return result;
    } catch(error) {
      this.db.exec("ROLLBACK TO circle_operation; RELEASE circle_operation");
      throw error;
    }
  }

  private directory(actor:string, filters?:Extract<CircleHubAction,{kind:"discover"}>, id?:string): CircleDirectoryItem[] {
    const query = clean(filters?.query ?? "",100,"搜索词",true);
    const city = cityKey(clean(filters?.city ?? "",32,"城市",true));
    const rows = this.db.prepare(`SELECT c.circle_id,c.title,c.manifesto,c.member_count,p.*,m.role,
      s.removed,i.kind AS pending,
      CASE WHEN p.archived=0 AND m.actor_id IS NOT NULL AND COALESCE(profile.alerts,1)=1
        THEN (SELECT COUNT(DISTINCT peer) FROM ${this.memberMatches(true)}) END AS recommendations,
      (SELECT COUNT(*) FROM circle_cards t WHERE t.circle=c.circle_id AND t.state='active' AND t.created>=?) AS activity
      FROM circle_policies p JOIN dist_circles c ON p.circle_id=c.circle_id
      LEFT JOIN dist_circle_members m ON m.circle_id=c.circle_id AND m.actor_id=?
      LEFT JOIN circle_profiles profile ON profile.actor=m.actor_id AND profile.circle=c.circle_id
      LEFT JOIN circle_pending i ON i.circle_id=c.circle_id AND i.actor_id=?
        AND (i.kind<>'invite' OR NOT EXISTS (SELECT 1 FROM bc_actor_blocks ib
          WHERE (ib.blocker_actor_id=i.actor_id AND ib.blocked_actor_id=i.issuer)
          OR (ib.blocker_actor_id=i.issuer AND ib.blocked_actor_id=i.actor_id)))
      LEFT JOIN circle_sanctions s ON s.circle_id=c.circle_id AND s.actor_id=?
      WHERE ${id ? "p.circle_id=?" : "(p.archived=0 OR m.actor_id IS NOT NULL)"} ORDER BY c.created_at DESC,c.circle_id`)
      .all(week(),actor,actor,actor,...(id?[id]:[]));
    const items:CircleDirectoryItem[]=[];
    // Keep the indexed aggregate fast for members without active settings.
    const excluded=suppressionFilter(this.db,actor,Date.now());
    for (const r of rows) {
      const policy=JSON.parse(String(r.policy_json)) as CirclePolicy;
      if (filters?.template && filters.template!==policy.template) continue;
      if (city && cityKey(policy.city)!==city) continue;
      const entry = {id:String(r.circle_id),name:String(r.title),description:String(r.manifesto),policy};
      if (!matchesCircleQuery(entry,query)) continue;
      items.push({
        ...entry,
        ...(localModelSettings()?{localModelAvailable:true}:{}),version:Number(r.version),
        members:Number(r.member_count),role:r.role as CircleDirectoryItem["role"],archived:r.archived===1,activity7d:Number(r.activity),
        ...(r.recommendations===null?{}:{recommendationCount:excluded.active && r.recommendations
          ? new Set(this.eligibleMatches(actor,entry.id,excluded).map(row=>row.peer)).size : Number(r.recommendations)}),
        status:r.removed ? "removed" : r.role ? "joined" : r.pending==="apply" ? "pending" : r.pending==="invite" ? "invited" : "outside",
      });
    }
    const priority = (c:CircleDirectoryItem) => c.archived ? -1 : c.status==="invited" ? 3 : c.role ? 2 : c.status==="pending" ? 1 : 0;
    return items.sort((a,b)=>priority(b)-priority(a)||b.activity7d-a.activity7d||b.members-a.members);
  }

  private find(actor:string,id:string) {
    return this.directory(actor,undefined,id)[0] ?? missing();
  }

  private depart(circle:string,actor:string) {
    leaveRankScope(this.db,circle,actor);
    this.db.prepare("DELETE FROM circle_profiles WHERE circle=? AND actor=?").run(circle,actor);
    this.db.prepare("DELETE FROM circle_contacts WHERE sender=? AND card IN (SELECT id FROM circle_cards WHERE circle=?)").run(actor,circle);
    this.db.prepare("DELETE FROM circle_card_feedback WHERE actor=? AND card IN (SELECT id FROM circle_cards WHERE circle=?)").run(actor,circle);
    this.db.prepare("DELETE FROM circle_cards WHERE circle=? AND owner=?").run(circle,actor);
  }

  private match(circle:Pick<CircleDirectoryItem,"id"|"policy">, card:Candidate, candidates:Candidate[], embed=draftEmbeddings()) {
    const insert=this.db.prepare("INSERT INTO circle_suggestions(circle,a,b,score,reasons) VALUES(?,?,?,?,?)");
    for (const other of candidates) {
      if (card.id===other.id || card.owner===other.owner) continue;
      const pair=matchDrafts(card.draft,other.draft,circle.policy,embed);
      if (!pair) continue;
      const extra=circleDecision(card.draft,other.draft,circle.policy);
      if (extra?.status==="VIOLATED") continue;
      if (extra?.status==="UNKNOWN") {
        pair.score=Math.min(49,pair.score);
        pair.reasons.push("待确认 · "+extra.missing.join("、"));
      } else if (extra) {
        pair.score=Math.round(pair.score*0.8+extra.score*20);
        pair.reasons.push(...extra.satisfied.filter(k=>k!=="供需角色").map(k=>k+"符合"));
      }
      insert.run(circle.id,card.id,other.id,pair.score,JSON.stringify(pair.reasons));
    }
  }

  private addToIndex(circle:Pick<CircleDirectoryItem,"id"|"policy">, card:Candidate, embed=draftEmbeddings()) {
    for (const candidates of this.retrieval.append(circle,card)) this.match(circle,card,candidates,embed);
  }

  /** Changes that expand the audience need a new author decision, even for previously held posts. */
  private rebuild(circle:CircleDirectoryItem,previous:CirclePolicy) {
    const {id,policy}=circle;
    this.db.prepare("DELETE FROM circle_suggestions WHERE circle=?").run(id);
    const scopeChanged = previous.template!==policy.template ||
      (previous.admission!=="open" && previous.admission!==policy.admission) ||
      (previous.region==="only" && (policy.region!=="only" || cityKey(previous.city)!==cityKey(policy.city)));
    const rows=this.db.prepare("SELECT * FROM circle_cards WHERE circle=? AND state IN ('active','held') ORDER BY created,rowid")
      .all(id) as unknown as Card[];
    this.retrieval.clear(id);
    const embed=draftEmbeddings();
    for (const card of rows) {
      let draft:CircleDraft | undefined;
      let paused = scopeChanged;
      let reason="";
      try {
        draft=parseDraft(JSON.parse(card.draft) as CircleDraft,policy);
        if (card.state==="active" && (policy.rules!==previous.rules || policy.moderate!==previous.moderate)) {
          reason=reviewDraft(draft,policy,circle.name);
        }
      } catch (err) {
        if (!(err instanceof BotCampApiError) || err.httpStatus!==400) throw err;
        paused=true;
      }
      if (paused || reason) {
        this.db.prepare("UPDATE circle_cards SET state=?,reason=?,pinned=0,featured=0 WHERE id=?")
          .run(paused?"paused":"held",paused?"圈子范围或字段已更改，此帖仅自己可见。请按新规则重新发布。":reason,card.id);
        this.db.prepare("DELETE FROM circle_contacts WHERE card=?").run(card.id);
        if (paused) this.db.prepare("DELETE FROM circle_card_feedback WHERE card=?").run(card.id);
      } else if (draft && card.state==="active" && policy.autoMatch) {
        const next={id:card.id,owner:card.owner,draft};
        this.addToIndex(circle,next,embed);
      }
    }
  }

  private matchOne(circle:CircleDirectoryItem,id:string) {
    if (!circle.policy.autoMatch) return;
    const card = this.db.prepare("SELECT owner,draft FROM circle_cards WHERE circle=? AND id=? AND state='active'")
      .get(circle.id,id);
    if (!card) return;
    this.addToIndex(circle,{id,owner:String(card.owner),draft:JSON.parse(String(card.draft)) as CircleDraft});
  }

  private blocked(a:string,b:string) {
    return !!this.db.prepare(`SELECT 1 FROM bc_actor_blocks WHERE (blocker_actor_id=? AND blocked_actor_id=?)
      OR (blocker_actor_id=? AND blocked_actor_id=?)`).get(a,b,b,a);
  }
  private mutate(actor:string,circle:CircleDirectoryItem,action:Mutation) {
    const id=circle.id;
    const manager=administrator(circle);
    const canPost=this.governance.canPost(actor,id);
    if (action.kind==="profile") {
      const profile=action.profile;
      if (!profile || typeof profile.notifications!=="boolean") invalid("请核对圈内资料。");
      const alias=clean(profile.alias,32,"化名"),bio=clean(profile.bio,240,"简介",true);
      if (!canPost) {
        const prior=this.profile(actor,id);
        if (alias!==prior.alias || bio!==prior.bio) deny("禁言期间只能修改通知设置。");
      }
      this.db.prepare(`INSERT INTO circle_profiles(circle,actor,alias,bio,alerts) VALUES(?,?,?,?,?)
        ON CONFLICT(circle,actor) DO UPDATE SET alias=excluded.alias,bio=excluded.bio,alerts=excluded.alerts`)
        .run(id,actor,alias,bio,Number(profile.notifications));
      return;
    }
    if (action.kind==="publish") {
      if (!canPost) deny("暂时无法在此圈子发布。");
      if (action.version!==undefined && action.version!==circle.version) conflict();
      const draft=parseDraft(action.draft,circle.policy);
      const payload=JSON.stringify(draft);
      if (this.db.prepare(`SELECT 1 FROM circle_cards WHERE circle=? AND owner=? AND draft=? AND state IN ('active','held')`)
        .get(id,actor,payload)) return;
      const reason=reviewDraft(draft,circle.policy,circle.name);
      const key=randomUUID();
      this.db.prepare(`INSERT INTO circle_cards(id,circle,owner,draft,created,state,reason) VALUES(?,?,?,?,?,?,?)`)
        .run(key,id,actor,payload,new Date().toISOString(),reason?"held":"active",reason);
      if (!reason) this.matchOne(circle,key);
      return;
    }
    if (action.kind==="acceptContact" || action.kind==="declineContact") {
      const key=clean(action.contactId,128,"联系方式请求");
      const contact=this.db.prepare(`SELECT x.sender,x.card FROM circle_contacts x JOIN circle_cards c ON c.id=x.card
        WHERE c.circle=? AND c.owner=? AND c.state='active' AND x.id=? AND x.status='pending'`).get(id,actor,key);
      if (!contact || this.blocked(actor,String(contact.sender))) missing();
      if (action.kind==="acceptContact" && (!canPost || !this.governance.canPost(String(contact.sender),id))) deny("联系请求已不可用。");
      if(action.kind==="acceptContact")contactEvent(this.db,String(contact.sender),String(contact.card),id,key);
      this.db.prepare("UPDATE circle_contacts SET status=? WHERE id=?")
        .run(action.kind==="acceptContact" ? "accepted" : "declined",key);
      return;
    }
    if (!("listingId" in action)) invalid("不支持该圈子操作。");
    const key=clean(action.listingId,128,"供需标识");
    const card=this.db.prepare("SELECT * FROM circle_cards WHERE id=? AND circle=?").get(key,id) as unknown as Card|undefined;
    if (!card || card.state==="closed" || (card.state!=="active" && card.owner!==actor && !manager)) missing();
    if (card.state==="paused" && (action.kind!=="close" || card.owner!==actor)) missing();
    if (action.kind==="close") {
      if (card.owner!==actor) deny("只能撤回自己发布的内容。");
      this.db.prepare("UPDATE circle_cards SET state='closed',pinned=0,featured=0 WHERE id=?").run(key);
    } else if (action.kind==="report" || action.kind==="dismiss" || action.kind==="contact") {
      if (card.owner===actor || card.state!=="active" || this.blocked(actor,card.owner)) missing();
      if (action.kind==="contact") {
        if (!canPost || !this.governance.canPost(card.owner,id)) deny("当前不能发起联系。");
        if(this.db.prepare("SELECT 1 FROM circle_contacts WHERE card=? AND sender=? AND status='declined'").get(key,actor)) {
          deny("对方已婉拒，不能向同一条帖子重复发起请求。");
        }
        this.db.prepare("INSERT OR IGNORE INTO circle_contacts(id,card,sender,status) VALUES(?,?,?,'pending')")
          .run(randomUUID(),key,actor);
        contactEvent(this.db,actor,key,id);
      } else {
        const reason=action.kind==="report" ? clean(action.reason,240,"举报原因") : "";
        this.db.prepare("INSERT OR REPLACE INTO circle_card_feedback(card,actor,kind,reason) VALUES(?,?,?,?)")
          .run(key,actor,action.kind,reason);
      }
      return;
    } else {
      if (!manager) deny("仅圈主或管理员可以处理圈内内容。");
      if (action.kind==="release") {
        if (card.state!=="held") conflict();
        parseDraft(JSON.parse(card.draft) as CircleDraft,circle.policy);
        this.db.prepare("UPDATE circle_cards SET state='active',reason='' WHERE id=?").run(key);
        this.matchOne(circle,key);
      } else if (action.kind==="hide") {
        this.db.prepare("UPDATE circle_cards SET state='held',reason='管理员已下架',pinned=0,featured=0 WHERE id=?").run(key);
      } else if (action.kind==="pin" || action.kind==="feature") {
        if (card.state!=="active") conflict();
        const field=action.kind==="pin"?"pinned":"featured";
        this.db.prepare(`UPDATE circle_cards SET ${field}=1-${field} WHERE id=?`).run(key);
      } else invalid("不支持该圈子操作。");
      this.governance.record(actor,id,action.kind,card.owner);
    }
    if (action.kind==="hide" || action.kind==="close") {
      this.db.prepare("DELETE FROM circle_suggestions WHERE circle=? AND (a=? OR b=?)").run(id,key,key);
      this.db.prepare("DELETE FROM circle_contacts WHERE card=?").run(key);
      this.db.prepare("DELETE FROM circle_card_feedback WHERE card=? AND kind='report'").run(key);
    }
  }

  private profile(actor:string,circle:string):CircleProfile {
    const row=this.db.prepare("SELECT alias,bio,alerts FROM circle_profiles WHERE circle=? AND actor=?").get(circle,actor);
    return row ? {alias:String(row.alias),bio:String(row.bio),notifications:row.alerts===1}
      : {alias:safeAlias(circle,actor),bio:"",notifications:true};
  }

  private view(actor:string,circle:CircleDirectoryItem):CircleHubView {
    const result:CircleHubView={...empty(),circle,circles:this.directory(actor)};
    if (!circle.role || circle.archived) return result;
    const id=circle.id;
    const manager=administrator(circle);
    result.profile=this.profile(actor,id);
    result.canPost=this.governance.canPost(actor,id);
    result.governance=this.governance.governance(actor,id);
    const rows=this.db.prepare(`SELECT c.*,p.alias,p.bio FROM circle_cards c
      JOIN dist_circle_members m ON m.actor_id=c.owner AND m.circle_id=c.circle
      LEFT JOIN circle_profiles p ON p.circle=c.circle AND p.actor=c.owner
      WHERE c.circle=? AND (c.state='active' OR (c.state='held' AND (c.owner=? OR ?=1)) OR (c.state='paused' AND c.owner=?))
      AND NOT EXISTS (SELECT 1 FROM bc_actor_blocks b WHERE
        (b.blocker_actor_id=? AND b.blocked_actor_id=c.owner) OR (b.blocker_actor_id=c.owner AND b.blocked_actor_id=?))
      ORDER BY c.pinned DESC,c.featured DESC,c.created DESC,c.id`).all(id,actor,Number(manager),actor,actor,actor);
    const visible = new Map<string,CircleListing>();
    const owners = new Map<string,string>();
    for (const r of rows) {
      const listing:CircleListing={
        ...JSON.parse(String(r.draft)) as CircleDraft,id:String(r.id),circleId:id,mine:r.owner===actor,
        pinned:r.pinned===1,featured:r.featured===1,alias:String(r.alias ?? safeAlias(id,String(r.owner))),
        bio:String(r.bio ?? ""),createdAt:String(r.created),state:r.state as CircleListing["state"],
        ...(r.reason?{reason:String(r.reason)}:{}),
      };
      visible.set(listing.id,listing);
      owners.set(listing.id,String(r.owner));
      result.listings.push(listing);
    }

    const matches=this.eligibleMatches(actor,id);
    const picked=new Set<string>();
    const ordered:{rec:CircleRecommendation;reference:(position:number)=>NonNullable<CircleRecommendation["botrank"]>}[]=[];
    for(const row of matches) {
      const mineId=String(row.mine);
      const listingId=String(row.peer);
      const other=visible.get(listingId);
      if (!other || !visible.has(mineId) || picked.has(listingId)) continue;
      picked.add(listingId);
      const rec:CircleRecommendation={mineId,listingId,score:Number(row.score),reasons:JSON.parse(String(row.reasons)) as string[]};
      const scope="circle:"+id;
      const scored=scoredLegacy(this.db,{viewerId:actor,peerId:owners.get(listingId)??missing(),intentId:mineId,candidateId:listingId,
        matchId:pairKey(scope,mineId,listingId),domain:"circle",scope,base:rec.score/100,reason:rec.reasons.join(" · ")});
      if(!scored)continue;
      const unknown=rec.reasons.some(r=>r.startsWith("待确认"));
      if(unknown)rec.status="UNKNOWN";
      rec.score=Math.min(unknown?49:99,Math.round(scored.score*100));
      ordered.push({rec,reference:scored.reference});
    }
    ordered.sort((a,b)=>Number(!!a.rec.status)-Number(!!b.rec.status)||b.rec.score-a.rec.score);
    for(const {rec,reference} of ordered){
      rec.botrank=reference(result.recommendations.length+1);
      result.recommendations.push(rec);
      if(result.profile.notifications && !rec.status)
        result.notices.push({circleId:id,listingId:rec.listingId,title:(visible.get(rec.listingId)??missing()).title});
    }

    result.contacts=[];
    for (const r of this.db.prepare(`SELECT x.*,c.owner,u.handle FROM circle_contacts x
      JOIN circle_cards c ON c.id=x.card JOIN platform_actors u ON u.actor_id=CASE WHEN c.owner=? THEN x.sender ELSE c.owner END
      JOIN dist_circle_members m ON m.actor_id=x.sender AND m.circle_id=c.circle
      WHERE c.circle=? AND c.state='active' AND (x.sender=? OR c.owner=?) ORDER BY x.rowid DESC`).all(actor,id,actor,actor)) {
      const card=visible.get(String(r.card));
      if (!card || this.blocked(String(r.sender),String(r.owner))) continue;
      const person=this.profile(String(r.owner===actor ? r.sender : r.owner),id);
      result.contacts.push({id:String(r.id),listingId:card.id,title:card.title,incoming:r.owner===actor,
        alias:person.alias,bio:person.bio,
        status:r.status as "pending"|"accepted"|"declined",...(r.status==="accepted"?{handle:String(r.handle)}:{})});
    }
    if (manager) {
      result.reports=this.db.prepare(`SELECT card,reason FROM circle_card_feedback WHERE kind='report' AND
        card IN (SELECT id FROM circle_cards WHERE circle=?)`).all(id)
        .filter(row=>visible.has(String(row.card))).map(r=>({listingId:String(r.card),reason:String(r.reason)}));
      const byKind:Record<string,number>={};
      for (const card of result.listings) {
        if (card.state==="active") byKind[card.kind]=(byKind[card.kind]??0)+1;
      }
      const metrics=this.db.prepare(`SELECT
        (SELECT COUNT(DISTINCT owner) FROM circle_cards WHERE circle=? AND state='active' AND created>=?) AS authors,
        (SELECT COUNT(*) FROM dist_circle_members WHERE circle_id=? AND joined_at>=?) AS joined,
        (SELECT COUNT(*) FROM circle_suggestions WHERE circle=?) AS matches`).get(id,week(),id,week(),id);
      result.stats={posts7d:circle.activity7d,authors7d:Number(metrics?.authors),joined7d:Number(metrics?.joined),
        matches:Number(metrics?.matches),held:result.listings.filter(c=>c.state==="held").length,
        reports:result.reports.length,byKind};
    }
    return result;
  }
}
