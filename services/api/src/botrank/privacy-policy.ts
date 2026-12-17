import type { DatabaseSync } from "node:sqlite";
import type { RankPrivacy } from "@botcamp/contracts";
import { clean, invalid } from "../circle-rules.js";
import { unavailable } from "./store.js";

export function currentIdentity(db:DatabaseSync,owner:string) {
  const row=db.prepare("SELECT display_name,avatar_hue FROM platform_actors WHERE actor_id=? AND kind='human'").get(owner);
  if(!row)unavailable();
  return {id:owner,name:String(row.display_name),hue:Number(row.avatar_hue)};
}

export function validatePrivacy(raw:unknown):RankPrivacy {
  const policy=raw as Partial<RankPrivacy>;
  if(!policy || typeof policy!=="object" || Array.isArray(policy) ||
     typeof policy.chat!=="boolean" || typeof policy.group!=="boolean" ||
     Object.keys(policy).some(k=>!["chat","group","project","ceiling","notes"].includes(k))) {
    invalid("请分别核对预聊与建群授权。");
  }
  const project=clean(policy.project,120,"项目名",true);
  const ceiling=clean(policy.ceiling,80,"预算上限",true);
  const notes=clean(policy.notes,500,"私人交代",true);
  return {chat:policy.chat,group:policy.group,project,ceiling,notes};
}

/** Called in the publication transaction. Keep private instructions out of
 * structured intent, ranking features, duplicate keys and the search index. */
export function savePrivacy(db:DatabaseSync,intent:string,input:RankPrivacy) {
  const policy=validatePrivacy(input);
  db.prepare("INSERT INTO br_privacy(intent,chat,auto_group,project,ceiling,notes) VALUES(?,?,?,?,?,?)")
    .run(intent,Number(policy.chat),Number(policy.group),policy.project,policy.ceiling,policy.notes);
}
