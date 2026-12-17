import { createHash, randomBytes } from "node:crypto";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import { BcGovernanceError } from "./bc-governance-shares.js";
import { memberProfile } from "./member-profile.js";
import type { PlatformStore } from "./platform-store.js";

type Input = Record<string, unknown>;
interface Host {
  readonly agent: boolean;
  check(matchId: string): string;
  deliver(matchId: string, token: string): void;
}
interface Asset {
  token: string;
  owner: string;
  title: string;
  work: string | null;
  version: string;
  listed: number;
  downloadable: number;
}
interface Grant {
  id: string;
  token: string;
  reader: string;
  requested: number;
  decision: "pending" | "approved" | "denied";
  share_id: string | null;
  download: number;
  expires_at: string | null;
}
type Work = ReturnType<typeof memberProfile>["works"][number];

function invalid(message = "请核对文件、接收人和访问期限。"): never {
  throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, message);
}
function denied(): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "未获授权，或分享已失效。");
}
function id(value: unknown) {
  if (typeof value !== "string" || !/^[\w-]{1,128}$/u.test(value)) invalid();
  return value;
}
function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function expiry(value: unknown) {
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/u.test(value) ||
      !(Date.parse(value) > Date.now())) invalid("请选择未来的截止时间。");
  return new Date(value).toISOString();
}
function fields(input: Input, keys: string[]) {
  if (Object.keys(input).some(key => key !== "op" && !keys.includes(key))) invalid();
}

// The locator in chat is never a credential. Each viewer has their own
// invited_viewer share. BC09 holds expiry, moderation and revocation, but
// never the payload, the private title, or an upload ID with a raw URL.
function storage(store: PlatformStore) {
  const db = store.getDatabaseHandle();
  db.exec(`CREATE TABLE IF NOT EXISTS privacy_files (
    token TEXT PRIMARY KEY, owner TEXT NOT NULL, client TEXT NOT NULL, fingerprint TEXT NOT NULL,
    title TEXT NOT NULL, work TEXT, version TEXT NOT NULL, listed INTEGER NOT NULL,
    downloadable INTEGER NOT NULL, payload TEXT, thumbnail TEXT, UNIQUE(owner,client));
    CREATE TABLE IF NOT EXISTS privacy_file_grants (
    id TEXT PRIMARY KEY, token TEXT NOT NULL REFERENCES privacy_files(token),
    reader TEXT NOT NULL, requested INTEGER NOT NULL, decision TEXT NOT NULL,
    share_id TEXT UNIQUE REFERENCES bc_controlled_shares(share_id), download INTEGER NOT NULL,
    UNIQUE(token,reader))`);
  return db;
}

function fileData(value: unknown) {
  if (typeof value !== "string" || value.length > 1400000 ||
      !/^data:(?:text\/(?:plain|markdown)|image\/(?:jpeg|png|webp)|application\/(?:pdf|octet-stream));base64,[A-Za-z0-9+/]+={0,2}$/u.test(value)) invalid();
  const payload = value.slice(value.indexOf(",") + 1);
  const bytes = Buffer.from(payload, "base64");
  if (!bytes.length || bytes.length > 1024 * 1024 || bytes.toString("base64") !== payload) invalid();
  return value;
}

// Only accept a separately rendered, bounded baseline JPEG from the sender.
// Never decode untrusted full-size images or render a PDF in the recipient.
function thumbnail(file: string, value: unknown) {
  if (value === undefined) return null;
  const data = fileData(value);
  if (!file.startsWith("data:image/") || !data.startsWith("data:image/jpeg;") ||
      data.length > 400000 || data.split(",")[1] === file.split(",")[1]) invalid();
  const bytes = Buffer.from(data.slice(data.indexOf(",") + 1), "base64");
  if (bytes.length < 16 || bytes.readUInt16BE() !== 0xffd8 ||
      bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) invalid();
  for (let p = 2; p + 10 < bytes.length && bytes[p] === 0xff;) {
    const marker = bytes[p + 1], size = bytes.readUInt16BE(p + 2);
    if (size < 2 || p + 2 + size > bytes.length) break;
    if (marker === 0xc0 && size >= 11) {
      const h = bytes.readUInt16BE(p + 5), w = bytes.readUInt16BE(p + 7);
      if (w && h && w <= 480 && h <= 480) return data;
    }
    // Chromium canvas exports its color profile in APP2 before the frame.
    // Skip only ICC chunks with valid sequence numbers, not arbitrary APP2.
    const icc = marker === 0xe2 && size > 16 &&
      bytes.toString("latin1",p + 4,p + 16) === "ICC_PROFILE\0" &&
      bytes.readUInt8(p + 16) > 0 && bytes.readUInt8(p + 16) <= bytes.readUInt8(p + 17);
    if (!icc && marker !== 0xe0 && marker !== 0xdb && marker !== 0xc4) break;
    p += size + 2;
  }
  return invalid("请重新生成图片预览。");
}

