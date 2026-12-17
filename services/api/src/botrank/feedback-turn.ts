import type { DatabaseSync } from "node:sqlite";
import type { RankView, RecommendationFeedbackAction, RecommendationRule } from "@botcamp/contracts";
import { invalid } from "../circle-rules.js";
import type { PlatformStore } from "../platform-store.js";
import { rankContext } from "../storage/pg-runtime.js";
import { applyFeedback, feedbackCandidates, feedbackReplay, feedbackRuleOwners, feedbackRules } from "./recommendation-rules.js";
import { botRankFor } from "./service.js";
import { atomic, denied, lockPersonalOwner } from "./store.js";

type Response = {
  body: string;
  recommendationFeedback: Pick<RankView,"feedbackRules"|"feedbackReceipt"> & {clarification?: true};
};

function clarify(body: string): Response {
  return {body, recommendationFeedback: {clarification:true}};
}

const unclear = "请明确推荐对象和范围。可以说「接下来 7 天先别推荐某人」「以后别再推荐我和某人一起拍视频」或「查看推荐反馈」。";
const ambiguous = "同名或有多条符合的反馈。请在推荐卡上选择具体对象，或查看推荐反馈后按编号逐条恢复。";
const compact = (text:string) => text.normalize("NFKC").replace(/\s+/gu,"");
const code = (rule:RecommendationRule) => rule.id.slice(-8);

function describe(rule:RecommendationRule, zone:string) {
  if (rule.scope === "person") return rule.name + " · 当前和今后的所有需求都不再推荐";
  if (rule.scope === "direction") return rule.name + " · 今后不再推荐「" + rule.direction + "」";
  if (rule.until === undefined) return rule.name + " · 暂停推荐";
  const date = new Date(rule.until).toLocaleString("zh-CN", {
    timeZone:zone, year:"numeric", month:"long", day:"numeric", hour:"2-digit", minute:"2-digit",
  });
  return rule.name + " · 所有需求暂停推荐 7 天，" + date + " 恢复筛选";
}

function present({feedbackRules,feedbackReceipt}:RankView, zone:string):Response {
  if (feedbackReceipt) {
    const item = describe(feedbackReceipt,zone);
    const body = feedbackReceipt.active ?
      item + "。不会通知对方，仍可正常联系。可说「撤销推荐反馈 " + code(feedbackReceipt) + "」。" :
      "已解除这条限制（" + item + "）。其余限制和授权不变，将按最新条件筛选。";
    return {body, recommendationFeedback:{feedbackReceipt}};
  }
  const rules = feedbackRules ?? [];
  const body = rules.length ? rules.map(r => describe(r,zone) + " · 编号 " + code(r)).join("\n") +
    "\n要恢复其中一条，请说「恢复推荐反馈」并附上编号。" : "暂无生效中的推荐反馈。";
  return {body, recommendationFeedback:{feedbackRules:rules}};
}

// Match a complete command against names already shown to this owner. Neither
// quoted examples nor an omitted direction may fall back to a broader scope.
function parse(text:string) {
  const pause = /^(?:(?:接下来|未来)?(?:[7七]天|一周)内?,?先?(?:别再?|不要再?|暂停|停止)(?:[给向]我)?推荐(.+)|(?:暂停|停止)推荐(.+?)(?:[7七]天|一周))$/u.exec(text);
  if (pause) return {op:"pause", value:pause[1] ?? pause[2]} as const;
  const stop = /^(?:(?:(?:今后|以后|永久),?)?(?:别再|不要再|不再|停止|再也别)|[以今]后(?:别|不|不要))(?:[给向]我)?推荐(.+)$/u.exec(text);
  if (stop) return {op:"stop", value:stop[1]} as const;
  const restore = /^(?:(?:恢复|重新)(?:给我)?推荐(.+)|恢复(?:对)?(.+?)的推荐|(?:撤销|解除|取消)(?:对)?(.+?)的(?:停推|推荐限制))$/u.exec(text);
  if (restore) return {op:"restore", value:restore[1] ?? restore[2] ?? restore[3]} as const;
  const person = /^恢复对(.+?)的(?:全部|所有)需求推荐$/u.exec(text);
  if (person) return {op:"restorePerson", value:person[1]} as const;
  const resume = /^(?:取消|解除|撤销)(?:对)?(.+?)的(?:[7七]天)?暂停推荐$/u.exec(text);
  if (resume) return {op:"resume", value:resume[1]} as const;
  return;
}

