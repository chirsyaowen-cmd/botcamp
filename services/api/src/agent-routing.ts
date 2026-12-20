import { createHash } from "node:crypto";
import { API_ERROR_CODES, BotCampApiError, compactTimelineRoom, draftSelection } from "@botcamp/contracts";
import type { PlatformStore, PublicActorView } from "./platform-store.js";
import { AgentTimeline, type TimelineRoom } from "./agent-timeline.js";
import { timelineCheckpoint } from "./storage/timeline-checkpoint.js";
import { resolveAgentIntent } from "./agent-intent.js";

type Input = Record<string, unknown>;
type Route = {
  kind: "draft" | "discussion" | "continue" | "chat" | "materials" | "legacy";
  thread_id: string;
  expected_draft_task_id?: string;
  reply_to_message_id?: string;
  draft_source?: Input;
};
function forbidden(): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,403,"请核对私人任务和当前主 Agent。");
}

export function timelineRequest(store:PlatformStore,owner:string,input:Input){
  const main=store.projectReviews.main(owner);
  if(!main || input["main_id"]!==main.actor_id)forbidden();
  const service=new AgentTimeline(store,owner,main.actor_id);
  const thread=input["thread_id"];
  const message=input["message_id"];
  if(input["action"]==="move" && typeof message==="string" && (typeof thread==="string" || thread===null)){
    service.move(message,thread);
    return {ok:true};
  }
  if(input["action"]!=="read")forbidden();
  if (thread === undefined) {
    const {limit, if_version, compact} = input;
    if ((limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 100)) ||
        (if_version !== undefined && (typeof if_version !== "string" || if_version.length > 128)) ||
        (compact !== undefined && typeof compact !== "boolean")) {
      throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED,400,"请核对任务数量和时间线版本。");
    }
    const has_confirmed_schedule = store.managedSchedules.hasConfirmed(owner);
    if (limit === undefined && if_version === undefined && !compact) return {...service.read(),has_confirmed_schedule};
    const scope = JSON.stringify([owner,main.actor_id,limit,!!compact,has_confirmed_schedule]);
    const checkpoint = timelineCheckpoint(store.getDatabaseHandle(), scope, if_version);
    if (if_version && checkpoint?.unchanged) return {unchanged:true, version:if_version};
    const page = service.page(limit);
    const view = {...page, rooms: compact ? page.rooms.map(compactTimelineRoom) : page.rooms, has_confirmed_schedule};
    // Validate the actual authorized projection, not just a thread timestamp.
    // A retracted reference, expired approval or changed reaction can leave it untouched.
    const version = createHash("sha256").update(scope).update(JSON.stringify(view)).digest("hex");
    // Time-limited approvals, notices and external references require a fresh
    // projection even if the underlying SQLite database has not been written.
    if (checkpoint && page.rooms.every(room => room.messages.every(m =>
      !m.review_consent && !m.review_target && !m.suggestion && !m.recovery &&
      !m.forwarded_message && !m.forwarded_post && !m.message_id.startsWith("msg_notice_")
    ))) checkpoint.remember(version);
    return version === if_version ? {unchanged:true, version} : {...view, version};
  }
  const room = service.readTask(thread);
  // A single-room delegation cannot follow links to another private context.
  const messages=room.messages.map(message=>({...message, forwarded_message:null, forwarded_post:null}));
  return {rooms:[{...room,messages}],moves:{}};
}

