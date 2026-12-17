import { setTimeout as wait } from "node:timers/promises";
import type { BotRankTerms, PrechatGrant, PrechatMessage, PrechatTopic } from "@botcamp/contracts";
import type { CloudLlmDriver } from "../cloud-llm-driver.js";
import type { PlatformStore } from "../platform-store.js";
import { specialistEngine } from "../specialist-execution.js";
import { safePrechatText } from "./prechat-grant.js";
import { delegatedCounteroffer } from "./negotiation-policy.js";

export interface PrechatInput {
  owner: string;
  agentId: string;
  autonomy: "clarify" | "propose";
  grant: PrechatGrant;
  history: PrechatMessage[];
  guidance: string[];
  allowed: () => boolean;
}
export interface PrechatDecision {
  text?: string;
  state?: "stalled" | "review";
  report?: string;
}

const order: PrechatTopic[] = ["schedule", "budget", "scope"];
const names = { schedule: "档期与交期", budget: "预算与报价", scope: "工作范围" };
const cues = {
  schedule: /档期|交期|交付时间|时间|有空|周[一二三四五六日天]|哪天|什么时候|初稿/u,
  budget: /预算|报价|稿费|剪辑费|酬金|酬劳|费用|价格|价钱|多少钱|成本|金额|底价|[0-9]元/u,
  scope: /范围|要求|内容|工作量|字幕|包含|包括|几条/u,
};
const questions = {
  schedule: "能先核对一下档期和交付时间吗？",
  budget: "方便核对一下预算或报价吗？",
  scope: "想了解一下具体的工作范围，有哪些要求？",
};
const draft = "初步方案，待双方本人确认";
const normal = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[\s。!?！？，,]/gu, "");

// Only read bounded, labelled facts actually sent by an Agent. A human's
// question, quoted text or proposed instruction is never an agreed term.
function disclosed(history: PrechatMessage[], mine: boolean) {
  const facts: PrechatGrant["facts"] = {};
  for (const msg of history) {
    if (msg.mine !== mine || msg.source !== "agent") continue;
    for (const line of msg.text.split("\n")) {
      for (const topic of order) {
        const key = names[topic] + "：";
        if (line.startsWith(key)) facts[topic] = line.slice(key.length);
      }
    }
  }
  return facts;
}

function yuan(text?: string) {
  const match = text?.normalize("NFKC").replace(/[,\s]/gu,"")
    .match(/^(?:预算|报价|费用|价格|我方|这边|仍然|坚持|还是|为|是|¥|人民币|:)*(\d{1,8}(?:\.\d{1,2})?)(?:元|块|人民币)?[。!]?$/u);
  return match?.[1] ? Number(match[1]) : undefined;
}

// Count a change of terms, not a change of phrasing. A price restated as
// a scope alternative is not additional authority to negotiate.
function scopeKey(text:string) {
  const price = yuan(text);
  if (price !== undefined) return "CNY:" + price;
  return normal(text).replace(/^(?:我方|我们|这边|还是|仍然|坚持|建议|可以|希望|范围为|工作范围为)+/u, "");
}

function progress(history: PrechatMessage[]) {
  const mine = disclosed(history, true), peer = disclosed(history, false);
  const a = yuan(mine.budget), b = yuan(peer.budget);
  const prices = a !== undefined && b !== undefined && a !== b ? [a,b].sort((x,y) => x-y) : [];
  const same = order.filter(t => mine[t] && peer[t] && (normal(mine[t]) === normal(peer[t]) ||
    (t === "budget" && a !== undefined && a === b)));
  const pending = order.filter(t => (mine[t] || peer[t]) && !same.includes(t));
  return {mine, peer, same, pending, prices};
}

// Safe to show to *both* owners. Never summarize from instructions, the
// original intent, the private negotiation policy or an unsent candidate.
export function prechatReport(history: PrechatMessage[]): string {
  // A human correction or objection invalidates prior apparent agreement.
  // Only compare fresh disclosures after the most recent intervention.
  const lastHuman = history.findLastIndex(m=>m.source==="human");
  const fresh = history.slice(lastHuman+1);
  const {same, pending, prices} = progress(fresh);
  const lines: string[] = [];
  if (lastHuman >= 0) lines.push("已有本人发言，请按原文重新核对之前的条件。");
  if (same.length) lines.push("双方表述一致的条件有" + same.map(t=>names[t]).join("、") + "。");
  if (prices.length) lines.push("双方提到的金额分别为" + prices.join(" 元和 ") + " 元，仍需核对计价范围。");
  if (pending.length) lines.push(pending.map(t=>names[t]).join("、") + "尚未对齐。");
  if (fresh.some(m => m.source === "agent" && m.text.startsWith(draft))) lines.push("已有初步方案，请核对原文。");
  if (!lines.length) lines.push("尚无双方核实过的条件。");
  return lines.join("") + "是否合作由双方本人决定。";
}

