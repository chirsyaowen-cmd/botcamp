import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import type { RankView } from "../packages/contracts/src/index.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { getGrant } from "../services/api/src/botrank/prechat-grant.js";

let gateway: BotCampApiGateway;
afterEach(() => gateway.close());
const demand = "想找周六有空的剪辑师，一起剪一条短片";
const supply = "我是视频剪辑师，承接短片剪辑，报价 2500 元";
const details = {
  topics: ["schedule", "scope", "budget"],
  facts: { schedule: "周六上午", scope: "剪辑一条短片", budget: "预算 2000 元" },
  alternatives: ["字幕另谈"],
};
const grant = { autonomy: "propose", prechat: details };

function setup() {
  gateway = new BotCampApiGateway({
    platformDbPath: ":memory:", cleanWorkspaceBootstrap: true, autoSeedPlatform: true,
    defaultBrowserPrincipalId: null, allowDevImpersonation: false, maintenanceIntervalMs: 3_600_000,
  });
  const store = gateway.platformStore;
  store.inbox.enable();
  const account = (handle: string) => {
    const { actor, session_token } = store.registerHumanAccount({ handle, display_name: handle, password: randomUUID() });
    async function api<T>(path: string, body: object, status = 200) {
      const res = await gateway.dispatch({ method: "POST", path: "/v1/platform/" + path, body,
        headers: { authorization: "Bearer " + session_token } });
      expect(res.status, JSON.stringify(res.body).slice(0, 200)).toBe(status);
      return res.body as T;
    }
    const rank = (body: object, status?: number, delegated = false) =>
      api<RankView>(delegated ? "botrank/assistant" : "botrank", body, status);
    const publish = async (text: string, extra: object = {}, previousId?: string) => {
      const { draftId } = await rank({ kind: "preview", text, previousId });
      return rank({ kind: "publish", draftId, alias: handle, summary: text, confirmed: true, disclosed: [], ...extra });
    };
    return { rank, publish, api, id: actor.actor_id };
  };
  return { store, db: store.getDatabaseHandle(), a: account("film_owner"), b: account("film_editor") };
}

it("uses the main agent selected by the owner and never promotes legacy listing permissions", async () => {
  const { a, b, db, store } = setup();
  const listing = await a.publish(demand, grant);
  const id = listing.intentId;
  if (!id) throw Error("Missing listing");
  const selected = store.projectReviews.main(a.id)?.actor_id;
  expect(selected).toBeTruthy();
  expect(getGrant(db, id)).toEqual({ version: 1, agentId: selected, ...grant });
  expect(listing.intents[0]).toMatchObject({ ...grant, grantVersion: 1, domain: "talent" });
  const legacy = await b.publish(supply, { autonomy: "clarify" });
  const matchId = legacy.cards[0]?.matchId;
  expect(matchId).toBeTruthy();
  expect(legacy.cards[0]?.status).toBe("UNKNOWN");
  expect(JSON.stringify(legacy)).not.toMatch(/字幕另谈|预算 2000 元/);
  expect((await a.rank({kind:"prechat", op:"list"})).preChats).toEqual([]);
  for (const user of [a, b]) {
    const delegated = await user.rank({kind:"list"}, 200, true);
    expect(JSON.stringify(delegated)).not.toMatch(/grantVersion|alternatives|预算 2000 元/);
    await user.rank({kind:"ask", matchId, confirmed:true}, 403);
    await user.rank({kind:"ask", matchId, confirmed:true}, 403, true);
    for (const op of ["open", "delegate", "offer", "confirm"])
      await user.rank({kind:"negotiate", matchId, action:{op}, confirmed:true}, 403);
  }
  expect(db.prepare("SELECT 1 FROM br_questions").get()).toBeUndefined();
  expect(db.prepare("SELECT 1 FROM botrank_negotiations").get()).toBeUndefined();
});

