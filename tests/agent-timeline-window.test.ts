import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { expandTimelineRoom } from "../packages/contracts/src/agent-timeline.js";
import { PlatformStore } from "../services/api/src/platform-store.js";
import { planAgentTurn, timelineRequest } from "../services/api/src/agent-routing.js";
import { AgentTimeline, type TimelineRoom } from "../services/api/src/agent-timeline.js";

const main_id = "act_bot_doc_writer";
let store: PlatformStore;
afterEach(() => {
  vi.restoreAllMocks();
  store?.close();
});

function fixture() {
  store = new PlatformStore({dbPath: ":memory:", autoSeed: false});
  const account = (handle: string) =>
    store.registerHumanAccount({handle, display_name: handle, password: randomUUID()}).actor.actor_id;
  const owner = account("page_owner");
  const other = account("another_reader");
  const room = (title: string) => store.createOrGetDirectThread(owner, "doc_helper", {
    title, clientThreadId: randomUUID(),
  }).thread.thread_id;
  const send = (threadId: string, body: string) =>
    store.sendMessage({threadId, senderActorId: owner, body}).message.message_id;
  const call = (input: object, actor = owner) => timelineRequest(store, actor, {main_id, action:"read", ...input});
  const page = (input: object, actor = owner) => call(input, actor) as {
    version: string; rooms: TimelineRoom[]; has_more: boolean; moves: Record<string, string | null>;
  };
  return {owner, other, room, send, call, page};
}

it("limits hydration to recent rooms, rechecks older edits and preserves a full on-demand history", () => {
  const {owner, room, send, page, call} = fixture();
  const ids: string[] = [];
  for (let i=0; i<10; i++) {
    const id = room("个人写作 " + i);
    send(id, "正文 " + i);
    ids.push(id);
  }
  room("空房间");
  const full = page({});
  expect(full.rooms).toHaveLength(10);
  expect(full).not.toHaveProperty("version");
  expect(full).not.toHaveProperty("has_more");
  const hydrate = vi.spyOn(store,"listAgentRoomMessages");
  const first = page({limit: 3});
  expect(hydrate).toHaveBeenCalledTimes(3);
  expect(first.has_more).toBe(true);
  expect(first.rooms).toEqual(full.rooms.slice(0,3));
  const selected = full.rooms.at(-1)?.thread.thread_id;
  if (!selected) throw Error("No older task");
  hydrate.mockClear();
  expect(page({thread_id:selected}).rooms[0]?.thread.thread_id).toEqual(selected);
  expect(hydrate).toHaveBeenCalledExactlyOnceWith({threadId:selected, viewerActorId:owner});
  const message = send(selected, "补充材料");
  store.getDatabaseHandle().prepare("UPDATE im_messages SET updated_at=? WHERE message_id=?")
    .run("2090-01-01T00:00:00.000Z",message);
  const newer = page({limit:3, if_version:first.version});
  expect(newer.rooms[0]?.thread.thread_id).toBe(selected);
  expect(newer.version).not.toBe(first.version);
  expect(page({limit:10, if_version:newer.version}).has_more).toBe(false);
  expect(page({if_version:""}).rooms.map(r => r.thread.thread_id).sort()).toEqual(ids.sort());
  for (const wrong of [0,-1,1.5,101,"1",true,null]) expect(() => call({limit:wrong})).toThrow();
  expect(() => call({if_version:{}})).toThrow();
  expect(() => call({compact:"true"})).toThrow();
});

it("sends one copy of each authorized task and scopes version checks to the viewer and response format", () => {
  const {owner, other, room, send, call, page} = fixture();
  const id = room("私人原文");
  const first = send(id,"交付");
  const task = store.createWorkspaceTask({threadId:id, messageId:first, requestedByActorId:owner,
    assignedBotActorId:main_id, title:"稿件", goal:"起草", status:"delivered",
    artifacts:[{filename:"doc.md",language:"markdown",content:"机密摘要".repeat(500)}]});
  store.sendMessage({threadId:id,senderActorId:owner,taskId:task.task_id,body:"确认收稿"});
  const normal = page({limit:1});
  const compact = page({limit:1, compact:true, if_version:normal.version});
  expect(compact.rooms.map(expandTimelineRoom)).toEqual(normal.rooms);
  expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify(normal).length * 0.7);
  const input = {limit:1,compact:true,if_version:compact.version};
  const delta = call(input);
  expect(delta).toEqual({unchanged:true,version:compact.version});
  expect(JSON.stringify(delta).length).toBeLessThan(128);
  expect(page(input,other).rooms).toEqual([]);
  expect(() => call({...input,thread_id:id},other)).toThrow();
  expect(page({...input,thread_id:id}).rooms).toEqual(normal.rooms);
  expect(page({...input,limit:2}).version).not.toBe(compact.version);
  expect(page({...input,compact:false}).rooms).toEqual(normal.rooms);
});

it("invalidates an unchanged receipt on reactions, classification, retraction, lost membership and main changes", () => {
  const {owner, room, send, page, call} = fixture();
  const id = room("写作");
  const messageId = send(id, "后来撤回的内容");
  const group = store.createGroupThread({creatorActorId:owner,title:"旧稿",
    description:"personal-task-v1",memberHandles:["doc_helper"]}).thread.thread_id;
  send(group,"旧稿标题");
  const read = (if_version = "") => page({limit:8,if_version});
  const first = read();
  store.toggleMessageReaction({messageId,actorId:owner,emoji:"👍"});
  const reacted = read(first.version);
  expect(reacted.version).not.toEqual(first.version);
  expect(reacted.rooms).toBeDefined();
  new AgentTimeline(store,owner,main_id).move(messageId, group);
  const moved = read(reacted.version);
  expect(moved.moves).toEqual({[messageId]:group});
  store.addMembersToThread({actorId:owner,threadId:group,handles:["another_reader"]});
  const left = read(moved.version);
  expect(left.moves).toEqual({});
  expect(JSON.stringify(left)).not.toContain("旧稿标题");
  expect(() => call({thread_id:group})).toThrow();
  store.retractMessage({messageId,actorId:owner});
  const recalled = read(left.version);
  expect(recalled.rooms).toBeDefined();
  expect(JSON.stringify(recalled)).not.toContain("后来撤回的内容");
  const bot = store.createBotActor({ownerActorId:owner,handle:"new_writer",displayName:"编辑",
    botEngine:"local_oar",oarRuntimeFamily:"codex"});
  store.inbox.enable();
  store.openDraftAgent(owner,bot.actor_id);
  expect(() => read(recalled.version)).toThrow();
});

it("does not hydrate unrelated histories for a greeting or a new draft, but checks explicit selections", () => {
  const {owner, room, send} = fixture();
  send(room("旧稿"),"这条消息不需要被读取");
  const dm = store.createOrGetDirectThread(owner,"doc_helper").thread.thread_id;
  const main = store.projectReviews.main(owner);
  if (!main) throw Error("Expected a main agent");
  const hydrate = vi.spyOn(store, "listAgentRoomMessages");
  const turn = (body:string, extra = {}) => planAgentTurn(store,owner,main,{
    client_message_id:randomUUID(), body, ...extra,
  },dm);
  expect(turn("你好")).toMatchObject({kind:"chat",thread_id:dm});
  expect(turn("写一封面试邀请")).toMatchObject({kind:"draft"});
  expect(hydrate).not.toHaveBeenCalled();
  expect(() => turn("你好",{confirm_thread_id:"unavailable"})).toThrow();
  expect(hydrate).toHaveBeenCalled();
});