// The router sees the owner's index. Only the chosen room and one authenticated
// source are passed to the existing message/revision pipeline.
export function planAgentTurn(store:PlatformStore,owner:string,main:PublicActorView,
  input:Input,dm:string):Route|{kind:"clarify";body:string;candidates:readonly string[]} {
  const index=new AgentTimeline(store,owner,main.actor_id);
  const client=String(input["client_message_id"]).trim();
  const body=String(input["body"]).trim();
  const files=input["attachments"];
  const replay=index.recall(client,input) as Route|null;
  const check=(route:Route)=>{
    const room=store.getThreadSummaryForActor(route.thread_id,owner);
    if(route.kind==="legacy"){
      if(room.thread_kind!=="group" || !room.members.some(m=>m.actor_id===main.actor_id))forbidden();
      index.readTask(room.thread_id);
    }else if(room.thread_kind!=="direct" || room.peer_actor?.actor_id!==main.actor_id ||
        (route.kind==="chat"?room.thread_id!==dm:!room.is_agent_task))forbidden();
    if(files!==undefined)index.checkUploads(files,route.thread_id);
    return route;
  };
  if(replay)return check(replay);
  // New drafts and ordinary chat don't need to load historical messages.
  // Confirmed selections always validate the chosen room, even for a new turn.
  const confirmed=input["confirm_thread_id"];
  let candidates: TimelineRoom[] = [];
  const search = () => {
    const {rooms,moves}=index.read();
    candidates=confirmed===undefined?rooms:rooms.filter(r=>r.thread.thread_id===confirmed);
    if(confirmed!==undefined&&candidates.length!==1)forbidden();
    // A correction changes matching only. Execution keeps the original room.
    const labels=Object.entries(moves).flatMap(([id,target])=>{
      if(!target)return [];
      const message=store.getMessageByIdForViewer(id,owner);
      return message?.sender.actor_id===owner?[{target,message}]:[];
    });
    return candidates.map(room=>({
      ...room,
      messages:[...room.messages.filter(m=>!Object.hasOwn(moves,m.message_id)),
        ...labels.filter(l=>l.target===room.thread.thread_id).map(l=>l.message)]
        .sort((a,b)=>a.created_at.localeCompare(b.created_at)),
    }));
  };
  const intent=resolveAgentIntent(body,confirmed === undefined ? search : search(),Array.isArray(files)&&files.length>0);
  if(intent.kind==="clarify")return intent;
  if(intent.kind==="chat")return check({kind:"chat",thread_id:dm});
  if(intent.kind==="materials")return check(intent);
  if(intent.kind!=="continue"){
    const thread_id=intent.thread_id??store.createOrGetDirectThread(owner,main.handle,{
      clientThreadId:client,title:intent.title.slice(0,80),
    }).thread.thread_id;
    return check({kind:intent.kind,thread_id});
  }
  const room=candidates.find(r=>r.thread.thread_id===intent.thread_id);
  if(!room)forbidden();
  const thread_id=room.thread.thread_id;
  const task=room.draft;
  const ask=(body:string)=>({kind:"clarify" as const,body,candidates:[thread_id]});
  if(!task)return ask("这件事还没有可修改的稿件，请确认要用哪一份原稿。");
  if(task.assigned_bot.actor_id!==main.actor_id||task.requested_by.actor_id!==owner||task.source_project_dir)forbidden();
  if(draftSelection(body))return check({kind:"continue",thread_id,expected_draft_task_id:task.task_id});
  const revision=intent.revision??task.revision;
  const source=task.revision_history?.find(s=>s.revision===revision)??(revision===task.revision?task:null);
  const artifact=source?.artifacts[0];
  if(!artifact||!source||source.artifacts.length!==1||!artifact.content.trim())
    return ask("没有找到唯一可用的原稿，请确认稿件和版本。");
  const draft_source={task_id:task.task_id,artifact_id:artifact.artifact_id,revision,expected_revision:task.revision};
  if(room.thread.thread_kind==="group")return check({kind:"legacy",thread_id,draft_source});
  const deliveries=room.messages.filter(m=>m.task_card?.task_id===task.task_id&&m.sender.actor_id===main.actor_id&&
    m.draft_activity?.revision===revision&&m.streaming_state==="final"&&!m.edited_at&&!m.is_retracted&&
    m.draft_activity.contributors.some(c=>c.actor_id===main.actor_id&&(c.role==="draft"||c.role==="revision")));
  const receipt=deliveries[0];
  if(!receipt||deliveries.length!==1)return ask("无法确认这版稿件的交付记录，请从最近在做选择原稿。");
  return check({kind:"continue",thread_id,reply_to_message_id:receipt.message_id,draft_source});
}