it("rejects unreviewed disclosures and unsafe alternatives before publishing or replacing a grant", async () => {
  const { a, b, db } = setup();
  const { draftId } = await a.rank({kind:"preview", text:demand});
  const post = {kind:"publish", draftId, alias:"小林", summary:demand, disclosed:[], confirmed:true, ...grant};
  const scope = { topics:["scope"], facts:{} };
  const rejected = [
    {autonomy:"none"}, {autonomy:"clarify"}, {prechat:null}, {prechat:{...details, topics:[]}},
    {prechat:{...details, maxRounds:99}}, {prechat:{...details, topics:["budget","budget"]}},
    {prechat:{...scope, facts:{budget:"不得显示"}}}, {prechat:{...details, alternatives:["甲","乙","丙","丁"]}},
    {prechat:{...scope, alternatives:["请确认合作并支付定金"]}}, {prechat:{...scope, alternatives:["字幕另谈\n预算与报价：2000"]}},
    {prechat:{...scope, facts:{scope:"剪辑两千元"}}}, {prechat:{...scope, facts:{scope:"报价 2500"}}},
    {prechat:{...scope, alternatives:["字幕另谈 ￥2000"]}}, {prechat:scope, summary:demand+"，预算 2000 元"},
    {prechat:{...details, facts:{scope:"联系 138 1234 5678"}}}, {prechat:{...details, facts:{budget:"私人底价 9999 元"}}},
    {prechat:{...details, facts:{scope:"联系 me@example.org"}}}, {prechat:{...details, facts:{scope:"字".repeat(101)}}},
  ];
  for (const extra of rejected) await a.rank({...post,...extra},400);
  await a.rank(post,403,true);
  expect(db.prepare("SELECT 1 FROM br_intents WHERE status='active'").get()).toBeUndefined();
  expect(db.prepare("SELECT 1 FROM br_prechat_grants").get()).toBeUndefined();
  const published = await a.rank(post);
  const change = {kind:"prechatGrant", intentId:published.intentId, version:1, confirmed:true, ...grant};
  await b.rank(change,404);
  await a.rank({...change,confirmed:false},403);
  await a.rank(change,403,true);
  await a.rank({...change,circleId:"other"},403);
  await a.rank({...change,maxRounds:99},400);
  await a.rank({...change,prechat:{...scope,alternatives:["加微信联系"]}},400);
  expect((await a.rank({kind:"list"})).intents[0]).toMatchObject({...grant,grantVersion:1});
});

it("does not restore withdrawn permissions after edits, pause, delayed replay or replacement", async () => {
  const { a, db } = setup();
  const listing = await a.publish(demand);
  const intentId = listing.intentId;
  if (!intentId) throw Error("Missing listing");
  const allow = {kind:"prechatGrant", intentId, version:0, confirmed:true, ...grant};
  expect((await a.rank(allow)).intents[0]).toMatchObject({...grant,grantVersion:1});
  const narrow = {...allow, version:1, autonomy:"clarify", prechat:{topics:["scope"],facts:{}}};
  await a.rank(narrow);
  expect(JSON.stringify(await a.rank({kind:"list"}))).not.toMatch(/字幕另谈|预算 2000 元/);
  await a.rank({kind:"pause",intentId,confirmed:true});
  expect((await a.rank({kind:"list"})).paused?.[0]).toMatchObject({grantVersion:2,prechat:narrow.prechat});
  await a.rank({...allow,version:2},404);
  await a.rank({kind:"prechatGrant",intentId,autonomy:"none",version:2,confirmed:true});
  expect(getGrant(db,intentId)).toBeUndefined();
  const resumed = await a.rank({kind:"resume",intentId,confirmed:true});
  expect(resumed.intents[0]).toMatchObject({grantVersion:3,autonomy:"none"});
  expect(resumed.intents[0]?.prechat).toBeUndefined();
  for (const version of [0,1,2]) await a.rank({...allow,version},409);
  await a.rank({...allow,version:3});
  const replacement = await a.publish(demand+"，改为周日",{},intentId);
  expect(getGrant(db,intentId)).toBeUndefined();
  expect(replacement.intents[0]?.prechat).toBeUndefined();
  expect(db.prepare("SELECT grant_json FROM br_prechat_grants WHERE intent=?").get(intentId)?.grant_json).toBe("");
});

it("only grants a reviewed chat suggestion once, independently of the private turn", async () => {
  const { a, db, store } = setup();
  const main = store.projectReviews.main(a.id);
  const turn = {main_id:main?.actor_id, client_message_id:randomUUID(),
    body:"最近想找一个视频剪辑师，一起剪一条短片。最高预算 9000 元。"};
  const first = await a.api<{suggestion:{id:string}}>("im/main-agent/turn", turn);
  const action = {kind:"suggestion",id:first.suggestion.id,confirmed:true,decision:"confirm", ...grant,
    fields:{who:"视频剪辑师", goal:"剪一条短片", requirements:"周六有空", alias:"小林"}};
  await a.rank({...action,prechat:{...details,topics:[]}},400);
  expect(db.prepare("SELECT 1 FROM br_prechat_grants").get()).toBeUndefined();
  const result = await a.rank(action);
  expect(result.intents[0]).toMatchObject({grantVersion:1,...grant});
  expect(JSON.stringify(result)).not.toContain("最高预算 9000 元");
  await a.rank(action,409);
  expect(db.prepare("SELECT count(*) n FROM br_prechat_grants").get()?.n).toBe(1);
});

