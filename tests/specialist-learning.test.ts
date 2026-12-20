import { expect, it } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { extract, generalStyles, learn, mergeStyle } from "../services/api/src/specialist-learning.js";

it("proposes only writing techniques without retaining sources, quotes, secrets or one-off details", () => {
  const result = extract("# 公众号周五的活动\n包含附件 secret.pdf。", [
    "开头直接说重点，这篇必须提到周五活动", "她说：用短句", "以后避免提及我的病史",
    "以后多用短句，电话 138-1234-5678", "口令是 secret", "不要用表情", "以后可以用表情",
  ]);
  expect(result.name).toBe("公众号写作助手");
  expect(result.methods).toEqual(["开头先说结论","适当使用表情","用小标题划分层次","核对事实并注明来源"]);
  expect(JSON.stringify(result)).not.toMatch(/周五|附件|电话|病史|secret/u);
});

it("requires repetition or an explicit long-term instruction and holds unknown styles for consent", () => {
  const ignore = {sensitive:false};
  expect(learn("开头先说结论")).toEqual(ignore);
  expect(learn("开头直接说重点", ["开头先说结论"])).toEqual({sensitive:false,method:"开头先说结论"});
  expect(learn("以后写公众号文章都不用表情。")).toEqual({sensitive:false,method:"不用表情"});
  expect(learn("不用表情",["这篇不用表情"])).toEqual(ignore);
  expect(learn("公众号文章不用表情", ["不要加 Emoji"])).toEqual({sensitive:false,method:"不用表情"});
  expect(mergeStyle(["表达简洁","不用表情"],"适当使用表情")).toEqual(["表达简洁","适当使用表情"]);
  for (const input of ["她说开头先说结论", "「开头先说结论」", "开头先说结论？", "这篇开头缩短一点", "这篇缩到500字",
    "这次开头先说结论", "不要记住开头先说结论", "我希望你写一篇公众号文章", "开头说重点，比如周五活动"])
    expect(learn(input,[input])).toEqual(ignore);
  expect(learn("以后避免提及我的病史")).toEqual({sensitive:true,method:"以后避免提及我的病史"});
  expect(learn("记住我的密码是123")).toEqual({sensitive:true});
  expect(learn("以后联系 138-1234-5678")).toEqual({sensitive:true});
});

it("checks current permission and re-reads only the same owner's explicit generic preferences", () => {
  const api = new BotCampApiGateway({platformDbPath:":memory:",allowDevImpersonation:false,defaultBrowserPrincipalId:null});
  try {
    const store = api.platformStore;
    const human = (handle:string) => store.registerHumanAccount({
      handle, display_name:handle, password:"OnlyForTesting!2026",
    }).actor.actor_id;
    const owner=human("specialist_author"), peer=human("specialist_peer");
    const rank=botRankFor(store);
    const item = (text:string) => ({text,kind:"preference",scope:"private",basis:"explicit",days:30,source:"本人填写"});
    const {items} = rank.personal(owner,{kind:"save",confirmed:true,items:[
      item("我平时更喜欢简洁的表达"), item("公众号文章不用表情"), item("我喜欢中文，我有病史"),
      item("我喜欢和设计师合作"), {...item("详细"),basis:"inferred"}, {...item("英文"),source:"群消息"},
    ]});
    expect(generalStyles(store,owner,true)).toEqual(["表达简洁"]);
    expect(generalStyles(store,peer,true)).toEqual([]);
    expect(generalStyles(store,owner,false)).toEqual([]);
    const old=items.find(entry=>entry.text.includes("简洁"));
    if (!old) throw Error("Preference missing");
    const updated=rank.personal(owner,{kind:"replace",confirmed:true,id:old.id,version:old.version,item:item("我喜欢详细的解释")});
    expect(generalStyles(store,owner,true)).toEqual(["解释详细"]);
    const changed=updated.items.find(entry=>entry.id===old.id);
    if (!changed) throw Error("Preference missing");
    rank.personal(owner,{kind:"delete",confirmed:true,id:old.id,version:changed.version});
    expect(generalStyles(store,owner,true)).toEqual([]);
  } finally {
    api.close();
  }
});