function excerpt(file: string) {
  if (!file.startsWith("data:text/")) return undefined;
  const bytes = Buffer.from(file.slice(file.indexOf(",") + 1), "base64");
  try {
    const text = new TextDecoder("utf8", {fatal:true}).decode(bytes).trim();
    if (text && !text.includes("\0")) return text.length > 1200 ? text.slice(0,1200) + "…" : text;
  } catch { /* Unsupported bytes have no preview. */ }
  return undefined;
}

const grantQuery = `SELECT g.*,s.expires_at FROM privacy_file_grants g
  LEFT JOIN bc_controlled_shares s ON s.share_id=g.share_id`;
const fileQuery = "SELECT token,owner,title,work,version,listed,downloadable FROM privacy_files";

function available(store: PlatformStore, owner: string, reader: string) {
  return store.getActorById(owner)?.kind === "human" && store.getActorById(reader)?.kind === "human" &&
    !store.isBlockedEitherDirection(owner,reader);
}
function workById(store: PlatformStore, owner: string, key: string, revision?: unknown) {
  const profile = memberProfile(store, owner, owner);
  if (revision !== undefined && revision !== profile.revision) invalid("作品已更改，请刷新后重新确认。");
  const items = profile.works.filter(item => item.id === key);
  return items.length === 1 ? items[0] : undefined;
}
function status(store: PlatformStore, asset: Asset, grant: Grant) {
  if (!available(store, asset.owner, grant.reader)) return "revoked";
  if (grant.decision !== "approved") return grant.decision;
  if (!grant.share_id || !grant.expires_at) return "revoked";
  try {
    const {share} = store.governance.resolveControlledShare({share_id:grant.share_id, viewer_actor_id:grant.reader});
    if (share.publisher_actor_id === asset.owner && share.resource_id === digest(asset.token) &&
        share.artifact_version_id === asset.version && share.scope === "invited_viewer") return "available";
  } catch (e) {
    if (!(e instanceof BcGovernanceError)) throw e;
    if (e.code === "SHARE_EXPIRED") return "expired";
  }
  return "revoked";
}
function issue(store: PlatformStore, asset: Asset, reader: string, input: Input, pendingId?: string) {
  if (input["confirmed"] !== true || !available(store,asset.owner,reader)) denied();
  const download = input["download"] ?? false;
  if (typeof download !== "boolean" || (download && !asset.downloadable)) invalid();
  const {share} = store.governance.createControlledShare({
    resource_kind:"artifact_version", resource_id:digest(asset.token), artifact_version_id:asset.version,
    title:"私人资料", publisher_actor_id:asset.owner, publisher_actor_kind:"human",
    explicit_human_publish:true, space_id:"personal:" + asset.owner, scope:"invited_viewer",
    invited_actor_ids:[reader], expires_at:expiry(input["expiresAt"])
  });
  const db = store.getDatabaseHandle();
  if (pendingId) {
    const result = db.prepare(`UPDATE privacy_file_grants SET decision='approved',share_id=?,download=?
      WHERE id=? AND token=? AND reader=? AND decision='pending'`)
      .run(share.share_id,Number(download),pendingId,asset.token,reader);
    if (!result.changes) denied();
  } else {
    db.prepare("INSERT INTO privacy_file_grants VALUES(?,?,?,0,'approved',?,?)")
      .run(randomBytes(16).toString("hex"),asset.token,reader,share.share_id,Number(download));
  }
}

