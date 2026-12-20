import type { DatabaseSync } from "node:sqlite";
import type { RankView, RecommendationFeedbackAction, RecommendationRule } from "@botcamp/contracts";
import { invalid } from "../circle-rules.js";
import type { PlatformStore } from "../platform-store.js";
import { rankContext } from "../storage/pg-runtime.js";
import { applyFeedback, directionFor, feedbackCandidates, feedbackReplay, feedbackRuleOwners, feedbackRules, feedbackTarget } from "./recommendation-rules.js";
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
  if (rule.scope === "opportunity") return rule.name + " · 已跳过这次机会" +
    (rule.direction ? "「" + rule.direction + "」" : "") + "，其他机会照常推荐";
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
  const skip = /^先?跳过(.+)$/u.exec(text);
  if (skip) return {op:"skip", value:skip[1]} as const;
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

type Candidate = ReturnType<typeof feedbackCandidates>[number];

// Re-read the authorized exposure. Neither the card's description nor the
// displayed name is part of the instruction supplied by the human.
function referenced(db:DatabaseSync, owner:string, recommendationId:string):Candidate {
  const {mine,peer} = feedbackTarget(db,owner,recommendationId);
  const direction = directionFor(mine,db)?.label;
  return {peer:peer.owner,name:peer.alias,summary:peer.summary,recommendationId,...(direction ? {direction} : {})};
}

function clarifyRange(input:string, card?:Candidate) {
  if (!card) return clarify(unclear);
  const target = card.name + (card.direction ? "「" + card.direction + "」" : "");
  const period = input.match(/[一二两三四五六七八九十半0-9]{1,3}个?(?:月|天|周|星期|年)/u)?.[0];
  const condition = input.match(/等([\p{Script=Han}]{1,15}?)(?:之后|以后|时|再)/u)?.[1];
  const question = period ? "你想暂停和" + target + "的合作推荐" + period +
    (condition ? "，还是等" + condition + "再考虑" : "，还是只跳过这次机会") :
    "你想跳过和" + target + "的这次机会，还是调整以后的推荐";
  return clarify(question + "？请确认范围和时间。暂未改变推荐，也不会联系对方。");
}

function resolve(db:DatabaseSync, owner:string, input:string, requestId:string, quote?:Candidate): RecommendationFeedbackAction | Response {
  if (quote && /^(?:先?跳过(?:这(?:一)?[条次场个](?:推荐|机会)?|本(?:次|场)(?:推荐|机会)?)?|这(?:一)?[条次场个](?:推荐|机会)?先?跳过)$/u.test(input))
    return {kind:"feedbackSet",scope:"opportunity",recommendationId:quote.recommendationId,requestId};
  const byId = /^(?:恢复|撤销)(?:推荐反馈|停推)(?:编号)?#?([\w-]{8})$/u.exec(input);
  if (byId) {
    if (quote) return clarify("请先取消推荐引用，再按编号恢复。");
    const results = feedbackRules(db,owner).filter(r => code(r) === byId[1]);
    if (results.length !== 1 || !results[0]) return clarify("请先查看推荐反馈，核对要恢复的编号。");
    return {kind:"feedbackRestore", id:results[0].id, requestId};
  }
  const command = parse(input);
  if (!command?.value) {
    if (!quote && /没(?:精力|空|时间)/u.test(input)) {
      const options = feedbackCandidates(db,owner).filter(c => input.includes(compact(c.name)) &&
        c.direction && input.includes(compact(c.direction).replace(/^一起/u,"")));
      if (options.length === 1) return clarifyRange(input,options[0]);
    }
    return clarifyRange(input,quote);
  }
  const {op,value} = command;
  const rules = feedbackRules(db,owner);
  const candidates = quote ? [quote] : feedbackCandidates(db,owner);
  const names = new Set((quote ? [quote] : [...candidates,...rules]).map(item => compact(item.name)));
  const raw = value.replace(/^(?:我?[和跟与])/u,"");
  const target = quote ? raw.replace(/^(?:他|她|TA|此人|这个人|这位|对方)/iu,()=>compact(quote.name)) : raw;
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
    if (quote && peer !== quote.peer) continue;
    if (!peer) return clarify(unclear);
    identities.add(peer);
  }
  if (identities.size > 1) return clarify(ambiguous);
  const suffix = target.slice(name.length).replace(/了$/u,"").replace(/^(.+)的合作$/u,"$1");
  if (value !== raw && !suffix) return clarify("请说清和这位伙伴的具体合作方向，例如「一起拍视频」。");
  if (op === "skip") {
    const description = suffix.replace(/^的/u,"");
    const topic = description.replace(/(?:这[个场条次]|本次)?(?:机会|推荐)$/u,"").replace(/的$/u,"");
    const options = matches.filter(c => !topic || topic === compact(c.direction ?? "") || topic === compact(c.summary));
    if (!description || options.length !== 1 || !options[0]) return clarify("请在要跳过的那张推荐卡上选择「跳过」，其他机会会照常推荐。");
    return {kind:"feedbackSet",scope:"opportunity",recommendationId:options[0].recommendationId,requestId};
  }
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
  const selected = rules.filter(r => compact(r.name) === name && (!quote || ruleOwners.get(r.id) === quote.peer) &&
    (op === "restorePerson" ? r.scope === "person" : op === "resume" ? r.scope === "pause" :
      !direction || (r.scope === "direction" && compact(r.direction ?? "") === direction)));
  if (selected.length !== 1 || !selected[0])
    return clarify(selected.length ? ambiguous : "没有找到对应的限制，请先查看推荐反馈。");
  // The only skipped opportunity for a person can belong to a different card.
  if (quote && selected[0].scope === "opportunity")
    return clarify("请在「管理推荐反馈」中核对要恢复的那次机会。");
  return {kind:"feedbackRestore", id:selected[0].id, requestId};
}

export function recommendationFeedbackTurn(
  store:PlatformStore, owner:string, main:string, body:string, requestId:string, authorized:()=>boolean,
  recommendationId?:string,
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
    const bound = recommendationId ? JSON.stringify([recommendationId,body]) : body;
    const prior = feedbackReplay(db,owner,requestId,bound);
    if (prior) return present(prior,zone);
    const quote = recommendationId ? referenced(db,owner,recommendationId) : undefined;
    if (body.length > 240 || /[\r\n]/u.test(body)) return clarify(unclear);
    const text = compact(body).replace(/^(?:请你?|麻烦你?)?(?:帮我)?/u,"").replace(/[。!]+$/u,"");
    if (/^(?:查看|查询|查一下|看看|列出|告诉我)?(?:我的?|目前|现在|当前|生效中的?|都){0,4}(?:推荐反馈(?:列表|设置|有哪些|是什么)?|推荐限制|停推名单|(?:暂停推荐|停推|不再推荐)了?(?:谁|哪些人)|暂停了?(?:谁|哪些人)的推荐|有哪些推荐反馈|哪些人(?:不再|暂停)推荐)\??$/u.test(text))
      return present(applyFeedback(db,owner,{kind:"feedbackList"}),zone);
    if (/[?"“”「」『』'‘’>:]|(?:转发|原话|例如|如果|假设|比如|他说|她说)/u.test(text)) return clarify(unclear);
    const action = resolve(db,owner,text,requestId,quote);
    return "kind" in action ? present(applyFeedback(db,owner,action,bound),zone) : action;
  }));
}
