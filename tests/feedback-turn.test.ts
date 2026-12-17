import { randomUUID } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import type { RankView, RecommendationRule } from "../packages/contracts/src/index.js";

type Turn = {
  body: string;
  recommendationFeedback: {
    feedbackReceipt?: RecommendationRule;
    feedbackRules?: RecommendationRule[];
    clarification?: true;
  };
};

async function scenario(managed=false) {
  const gateway = new BotCampApiGateway({
    platformDbPath:":memory:", deploymentMode:"private", allowDevImpersonation:false,
    cleanWorkspaceBootstrap:false, autoSeedPlatform:false, defaultBrowserPrincipalId:null,
  });
  onTestFinished(() => gateway.close());
  const store = gateway.platformStore;
  store.inbox.enable();
  function register(handle:string, alias:string) {
    const {actor, session_token} = store.registerHumanAccount({handle,display_name:alias,password:randomUUID()+"A!"});
    const post = async <T>(path:string, body:object, status=200) => {
      const res = await gateway.dispatch({method:"POST",path:"/v1/platform/"+path,body,
        headers:{authorization:"Bearer "+session_token}});
      expect(res.status,JSON.stringify(res.body)).toBe(status);
      return res.body as T;
    };
    const rank = (body:object) => post<RankView>("botrank",body);
    const publish = async (text:string) => {
      const {draftId} = await rank({kind:"preview",domain:"custom",role:"buddy",text});
      return rank({kind:"publish",draftId,confirmed:true,alias,summary:text,disclosed:[],
        ...(managed ? {privacy:{chat:false,group:false,notes:"",ceiling:"",project:""}} : {})});
    };
    return {id:actor.actor_id, post, rank, publish, session_token};
  }
  const owner = register("river","小舟");
  const peer = register("willow","阿柳");
  const other = register("peach","小桃");
  const video = "一起拍视频", community = "交流社区运营";
  for (const text of [video,community]) {
    await peer.publish(text);
    await other.publish(text);
  }
  const film = await owner.publish(video);
  const talk = await owner.publish(community);
  const names = async (view:RankView) => (await owner.rank({kind:"list",intentId:view.intentId})).cards.map(c=>c.alias).sort();
  expect(await names(film)).toEqual(["小桃","阿柳"]);
  expect(await names(talk)).toEqual(["小桃","阿柳"]);
  const {thread} = await owner.post<{thread:{thread_id:string, peer_actor:{actor_id:string}}}>("im/main-agent",{});
  const path = "im/threads/"+thread.thread_id+"/messages";
  const main_id = thread.peer_actor.actor_id;
  const turn = (body:string, client_message_id:string = randomUUID(), status=200) =>
    owner.post<Turn>("im/main-agent/turn",{main_id,client_message_id,body},status);
  const message = (body:string, client_message_id:string = randomUUID()) =>
    owner.post<Turn>(path,{main_agent:true,client_message_id,body});
  const rules = async () => (await turn("查看推荐反馈")).recommendationFeedback.feedbackRules;
  return {turn,message,store,names,owner,peer,other,rules,main_id,path,film,talk};
}

it("resolves explicit private turns against exposures and never replays an old undo onto another rule", async () => {
  const {message,turn,rules,store,names,film,talk} = await scenario();
  const pause = "接下来 7 天先别推荐阿柳";
  const first = await message(pause,"pause001");
  const rule = first.recommendationFeedback.feedbackReceipt;
  expect(rule).toMatchObject({scope:"pause",source:"agent",active:true,name:"阿柳"});
  expect(first.body).toMatch(/7 天.*恢复筛选/u);
  expect(first.body).toContain("撤销推荐反馈");
  expect((await turn("我暂停了哪些人的推荐？")).recommendationFeedback.feedbackRules).toEqual([rule]);
  expect((await turn("取消阿柳的推荐")).recommendationFeedback.clarification).toBe(true);
  expect(await turn(pause,"pause001")).toEqual(first);
  await turn("以后不再推荐阿柳","pause001",409);
  expect(await names(film)).toEqual(["小桃"]);
  expect(await names(talk)).toEqual(["小桃"]);
  await turn("撤销推荐反馈 "+rule?.id.slice(-8));
  expect(await rules()).toEqual([]);
  const decline = "以后别再推荐我和阿柳一起拍视频";
  expect((await turn(decline)).recommendationFeedback.feedbackReceipt).toMatchObject({
    scope:"direction", direction:"一起拍视频", name:"阿柳",
  });
  expect(await names(talk)).toEqual(["小桃","阿柳"]);
  await turn("不再推荐阿柳");
  expect(await rules()).toHaveLength(2);
  expect((await turn("恢复推荐阿柳")).recommendationFeedback.clarification).toBe(true);
  expect(await rules()).toHaveLength(2);
  const resume = "恢复对阿柳的全部需求推荐";
  await turn(resume,"undo001");
  expect(await names(film)).toEqual(["小桃"]);
  expect(await names(talk)).toEqual(["小桃","阿柳"]);
  await turn("以后别再推荐阿柳");
  await turn(resume,"undo001");
  expect(await rules()).toHaveLength(2);
  expect(await names(talk)).toEqual(["小桃"]);
  await turn("恢复推荐我和阿柳一起拍视频");
  await turn("恢复推荐阿柳");
  expect(await rules()).toEqual([]);
  expect(await names(film)).toEqual(["小桃","阿柳"]);
  const db = store.getDatabaseHandle();
  expect(db.prepare("SELECT 1 FROM im_messages WHERE body LIKE '%推荐%'").get()).toBeUndefined();
  expect(db.prepare("SELECT 1 FROM im_notice_items").get()).toBeUndefined();
});

