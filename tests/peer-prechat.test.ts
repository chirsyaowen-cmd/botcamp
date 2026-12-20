import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { peerTopics } from "../packages/contracts/src/index.js";
import { prechats } from "../services/api/src/botrank/prechat.js";
import { initGrants, peerConsent, peerFirst } from "../services/api/src/botrank/prechat-grant.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { PlatformStore } from "../services/api/src/platform-store.js";
import { privacyRequest } from "../services/api/src/privacy.js";

let store:PlatformStore;
afterEach(()=>{
  store?.close();
  vi.useRealTimers();
});

const privacy={chat:true,group:false,project:"代号雨燕",ceiling:"9700",notes:"绝密批注"};
const intro="想认识几位做地图标记的人，聊聊大家最近在试什么";
const reply="我在做户外地图，想一起交流路线标记";
const facts={experiments:"尝试动态标记后，认错岔路的人减少了。",challenges:"雨天定位不准",discussion:"徒步导航"};
const grant={autonomy:"clarify",privacy,prechat:{topics:peerTopics,facts:{}}};

function setup() {
  vi.useFakeTimers({toFake:["Date"]});
  store=new PlatformStore({dbPath:":memory:",autoSeed:false});
  store.inbox.enable();
  const service=botRankFor(store);
  function account(handle:string) {
    const owner=store.registerHumanAccount({handle,display_name:handle,password:randomUUID()+"Az!"}).actor.actor_id;
    const send=(action:object,delegated=false)=>service.request(owner,action,()=>true,delegated);
    const chats=async()=>(await send({kind:"prechat",op:"list"})).preChats??[];
    const chat=async()=>{
      const [item]=await chats();
      if (!item) throw Error("Missing chat");
      return item;
    };
    async function publish(summary:string,options:object={}) {
      const {draftId}=await send({kind:"preview",role:"buddy",domain:"custom",text:summary});
      const view=await send({kind:"publish",draftId,disclosed:[],summary,confirmed:true,...grant,...options});
      if(!view.intentId)throw Error("Missing listing");
      return view.intentId;
    }
    async function write(op:"say"|"guide",text:string) {
      const {matchId,version}=await chat();
      return send({kind:"prechat",op,text,matchId,version,clientId:randomUUID(),confirmed:true});
    }
    return {owner,send,publish,chat,chats,write};
  }
  const tick=async()=>{
    vi.setSystemTime(Date.now()+30_000);
    await Promise.all([prechats(store).tick(),prechats(store).tick()]);
  };
  return {a:account("peer_maps_a"),b:account("peer_maps_b"),c:account("peer_maps_c"),tick,db:service.db};
}

