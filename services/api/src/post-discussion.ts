import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import { selectApprovedReply } from "./agent-choice.js";
import type { CloudLlmDriver } from "./cloud-llm-driver.js";
import type { PlatformStore } from "./platform-store.js";

function unavailable(): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403,
    "原帖已不可见或主 Agent 已变化，请返回核对，或移除引用。");
}

// Match the public reader. A post may carry an entire task artifact, a
// recommendation or a share token. None of those are material for a turn.
function readCopy(store: PlatformStore, actor: string, id: string) {
  const post = store.getSocialPostById(id, actor);
  if (!post || post.channel || post.circle) unavailable();
  const file = post.artifact;
  const quote = !post.source_task_id && file?.title === "引用正文" && file.filename === "quote.txt"
    && !file.task_id && !file.unified_diff ? file.content : "";
  const plain = (text: string) => text.replace(/#specialist\/[a-f0-9]{32}/gu, "").trim();
  return {author: post.author.actor_id, title: quote ? "" : plain(post.title), body: plain(post.body), quote};
}

const prompt = "你是读者的私人助手。只选符合提问的原帖摘录，优先第一项。没有依据时选 unknown。只返回一个编号。";
const progress = /进度|进展|画到|做到|到了哪|完成|做完|哪一?步|什么阶段|怎么样了|到哪里了|到哪了/u;
const topics = [
  [progress, /进度|进展|目前|已经|现已|画到|做到|已画|完成|做完|收尾|正在|还剩|还差|标注了|绘制了|阶段|%/u],
  [/何时|几时|什么时候|哪天|几号|时间|日期|几点/u, /\d[年月日号点:]|周[一二三四五六日末]|今天|明天|下周|月底|时间|日期/u],
  [/价钱|价格|预算|费用|多少钱|成本|收费/u, /价钱|价格|预算|费用|成本|收费|元|免费/u],
  [/为什么|为何|原因/u, /因为|所以|为了|原因|希望|让|便于/u],
  [/几[个处条种只]|多少[个处条种只]/u, /[零一二三四五六七八九十百千万两\d]+\s*[个处条种只]/u],
  [/作者|谁画|谁做|谁写|谁设计|叫什么名字/u, /作者[是：:]|署名|由.+(?:创作|设计|绘制|完成)/u],
  [/获奖|得奖|什么奖|哪些奖/u, /获.{0,12}奖|荣膺|得奖/u],
  [/颜色|什么色|哪种色/u, /色|配色|色调/u],
  [/地点|地址|在哪里|在哪儿|位置/u, /地点|地址|位于|坐落|位置|在.{2,}/u],
] as const;

function options(copy: ReturnType<typeof readCopy>, question: string) {
  const query = question.normalize("NFKC").replace(/\s/gu, "");
  const requested = topics.filter(([pattern]) => pattern.test(query));
  const overview = /讲了什么|说了什么|介绍一下|概括|总结|讲讲|说说|主要内容|这是什么|怎么看|亮点|什么意思/u.test(query);
  // A shared subject (e.g. the title) alone cannot substantiate a fact.
  // Outside known fact types, only quote an explicit passage lookup.
  const lookup = /(?:提到|提及|写到|说到|关于)(?:了|过)?([^，。？！?]{2,40}?)(?:的内容|吗|么|呢|了吗)?[。？！?]*$/u.exec(query)?.[1];
  const terms = new Set(Array.from(query.matchAll(/(?=([\p{L}\p{N}]{2}))/gu), m => m[1]));
  const parts = [copy.body, copy.quote, copy.title].flatMap(text => text.split(/(?<=[。！？；])|[\r\n]+/u));
  const matches = parts.map(s => s.trim()).filter(Boolean).flatMap(text => {
    if (requested.some(([, fact]) => !fact.test(text))) return [];
    const overlap = Array.from(text.matchAll(/(?=([\p{L}\p{N}]{2}))/gu)).filter(m => terms.has(m[1])).length;
    if (!requested.length && !overview && (!lookup || !text.includes(lookup))) return [];
    return [{text, overlap}];
  }).sort((a, b) => b.overlap - a.overlap);
  const choices = [...new Set(matches.map(m => m.text))].slice(0, 3).map(sentence => ({
    text: "原帖里写的是「" + (sentence.length > 360 ? sentence.slice(0, 360) + "…" : sentence) + "」",
    selector: {topic: "work", action: "quote", requested: true} as const,
  }));
  return [...choices, {
    text: "这条帖子没有明确写到这一点，我不知道。",
    selector: {topic: "unknown", action: "decline", requested: false} as const,
  }];
}

// Like an artifact lookup, a scoped read never enters task planning, IM
// history, notifications or a subsequent model prompt. Re-read on retries.
export async function discussPost(
  store: PlatformStore, owner: string, agentId: string, input: Record<string, unknown>,
  authorized: () => boolean, driver?: CloudLlmDriver,
) {
  const {post_id, client_message_id, body} = input;
  if (typeof post_id !== "string" || !/^[\w-]{1,128}$/u.test(post_id) ||
      typeof client_message_id !== "string" || !client_message_id.trim() || client_message_id.length > 160 ||
      typeof body !== "string" || !body.trim() || body.length > 16_000 ||
      Object.keys(input).some(k => !["main_id", "client_message_id", "body", "post_id"].includes(k))) {
    throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "请选择一条原帖，单独发送问题。");
  }
  const main = store.projectReviews.main(owner);
  if (!authorized() || !main || main.actor_id !== agentId || store.getActorById(owner)?.kind !== "human") unavailable();
  const copy = readCopy(store, owner, post_id);
  const allowed = () => {
    if (!authorized() || store.projectReviews.main(owner)?.actor_id !== agentId) return false;
    try {
      const now = readCopy(store, owner, post_id);
      return now.author === copy.author && now.title === copy.title && now.body === copy.body && now.quote === copy.quote;
    } catch { return false; }
  };
  const answer = await selectApprovedReply(store, {owner, agentId, allowed}, prompt, options(copy, body), driver);
  if (!allowed()) unavailable();
  if (!answer) throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 503, "主 Agent 暂时无法回复，请重试。");
  const {thread} = store.createOrGetDirectThread(owner, main.handle);
  return {status: "final", thread_id: thread.thread_id, post_id, body: answer};
}
