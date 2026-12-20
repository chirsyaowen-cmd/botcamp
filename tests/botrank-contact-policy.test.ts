import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { botRankFor } from "../services/api/src/botrank/service.js";

let gateway: BotCampApiGateway;
afterEach(()=>gateway?.close());

function setup() {
  gateway=new BotCampApiGateway({
    platformDbPath:":memory:",autoSeedPlatform:false,allowDevImpersonation:false,defaultBrowserPrincipalId:null,
  });
  const store=gateway.platformStore;
  store.inbox.enable();
  const service=botRankFor(store);
  function user(handle:string) {
    const {actor,session_token}=store.registerHumanAccount({handle,display_name:handle,password:randomUUID()+"Aa!"});
    const current=()=>store.resolveActorBySessionToken(session_token)?.actor_id===actor.actor_id;
    const call=(body:object,delegated=false)=>service.request(actor.actor_id,body,current,delegated);
    const pause=(op:"pause"|"resume")=>call({kind:"introductions",op,confirmed:true,clientId:randomUUID()});
    const publish=async(summary:string,options:object={},settings:object={})=>{
      const {draftId}=await call({kind:"preview",text:summary,domain:"custom",role:"buddy",...options});
      return call({kind:"publish",draftId,summary,alias:handle,disclosed:[],confirmed:true,...settings});
    };
    const talk=async(matchId:string,action:object,agent=false)=>{
      const result=await call({kind:"negotiate",action,matchId,confirmed:true},agent);
      if (!result.negotiation)throw Error("Missing negotiation");
      return result.negotiation;
    };
    return {call,pause,publish,talk};
  }
  return {a:user("first_contact"),b:user("second_contact"),db:service.db};
}

it("keeps discovery passive during and after a pause and rejects queued clarification on either side",async()=>{
  const {a,b,db}=setup();
  await a.publish("Can explain onboarding");
  await a.pause("pause");
  const query={constraints:[{op:"eq",field:"experience",value:"active"}]};
  const published=await b.publish("Seeking onboarding advice",query,{autonomy:"clarify"});
  const card=published.cards[0];
  if(!card) throw Error("Discovery should stay active");
  expect(card.status).toBe("UNKNOWN");
  const ask={kind:"ask",matchId:card.matchId,contactToken:card.contactToken,confirmed:true};
  for(const agent of [false,true]){
    expect((await b.call({kind:"list"},agent)).cards[0]?.matchId).toBe(card.matchId);
    await expect(b.call(ask,agent)).rejects.toMatchObject({httpStatus:403});
  }
  await a.pause("resume");
  const fresh=(await b.call({kind:"list"},true)).cards[0];
  expect(fresh?.contactToken).toBeTruthy();
  expect(fresh?.contactToken).not.toBe(card.contactToken);
  await expect(b.call(ask,true)).rejects.toMatchObject({httpStatus:409});
  expect(db.prepare("SELECT 1 FROM br_questions").get()).toBeUndefined();
  await b.call({...ask,contactToken:fresh?.contactToken},true);
  expect(db.prepare("SELECT 1 FROM br_questions").all()).toHaveLength(1);
});

const qualified={fields:{skill:"onboarding"},constraints:[{op:"eq",field:"skill",value:"onboarding"}]};
const policy={alternatives:[{scope:"Would a short call work?"}]};
it("invalidates delegated alternatives and pinned versions without disabling discovery",async()=>{
  const {a,b}=setup();
  await a.publish("Current practice",qualified);
  const {cards}=await b.publish("Compare practices",qualified,{autonomy:"propose"});
  const match=cards[0]?.matchId;
  if(!match)throw Error("No match");
  await b.talk(match,{op:"open"});
  const queued=await b.talk(match,{op:"policy",policy,version:1});
  const attempt={op:"delegate",version:queued.version};
  await a.pause("pause");
  await expect(b.talk(match,attempt,true)).rejects.toMatchObject({httpStatus:403});
  await expect(b.talk(match,{op:"open"})).rejects.toMatchObject({httpStatus:403});
  expect((await b.call({kind:"list"})).cards[0]?.matchId).toBe(match);
  await a.pause("resume");
  await expect(b.talk(match,attempt,true)).rejects.toMatchObject({httpStatus:409});
  const fresh=await b.talk(match,{op:"view"});
  expect(fresh.myPolicy?.alternatives).toBeUndefined();
  expect(fresh.rounds).toHaveLength(0);
  await expect(b.talk(match,{op:"delegate",version:fresh.version},true)).rejects.toMatchObject({httpStatus:403});
  const approved=await b.talk(match,{op:"policy",policy,version:fresh.version});
  const sent=await b.talk(match,{op:"delegate",version:approved.version},true);
  expect(sent.rounds[0]?.source).toBe("agent");
});

const grant={topic:"Community launch",available:true,willing:true,prechat:true,autoGroup:false};
it("persists human control, limits the Agent to currently permitted conversations and scopes revocation",async()=>{
  const {a,b}=setup();
  for (const topic of [grant.topic,"International growth"]){
    const settings={introduction:{...grant,topic},autonomy:"propose"};
    await a.publish("Discuss "+topic,{},settings);
    await b.publish("Can share experiences with "+topic,{},settings);
  }
  const {introductions}=await a.call({kind:"introductions",op:"list"});
  const first=introductions?.records.find(r=>r.reason.includes(grant.topic));
  const other=introductions?.records.find(r=>!r.reason.includes(grant.topic));
  if(!first || !other)throw Error("Expected two independent opportunities");
  const id=first.matchId,view={op:"view"};
  const start=await a.talk(id,view);
  expect(start.rounds).toHaveLength(2);
  const human=await a.talk(id,{op:"offer",formal:false,version:start.version,proposals:[{scope:"I can speak now."}]});
  expect(human.takenOver).toBe(true);
  expect((await a.talk(id,view)).takenOver).toBe(true);
  expect((await b.talk(id,view)).takenOver).toBeUndefined();
  const reply=await b.talk(id,{op:"offer",formal:false,version:human.version,proposals:[{scope:"Good to meet you."}]});
  const approved=await a.talk(id,{op:"policy",policy,version:reply.version});
  await expect(a.talk(id,{op:"delegate",version:approved.version},true)).rejects.toMatchObject({httpStatus:403});
  await expect(a.talk(id,{op:"handback",version:approved.version},true)).rejects.toMatchObject({httpStatus:403});
  const handed=await a.talk(id,{op:"handback",version:approved.version});
  expect(handed.takenOver).toBeUndefined();
  expect((await a.talk(id,{op:"delegate",version:handed.version},true)).rounds.at(-1)?.source).toBe("agent");
  const untouched=await a.talk(other.matchId,view);
  await a.call({kind:"introductions",op:"grant",intentId:first.intentId,
    grant:{...grant,prechat:false},revision:1,confirmed:true});
  const current=await a.talk(id,view);
  expect(current.rounds).toHaveLength(5);
  await expect(a.talk(id,{op:"policy",policy,version:current.version})).rejects.toMatchObject({httpStatus:403});
  await expect(b.talk(id,{op:"handback",version:current.version})).rejects.toMatchObject({httpStatus:403});
  expect(await a.talk(other.matchId,view)).toEqual(untouched);
});
