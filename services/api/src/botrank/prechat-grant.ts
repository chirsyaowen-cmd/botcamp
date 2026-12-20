import type { DatabaseSync } from "node:sqlite";
import { maskMemoryText, peerTopics, type PrechatGrant, type PrechatTopic, type RankListing } from "@botcamp/contracts";
import type { PlatformStore } from "../platform-store.js";
import { isPaused } from "./contact-policy.js";
import { specialistEngine } from "../specialist-execution.js";
import { invalid, keys, label } from "./market-validation.js";
import { grantDeadline } from "./search-deadline.js";
import { profileConsent } from "./privacy-policy.js";
import { decode, denied, publicFacts, stale, type IntentRow } from "./store.js";

interface Grant {
  version: number;
  agentId: string;
  autonomy: "clarify" | "propose";
  prechat: PrechatGrant;
}

// A legacy autonomy flag never authorizes a conversation. Keep a tombstone
// after revocation so a stale edit cannot re-grant an earlier permission.
export function initGrants(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS br_prechat_grants(
    intent TEXT PRIMARY KEY REFERENCES br_intents(id) ON DELETE CASCADE,
    version INTEGER NOT NULL, agent TEXT NOT NULL,
    autonomy TEXT NOT NULL CHECK(autonomy IN ('none','clarify','propose')),
    grant_json TEXT NOT NULL, engine TEXT NOT NULL DEFAULT '', peer_first INTEGER NOT NULL DEFAULT 0)`);
  const columns=db.prepare("PRAGMA table_info(br_prechat_grants)").all();
  if (!columns.some(col=>col.name==="peer_first")) {
    db.exec("ALTER TABLE br_prechat_grants ADD COLUMN peer_first INTEGER NOT NULL DEFAULT 0");
  }
  if (!columns.some(col=>col.name==="engine")) {
    db.exec("ALTER TABLE br_prechat_grants ADD COLUMN engine TEXT NOT NULL DEFAULT ''");
    db.exec("UPDATE br_prechat_grants SET engine='builtin' WHERE agent='act_bot_doc_writer' AND autonomy<>'none'");
  }
}

type GrantRow = { intent: string; version: number; agent: string; autonomy: Grant["autonomy"] | "none"; grant_json: string; peer_first: number };

export function isPeerGrant(grant?:PrechatGrant):boolean {
  return !!grant && Array.isArray(grant.topics) && grant.topics.length>0 &&
    grant.topics.every(t=>peerTopics.some(topic=>topic===t));
}

// Preserve the recommendation restriction even after purging a revoked grant.
// This marker by itself never authorizes initiating contact or reading a quote.
export function peerFirst(db:DatabaseSync,intentId:string) {
  return !!db.prepare("SELECT 1 FROM br_prechat_grants WHERE intent=? AND peer_first=1").get(intentId);
}

export function peerConsent(db:DatabaseSync,intentId:string) {
  return peerFirst(db,intentId) && grantDeadline(db,intentId)>Date.now() &&
    isPeerGrant(getGrant(db,intentId)?.prechat);
}

export function getGrant(db: DatabaseSync, intentId: string): Grant | undefined {
  const row = db.prepare("SELECT * FROM br_prechat_grants WHERE intent=?").get(intentId) as GrantRow | undefined;
  if (!row || row.autonomy === "none") return;
  return { version: row.version, agentId: row.agent, autonomy: row.autonomy, prechat: JSON.parse(row.grant_json) as PrechatGrant };
}

// Pin the same device or provider configuration the owner authorized.
// An actor id alone survives changing the provider endpoint or paired device.
export function authorizedGrant(store: PlatformStore, intentId: string, owner: string): Grant | undefined {
  const db = store.getDatabaseHandle();
  const grant = getGrant(db,intentId);
  if (!grant || grantDeadline(db,intentId)<=Date.now() || store.projectReviews.main(owner)?.actor_id !== grant.agentId) return;
  if (isPaused(db,owner) || store.isBlockedEitherDirection(owner,grant.agentId)) return;
  const intent=db.prepare(`SELECT json_extract(structured,'$.profileIdentity') AS managed,scope
    FROM br_intents WHERE id=? AND owner=?`).get(intentId,owner);
  if (!intent || (intent.managed && !profileConsent(db,{owner,id:intentId,scope:String(intent.scope)})?.chat)) return;
  const engine = specialistEngine(store,owner);
  if (engine.available && engine.id && engine.id === db.prepare(
    "SELECT engine FROM br_prechat_grants WHERE intent=?").get(intentId)?.engine) return grant;
}

export function projectGrants(db: DatabaseSync, owner: string, items: RankListing[]) {
  if (!items.length) return;
  const rows = db.prepare(`SELECT g.* FROM br_prechat_grants g JOIN br_intents i ON g.intent=i.id
    WHERE i.owner=? AND i.scope='members' AND i.id IN (SELECT value FROM json_each(?))`)
    .all(owner, JSON.stringify(items.map(i => i.intentId))) as unknown as GrantRow[];
  const grants = new Map(rows.map(row => [row.intent, row]));
  for (const item of items) {
    const row = grants.get(item.intentId);
    item.grantVersion = row?.version ?? 0;
    if (row) {
      if (row.peer_first) item.peerFirst=true;
      item.autonomy = grantDeadline(db,item.intentId)<=Date.now() ? "none" : row.autonomy;
      if (item.autonomy !== "none") item.prechat = JSON.parse(row.grant_json) as PrechatGrant;
    }
  }
}

const topics: PrechatTopic[] = ["schedule", "scope", "budget", ...peerTopics];
const money = /[¥$€£]|(?:预算|报价|稿费|剪辑费|制作费|服务费|报酬|酬金|单价|总价|底价|费用|价格|价钱|酬劳|成本|人民币|美元|CNY|RMB|USD|EUR|GBP|budget|price).{0,8}[\d零一二三四五六七八九十百千万两]|[\d零一二三四五六七八九十百千万两](?:元|块钱?|万|千|人民币|美元|美金|圆|CNY|RMB|USD|EUR|GBP)|^\d[\d,.]*$/iu;
// "4K 剪辑" is a resolution. Explicit prices such as "稿费 4K" still
// match the amount check, regardless of the text that follows them.
const shortPrice = /\dK\b/iu;
const videoResolution = /(?<!\d)[248]K(?=剪辑|视频|高清|画质|素材|分辨率|拍摄|短片|成片|输出)/giu;
const perUnit = /[\d零一二三四五六七八九十百千万两][\d,.零一二三四五六七八九十百千万两]*\/(?:条|个|次|分|天|时|小时|秒|期|件|人|篇|集|张|套|单|月)|每(?:条|个|次|分钟|天|小时|秒|期|件|人|篇|集|张|套|单|月)(?:视频|短片)?[：:]?\d{2,}(?![\d秒分天帧时字条张集p])/iu;
const commitment = /(?:同意|接受|答应|确认)(?:你们?|您|贵方|对方|上述|这些|这个)?的?(?:条件|方案|报价|要求|交易|订单)|(?:一定|必定|确保|绝对|无条件).{0,8}(?:交稿|交付|交初稿|交片|完工|完成|交货)|就这么定了/u;
const contact = /(?:vx|wx|qq|v信|微号|weixin|telegram|whatsapp)[:=_-]?[a-z\d_-]{4,}/iu;
const prohibited = /承诺|成交|确认合作|同意合作|接受合作|答应合作|保证|付款|支付|付定金|下单|转账|打款|汇款|签约|签合同|发帖|发布到|建群|拉群|联系方式|微信|手机号|身份证|银行[卡账]|邮箱|密码|密钥|@|botcamp:|https?:|www\.|(?:we|i)(?:accept|agree|guarantee|promise)|payment|paynow|wiretransfer|wechat/iu;
export function safePrechatText(text: string, budget: boolean): boolean {
  const compact = text.normalize("NFKC").replace(/[\s\p{Cf}]/gu, "");
  return !/[\r\n\u2028\u2029]/u.test(text) && maskMemoryText(text)?.count === 0 &&
    maskMemoryText(compact)?.count === 0 && !prohibited.test(compact) && !commitment.test(compact) &&
    !contact.test(compact) && (budget || (!money.test(compact) && !perUnit.test(compact) &&
      !shortPrice.test(compact.replace(videoResolution,"高清"))));
}

function reviewed(row: IntentRow, mode: Grant["autonomy"], raw: PrechatGrant): PrechatGrant {
  keys(raw, ["topics", "facts", "alternatives"]);
  if (!Array.isArray(raw.topics) || !raw.topics.length || raw.topics.length > topics.length ||
      new Set(raw.topics).size !== raw.topics.length || raw.topics.some(t => !topics.includes(t))) invalid("请选择可询问的话题。");
  keys(raw.facts, raw.topics);
  const grant: PrechatGrant = { topics: [...raw.topics], facts: {} };
  for (const topic of grant.topics) {
    if (Object.hasOwn(raw.facts, topic)) grant.facts[topic] = label(raw.facts[topic], 100);
  }
  if (peerTopics.some(t=>grant.topics.includes(t))) {
    const intent=decode(row);
    if (!isPeerGrant(grant) || mode!=="clarify" || intent.role!=="buddy" || intent.domain!=="custom" ||
        !intent.profileIdentity || raw.alternatives!==undefined)
      invalid("同行交流只允许询问已选的同行话题，请单独核对合作需求。");
    for (const text of [row.summary,...Object.values(grant.facts)]) {
      if (/预算|报价|稿费|交付期限|档期|酬金|报酬|费用|底价|价钱|价格|合作协议|budget|quot(?:e|ation)|price/iu
        .test(text.normalize("NFKC").replace(/[\s\p{Cf}]/gu,"")))
        invalid("请移除报价、档期等合作条件。");
    }
  }
  if (raw.alternatives !== undefined) {
    if (mode !== "propose" || !grant.topics.includes("scope") || !Array.isArray(raw.alternatives) ||
        raw.alternatives.length > 3) invalid("只有允许拟方案并授权工作范围时才能填写最多三条备选。");
    grant.alternatives = raw.alternatives.map(item => label(item, 100));
  }
  const budget = grant.topics.includes("budget");
  const facts = publicFacts(row);
  if (!budget && Object.keys(facts).some(k => /price|budget|salary|cost|amount|报价|价格|预算|薪资/u.test(k)))
    invalid("请先移除匹配时披露的金额字段。");
  for (const s of [row.summary.replace(/[\r\n\u2028\u2029]/gu, " "), row.alias, ...Object.values(facts).map(String),
    ...Object.values(grant.facts), ...grant.alternatives ?? []]) {
    if (!safePrechatText(s, budget)) invalid("请移除私人资料、联系方式、未授权金额及需本人决定的操作。");
  }
  return grant;
}

export function saveGrant(store: PlatformStore, row: IntentRow, version: number, autonomy: RankListing["autonomy"],
  raw?: PrechatGrant) {
  if (row.scope !== "members") denied();
  if (!Number.isSafeInteger(version) || version < 0) invalid("请核对授权版本。");
  let agent = "", json = "", engine = "";
  if (autonomy === "none") {
    if (raw !== undefined) invalid("仅匹配时不能提交预聊授权。");
  } else {
    if ((autonomy !== "clarify" && autonomy !== "propose") || !raw) invalid("请明确授权预聊范围。");
    const main = store.projectReviews.main(row.owner);
    if (!main) denied("主 Agent 不可用，请重新选择。");
    const target = specialistEngine(store,row.owner);
    if (!target.available || !target.id) denied("请先连接主 Agent 的设备或配置可用模型，再授权预聊。");
    engine = target.id;
    agent = main.actor_id;
    json = JSON.stringify(reviewed(row, autonomy, raw));
  }
  const db = store.getDatabaseHandle();
  const peer=isPeerGrant(raw);
  if (peer) {
    const policy=profileConsent(db,row);
    if (!policy?.chat || policy.auto_group) denied("同行交流需允许预聊，建群需另行确认。");
  } else if (autonomy!=="none" && peerFirst(db,row.id)) {
    denied("本条意图只可授权同行交流。");
  }
  const changed = version === 0
    ? db.prepare("INSERT OR IGNORE INTO br_prechat_grants(intent,version,agent,autonomy,grant_json,engine,peer_first) VALUES(?,1,?,?,?,?,?)")
      .run(row.id, agent, autonomy, json, engine,Number(peer))
    : db.prepare(`UPDATE br_prechat_grants SET version=version+1,agent=?,autonomy=?,grant_json=?,engine=?,
        peer_first=CASE WHEN ?=1 THEN 1 ELSE peer_first END WHERE intent=? AND version=?`)
      .run(agent, autonomy, json, engine,Number(peer),row.id,version);
  if (changed.changes !== 1) stale("授权已更新，请刷新后重新核对。");
}

export function clearGrant(db: DatabaseSync, intentId: string) {
  return db.prepare(`UPDATE br_prechat_grants SET version=version+1,agent='',engine='',autonomy='none',grant_json=''
    WHERE intent=? AND autonomy<>'none'`).run(intentId).changes === 1;
}