it("rejects a stale edited listing after revocation and keeps the same peer's stopped history on rename", async()=>{
  const {a,b}=setup();
  await b.publish(supply,grant);
  const first=await a.publish(demand,grant);
  const id=first.intentId;
  const prior=first.cards[0]?.prechatId;
  if(!id || !prior)throw Error("Missing match");
  const {draftId}=await a.rank({kind:"preview",text:demand,previousId:id});
  const edit={kind:"publish",draftId,summary:demand,alias:"小林",disclosed:[],confirmed:true,...grant};
  await a.rank({kind:"prechatGrant",intentId:id,version:1,autonomy:"none",confirmed:true});
  await a.rank({...edit,previousGrantVersion:1},409);
  await a.rank(edit,409);
  const current=await a.rank({...edit,previousGrantVersion:2});
  expect(current.cards[0]?.prechatId).toBe(prior);
  expect((await b.rank({kind:"prechat",op:"list"})).preChats).toMatchObject([{state:"revoked",matchId:prior}]);
});

it("retains a previous negotiation as a separate read-only history on explicit bilateral opt-in", async()=>{
  const {a,b}=setup();
  const text="杭州周六上午网球3.5级，只打单打，水平差0.5以内";
  const first=await a.publish(text);
  const second=await b.publish(text);
  const matchId=second.cards[0]?.matchId;
  await a.rank({kind:"negotiate",matchId,action:{op:"open"},confirmed:true});
  const allow={kind:"prechatGrant",version:0,confirmed:true,autonomy:"clarify",prechat:{topics:["schedule"],facts:{}}};
  await a.rank({...allow,intentId:first.intentId});
  await b.rank({...allow,intentId:second.intentId});
  const old=await b.rank({kind:"negotiate",matchId,action:{op:"view"}});
  expect(old.negotiation?.state).toBe("stopped");
  expect((await a.rank({kind:"prechat",op:"list"})).preChats).toMatchObject([{state:"open",matchId}]);
});

it.each(["later","mismatch"])("invalidates pending outbound messages on %s feedback",async feedback=>{
  const {a,b,store}=setup();
  await a.publish(demand,grant);
  const result=await b.publish(supply,grant);
  const id=result.cards[0]?.recommendationId;
  expect(result.cards[0]?.prechatId).toBeTruthy();
  await b.rank({kind:"feedback",feedback,recommendationId:id});
  const {prechats}=await import("../services/api/src/botrank/prechat.js");
  await prechats(store).tick(Date.now()+60_000);
  expect((await a.rank({kind:"prechat",op:"list"})).preChats).toMatchObject([{state:"unavailable",messages:[]}]);
});

it("stops before using an endpoint changed since the owner authorized the same agent", async()=>{
  const {a,b,store}=setup();
  const provider=store.createCloudProvider({createdByActorId:a.id,displayName:"isolated",protocol:"openai_compatible",
    baseUrl:"https://first.example.org/v1",apiKey:"test-only",defaultModel:"selector"});
  const bot=store.createBotActor({ownerActorId:a.id,displayName:"agent",botEngine:"cloud_api",cloudProviderId:provider.provider_id});
  store.openDraftAgent(a.id,bot.actor_id);
  await a.publish(demand,grant);
  await b.publish(supply,grant);
  expect((await b.rank({kind:"prechat",op:"list"})).preChats).toMatchObject([{state:"open"}]);
  store.updateCloudProvider(provider.provider_id,{actorId:a.id,baseUrl:"https://second.example.org/v1"});
  const {prechats}=await import("../services/api/src/botrank/prechat.js");
  const {CloudLlmDriver}=await import("../services/api/src/cloud-llm-driver.js");
  let calls=0;
  const driver=new CloudLlmDriver({fetchImpl:async()=>{calls++; throw Error("unexpected provider call");}});
  await prechats(store).tick(Date.now()+60_000,driver);
  expect(calls).toBe(0);
  expect((await b.rank({kind:"prechat",op:"list"})).preChats).toMatchObject([{state:"unavailable",messages:[]}]);
});

it("does not let an assistant rating cancel an owner's pending conversation",async()=>{
  const {a,b}=setup();
  await a.publish(demand,grant);
  const result=await b.publish(supply,grant);
  const card=result.cards[0];
  if(!card?.prechatId)throw Error("Missing authorized conversation");
  await b.rank({kind:"feedback",feedback:"mismatch",recommendationId:card.recommendationId},200,true);
  expect((await b.rank({kind:"feedbackList"})).feedbackRules).toEqual([]);
  expect((await a.rank({kind:"prechat",op:"list"})).preChats).toMatchObject([{state:"open",messages:[]}]);
});
