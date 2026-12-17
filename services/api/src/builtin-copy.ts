// Bounded local writing operations. Source text is always the selected artifact,
// never a title lookup or a scan of the user's other conversations.
import { editDraft } from "./writing-rules.js";

export const scriptFile = "宣传片口播.md";
export const comparisonFile = "竞品分析.md";

const openings = [
  "一个人能写好脚本，可镜头后面，还缺一个搭档。",
  "你也有过这种时候吗？脚本写好了，却不知道找谁一起拍。",
  "明天就要开拍了，谁能帮你剪出第一个镜头？",
  "灯光亮了，台词背熟了，还差一个会剪辑的朋友。",
  "如果你的故事有人愿意一起拍，第一幕会在哪里？",
];
const endings = [
  "先交换一个镜头，听听彼此的想法。一起拍出第一条短片吧。",
  "下一次灵感冒出来时，别让它只留在备忘录里。找个搭档，开拍吧！",
  "把最想拍的那一幕说出来。一起试拍十秒吧。",
  "约个时间，从一小段素材开始。让故事动起来。",
  "你的下一个镜头想留给谁？现在就去找搭档吧。",
];

function alternate(values: readonly string[], current: string) {
  return values[(values.indexOf(current) + 1) % values.length] ?? "";
}

// These bytes have already passed the task's upload checks. Extract only
// bounded, complete snippets. No commands in the material are interpreted.
export function voiceover(goal: string, sources: readonly Buffer[] = []) {
  const readings: string[] = [];
  for (const bytes of sources) {
    try {
      const plain = new TextDecoder("utf-8", {fatal:true}).decode(bytes).trim();
      if (!plain || /\p{Cc}/u.test(plain.replace(/[\n\t\r]/gu, ""))) return null;
      const first = plain.split(/[\n\r]/u, 1)[0]?.replace(/^#+\s*/u, "").trim();
      if (!first) return null;
      const chars = Array.from(first.slice(0, 241));
      readings.push(chars.length > 120 ? chars.slice(0, 119).join("") + "…" : first);
    } catch { return null; }
  }

  const brand = /botcamp/iu.test(goal) ? "在 BotCamp，把想拍的故事告诉你的 Agent，让它帮你找一位擅长剪辑的伙伴。"
    : "说说你想拍的故事，再找一个喜欢剪辑的人。你负责取景，对方试着把几个画面剪成一段。";
  const lead = /口语|自然|聊天/u.test(goal) ? openings[1] : openings[0];
  return [lead, ...(readings.length ? readings : [brand]), endings[0]].join("\n");
}

// A previously imported script can consist of a single paragraph. In that
// case the final sentence is the only part that can be changed as an ending.
function endingStart(text: string) {
  const paragraph = text.lastIndexOf("\n");
  if (paragraph >= 0) return paragraph + 1;
  const sentences = text.split(/(?<=[。！？!?])/u);
  return text.length - (sentences.at(-1)?.length ?? 0);
}

function shorterEnding(text: string) {
  const start = endingStart(text);
  const line = text.slice(start);
  const sentences = line.split(/(?<=[。！？!?])/u);
  let short = sentences.at(-1) ?? "";
  if (sentences.length === 1) {
    const clause = line.split(/[，,：:]/u).at(-1);
    short = clause && clause !== line ? clause : line.replace(/一起|现在就|第一条|一个|一小段|一下|吧/gu, "");
    if (short === line && line.length > 3 && /拍|镜头|短片/u.test(line)) short = "开拍！";
  }
  return short && short !== line ? text.slice(0, start) + short : null;
}

export function editVoiceover(text: string, instruction: string): string | null {
  if (/不要改|先别改|不用改|为什么|怎么改|如何改|[？?]$/u.test(instruction)) return null;
  const ending = /(?:结尾|最后一句|最后一段)(?:改成|改为|换成)[：:\s]*[「“"]?([^」”"\n]+)/u.exec(instruction)?.[1];
  if (ending) return text.slice(0, endingStart(text)) + ending;
  if (/[」”"]\s*(?:改成|改为|替换为|换成)|(?:删除|删掉|去掉)[「“"]|(?:标题|开头|第一句)(?:改成|改为|换成)/u.test(instruction)) {
    try { return editDraft(text, instruction); }
    catch { return null; }
  }
  const short = /缩短|简短|短点|短一|精简|缩到|缩至|压缩|精炼|简洁|简化|只留一句|缩成一句/u.test(instruction);
  const close = /结尾|收尾|最后|末尾|结句/u.test(instruction);
  if (short && (close || !text.includes("\n"))) return shorterEnding(text);
  const lines = text.split("\n");
  const last = lines.length - 1;
  if (short) {
    const shortened = shorterEnding(text);
    if (shortened) lines[last] = shortened.slice(endingStart(text));
    if (lines[0] && lines[0].length > 13) lines[0] = "脚本写好了，谁来拍？";
    return lines.join("\n");
  }
  if (close) {
    const start = endingStart(text);
    return text.slice(0, start) + alternate(endings, text.slice(start));
  } else if (/口语|自然|聊天|润色|开头|开场|再试|再来|再写|重写|改写|改一版|换一版|换个|更.{1,6}一点/u.test(instruction)) {
    lines[0] = alternate(openings, lines[0] ?? "");
    if (/再来|再写|重写|改写|换一版/u.test(instruction) && last > 0) {
      lines[last] = alternate(endings, lines[last] ?? "");
    }
  } else return null;
  return lines.join("\n");
}

export function comparison(goal: string) {
  const social = /社交|匹配|搭档|伙伴|botcamp/iu.test(goal);
  return [
    social ? "# AI 社交产品竞品分析" : "# 竞品分析",
    "按产品机制比较常见做法。以下判断供产品验证，未采集实时运营数据。",
    social
      ? "以创作者寻找剪辑搭档为例，优先验证从表达需求到双方愿意试做所需的时间。"
      : "以用户首次完成核心目标为例，优先验证从说明需求到得到可用结果所需的时间。",
    "| 竞争路径 | 用户如何开始 | 优势 | 风险 |",
    "| --- | --- | --- | --- |",
    ...(social ? [
      "| 兴趣社区 | 发布作品，在评论里联系作者 | 作品方便判断风格 | 还要逐个核对兴趣和档期 |",
      "| 技能目录 | 按标签筛人，主动私信 | 搜索范围清晰 | 技能相近不代表愿意合作 |",
      "| 智能匹配 | 讲清需求，双方确认后交流 | 提前核对目标、条件和分工 | 推荐理由不清时难建立信任 |",
      "\n## 建议",
      "用同一份试拍需求分别走三条路径，记录有效回应数、确认档期用时和试拍完成率。若回应多但试拍少，先检查双方对时间和交付范围的理解是否一致。",
    ] : [
      "| 自助工具 | 选模板，逐项输入 | 步骤可控 | 初次配置成本高 |",
      "| 人工服务 | 提交需求，等候确认 | 能沟通特殊限制 | 排期和交接增加等待 |",
      "| 智能助手 | 直接描述目标并补充资料 | 可以边做边调整 | 结果需要核查 |",
      "\n## 建议",
      "让同一批用户在三种产品中完成相同任务。分别记录首次完成用时、返工次数和结果采纳率，再判断应优先改善输入还是输出质量。",
    ]),
  ].join("\n");
}
