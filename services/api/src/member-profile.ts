import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import type { PlatformStore } from "./platform-store.js";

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
  const hidden=input["hidden"],works=input["works"],face=input["face"],records=input["records"];
  if(!Array.isArray(hidden)||!Array.isArray(works)||works.length>100||!Array.isArray(records)||
    typeof face!=="number"||!Number.isInteger(face)||face<0||face>20)invalid();
  const values=Object.fromEntries(optional.map(key=>[key,text(input[key],300)]));
  return {...values,hidden:optional.filter(k=>hidden.includes(k)),works:works.map(work),face,
    name:text(input["name"],32),records:records.map((id:unknown)=>text(id,128))};
}
type Profile=ReturnType<typeof clean>;
export function memberProfile(store:PlatformStore,viewer:string,id:string,update?:Record<string,unknown>){
  const db=store.getDatabaseHandle();
  const actor=store.getActorById(id);
  if(actor?.kind!=="human"||store.isBlockedEitherDirection(viewer,id)|| (update && viewer!==id)){
    throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"无法查看该主页。");
  }
  db.exec(`CREATE TABLE IF NOT EXISTS actor_portfolios (
    actor TEXT PRIMARY KEY, revision INTEGER NOT NULL, data TEXT NOT NULL)`);
  if(update){
    const data=JSON.stringify(clean(update));
    const expected=update["revision"];
    if(typeof expected!=="number" || data.length>4000000)invalid();
    const result=expected===0
      ? db.prepare("INSERT INTO actor_portfolios(actor,revision,data) VALUES(?,1,?) ON CONFLICT DO NOTHING").run(id,data)
      : db.prepare("UPDATE actor_portfolios SET revision=revision+1,data=? WHERE actor=? AND revision=?").run(data,id,expected);
    if(!result.changes)throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION,409,"资料已更新，请刷新后再试。");
  }
  const row=db.prepare("SELECT data,revision FROM actor_portfolios WHERE actor=?").get(id);
  const profile:Profile=row?JSON.parse(String(row["data"])):clean({hidden:optional,works:[],records:[],face:0});
  const own=viewer===id;
  const visible=Object.fromEntries(optional.map(key=>[key,!own&&profile.hidden.includes(key)?"":(profile as Record<string,unknown>)[key]]));
  // Only show signed, completed deliveries. Never disclose match parties
  // from an anonymous recommendation or infer collaboration from a chat.
  const collaborations=db.prepare(`SELECT id,skill,contribution,completed FROM br_attestations
    WHERE subject=? ORDER BY completed DESC`).all(id).filter(r=>own||profile.records.includes(String(r["id"])))
    .map(r=>({id:r["id"],title:r["skill"],contribution:r["contribution"],date:String(r["completed"]).slice(0,10),
      shared:profile.records.includes(String(r["id"]))}));
  return {...visible,name:profile.name,face:profile.face,works:profile.works.filter(w=>own||w.shared),collaborations,
    ...(own?{revision:row?.["revision"]??0,hidden:profile.hidden,records:profile.records}:{})};
}
