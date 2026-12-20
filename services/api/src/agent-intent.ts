import { collaborationTurn, draftReviewIntent, draftSelection, preferencePlan } from "@botcamp/contracts";
import { asksAboutDraft, isEditingRequest, isWritingRequest } from "./draft-activity.js";
import { requestedVersion } from "./draft-review.js";

/** Only rooms visible to the requester. This resolver never constructs a model prompt. */
export interface Room {
  readonly thread: { thread_id: string; title: string; last_message_at: string };
  readonly messages: readonly { body: string; sender: { kind: string }; created_at: string }[];
  readonly draft?: {
    task_id: string;
    revision: number;
    artifacts: readonly { filename: string; content: string }[];
  } | null;
}

export type AgentIntent =
  | { kind: "chat" }
  | { kind: "discussion" | "draft"; title: string; thread_id?: string }
  | { kind: "materials"; thread_id: string }
  | { kind: "continue"; thread_id: string; revision?: number }
  | { kind: "clarify"; body: string; candidates: string[] };

const dayMs = 86_400_000;
const localDay = (time: number) => Math.floor((time + 8 * 3_600_000) / dayMs);
const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]/gu, "");
const topic = /口播|竞品|融资|面试邀请|公众号|小红书|产品介绍|拍摄清单|邮件|脚本|邀请函|周报|月报|合同|提案|演讲稿|新闻稿|海报|简历|论文|攻略/u;
const period = /今天|昨天|前天/u;
const revisionWord = /第\s*[零一二三四五六七八九十百两\d]+\s*版|\bV\s*\d+/iu;
const discuss = /^(?:(?:请|帮我|我们|我想|一起|接着|再|继续|来|先|想和你|跟我)\s*)*(?:讨论|聊聊?|谈谈?|商量|探讨)(?:一下|一聊|下)?\s*/u;

function titleOf(text: string, discussion = false): string {
  const first = text.trim().split(/[，,。；;！!？?\n]/u).find(Boolean) ?? text;
  const subject = first.replace(discuss, "")
    .replace(/^(?:(?:麻烦你?|请你?|帮忙|帮我|给我|我想要?|再|另外|重新|一起|根据附件)\s*)+/u, "")
    .replace(/^(?:为|给)[\p{L}·]{1,10}?(?=写|起草|拟)/u, "")
    .replace(/^(?:撰写|写|创作|做|生成|完成|起草|整理|制作|拟|准备)(?:一[篇份段封个条版])?\s*/u, "")
    .replace(/^(?:上次|昨天|今天|之前)的?/u, "").trim();
  const name = subject || first;
  return Array.from(discussion && !name.endsWith("讨论") ? name + "讨论" : name).slice(0, 40).join("");
}

function clarify(matches: Room[], body = "找到多个可能的任务，请确认要继续哪一个。"): AgentIntent {
  return { kind: "clarify", body: matches.length ? body : "没有找到对应的任务，请核对名称或指定原稿。",
    candidates: matches.map(r => r.thread.thread_id) };
}

// A named task, recipient or quoted passage is a constraint, never a hint to
// edit an unrelated recent draft. Only the owner's words describe their intent.
function narrow(rooms: Room[], query: string, now: number, literal?: string) {
  const recipient = /(?:写给|给|为)(?!我|这|那)([\p{L}·]{2,12}?)(?=写|做|拟|起草|的那|的这)/u.exec(query)?.[1];
  const label = topic.exec(query)?.[0];
  const named = /[《「“"]([^》」”"]{2,64})[》」”"]/u.exec(query)?.[1];
  const titleMatch = /(?:把|将|改一下|修改|续写|润色|继续|昨天|上次|之前)([^，,。；;！!？?]{2,48}?)(?=第[零一二三四五六七八九十百两\d]+版|[vV]\d+|的(?:开头|结尾|标题|最后一段)|(?:缩短|改短|改成|改为|换成|重写|精简))/u.exec(query)?.[1]
    ?.replace(revisionWord, "").replace(/(?:今天|昨天|前天|上次|以前|之前|给.+?写的?|那[篇份段个封]|这[篇份段个封]|的)/gu, "");
  const subject = titleMatch && !/^(?:稿子?|稿件|原稿|文稿|版本|文案|文章|旧稿|那版|这版|它|我|你|刚才|标题|结尾|开头|最后一段|最后一句|面试时间|时间|第一句|正文|这段话)$/u.test(titleMatch)
    ? titleMatch : label;
  const keys = [recipient, subject, named].filter(Boolean).map(v => normalize(v ?? ""));
  let matches = rooms.filter(room => {
    const entries = [room.thread.title, ...room.messages.filter(m => m.sender.kind === "human").map(m => m.body),
      ...(room.draft?.artifacts.map(a => a.filename) ?? [])].map(normalize);
    return keys.every(key => entries.some(s => s.includes(key))) &&
      (!literal || room.draft?.artifacts.some(a => a.content.includes(literal)));
  });
  if (!keys.length && !literal) {
    const exact = matches.filter(r => normalize(query).includes(normalize(r.thread.title)));
    if (exact.length) matches = exact;
  }
  const date = period.exec(query)?.[0];
  if (date && matches.length > 1) {
    const day = localDay(now) - ["今天", "昨天", "前天"].indexOf(date);
    const sameDay = matches.filter(r => [r.thread.last_message_at, ...r.messages.map(m => m.created_at)]
      .some(time => localDay(Date.parse(time)) === day));
    if (sameDay.length) matches = sameDay;
  }
  return { matches, explicit: !!date || !!literal || !!keys.length || /之前|上次|原来|以前|那[篇份个段封]/u.test(query) };
}