function resolve(db:DatabaseSync, owner:string, input:string, requestId:string): RecommendationFeedbackAction | Response {
  const byId = /^(?:恢复|撤销)(?:推荐反馈|停推)(?:编号)?#?([\w-]{8})$/u.exec(input);
  if (byId) {
    const results = feedbackRules(db,owner).filter(r => code(r) === byId[1]);
    if (results.length !== 1 || !results[0]) return clarify("请先查看推荐反馈，核对要恢复的编号。");
    return {kind:"feedbackRestore", id:results[0].id, requestId};
  }
  const command = parse(input);
  if (!command?.value) return clarify(unclear);
  const {op,value} = command;
  const rules = feedbackRules(db,owner);
  const candidates = feedbackCandidates(db,owner);
  const names = new Set([...candidates,...rules].map(item => compact(item.name)));
  const target = value.replace(/^(?:我?[和跟与])/u,"");
  const labels = [...names].filter(n => target.startsWith(n));
  // A name may itself be a prefix of another name. Never let such a prefix
  // turn a qualified request into a permanent person-wide suppression.
  if (labels.length > 1) return clarify(ambiguous);
  const name = labels[0];
  if (!name || /^(?:我|他|她|它|TA|这(?:个|位)?人?|那(?:个|位)?人?|对方|此人|上一个|刚才那位)$/iu.test(name) ||
      /[，,？?。!！:：、“”「」"'>]|(?:这|那)类|方向|合作|一起|推荐|暂停|[7七]天/u.test(name))
    return clarify(unclear);
  const matches = candidates.filter(c => compact(c.name) === name);
  const identities = new Set(matches.map(c => c.peer));
  const ruleOwners = feedbackRuleOwners(db,owner);
  // A past impression may have disappeared or another person may have taken
  // the same name. Include the owners of matching rules even without a card.
  for (const rule of rules) {
    if (compact(rule.name) !== name) continue;
    const peer = ruleOwners.get(rule.id);
    if (!peer) return clarify(unclear);
    identities.add(peer);
  }
  if (identities.size > 1) return clarify(ambiguous);
  const suffix = target.slice(name.length).replace(/了$/u,"").replace(/^(.+)的合作$/u,"$1");
  if (value !== target && !suffix) return clarify("请说清和这位伙伴的具体合作方向，例如「一起拍视频」。");
  const direction = /^(?:一起)?拍(?:摄)?短?视频$/u.test(suffix) ? "一起拍视频" :
    /^(?:交流|聊聊?)社区运营$/u.test(suffix) ? "交流社区运营" : suffix;
  if (/(?:这|那)(?:类|种|个)|方向不合适|或者|还是/u.test(direction) ||
      (direction && op !== "restore" && op !== "stop")) return clarify(unclear);
  if (op === "pause" || op === "stop") {
    const candidate = matches.find(item => !direction || compact(item.direction ?? "") === direction);
    if (!candidate) return clarify("请核对推荐卡上的名字和合作方向。没有找到可确认的推荐，未更改设置。");
    const scope = op === "pause" ? "pause" : direction ? "direction" : "person";
    return {kind:"feedbackSet", scope, recommendationId:candidate.recommendationId, requestId};
  }
  const selected = rules.filter(r => compact(r.name) === name &&
    (op === "restorePerson" ? r.scope === "person" : op === "resume" ? r.scope === "pause" :
      !direction || (r.scope === "direction" && compact(r.direction ?? "") === direction)));
  if (selected.length !== 1 || !selected[0])
    return clarify(selected.length ? ambiguous : "没有找到对应的限制，请先查看推荐反馈。");
  return {kind:"feedbackRestore", id:selected[0].id, requestId};
}

export function recommendationFeedbackTurn(
  store:PlatformStore, owner:string, main:string, body:string, requestId:string, authorized:()=>boolean,
):Response {
  if (!requestId || requestId.length > 160 || body.length > 16_000) invalid("请核对消息和请求编号。");
  const db = botRankFor(store).db;
  return atomic(db, () => rankContext(db, owner, "members", () => {
    lockPersonalOwner(db,owner);
    if (!authorized() || store.getActorById(owner)?.kind !== "human" ||
        store.projectReviews.main(owner)?.actor_id !== main) denied();
    const zone = store.notices.settings(owner).timezone;
    // A retry must be bound to the previous action before resolving any new
    // names or rules, especially after an older restoration has succeeded.
    const prior = feedbackReplay(db,owner,requestId,body);
    if (prior) return present(prior,zone);
    if (body.length > 240 || /[\r\n]/u.test(body)) return clarify(unclear);
    const text = compact(body).replace(/^(?:请你?|麻烦你?)?(?:帮我)?/u,"").replace(/[。!]+$/u,"");
    if (/^(?:查看|查询|查一下|看看|列出|告诉我)?(?:我的?|目前|现在|当前|生效中的?|都){0,4}(?:推荐反馈(?:列表|设置|有哪些|是什么)?|推荐限制|停推名单|(?:暂停推荐|停推|不再推荐)了?(?:谁|哪些人)|暂停了?(?:谁|哪些人)的推荐|有哪些推荐反馈|哪些人(?:不再|暂停)推荐)\??$/u.test(text))
      return present(applyFeedback(db,owner,{kind:"feedbackList"}),zone);
    if (/[?"“”「」『』'‘’>:]|(?:转发|原话|例如|如果|假设|比如|他说|她说)/u.test(text)) return clarify(unclear);
    const action = resolve(db,owner,text,requestId);
    return "kind" in action ? present(applyFeedback(db,owner,action,body),zone) : action;
  }));
}