it("migrates pre-existing permission rows without opting their owners into peer conversations",()=>{
  const db=new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE br_prechat_grants(intent TEXT PRIMARY KEY,version INTEGER,agent TEXT,autonomy TEXT,grant_json TEXT);
      INSERT INTO br_prechat_grants VALUES('old',2,'act_bot_doc_writer','clarify','{"topics":["schedule"],"facts":{}}')`);
    initGrants(db);
    initGrants(db);
    expect(peerFirst(db,"old")).toBe(false);
    expect(peerConsent(db,"old")).toBe(false);
    expect(db.prepare("SELECT * FROM br_prechat_grants").get()).toMatchObject({engine:"builtin",version:2});
  } finally {db.close();}
});

it("rejects mixed permissions and hidden disclosures without publishing or changing the old consent",async()=>{
  const {a,db}=setup();
  for(const options of [
    {prechat:{topics:["challenges","budget"],facts:{}}},
    {prechat:{topics:["experiments"],facts:{discussion:"愿意交流"}}},
    {prechat:{topics:peerTopics,facts:{discussion:"请给我报价"}}},
    {prechat:{topics:peerTopics,facts:{experiments:"我方确认合作"}}},
    {autonomy:"propose"}, {privacy:{...privacy,group:true}},
  ])await expect(a.publish(intro,options)).rejects.toMatchObject({httpStatus:expect.any(Number)});
  expect(db.prepare("SELECT 1 FROM br_intents WHERE status='active'").get()).toBeUndefined();
  const intentId=await a.publish(intro);
  const update={kind:"prechatGrant",intentId,version:1,previousRevision:1,confirmed:true,...grant};
  await expect(a.send({...update,prechat:{topics:["scope"],facts:{}}})).rejects.toMatchObject({httpStatus:403});
  await expect(a.send(update,true)).rejects.toMatchObject({httpStatus:403});
  expect((await a.send({kind:"list"})).intents[0]).toMatchObject({grantVersion:1,prechat:grant.prechat});
});

it("asks only once with both permissions, filters private guidance and disables other outreach channels",async()=>{
  const {a,b,c,tick,db}=setup();
  await a.publish(intro);
  await c.publish("想认识几位做烘焙的人，聊聊大家最近在试什么");
  const intentId=await b.publish(reply,{prechat:{topics:peerTopics,facts}});
  expect(await c.chats()).toEqual([]);
  const {matchId}=await a.chat();
  const status={kind:"prechat",op:"status",matchId};
  await expect(c.send(status)).rejects.toMatchObject({httpStatus:403});
  await expect(a.send({kind:"ask",matchId,confirmed:true})).rejects.toMatchObject({httpStatus:403});
  expect(()=>privacyRequest(store,a.owner,{op:"ask",matchId,confirmed:true})).toThrow();
  await b.write("guide","不要透露难题。内部名称白桦");
  await tick();
  await tick();
  await tick();
  const {messages,guidance}=await a.chat();
  expect(guidance).toEqual([]);
  expect(messages).toMatchObject([
    {mine:true,source:"agent",text:expect.stringMatching(/最近试过什么.*难题.*话题/u)},
    {mine:false,source:"agent",text:expect.stringContaining(facts.experiments)},
  ]);
  expect(messages[1]?.text).toContain(facts.discussion);
  expect(JSON.stringify(await a.chat())).not.toMatch(/难题：|雨天定位|雨燕|9700|绝密|白桦/u);
  expect((await a.send(status,true)).prechatStatus).toMatchObject({rounds:2});
  const revoke={kind:"prechatGrant",intentId,confirmed:true,version:1,autonomy:"none"};
  await b.send(revoke);
  expect(peerFirst(db,intentId)).toBe(true);
  expect(peerConsent(db,intentId)).toBe(false);
  expect((await b.send({kind:"list"})).intents[0]).toMatchObject({intentId,peerFirst:true,autonomy:"none"});
  await expect(a.send(status,true)).rejects.toMatchObject({httpStatus:403});
  expect((await a.chat()).messages).toHaveLength(1);
  await b.send({kind:"prechatGrant",intentId,version:2,confirmed:true,previousRevision:2,...grant});
  await tick();
  expect((await a.chat()).messages).toHaveLength(1);
  expect(db.prepare("SELECT * FROM br_prechat_messages").all()).toHaveLength(2);
});

it("waits for a later human reply without generating a follow-up or attributing it to the Agent",async()=>{
  const {a,b,tick,db}=setup();
  const inbox=()=>db.prepare("SELECT message_id FROM im_messages ORDER BY message_id").all();
  const baseline=inbox();
  await a.publish(intro);
  await b.publish(reply);
  await tick();
  await tick();
  await tick();
  const {messages,matchId}=await a.chat();
  expect(messages).toHaveLength(1);
  const [reader,speaker]=messages[0]?.mine?[a,b]:[b,a];
  expect((await reader.send({kind:"list"})).cards).toEqual([]);
  expect(inbox()).toEqual(baseline);
  await speaker.write("say",facts.experiments);
  await tick();
  expect((await reader.chat()).messages).toMatchObject([
    {mine:true,source:"agent"},{mine:false,source:"human",text:facts.experiments},
  ]);
  expect((await reader.send({kind:"list"})).cards).toMatchObject([{matchId}]);
  const evidence=(await reader.send({kind:"evidence",matchId})).evidence;
  expect(evidence?.sources).toContainEqual(expect.objectContaining({condition:"discovery",speaker:"human"}));
});

it.each(["revoke","retract","takeover","pause","block","expire"])("fences a scheduled reply on %s",async op=>{
  const {a,b,tick,db}=setup();
  const id=await b.publish(reply,{prechat:{topics:peerTopics,facts}});
  await a.publish(intro);
  await tick();
  const {matchId,version,messages,expiresAt}=await a.chat();
  expect(messages).toHaveLength(1);
  if(op==="revoke")await b.send({kind:"prechatGrant",intentId:id,confirmed:true,version:1,autonomy:"none"});
  if(op==="retract")await a.send({kind:"prechat",op:"retract",matchId,version,messageId:messages[0]?.messageId,
    clientId:randomUUID(),confirmed:true});
  if(op==="takeover"){
    await b.write("say","这次我自己聊");
    await expect(b.send({kind:"prechat",op:"status",matchId},true)).rejects.toMatchObject({httpStatus:403});
  }
  if(op==="pause")await b.send({kind:"introductions",op:"pause",confirmed:true,clientId:randomUUID()});
  if(op==="block")store.governance.blockActor({blocker_actor_id:b.owner,blocked_actor_id:a.owner});
  if(op==="expire")vi.setSystemTime(expiresAt+1);
  await tick();
  await tick();
  expect(db.prepare("SELECT * FROM br_prechat_messages WHERE source='agent'").all()).toHaveLength(1);
  expect(db.prepare("SELECT 1 FROM br_intro_pairs").get()).toBeUndefined();
  expect(db.prepare("SELECT 1 FROM im_notice_items WHERE kind='match'").get()).toBeUndefined();
  expect(JSON.stringify(await a.chats())).not.toContain(facts.experiments);
});
