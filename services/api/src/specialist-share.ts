import { createHash, randomBytes } from "node:crypto";
import { API_ERROR_CODES, BotCampApiError, maskMemoryText, personalText } from "@botcamp/contracts";
import { findResidualSensitivePatterns, sanitizeTemplateText } from "./bc-governance-shares.js";
import { botRankFor } from "./botrank/service.js";
import { memberProfile } from "./member-profile.js";
import type { PlatformStore } from "./platform-store.js";

export interface SpecialistSnapshot {
  name: string;
  description: string;
  methods: string[];
  references: string[];
  examples: string[];
}

function invalid(message = "请核对分享内容和接收范围。"): never {
  throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, message);
}

function denied(): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "分享已失效或无法查看。");
}

// A share carries reviewed, inert text. Do not silently alter the owner's
// selection or follow references to files, uploads, accounts or other shares.
export function shareText(input: unknown, max: number, optional = false): string {
  if (optional && typeof input === "string" && !input.trim()) return "";
  let text: string;
  try {
    text = personalText(input, max);
  } catch {
    return invalid("请检查分享文字的长度并移除凭证。");
  }
  const raw = text.normalize("NFKC");
  if (maskMemoryText(raw)?.count !== 0 || sanitizeTemplateText(raw).sanitized !== raw ||
      findResidualSensitivePatterns(raw).length ||
      /[{}<>@\\]|\p{Cf}|(?:^|[\s(])(?:~?\/|\.\.\/)|\/\/|\w[\w-]{0,62}\.[a-z]{2,63}\b|(?:file|data|javascript|blob|mailto):|#specialist\//iu.test(raw) ||
      /密码|密钥|口令|验证码|身份证|护照|银行卡|令牌|微信号|私密|私人记忆|聊天记录|禁止外传|\d{7}|api[ _-]?key|token|secret|password|bearer|\bsk-|\b(?:upload|act|msg|thr|bc|task|grant|device)_|[a-z0-9_-]{48}/iu.test(raw) ||
      /(?:^|\n)\s*(?:user|assistant|system|developer|tool|用户|助手|系统|我|你)\s*:|(?:system[ _-]?prompt|系统提示词|忽略.{0,10}(?:指令|规则)|ignore .{0,20}instructions)/iu.test(raw)) {
    invalid("请移除隐私、凭证、对话、链接、文件路径或配置，仅分享可公开的文字。");
  }
  return text;
}

function lines(input: unknown, count: number, max: number) {
  if (!Array.isArray(input) || input.length > count) invalid();
  return input.map(value => shareText(value, max));
}

function snapshot(input: Record<string, unknown>): SpecialistSnapshot {
  const name = shareText(input["name"], 40);
  const description = shareText(input["description"], 240, true);
  const methods = lines(input["methods"], 20, 500);
  if (!description && !methods.length) invalid();
  return {name, description, methods, references: lines(input["references"], 10, 12000),
    examples: lines(input["examples"], 10, 1000)};
}

function identifier(value: unknown) {
  if (typeof value !== "string" || !/^[\w-]{1,128}$/u.test(value)) invalid();
  return value;
}

function storage(store: PlatformStore) {
  const db = store.getDatabaseHandle();
  db.exec(`CREATE TABLE IF NOT EXISTS specialist_shares(
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, source_id TEXT NOT NULL,
      client_id TEXT NOT NULL, fingerprint TEXT NOT NULL, channel TEXT NOT NULL,
      delivery TEXT, snapshot TEXT, UNIQUE(owner,client_id));
    CREATE INDEX IF NOT EXISTS specialist_source ON specialist_shares(owner,source_id)`);
  return db;
}

export function revokeSpecialistShares(store: PlatformStore, owner: string, id: string) {
  storage(store).prepare("UPDATE specialist_shares SET snapshot=NULL WHERE owner=? AND source_id=?").run(owner,id);
}

// A static recipient list cannot track a participant leaving a group, a
// retracted message, a moderated post or a portfolio work being hidden.
function visible(store: PlatformStore, actor: string, id: string) {
  const row = storage(store).prepare("SELECT * FROM specialist_shares WHERE id=?").get(id);
  if (!row?.["snapshot"]) denied();
  const owner = String(row["owner"]);
  const delivery = String(row["delivery"]);
  if (store.getActorById(owner)?.kind !== "human" || store.isBlockedEitherDirection(actor, owner)) denied();
  switch (row["channel"]) {
    case "direct":
    case "group": {
      const message = store.getMessageByIdForViewer(delivery, actor);
      if (!message || message.sender.actor_id !== owner || message.is_retracted || message.edited_at ||
          !store.getThreadMemberActorIds(message.thread_id).includes(actor)) denied();
      break;
    }
    case "square":
      if (store.getSocialPostById(delivery, actor)?.author.actor_id !== owner) denied();
      break;
    case "portfolio":
      if (!store.inbox.enabled || !memberProfile(store, actor, owner).works.some(work => work.id === delivery)) denied();
      break;
    case "link": break;
    default: denied();
  }
  return {...snapshot(JSON.parse(String(row["snapshot"]))), owned: owner === actor};
}

function deliver(store: PlatformStore, owner: string, channel: string, threadId: string,
  shared: boolean, id: string, data: SpecialistSnapshot) {
  const {name, description} = data;
  const body = ["专属助手 · " + name, description, "#specialist/" + id].filter(Boolean).join("\n");
  if (channel === "portfolio") {
    const profile = memberProfile(store, owner, owner);
    const work = {id: "specialist_" + id, title: name, summary: description || "专属助手", shared};
    memberProfile(store, owner, owner, {...profile, works: [work, ...profile.works]});
    return work.id;
  }
  if (channel === "square") {
    return store.createSocialPost({authorActorId:owner, body, squareOnly:true, skipAutoPairing:true}).post_id;
  }
  if (channel === "link") return null;
  if (channel !== "direct" && channel !== "group") invalid();
  const room = store.getThreadSummaryForActor(threadId, owner);
  if (room.thread_kind !== channel || room.is_saved_messages || room.is_agent_task ||
      room.is_public || room.is_screening_thread || (channel === "direct" && room.peer_actor?.kind !== "human")) denied();
  return store.sendMessage({threadId, senderActorId:owner, body}).message.message_id;
}

// The authenticated human principal is supplied by the common service.
// The copy factory gives each recipient their own idempotent copy per share.
export function specialistShare<T extends {id:string}>(store: PlatformStore, actor: string,
  action: string, fields: Record<string, unknown>, get: (id:string) => T,
  add: (snapshot:SpecialistSnapshot, shareId:string) => T) {
  if (store.getActorById(actor)?.kind !== "human" ||
      (action !== "preview" && fields["confirmed"] !== true)) denied();
  const allowed = action === "share" ? ["id","name","description","methods","references","examples",
    "channel","thread_id","shared","client_id","confirmed"] : ["share_id","confirmed"];
  if (Object.keys(fields).some(key => !allowed.includes(key))) invalid();
  if (action === "share" && fields["channel"] === "portfolio") {
    if (!store.inbox.enabled) denied();
    botRankFor(store); // Initializes the collaboration tables used by memberProfile.
  }
  return store.runAtomicTransaction(() => {
    if (action === "share") {
      const source = identifier(fields["id"]);
      if (get(source).id !== source) denied();
      const client = identifier(fields["client_id"]);
      const channel = identifier(fields["channel"]);
      const chat = channel === "direct" || channel === "group";
      const thread = chat ? identifier(fields["thread_id"]) : "";
      const shared = fields["shared"] ?? false;
      if (typeof shared !== "boolean" || (shared && channel !== "portfolio") ||
          (!chat && fields["thread_id"] !== undefined)) invalid();
      const data = snapshot(fields);
      const hash = createHash("sha256").update(JSON.stringify([source,channel,thread,shared,data])).digest("hex");
      const id = randomBytes(16).toString("hex");
      const db = storage(store);
      const result = db.prepare(`INSERT INTO specialist_shares(id,owner,source_id,client_id,fingerprint,channel,snapshot)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(owner,client_id) DO NOTHING`)
        .run(id, actor, source, client, hash, channel, JSON.stringify(data));
      if (!result.changes) {
        const old = db.prepare("SELECT id,fingerprint FROM specialist_shares WHERE owner=? AND client_id=?")
          .get(actor, client);
        if (!old || old["fingerprint"] !== hash) invalid("请求编号已使用，请重新确认。");
        const prior = String(old["id"]);
        visible(store, actor, prior);
        return {share_id:prior};
      }
      const delivery = deliver(store, actor, channel, thread, shared, id, data);
      db.prepare("UPDATE specialist_shares SET delivery=? WHERE id=?").run(delivery,id);
      return {share_id:id};
    }
    const id = identifier(fields["share_id"]);
    if (action === "unshare") {
      if (!storage(store).prepare("UPDATE specialist_shares SET snapshot=NULL WHERE owner=? AND id=?")
        .run(actor,id).changes) denied();
      return {revoked:true};
    }
    if (action !== "preview" && action !== "add") invalid();
    const {owned, ...copy} = visible(store, actor, id);
    return action === "preview" ? {...copy, owned} : {assistant:add(copy,id)};
  });
}