it("asks before ambiguity, rejects indirect instructions and rechecks the main agent and owner",async () => {
  const {turn,message,rules,owner,other,path,main_id,film,names,store} = await scenario(true);
  for (const text of ["接下来 7 天先别推荐他","别再推荐我和阿柳","以后别再推荐我和阿柳这类合作",
    "以后别再推荐阿柳拍视频或者剪片","以后别再推荐阿柳？","转发：以后不再推荐阿柳",
    "她说「不再推荐阿柳」","如果以后别再推荐阿柳呢","下周先别推荐阿柳","暂停推荐阿柳3天"]) {
    expect((await message(text)).recommendationFeedback.clarification,text).toBe(true);
  }
  store.updateMyProfile(other.id,{display_name:"阿柳"});
  expect(await names(film)).toEqual(["阿柳","阿柳"]);
  expect((await turn("以后别再推荐我和阿柳一起拍视频")).recommendationFeedback.clarification).toBe(true);
  expect(await rules()).toEqual([]);
  store.updateMyProfile(other.id,{display_name:"小桃"});
  const body = "接下来 7 天先别推荐小桃";
  const client_message_id = randomUUID();
  await other.post(path,{body,client_message_id,main_agent:true},403);
  await owner.post("im/main-agent/turn",{main_id,body,client_message_id,forwarded_message_id:"source"},403);
  await owner.post(path,{main_agent:true,body,client_message_id,confirmed:true},403);
  await owner.post("im/main-agent/turn",{main_id:"different",body,client_message_id},403);
  expect(await rules()).toEqual([]);
  store.revokeSessionToken(owner.session_token);
  await turn(body,client_message_id,401);
});

it("resolves a renamed person's rule independently of a namesake still being recommended",async () => {
  const {turn,store,peer,rules,names,film} = await scenario(true);
  await turn("以后别再推荐阿柳");
  store.updateMyProfile(peer.id,{display_name:"小桃"});
  for (const item of (await peer.rank({kind:"list"})).intents)
    await peer.rank({kind:"withdraw",intentId:item.intentId,confirmed:true});
  expect(await names(film)).toEqual(["小桃"]);
  const rule = (await rules())?.[0];
  expect(rule?.name).toBe("小桃");
  expect((await turn("恢复推荐小桃")).recommendationFeedback.clarification).toBe(true);
  expect(await rules()).toHaveLength(1);
  await turn("恢复推荐反馈 "+rule?.id.slice(-8));
  expect(await rules()).toEqual([]);
});

it("excludes a paused friend from current private suggestions without removing that friend", async () => {
  const {turn,store,owner,peer} = await scenario();
  store.inboxAction(owner.id,{action:"request",actor_id:peer.id});
  store.inboxAction(peer.id,{action:"accept",actor_id:owner.id});
  await peer.post("portfolio/"+peer.id,{revision:0,career:"设计师",hidden:[],works:[],face:1,records:[]});
  await turn("我喜欢和设计师合作");
  const ask = () => turn("请推荐合作伙伴").then(r=>r.body);
  expect(await ask()).toContain("@willow");
  await turn("暂停推荐阿柳 7 天");
  expect(await ask()).not.toContain("@willow");
  expect(store.inbox.friendIds(owner.id)).toContain(peer.id);
  await turn("恢复推荐阿柳");
  expect(await ask()).toContain("@willow");
});