function lastRequest(room: Room) {
  const time = room.messages.findLast(m => m.sender.kind === "human")?.created_at ?? room.thread.last_message_at;
  return Date.parse(time);
}

// Only attach to an existing context on an explicit addendum. An independent
// upload or a new work request must not inherit permissions from the last task.
function attachmentIntent(body: string, rooms: readonly Room[], now: number): AgentIntent {
  const fresh = { kind: "draft" as const, title: titleOf(body) || "附件资料" };
  const text = normalize(body);
  const addendum = /(?:再?(?:补充?|追加|添加|附上|补发)(?:一?[个份张件些]|一下|点)?)(?:附件|文件|资料|素材|材料|数据)$/u;
  const declaration = /^(?:这(?:个|份|张|里)?|附件)(?:是|属于|用于|给)/u;
  const declared = declaration.test(text) && /(?:附件|文件|资料|素材|材料|数据)$/u.test(text);
  if (!addendum.test(text) && !declared || /改写|重写|修改|起草|撰写|写一|做一|整理|统计|汇总|计算|生成|制作|请分析|帮我分析/u.test(text)) return fresh;
  const hint = text.replace(declaration, "").replace(addendum, "")
    .replace(/(?:附件|文件|资料|素材|材料|数据)$/u, "")
    .replace(/^(?:请|帮我|给|为|向)+/u, "").replace(/的$/u, "");
  if (!hint && (!rooms.length || !addendum.test(text))) return fresh;
  const immediate = /^(?:这[个篇份]任务|刚才的?|上一个任务|这[个份篇]|刚才那[个篇份])?$/u.test(hint);
  let matches: Room[];
  if (immediate) {
    const last = rooms.reduce((latest, room) => Math.max(latest, lastRequest(room)), 0);
    matches = rooms.filter(room => lastRequest(room) === last);
  } else {
    const key = hint.replace(period, "").replace(/^(?:的|上次的?|之前的?|那[份篇个])/u, "");
    const candidates = rooms.filter(room => normalize(room.thread.title).includes(key) ||
      room.messages.some(m => m.sender.kind === "human" && normalize(m.body).includes(key)));
    matches = narrow(candidates, hint, now).matches;
  }
  const selected = matches[0];
  if (!selected || matches.length !== 1) return clarify(matches, "请确认这份资料要补充到哪项任务。");
  return {kind: "materials", thread_id: selected.thread.thread_id};
}

