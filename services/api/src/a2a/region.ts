import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  API_ERROR_CODES, BotCampApiError,
  type RegionCard, type RegionCode, type RegionHome, type RegionMessagePage, type RegionProject, type RegionSyncResult,
} from "@botcamp/contracts";
import type { PlatformStore } from "../platform-store.js";
import { isPostgres, pgNative, prepareHotRead } from "../storage/postgres.js";
import { deliveryStatus, RegionRelay, type RelayConfig } from "./region-relay.js";
import { RegionRevisions, type RegionAccount as Account } from "./region-sync.js";
import { RegionWork, type WorkContext } from "./region-work.js";

type Input = Record<string, unknown>;
interface Room {
  id: string;
  owner: string;
  local: string;
  peer: string;
  title: string;
  host: number;
  state: RegionProject["state"];
  last_event: string | null;
}
interface ViewRoom extends Room { receipt: string | null; has_work: number; has_proposals: number }
const roomFields = "p.id,p.owner,p.local,p.peer,p.title,p.host,p.state,p.last_event";
const roomsWithReceipts = "FROM region_projects p LEFT JOIN region_outbox o ON o.id=p.last_event";
const viewRooms = `SELECT ${roomFields},o.state AS receipt,
    EXISTS(SELECT 1 FROM region_work_rounds WHERE project_id=p.id) AS has_work,
    EXISTS(SELECT 1 FROM region_suggestions WHERE project=p.id) AS has_proposals
  ${roomsWithReceipts}`;
const object = (v: unknown): v is Input => !!v && typeof v === "object" && !Array.isArray(v);
function invalid(): never {
  throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "请核对跨区操作、目标、正文或请求编号。");
}
function deny(): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "无权访问该跨区项目或名片已撤回。");
}
function conflict(): never {
  throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 409, "项目状态已改变，请刷新后确认。");
}
function field(v: unknown, limit: number, optional = false) {
  if (typeof v !== "string" || (!optional && !v.trim()) || v.length > limit || /[\uD800-\uDFFF]/u.test(v) || v.includes("\0")) invalid();
  return v.trim();
}
function globalRef(v: unknown, region: RegionCode) {
  if (typeof v !== "string" || !v.startsWith(region + ":") ||
      !/^(cn|us):[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v)) invalid();
  return v;
}
function incomingMessage(raw: Input, peer: RegionCode) {
  const id = globalRef(raw.id, peer);
  const at = field(raw.at, 32);
  if (!Number.isFinite(Date.parse(at))) invalid();
  return {id,at,text:field(raw.text,4000)};
}
const context = (r: Room): WorkContext => ({projectId:r.id, ownerId:r.owner, isHost:!!r.host});
const digest = (payload: unknown) => createHash("sha256").update(JSON.stringify(payload)).digest("hex");