// Private guidance can reorder or narrow approved topics. It cannot add a
// disclosure, supply a fact, authorize a proposal or change the speaker.
function priorities(input: PrechatInput) {
  const {guidance, grant} = input;
  const denied = new Set<PrechatTopic>();
  for (const line of guidance) {
    for (const part of line.normalize("NFKC").replace(/[\s\p{Cf}]/gu,"").split(/[,。;!]/u)) {
      if (/别|暂缓|不(?:想|要|能|许|必|再|可以|方便|用|说|讲|谈|提|问|告诉|透露|披露|公开|发|报|让)|禁止|保密/u.test(part)) {
        for (const t of order) if (cues[t].test(part)) denied.add(t);
      }
    }
  }
  const available = order.filter(t => grant.topics.includes(t) && !denied.has(t));
  const latest = guidance.at(-1) ?? "";
  const last = input.history.at(-1)?.text ?? "";
  const position = (t:PrechatTopic) => {
    const index = latest.search(cues[t]);
    if (index >= 0) return index;
    return cues[t].test(last) ? 1_000 : 2_000;
  };
  return available.sort((a,b)=>position(a)-position(b));
}

interface Choice {
  topic: PrechatTopic;
  action: "ask" | "clarify" | "update" | "propose";
  text: string;
}

export function contactStopped(history: PrechatMessage[], guidance: string[]) {
  const stop = /(?:停止|暂停|暂缓|结束|别|不(?:要|用|必|需要|能|许|希望)?)(?:再|你|帮我|替我|继续|自动|给对方|给我|主动|被){0,4}(?:预聊|代聊|聊|回复|回话|答复|发言|发消息|发信息|联系|追问|打扰|回了|回对方)|先停一下/u;
  const decline = /拒绝|不同意|不接受|不考虑|不(?:再|想|愿意|打算|需要)?(?:继续)?合作|不用了|谢绝|终止合作/u;
  // Inspect all human replies, including a refusal followed by another
  // message before the worker could observe the first one.
  return history.some(m=>m.source==="human" && (stop.test(normal(m.text)) || decline.test(normal(m.text)))) ||
    guidance.some(s=>stop.test(s.normalize("NFKC").replace(/[\s\p{Cf}]/gu,"")));
}

function choicesFor(input: PrechatInput): Choice[] {
  const {history, grant, guidance} = input;
  const {mine, peer, pending, prices} = progress(history);
  const own = history.filter(m => m.mine && m.source === "agent");
  const topics = priorities(input);
  const options: Choice[] = [];
  const safe = (value:string) => safePrechatText(value,topics.includes("budget"));
  const last = history.at(-1);
  if (last?.source === "human" && /联系方式|电话|微信|隐私|底价|接受合作|付款|转账|签约|下单|发帖|建群|拉群|别再联系|不要联系|不考虑|拒绝合作|停止预聊/u.test(last.text)) return options;
  if (contactStopped(history,guidance)) return options;

  // An already-sent topic can have a new owner-approved value. Never let
  // a trial alternative masquerade as a change to the primary scope.
  const primary = disclosed(own.filter(m=>!m.text.startsWith(draft)),true);
  for (const t of topics) {
    const current = grant.facts[t], previous = primary[t] ?? mine[t];
    if (!current || !previous || normal(current)===normal(previous)) continue;
    if (t==="budget" && yuan(current)!==undefined && yuan(current)===yuan(previous)) continue;
    if (t==="scope" && scopeKey(current)===scopeKey(previous)) continue;
    if (safe(current)) options.push({topic:t, action:"update", text:names[t]+"："+current+"\n这是更新后的条件，仍待本人确认。"});
  }
  if (options.length) return options;

  if (topics.includes("scope") && guidance.some(s=>s.includes("字幕"))) {
    const question = topics.includes("budget") ? "想再核对一下，预算内能否包含字幕？" : "工作范围是否包括字幕？";
    if (!own.some(m=>m.text === question)) options.push({topic:"scope", action:"ask", text:question});
  }

  for (const t of topics) {
    const fact = grant.facts[t];
    const question = !peer[t] && !own.some(m => m.text.includes(questions[t])) ? questions[t] : "";
    if (fact && !safe(fact)) return [];
    if (fact && !mine[t]) {
      const response = names[t] + "：" + fact;
      const next = topics.find(k=>k!==t && !mine[k] && !peer[k] && !own.some(m=>m.text.includes(questions[k])));
      const followUp = next ? questions[next] : "这是目前的条件，最终由本人确认。";
      options.push({topic:t, action:"clarify", text:response + "\n" + (question || followUp)});
    } else if (!fact && question) options.push({topic:t, action:"ask", text:question});
  }
  if (options.length || input.autonomy !== "propose" || !topics.includes("scope")) return options;

  const offered = own.filter(m=>m.text.startsWith(draft));
  const sent = new Set(offered.map(m=>scopeKey(disclosed([m],true).scope ?? "")));
  const drafted = history.some(m=>m.source==="agent" && m.text.startsWith(draft));
  if (drafted && !pending.length) return options;
  const scopes = [grant.facts.scope, ...grant.alternatives ?? []].filter((s): s is string => !!s);
  const alternatives: BotRankTerms[] = [];
  for (const scope of scopes) {
    const id = scopeKey(scope);
    if (!id || !safe(scope) || sent.has(id) || alternatives.some(s=>scopeKey(s.scope)===id)) continue;
    if (id.startsWith("CNY:") || (drafted && mine.scope && id === scopeKey(mine.scope))) continue;
    alternatives.push({scope});
  }
  // A price disagreement calls for a changed scope, when authorized.
  if (prices.length && alternatives.length > 1 && alternatives[0]?.scope === mine.scope) alternatives.shift();
  const equivalent = peer.scope && alternatives.find(t=>scopeKey(t.scope)===scopeKey(peer.scope ?? ""));
  const references = equivalent ? [equivalent] : [];
  const chosen = delegatedCounteroffer({alternatives}, references, new Set());
  if (!chosen) return options;
  const details = topics.flatMap(t => {
    const fact = t === "scope" ? chosen.scope : grant.facts[t];
    return fact ? [names[t] + "：" + fact] : [];
  });
  const next = topics.includes("budget") && prices.length ? "金额还有差异，能否通过调整范围继续讨论？" : "这组条件是否可行？";
  return [{topic:"scope", action:"propose", text:[draft,...details,next].join("\n")}];
}