function share(store: PlatformStore, actor: string, input: Input, host: Host) {
  const match = id(input["matchId"]), client = id(input["clientId"]), reader = id(input["peerId"]);
  if (reader === actor || host.check(match) !== reader || !available(store,actor,reader)) denied();
  const key = input["workId"] === undefined ? null : id(input["workId"]);
  const common = ["matchId","peerId","clientId","confirmed","contactToken"];
  let work: Work | undefined;
  if (key) {
    if (!Number.isInteger(input["revision"])) invalid();
    work = workById(store,actor,key,input["revision"]);
    if (!work) denied();
    common.push("workId","revision");
  } else common.push("filename","file");
  if (!work?.shared && (host.agent || input["confirmed"] !== true)) denied();
  fields(input,work?.shared ? common : [...common,"thumbnail","expiresAt","download"]);
  const title = work?.title ?? input["filename"];
  if (typeof title !== "string" || title.length > 255 || !title.trim() ||
      (!work && /[/\\\p{Cc}\p{Cf}]/u.test(title))) invalid();
  const file = work ? work.file : fileData(input["file"]);
  const image = thumbnail(file,input["thumbnail"]);
  const version = digest(work ?? [title,file]);
  const fingerprint = digest([match,reader,version,image,input["expiresAt"],input["download"] === true]);
  const db = storage(store);
  const old = db.prepare("SELECT token,fingerprint FROM privacy_files WHERE owner=? AND client=?").get(actor,client);
  if (old) {
    if (old["fingerprint"] !== fingerprint) invalid("请使用新的请求编号。");
    const token = String(old["token"]);
    if (!privacyFileVisible(store,reader,token)) denied();
    return {token};
  }
  const token = randomBytes(24).toString("hex");
  const asset = {token,owner:actor,title,work:key,version,listed:Number(!!work?.shared),downloadable:Number(!!file)};
  db.prepare("INSERT INTO privacy_files VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(token,actor,client,fingerprint,title,key,version,asset.listed,asset.downloadable,work ? null : file,image);
  if (!work?.shared) issue(store,asset,reader,input);
  host.deliver(match,token);
  return {token};
}

function inspect(store: PlatformStore, actor: string, token: string) {
  const db = storage(store);
  const asset = db.prepare(fileQuery + " WHERE token=?").get(token) as Asset | undefined;
  if (!asset || !available(store,asset.owner,actor)) return {status:"revoked"} as const;
  const work = asset.work ? workById(store,asset.owner,asset.work) : undefined;
  if (asset.work && (!work || digest(work) !== asset.version)) return {status:"revoked"} as const;
  if (asset.listed) return {status:"available",asset,work} as const;
  const own = actor === asset.owner;
  const grant = db.prepare(grantQuery + " WHERE g.token=? AND g.reader=?").get(token,actor) as Grant | undefined;
  if (grant && grant.decision !== "pending") {
    const state = status(store,asset,grant);
    if (state !== "available") return {status:state} as const;
    return {status:state,asset,work,grant} as const;
  }
  // A link without any active recipients cannot invite more requests.
  const rows = db.prepare(grantQuery + " WHERE g.token=? AND g.decision='approved'").all(token) as unknown as Grant[];
  if (!rows.some(row => status(store,asset,row) === "available")) return {status:"revoked"} as const;
  if (own) return {status:"available",asset,work} as const;
  return {status:grant ? "pending" : "restricted"} as const;
}

export function privacyFileVisible(store: PlatformStore, actor: string, token: string) {
  return inspect(store,actor,token).status === "available";
}

function read(store: PlatformStore, actor: string, input: Input) {
  fields(input,["token"]);
  const token = id(input["token"]);
  const state = inspect(store,actor,token);
  const op = input["op"];
  const db = store.getDatabaseHandle();
  if (op === "request" && state.status === "restricted") {
    db.prepare("INSERT INTO privacy_file_grants VALUES(?,?,?,1,'pending',NULL,0)")
      .run(randomBytes(16).toString("hex"),token,actor);
    return {status:"pending"};
  }
  if (state.status !== "available" || op === "request") {
    if (op === "download") denied();
    return {status:state.status};
  }
  const {asset,work} = state;
  const grant = "grant" in state ? state.grant : undefined;
  const download = !!asset.downloadable && (!grant || !!grant.download);
  if (op === "download" && !download) denied();
  const row = db.prepare("SELECT payload,thumbnail FROM privacy_files WHERE token=?").get(token);
  const file = work?.file ?? String(row?.["payload"] ?? "");
  const filename = work ? work.filename || (file ? "文件" : "") : asset.title;
  if (op === "download") return {status:"available",filename,file};
  return {status:"available",title:asset.title,filename,public:!!asset.listed,summary:work?.summary,
    canDownload:!!asset.downloadable,download,expiresAt:grant?.expires_at,preview:excerpt(file),
    ...(work?.shared ? {url:work.url,image:work.image ? file : undefined} : {image:row?.["thumbnail"] ?? undefined})};
}

function manage(store: PlatformStore, actor: string, input: Input) {
  if (input["confirmed"] !== true) denied();
  const op = input["op"];
  fields(input,["id","confirmed",...(op === "approve" ? ["expiresAt","download"] : op === "extend" ? ["expiresAt"] : [])]);
  const db = storage(store);
  const grant = db.prepare(grantQuery + " WHERE g.id=?").get(id(input["id"])) as Grant | undefined;
  if (!grant) denied();
  const asset = db.prepare(fileQuery + " WHERE token=? AND owner=?").get(grant.token,actor) as Asset | undefined;
  if (!asset) denied();
  if (op === "deny") {
    if (grant.decision === "approved") denied();
    db.prepare("UPDATE privacy_file_grants SET decision='denied' WHERE id=?").run(grant.id);
    return {status:"denied"};
  }
  if (op === "revoke" && grant.share_id) {
    store.governance.revokeControlledShare({share_id:grant.share_id,revoked_by_actor_id:actor});
    return {status:"revoked"};
  }
  const state = inspect(store,grant.reader,grant.token);
  if (op === "approve" && state.status === "pending") {
    issue(store,asset,grant.reader,input,grant.id);
    return {status:"approved"};
  }
  if (state.status !== "available" || !grant.share_id || !grant.expires_at) denied();
  const until = expiry(input["expiresAt"]);
  if (op === "approve" && grant.requested && until === grant.expires_at &&
      (input["download"] ?? false) === !!grant.download) return {status:"approved"};
  if (op !== "extend") denied();
  if (Date.parse(until) < Date.parse(grant.expires_at)) invalid("新截止时间须晚于原截止时间。");
  const now = new Date().toISOString();
  const result = db.prepare(`UPDATE bc_controlled_shares SET expires_at=?,updated_at=?
    WHERE share_id=? AND publisher_actor_id=? AND expires_at=? AND expires_at>?
    AND revoked_at IS NULL AND moderation_status='active'`)
    .run(until,now,grant.share_id,actor,grant.expires_at,now);
  if (!result.changes) denied();
  return {status:"available",expiresAt:until};
}

export function listPrivacyFiles(store: PlatformStore, actor: string) {
  if (store.getActorById(actor)?.kind !== "human") denied();
  const db = storage(store);
  const assets = db.prepare(fileQuery + " WHERE owner=? AND listed=0").all(actor) as unknown as Asset[];
  const rows = assets.flatMap(asset => {
    const grants = db.prepare(grantQuery + " WHERE g.token=?").all(asset.token) as unknown as Grant[];
    const work = asset.work && workById(store,actor,asset.work);
    const changed = asset.work && (!work || digest(work) !== asset.version);
    const states = grants.map(grant => changed ? "revoked" : status(store,asset,grant));
    return grants.map((grant,i) => {
      const reader = store.getActorById(grant.reader);
      const peer = {id:grant.reader,name:reader?.display_name ?? "已失效账号",hue:reader?.avatar_hue ?? 0};
      const active = states[i] === "pending" && !states.includes("available") ? "revoked" : states[i];
      return {grant,item:{id:grant.id,title:asset.title,token:asset.token,peer,status:active,
        expiresAt:grant.expires_at,canDownload:!!asset.downloadable,download:!!grant.download}};
    });
  });
  return {
    grants:rows.filter(({grant}) => grant.share_id).map(({item}) => item),
    requests:rows.filter(({grant}) => grant.requested).map(({grant,item}) =>
      grant.decision === "approved" ? {...item,status:"approved"} : item)
  };
}

// Only the authenticated adapter supplies the principal and Agent flag.
// Authorization, creation and chat delivery commit or roll back together.
export function privacyFiles(store: PlatformStore, actor: string, input: Input, host: Host) {
  if (store.getActorById(actor)?.kind !== "human") denied();
  return store.runAtomicTransaction(() => {
    switch (input["op"]) {
      case "share": return share(store,actor,input,host);
      case "access": return read(store,actor,input);
      case "request": case "download":
        if (host.agent) denied();
        return read(store,actor,input);
      case "approve": case "deny": case "revoke": case "extend":
        if (host.agent) denied();
        return manage(store,actor,input);
      default: return invalid();
    }
  });
}

// Only resolve a file actually sent in the authorized conversation. No access
// request, download or new grant can be issued from a recommendation.
export function sharedPreview(store:PlatformStore,reader:string,token:string) {
  const item=read(store,reader,{op:"access",token});
  if(item.status!=="available" || !("title" in item) || !item.title)return;
  return {title:item.title,text:item.summary??"",public:item.public,
    ...(item.preview?{preview:item.preview}:{}),...(item.image?{image:String(item.image)}:{}),
    ...(item.expiresAt?{expiresAt:item.expiresAt}:{})};
}