export function resolveAgentIntent(
  text: string, history: readonly Room[] | (() => readonly Room[]), hasFiles: boolean, now = Date.now(),
): AgentIntent {
  const body = text.trim();
  const chat = { kind: "chat" } as const;
  const load = () => typeof history === "function" ? history() : history;
  if (hasFiles) return attachmentIntent(body, load(), now);
  if (!body || preferencePlan(body, []) || collaborationTurn(body) ||
      /^(?:请|帮我|麻烦你?)?(?:查找|搜索|找回|找找|搜搜?|提醒|取消提醒|每天|每周|每月|定时|以后每)/u.test(body) ||
      /(?:开会|会议).{0,8}(?:改为|改到|改成|调整|取消)|(?:他|她|同事|朋友)说[：:,，]|^(?:“|「|如果|假如)/u.test(body)) return chat;

  const plain = body.replace(/[「“"][^」”"]*[」”"]/gu, "");
  const mention = revisionWord.test(plain);
  const selection = draftSelection(body);
  const edit = isEditingRequest(plain) || /替换|再试|调整(?:到|为)|扩写|续写|换一个|(?<!参)加上|更短|短一?点|自然一?点|换一版|开头.{0,5}(?:结论|重点)/u.test(plain);
  const inspection = asksAboutDraft(plain) || /多少个?字|字数|几个字|署名|读多久|几秒|这版|这一版/u.test(plain);
  const review = draftReviewIntent(body);
  const question = /[吗呢?？]$|为什么|怎么写|如何写|怎么改|如何改|什么是|是什么意思|注意什么|有哪些|要多久|有什么区别/u.test(plain);
  const writing = isWritingRequest(body) ||
    /(?:写|整理|设计|制作|准备|生成|完成|做|拟|输出|创作).{0,36}(?:文章|公众号|小红书|介绍|面试邀请|口播|清单|脚本|计划|方案|报告|竞品|分析|表格|总结|简历|邮件|文案|海报|提案|稿件)|分析.{0,12}竞品/u.test(plain);
  const newDraft = /(?:写|拟|做|起草|准备|整理|生成|创作)一[篇段份封套个条]/u.test(plain) && !/再写一版|重写|续写|改写/u.test(plain);
  if (!question && (!edit || newDraft) && !selection && !mention && writing &&
      !/(?:不要|不用|别|无需|不想|如何|怎么|是否).{0,6}(?:写|生成|做|分析|制作|整理)/u.test(plain)) {
    return { kind: "draft", title: titleOf(body) };
  }

  const discussing = discuss.test(body) && !/聊聊天|聊点什么|聊会儿|随便聊|聊天|天气|近况|聊聊你|周末|心情/u.test(body)
    && body.replace(discuss, "").trim().length > 1;
  const finance = /融资(?:计划|方案|进展|额度|节奏|目标|预算|金额)|(?:本轮|这轮).{0,8}融资|估值|领投|出让.{0,8}股权/u.test(plain);
  if (!mention && !selection && (discussing || finance) && !/稿件|原稿|文章|稿子|文案/u.test(plain)) {
    const title = titleOf(body, true);
    const label = finance ? "融资" : topic.exec(body)?.[0];
    const existing = load().filter(r => !r.draft && (normalize(r.thread.title) === normalize(title) ||
      (label && r.thread.title.includes(label))));
    if (existing.length > 1) return clarify(existing);
    const current = existing[0];
    if (current && !/另一个|另一份|新的/u.test(body)) return { kind: "discussion",
      title: current.thread.title, thread_id: current.thread.thread_id };
    if (!question && !edit && (discussing || /^(?:我想|我们|关于|继续|再谈|考虑|规划|融资)/u.test(body))) {
      return { kind: "discussion", title };
    }
    return chat;
  }

  if (!edit && !review && !mention && !selection && !inspection) return chat;
  if (question && !mention && !selection && !inspection && !review) return chat;
  const quoted = /[「“"]([^」”"]+)[」”"]\s*(?:改成|改为|换成|替换为)/u.exec(body)?.[1];
  const literal = !mention ? quoted : undefined;
  const query = body.replace(/[「“"][^」”"]*[」”"]/gu, (v, i: number) =>
    quoted || /改为|改成|替换为|换成|补充|加上/u.test(body.slice(0, i)) ? "" : v);
  const rooms = load();
  const { matches, explicit } = narrow(rooms.filter(r => r.draft), query, now, literal);
  if (!matches.length && !mention && !selection && !edit && !explicit) return chat;
  let revision: number | undefined;
  try { revision = requestedVersion(plain); }
  catch { return clarify(matches, "请明确要使用哪一版原稿。"); }

  // A short immediate follow-up refers to the last user request. A late bot
  // receipt in another task must not steal the next turn.
  matches.sort((a, b) => lastRequest(b) - lastRequest(a));
  const room = matches[0];
  if (!room || matches.length > 1 && (explicit || (mention && !selection) ||
      lastRequest(room) === lastRequest(matches[1] ?? room))) return clarify(matches);
  if (!explicit && rooms.some(r => !r.draft && lastRequest(r) >= lastRequest(room))) {
    return clarify(matches, "刚才聊的是另一件事，请确认这次要继续哪份原稿。");
  }
  if (revision !== undefined && revision > (room.draft?.revision ?? 0) && !selection) {
    return clarify([room], "尚未找到指定版本，请核对原稿。");
  }
  return { kind: "continue", thread_id: room.thread.thread_id, ...(revision === undefined ? {} : {revision}) };
}
