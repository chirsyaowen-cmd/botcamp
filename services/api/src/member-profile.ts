import { saveVisitorAccess } from "./visitor-target.js";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import { ownerRecords } from "./collaboration-records.js";
import type { PlatformStore } from "./platform-store.js";
import { privateWorkLinks } from "./private-history.js";

const optional = ["doing","seek","education","career","experience"];
function invalid():never {
  throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED,400,"请检查作品、资料或可见范围。");
}
function text(field:unknown,max:number) {
  if(field===undefined)return "";
  if(typeof field!=="string"||field.length>max)invalid();
  return field.trim();
}
function work(input:unknown) {
  if(!input || typeof input!=="object")invalid();
  const row=input as Record<string,unknown>;
  const id=text(row["id"],128),title=text(row["title"],100),summary=text(row["summary"],2000);
  const url=text(row["url"],2048),file=text(row["file"],1400000),filename=text(row["filename"],255);
  if(!/^[a-z0-9_-]{8,128}$/i.test(id)||!title || !summary ||
    (url && !/^https?:\/\//i.test(url)) || (file && !/^data:(?:image\/(?:png|jpeg|webp)|application\/(?:pdf|octet-stream)|text\/(?:plain|markdown));base64,[a-zA-Z0-9+/]+=*$/u.test(file)))invalid();
  return {id,title,summary,url,file,filename,image:file.startsWith("data:image/"),shared:row["shared"]===true};
}
function clean(input:Record<string,unknown>) {
  const hidden=input["hidden"],works=input["works"],face=input["face"];
  if(!Array.isArray(hidden)||!Array.isArray(works)||works.length>100||
    typeof face!=="number"||!Number.isInteger(face)||face<0||face>20)invalid();
  const values=Object.fromEntries(optional.map(key=>[key,text(input[key],300)]));
  return {...values,hidden:optional.filter(k=>hidden.includes(k)),works:works.map(work),face,
    name:text(input["name"],32)};
}
type Profile=ReturnType<typeof clean>;

function saveLinks(store:PlatformStore, owner:string, works:Profile["works"], input:Record<string,unknown>[]) {
  const links=privateWorkLinks(store.getDatabaseHandle(),owner);
  const unique = (id:string) => works.filter(w=>w.id===id).length===1;
  for (const [record,id] of links) if(!unique(id)) links.delete(record);
  let allowed:Set<string>|undefined;
  for (const [index,item] of input.entries()) {
    // Old clients submit a complete portfolio without link metadata.
    if(item.collaborationId===undefined) continue;
    const id=works[index]?.id;
    if(!id || !unique(id))invalid();
    const record=text(item.collaborationId,256);
    for (const [key,value] of links) if(value===id) links.delete(key);
    if(!record) continue;
    allowed ??= new Set(ownerRecords(store,owner).map(r=>r.id));
    if(!allowed.has(record)) {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"当前无法关联这条协作记录。");
    }
    links.set(record,id);
  }
  return [...links];
}

export function memberProfile(store:PlatformStore,viewer:string,id:string,update?:Record<string,unknown>){
  const db=store.getDatabaseHandle();
  const actor=store.getActorById(id);
  if(actor?.kind!=="human"||store.isBlockedEitherDirection(viewer,id)|| (update && viewer!==id)){
    throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"无法查看该主页。");
  }
  db.exec(`CREATE TABLE IF NOT EXISTS actor_portfolios (
    actor TEXT PRIMARY KEY, revision INTEGER NOT NULL, data TEXT NOT NULL)`);
  if(update)store.runAtomicTransaction(()=>{
    const next=clean(update);
    const privateLinks=saveLinks(store,id,next.works,update.works as Record<string,unknown>[]);
    saveVisitorAccess(store,id,update,next.works,next.hidden.includes("experience") ? "" : String(update.experience ?? "").trim());
    const data=JSON.stringify({...next,privateLinks});
    const expected=update["revision"];
    if(typeof expected!=="number" || data.length>4000000)invalid();
    const result=expected===0
      ? db.prepare("INSERT INTO actor_portfolios(actor,revision,data) VALUES(?,1,?) ON CONFLICT DO NOTHING").run(id,data)
      : db.prepare("UPDATE actor_portfolios SET revision=revision+1,data=? WHERE actor=? AND revision=?").run(data,id,expected);
    if(!result.changes)throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION,409,"资料已更新，请刷新后再试。");
  });
  const row=db.prepare("SELECT data,revision FROM actor_portfolios WHERE actor=?").get(id);
  const profile:Profile=row?JSON.parse(String(row["data"])):clean({hidden:optional,works:[],records:[],face:0});
  const own=viewer===id;
  const visible=Object.fromEntries(optional.map(key=>[key,!own&&profile.hidden.includes(key)?"":(profile as Record<string,unknown>)[key]]));
  // Re-project even persisted rows. Old records/shared settings and any
  // private metadata attached to a work are never a disclosure grant.
  const works=profile.works.filter(w=>own||w.shared===true).map(work);
  return {...visible,name:profile.name,face:profile.face,works,collaborations:[],
    ...(own?{revision:row?.["revision"]??0,hidden:profile.hidden,records:[]}: {})};
}