const prompt = "你是预聊助手。根据核对进度选择一个获准的动作。优先回答对方提到的主题，再核对缺项，最后拟方案。同等条件优先靠前选项。不确定或需要本人决定时选 0。只返回编号。";

// The device and cloud selector see a closed vocabulary and booleans.
// Message bodies, approved alternatives, and owner instructions stay local.
function selectionPrompt(history: PrechatMessage[], choices: Choice[]) {
  const {mine, peer, same} = progress(history);
  const last = history.at(-1)?.text ?? "";
  return JSON.stringify({choices:choices.map(({topic,action},i)=>({
    id:i+1, topic, action, requested:cues[topic].test(last),
    sent:!!mine[topic], received:!!peer[topic], aligned:same.includes(topic),
  }))});
}

async function choose(store:PlatformStore, input:PrechatInput, choices:Choice[], driver?:CloudLlmDriver) {
  const {owner, agentId} = input;
  const bot = store.projectReviews.main(owner);
  if (!bot || bot.actor_id !== agentId || !input.allowed()) return;
  const engine = specialistEngine(store,owner);
  if (!engine.available) return;
  if (engine.engine === "builtin") return choices[0]?.text;
  const valid = () => {
    try { return input.allowed() && specialistEngine(store,owner).id === engine.id; }
    catch { return false; }
  };
  const content = selectionPrompt(input.history, choices);
  store.ledger.resolveBillingAttribution({actorId:owner, resourceDomain:"personal", domainSpaceId:"personal:"+owner,
    billingMode:"external_unobserved", checkQuota:true});
  let result: string | undefined;
  const timeout = AbortSignal.timeout(60_000);
  if (engine.engine === "local_oar") {
    const device = store.v55Execution.listDevices(owner).find(d=>d.online);
    if (!device || !valid()) return;
    const queue = store.v55Execution;
    const job = queue.enqueuePrivateTurn({ownerActorId:owner,botActorId:agentId,deviceId:device.device_id,
      expiresAt:new Date(Date.now()+60_000).toISOString(),prompt:prompt+"\n"+content},()=>!timeout.aborted && valid());
    try {
      while (!timeout.aborted && valid()) {
        const receipt = queue.read(job.jobId);
        if (receipt.status === "completed") {result = receipt.text ?? undefined; break;}
        if (receipt.status === "failed" || receipt.status === "canceled") break;
        await wait(250);
      }
    } finally {job.close();}
  } else if (bot.cloud_provider_id && driver) {
    const config = store.getCloudProviderSecretForActor(bot.cloud_provider_id,owner);
    if (!config?.api_key || !valid()) return;
    const controller = new AbortController();
    const timer = setInterval(() => { if (!valid()) controller.abort(); }, 250);
    try {
      const reply = await driver.streamCompletion({protocol:config.protocol, baseUrl:config.base_url,
        apiKey:config.api_key, model:bot.cloud_model || config.default_model, systemPrompt:prompt,
        messages:[{role:"user",content}], signal:AbortSignal.any([controller.signal,timeout])});
      result = reply.fullText;
    } finally {clearInterval(timer);}
  }
  const id = result?.trim();
  if (id && /^[1-9]$/u.test(id) && !timeout.aborted && valid()) return choices[Number(id)-1]?.text;
}

export async function planPrechat(store:PlatformStore, input:PrechatInput, driver?:CloudLlmDriver):Promise<PrechatDecision> {
  const {history} = input;
  if (history.at(-1)?.mine || !input.allowed()) return {};
  const choices = choicesFor(input);
  if (!choices.length) {
    const {pending, mine, peer} = progress(history);
    const disagreement = pending.some(t => mine[t] && peer[t]);
    return {state:disagreement ? "stalled" : "review",report:prechatReport(history)};
  }
  try {
    const text = await choose(store,input,choices,driver);
    if (text && input.allowed()) return {text};
  } catch { /* A partial result, stale authorization or provider failure cannot authorize a send. */ }
  return {state:"review", report:prechatReport(history)};
}