export class RegionService {
  readonly relay: RegionRelay;
  private readonly store: PlatformStore;
  private readonly db: DatabaseSync;
  private readonly work: RegionWork;
  private readonly revisions: RegionRevisions;
  private timer?: ReturnType<typeof setInterval>;
  private readonly notifyOwner: ((actorId: string) => void) | undefined;
  constructor(store: PlatformStore, config: RelayConfig, notifyOwner?: (actorId: string) => void) {
    if (store.deploymentMode !== "saas") throw new Error("Regional exchange is disabled in private mode.");
    this.store = store;
    this.notifyOwner = notifyOwner;
    this.db = store.getDatabaseHandle();
    this.relay = new RegionRelay(this.db, config, body => this.receive(body), () => store.isBackupInProgress(),
      bodies => this.receiveNewMessages(bodies));
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS region_projects(
        id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES region_accounts(actor),
        local TEXT NOT NULL, peer TEXT NOT NULL, title TEXT NOT NULL,
        host INTEGER NOT NULL, state TEXT NOT NULL, last_event TEXT, updated INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS region_membership ON region_projects(owner,updated DESC);
      CREATE TABLE IF NOT EXISTS region_messages(
        id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES region_projects(id),
        outbound TEXT, body TEXT NOT NULL, sent TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS region_chat ON region_messages(project,sent);
      CREATE TABLE IF NOT EXISTS region_requests(
        owner TEXT NOT NULL, request TEXT NOT NULL, fingerprint TEXT NOT NULL, PRIMARY KEY(owner,request)
      );
      CREATE TABLE IF NOT EXISTS region_suggestions(
        id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES region_projects(id), body TEXT NOT NULL,
        UNIQUE(project,body)
      );
      CREATE TABLE IF NOT EXISTS region_dispatch(
        event TEXT PRIMARY KEY, project TEXT NOT NULL, action TEXT NOT NULL, round INTEGER
      );
      CREATE INDEX IF NOT EXISTS region_dispatch_project ON region_dispatch(project,round);
      CREATE TABLE IF NOT EXISTS region_decisions(
        owner TEXT NOT NULL, destination TEXT NOT NULL, action TEXT NOT NULL,
        project TEXT, fingerprint TEXT NOT NULL, decided INTEGER NOT NULL
      );
    `);
    this.work = new RegionWork(store, (id, event) => {
      if (!object(event)) invalid();
      const room = this.room(id);
      if (event.kind === "stop") this.cancelOutstanding(id, Number(event.round));
      this.send(room, "work", {event});
    });
    this.revisions = new RegionRevisions(this.db);
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.pump().catch(() => {
        // Never include user payloads, device details or configuration in diagnostics.
        console.warn("Regional delivery deferred. Check local storage and peer availability.");
      });
    }, 1_000);
    this.timer.unref();
  }

  close() {
    clearInterval(this.timer);
    this.relay.close();
  }

  async pump() {
    if (this.store.isBackupInProgress()) return;
    this.work.tick();
    if (this.notifyOwner) this.revisions.notifyOwners(this.notifyOwner);
    await this.relay.flush();
  }

  exchange(packet: unknown) {
    // During backup the relay only serves signed probes and directory reads.
    if (this.store.isBackupInProgress() || this.db.isTransaction) return this.relay.handle(packet);
    return this.relay.handle(packet, apply => this.store.runAtomicTransaction(apply));
  }

  identity(actor: string) {
    const existing = this.db.prepare("SELECT gid FROM region_accounts WHERE actor=?").get(actor);
    if (!existing) {
      if (this.store.isBackupInProgress()) conflict();
      this.db.prepare(`INSERT OR IGNORE INTO region_accounts(actor,gid)
        SELECT actor_id,? FROM platform_actors WHERE actor_id=? AND kind='human'`)
        .run(this.relay.region + ":" + randomUUID(), actor);
    }
    const row = existing ?? this.db.prepare("SELECT gid FROM region_accounts WHERE actor=?").get(actor);
    if (!row) deny();
    return {globalId: String(row.gid), homeRegion: this.relay.region};
  }

  private room(id: unknown): Room {
    const row = prepareHotRead(this.db, `SELECT ${roomFields} FROM region_projects p WHERE p.id=?`).get(field(id, 64));
    if (!row) deny();
    return row as unknown as Room;
  }

  private create(room: Omit<Room, "state" | "last_event">) {
    this.db.prepare(`INSERT INTO region_projects(id,owner,local,peer,title,host,state,updated)
      VALUES (?,?,?,?,?,?,'invited',?)`).run(room.id,room.owner,room.local,room.peer,room.title,room.host,Date.now());
    return this.room(room.id);
  }

  private enqueue(room: Room, type: string, data: Input) {
    return this.relay.enqueue({type, projectId: room.id, from: room.local, to: room.peer, ...data});
  }

  private send(room: Room, type: string, data: Input = {}) {
    const id = this.enqueue(room, type, data);
    const event = object(data.event) ? data.event : null;
    this.db.prepare("INSERT INTO region_dispatch VALUES (?,?,?,?)")
      .run(id,room.id,String(event?.kind ?? type),event ? Number(event.round) : null);
    this.db.prepare("UPDATE region_projects SET last_event=?,updated=? WHERE id=?").run(id,Date.now(),room.id);
    return id;
  }

  private cancelOutstanding(project: string, round?: number) {
    // Preserve the proposal itself when stopping a round. The remote journal needs
    // its round number even if the first grant has not yet left this node.
    const rows = this.db.prepare(`SELECT d.event FROM region_dispatch d JOIN region_outbox o ON d.event=o.id
      WHERE d.project=? AND o.state='pending' AND (? IS NULL OR
      (d.round=? AND d.action IN ('grant','share','approve')))`).all(project,round ?? null,round ?? null);
    this.relay.cancel(rows.map(row => String(row.event)));
  }

  private end(room: Room) {
    this.work.revoke(context(room));
    this.cancelOutstanding(room.id);
    this.db.prepare("DELETE FROM region_suggestions WHERE project=?").run(room.id);
    this.db.prepare("UPDATE region_projects SET state='closed',updated=? WHERE id=?").run(Date.now(),room.id);
  }

  // PG only. Fall back before writing if a batch needs per-message decisions.
  private receiveNewMessages(bodies: readonly Input[]): boolean {
    const head = bodies[0];
    if (!head || !bodies.every(b => b.projectId === head.projectId && b.from === head.from && b.to === head.to)) return false;
    let project, from, to, messages;
    try {
      project = field(head.projectId,64);
      from = globalRef(head.from,this.relay.peer);
      to = globalRef(head.to,this.relay.region);
      messages = bodies.map((body,position) => ({...incomingMessage(body,this.relay.peer),position}));
    } catch (error) {
      if (error instanceof BotCampApiError && error.httpStatus === 400) return false;
      throw error;
    }
    if (new Set(messages.map(m => m.id)).size !== messages.length) return false;
    // Bind recipient, peer and room state in the write itself. The guard
    // either admits every message or leaves the database untouched. Preserve
    // insertion order for timestamp ties and advance the project once at commit.
    const result = pgNative(this.db,`WITH batch AS (
        SELECT * FROM jsonb_to_recordset($4::jsonb) AS m(id text,at text,text text,position int)
      ), room AS (
        SELECT id FROM region_projects WHERE id=$1 AND local=$2 AND peer=$3 AND state='active'
          AND NOT EXISTS (SELECT 1 FROM batch b JOIN region_messages m ON m.id=b.id)
      ), inserted AS (
        INSERT INTO region_messages(id,project,outbound,body,sent)
        SELECT b.id,r.id,NULL,b.text,b.at FROM batch b CROSS JOIN room r ORDER BY b.position RETURNING id
      ), changed AS (
        UPDATE region_projects SET updated=$5 WHERE id=(SELECT id FROM room) RETURNING id
      ) SELECT (SELECT count(*) FROM inserted) AS count, EXISTS(SELECT 1 FROM changed) AS updated`,
      [project,to,from,JSON.stringify(messages),Date.now()],{reusePlan:true}).rows[0];
    if (result?.count === 0 && !result.updated) return false;
    if (!result?.updated || result.count !== messages.length) throw new Error("Incomplete regional message batch");
    return true;
  }

  private receive(raw: unknown) {
    if (!object(raw)) invalid();
    if (raw.type === "search") {
      const query = field(raw.query, 80, true);
      const cards = this.db.prepare(`SELECT gid AS globalId,alias,summary FROM region_accounts
        WHERE alias IS NOT NULL AND (instr(unicode_lower(alias || ' ' || summary),unicode_lower(?))>0 OR gid=?)
        ORDER BY gid LIMIT 50`).all(query,query);
      return {cards};
    }
    const from = globalRef(raw.from, this.relay.peer);
    const to = globalRef(raw.to, this.relay.region);
    if (raw.type === "invite") {
      const id = globalRef(raw.projectId, this.relay.peer);
      const recipient = this.db.prepare("SELECT actor FROM region_accounts WHERE gid=? AND alias IS NOT NULL").get(to);
      if (!recipient) deny();
      if (this.db.prepare("SELECT 1 FROM region_projects WHERE id=?").get(id)) conflict();
      this.create({id, owner:String(recipient.actor), local:to, peer:from, title:field(raw.title,120), host:0});
      return;
    }
    if (raw.type === "message" && isPostgres(this.db)) {
      const project = field(raw.projectId,64);
      const {id,text,at} = incomingMessage(raw,this.relay.peer);
      // Match both identities before any write. A duplicate is a success
      // only for exactly the same project, body and timestamp. PostgreSQL
      // data-modifying CTEs share a snapshot, so check RETURNING separately.
      const result = pgNative(this.db,`WITH room AS (
          SELECT id FROM region_projects WHERE id=$1 AND local=$2 AND peer=$3 AND state='active'
        ), received AS (
          INSERT INTO region_messages(id,project,outbound,body,sent)
          SELECT $4,id,NULL,$5,$6 FROM room ON CONFLICT(id) DO NOTHING RETURNING id
        ), changed AS (
          UPDATE region_projects SET updated=$7 WHERE id=(SELECT id FROM room) AND (
            EXISTS(SELECT 1 FROM received) OR
            EXISTS(SELECT 1 FROM region_messages WHERE id=$4 AND project=$1 AND body=$5 AND sent=$6)
          ) RETURNING id
        ) SELECT EXISTS(SELECT 1 FROM room) AS allowed, EXISTS(SELECT 1 FROM changed) AS applied`,
        [project,to,from,id,text,at,Date.now()], {reusePlan:true}).rows[0];
      if (!result?.allowed) deny();
      if (!result.applied) conflict();
      return;
    }
    const room = this.room(raw.projectId);
    if (room.local !== to || room.peer !== from) deny();
    if (raw.type === "close") {
      if (room.state !== "closed") this.end(room);
      return;
    }
    if (raw.type === "join") {
      if (!room.host || room.state !== "invited") conflict();
      this.db.prepare("UPDATE region_projects SET state='active' WHERE id=?").run(room.id);
    } else {
      if (room.state !== "active") deny();
      if (raw.type === "message") {
        const {id,text,at} = incomingMessage(raw,this.relay.peer);
        const inserted = this.db.prepare("INSERT INTO region_messages VALUES (?,?,NULL,?,?) ON CONFLICT(id) DO NOTHING")
          .run(id,room.id,text,at);
        if (!inserted.changes) {
          const previous = this.db.prepare("SELECT project,body,sent FROM region_messages WHERE id=?").get(id);
          if (!previous || previous.project !== room.id || previous.body !== text || previous.sent !== at) conflict();
        }
      } else if (raw.type === "work") {
        this.work.receive(context(room), raw.event);
        if (object(raw.event) && raw.event.kind === "stop") this.cancelOutstanding(room.id, Number(raw.event.round));
      } else invalid();
    }
    this.db.prepare("UPDATE region_projects SET updated=? WHERE id=?").run(Date.now(),room.id);
  }

  private duplicate(owner: string, key: unknown, content: unknown) {
    const request = field(key, 128);
    const fingerprint = digest(content);
    const inserted = this.db.prepare("INSERT INTO region_requests(owner,request,fingerprint) VALUES (?,?,?) ON CONFLICT(owner,request) DO NOTHING")
      .run(owner,request,fingerprint);
    if (inserted.changes) return false;
    const found = this.db.prepare("SELECT fingerprint FROM region_requests WHERE owner=? AND request=?")
      .get(owner, request);
    if (found?.fingerprint !== fingerprint) {
      throw new BotCampApiError(API_ERROR_CODES.IDEMPOTENCY_PARAMETER_CONFLICT, 409, "请求编号已经用于其他内容。");
    }
    return true;
  }

  private act(owner: string, input: Input): Account | undefined {
    const {kind, consentTo, ...fields} = input;
    if (typeof kind !== "string") invalid();
    if (!["unpublish","close","stop","suggest","dismiss"].includes(kind) && consentTo !== this.relay.peer) {
      throw new BotCampApiError(API_ERROR_CODES.POLICY_VIOLATION, 403, "请本人核对跨区内容及接收地区后确认。");
    }
    const decision = () => [owner,this.relay.peer,kind,typeof fields.projectId === "string" ? fields.projectId : null,
      digest(fields),Date.now()] as const;
    const recordDecision = () => this.db.prepare("INSERT INTO region_decisions VALUES (?,?,?,?,?,?)").run(...decision());
    if (kind === "message") {
      // Recheck both owner and local identity in the same writer transaction.
      // A valid room already has an account, so creation is never needed.
      const room = prepareHotRead(this.db, `SELECT ${roomFields},a.gid,a.alias,a.summary
        FROM region_projects p JOIN region_accounts a ON a.actor=p.owner AND a.gid=p.local
        WHERE p.id=? AND p.owner=?`).get(field(fields.projectId,64),owner) as unknown as (Room & Account) | undefined;
      if (!room || room.state === "closed") deny();
      if (room.state !== "active") conflict();
      const text = field(fields.text,4000);
      if (this.duplicate(owner,fields.requestId,[kind,room.id,text])) return room;
      const id = this.relay.region+":"+randomUUID();
      const at = new Date().toISOString();
      if (isPostgres(this.db)) {
        const event = this.enqueue(room,kind,{id,at,text});
        // A single statement within the same transaction as request/queue.
        // Keep the project UPDATE so the revision trigger remains authoritative.
        pgNative(this.db,`WITH consent AS (
            INSERT INTO region_decisions(owner,destination,action,project,fingerprint,decided) VALUES($1,$2,$3,$4,$5,$6)
          ), dispatch AS (
            INSERT INTO region_dispatch(event,project,action,round) VALUES($7,$8,$3,NULL)
          ), message AS (
            INSERT INTO region_messages(id,project,outbound,body,sent) VALUES($9,$8,$7,$10,$11)
          ) UPDATE region_projects SET last_event=$7,updated=$6 WHERE id=$8`,
          [...decision(),event,room.id,id,text,at], {reusePlan:true});
      } else {
        recordDecision();
        const event = this.send(room,kind,{id,at,text});
        this.db.prepare("INSERT INTO region_messages VALUES (?,?,?,?,?)").run(id,room.id,event,text,at);
      }
      return room;
    }
    const {globalId} = this.identity(owner);
    // A retry with the original request ID replays an existing decision. Only
    // record consent once, after validating both the key and its content.
    if (!["suggest","dismiss","invite"].includes(kind)) recordDecision();
    if (kind === "search") return;
    if (kind === "publish" || kind === "unpublish") {
      this.db.prepare("UPDATE region_accounts SET alias=?,summary=? WHERE actor=?")
        .run(kind === "publish" ? field(fields.alias,40) : null,
          kind === "publish" ? field(fields.summary,240,true) : null, owner);
      return;
    }
    if (kind === "invite") {
      const peer = globalRef(fields.peerId, this.relay.peer);
      const title = field(fields.title,120);
      if (this.duplicate(owner,fields.requestId,[kind,peer,title])) return;
      recordDecision();
      const room = this.create({id:this.relay.region+":"+randomUUID(),owner,local:globalId,peer,title,host:1});
      this.send(room,"invite",{title});
      return;
    }
    const room = this.room(fields.projectId);
    if (room.owner !== owner || room.local !== globalId) deny();
    if (room.state === "closed") deny();
    if (kind === "close") {
      this.end(room);
      this.send(room,"close");
      return;
    }
    if (kind === "join") {
      if (room.host || room.state !== "invited") conflict();
      this.db.prepare("UPDATE region_projects SET state='active' WHERE id=?").run(room.id);
      this.send(room,"join");
      return;
    }
    if (room.state !== "active") conflict();
    if (kind === "suggest") {
      const text = field(fields.text,4000);
      if (Number(this.db.prepare("SELECT COUNT(*) AS n FROM region_suggestions WHERE project=?").get(room.id)?.n) >= 20) {
        throw new BotCampApiError(API_ERROR_CODES.RATE_LIMITED, 429, "请本人先处理已有的本地建议。");
      }
      this.db.prepare("INSERT OR IGNORE INTO region_suggestions VALUES (?,?,?)").run(randomUUID(),room.id,text);
    } else if (kind === "dismiss") {
      this.db.prepare("DELETE FROM region_suggestions WHERE project=? AND id=?").run(room.id,field(fields.proposalId,64));
    } else if (["propose","grant","share","stop","approve"].includes(kind)) {
      this.work.act(context(room),{kind,...fields});
    } else invalid();
  }

  private assertWritable() {
    if (this.store.isBackupInProgress()) {
      throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 503,
        "本站正在备份，跨区操作暂时只读。请在备份结束后重试。", true);
    }
  }

  private async dispatch(owner: string, input?: unknown): Promise<RegionCard[]> {
    let cards: RegionCard[] = [];
    if (input !== undefined) {
      if (!object(input)) invalid();
      this.assertWritable();
      this.store.runAtomicTransaction(() => this.act(owner,input));
      if (input.kind === "search") {
        const query = field(input.query,80,true);
        const result = await this.relay.query({type:"search",query});
        if (!object(result) || !Array.isArray(result.cards) || result.cards.length > 50) invalid();
        cards = result.cards.map((card: unknown) => {
          if (!object(card)) invalid();
          return {globalId:globalRef(card.globalId,this.relay.peer),
            alias:field(card.alias,40),summary:field(card.summary,240,true)};
        });
      }
    }
    return cards;
  }

  private metadata(owner: string, account?: Account) {
    const row = account ?? prepareHotRead(this.db,"SELECT gid,alias,summary FROM region_accounts WHERE actor=?").get(owner);
    if (!row) deny();
    const globalId = String(row.gid);
    return {
      globalId, region:this.relay.region, peerRegion:this.relay.peer,
      profile: row.alias ? {globalId,alias:String(row.alias),summary:String(row.summary)} : null,
      ...this.store.v55Execution.listTargets(owner),
    };
  }

  async request(owner: string, input?: unknown): Promise<RegionHome> {
    const home = (cards: RegionCard[], account?: Account) => {
      // act has already ensured the identity in the write path.
      if (input === undefined) this.identity(owner);
      const rooms = prepareHotRead(this.db,`${viewRooms} WHERE p.owner=? ORDER BY p.updated DESC,p.id`).all(owner);
      return {
        ...this.metadata(owner, account), cards,
        projects:rooms.map(r => this.view(r as unknown as ViewRoom)),
      };
    };
    // Send and render the committed view under the same writer lock. Remote
    // searches still cross an await and must never keep a transaction open.
    if (object(input) && input.kind === "message") {
      this.assertWritable();
      return this.store.runAtomicTransaction(() => home([],this.act(owner,input)));
    }
    const cards = await this.dispatch(owner, input);
    // Legacy reads ordinarily advance work. In backup mode they only render
    // committed state and must not acquire a BEGIN IMMEDIATE writer lock.
    return this.store.isBackupInProgress() ? home(cards) : this.store.runAtomicTransaction(() => home(cards));
  }

  async sync(owner: string, cursor?: string, input?: unknown): Promise<RegionSyncResult> {
    if (cursor !== undefined && !/^[a-f0-9]{64}$/.test(cursor)) invalid();
    const cards = input === undefined ? undefined : await this.dispatch(owner, input);
    return this.revisions.read(owner, account => this.metadata(owner,account), cursor, cards, id => {
      const row = prepareHotRead(this.db,`${viewRooms} WHERE p.id=? AND p.owner=?`).get(id,owner);
      if (!row) deny();
      return this.view(row as unknown as ViewRoom, true);
    });
  }

  messages(owner: string, projectId: string, before?: string, limit = 50): RegionMessagePage {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) invalid();
    const room = this.room(projectId);
    const account = this.db.prepare("SELECT gid FROM region_accounts WHERE actor=?").get(owner);
    if (room.owner !== owner || room.local !== account?.gid) deny();
    return {region:this.relay.region, globalId:room.local, projectId:room.id, ...this.page(room.id, limit, before)};
  }

  private page(id: string, limit: number, before?: string): Pick<RegionMessagePage, "messages" | "before"> {
    const anchor = before === undefined ? null : this.db.prepare(
      "SELECT sent,rowid AS position FROM region_messages WHERE project=? AND id=?",
    ).get(id,field(before,64));
    if (before !== undefined && !anchor) invalid();
    // Timestamps can tie. Use the existing local order, and expose only the
    // oldest visible message ID so an anchor cannot be moved across projects.
    // Bound receipt lookups by the requested page, including on a long-lived
    // hot project. The secondary order is also the pagination tie breaker.
    // Give generic PG plans the actual bound on the two snapshot paths.
    // Arbitrary page sizes remain parameters to avoid unbounded plan shapes.
    const snapshotLimit = !anchor && (limit === 50 || limit === 200) ? limit+1 : undefined;
    // Lookup by unique receipt id. A join can scan the entire historical
    // outbox on each page when PostgreSQL chooses a hash join.
    const rows = prepareHotRead(this.db,`SELECT m.id,m.outbound,m.body,m.sent,
        (SELECT state FROM region_outbox o WHERE o.id=m.outbound) AS state
      FROM (SELECT id,outbound,body,sent,rowid AS position FROM region_messages
        WHERE project=? ${anchor ? "AND (sent,rowid)<(?,?)" : ""}
        ORDER BY sent DESC,rowid DESC LIMIT ${snapshotLimit ?? "?"}) m
      ORDER BY m.sent DESC,m.position DESC`)
      .all(id,...(anchor ? [String(anchor.sent),Number(anchor.position)] : []),...(snapshotLimit ? [] : [limit+1]));
    const more = rows.length > limit;
    if (more) rows.pop();
    return {
      before: more ? String(rows.at(-1)?.id) : null,
      messages:rows.reverse().map(m => ({
        id:String(m.id),from:m.outbound ? "me" : "peer",text:String(m.body),at:String(m.sent),
        status:m.outbound ? deliveryStatus(m.state) : "delivered",
      })),
    };
  }

  private view(r: ViewRoom, incremental = false): RegionProject {
    const advance = !incremental && !this.store.isBackupInProgress();
    const work = r.state === "closed" || !r.has_work ? null : this.work.view(context(r), advance);
    // A legacy read can expire a grant and enqueue a stop in this transaction.
    // In that case the project now points at a different outbound event.
    const latest = advance && work?.phase === "stopped"
      ? prepareHotRead(this.db, `SELECT p.last_event, o.state AS receipt
          ${roomsWithReceipts}
          WHERE p.id=? AND p.owner=?`).get(r.id, r.owner)
      : r;
    if (!latest) deny();
    const {messages, before} = this.page(r.id, incremental ? 50 : 200);
    return {
      id:r.id, title:r.title, isHost:!!r.host, peerId:r.peer, state:r.state, work,
      delivery:latest.last_event ? deliveryStatus(latest.receipt) : "delivered",
      messages, ...(incremental ? {before} : {}),
      proposals:!r.has_proposals ? [] : this.db.prepare("SELECT id,body FROM region_suggestions WHERE project=? ORDER BY rowid").all(r.id)
        .map(s => ({id:String(s.id),text:String(s.body)})),
    };
  }
}
