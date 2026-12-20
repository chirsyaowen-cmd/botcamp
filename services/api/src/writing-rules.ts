export const rulesHelp = "内置规则可写文章、缩短、续写或按指定文字替换。其他要求请连接模型。";
export function editDraft(previous: string, instruction: string): string {
  const replace = /(?:把|将)?[「“"]([^」”"]+)[」”"]\s*(?:改为|改成|替换为|换成)\s*[「“"]([^」”"]+)[」”"]/u.exec(instruction);
  const remove = /(?:删除|删掉|去掉)[「“"]([^」”"]+)[」”"]/u.exec(instruction);
  const literal = replace?.[1] ?? remove?.[1];
  if (literal) {
    if (previous.indexOf(literal) < 0 || previous.indexOf(literal) !== previous.lastIndexOf(literal)) {
      throw Error("没有找到唯一的原文，请核对后重新选择。");
    }
    return previous.replace(literal, () => replace?.[2] ?? "");
  }
  const opening = /(?:标题|开头|第一句)(?:改成|改为|换成)[：:\s]*[「“"]?([^」”"\n]+)/u.exec(instruction);
  if (opening?.[1]) {
    const value = opening[1];
    return previous.replace(/^[^\n]+/u, () => value);
  }
  if (/更短|短一|精简|简短|简洁|缩短|缩到|缩至|压缩|删减|精炼/u.test(instruction)) {
    const sentences = previous.split(/(?<=[。！？])|\n+/u).filter(Boolean);
    if (sentences.length > 1) return sentences.filter((_, i) => i % 2 === 0).join("\n\n");
    return Array.from(previous).slice(0, Math.ceil(Array.from(previous).length * .7)).join("") + "…";
  }
  if (/口语|自然|像聊天|小红书/u.test(instruction)) {
    return "你有没有遇到过这样的事？\n\n" + previous
      .replaceAll("我们可以", "咱们可以").replaceAll("进行", "做").replaceAll("因此", "所以");
  }
  if (/开头|开篇|结论|先说|重点/u.test(instruction)) {
    const lines = previous.split(/\n+/u);
    const lead = lines.findIndex(line => /结论|重点|关键|建议|下一步/u.test(line));
    const [first] = lines.splice(Math.max(lead, 0), 1);
    return ["先说结论：" + first?.replace(/^(?:先说)?结论[：:]/u, ""), ...lines].join("\n\n");
  }
  if (/续写|扩写|继续|改写|润色|补充|加上|增加|再写|结尾/u.test(instruction)) {
    const extra = /(?:补充|加上|增加|结尾)[：:\s]*[「“"]([^」”"]+)[」”"]/u.exec(instruction)?.[1];
    return previous + "\n\n" + (extra ?? "接下来，找一位真正遇到这个问题的人，听听他上一次是怎么处理的。试过一次，再一起回头看，究竟哪一步值得留下？");
  }
  if (/表情|emoji/iu.test(instruction)) return previous;
  throw Error(rulesHelp);
}

// Intentionally bounded. No synthetic consultation, facts, or external actions.
export function writingRules(turn: {text:string; previous?:string | null | undefined; methods:readonly string[]; references:readonly string[]; general:readonly string[]; description:string}): string {
  const {text, previous, references} = turn;
  const style = [...turn.general, ...turn.methods, text].join("\n");
  const allowEmoji = /小红书|加.{0,3}表情|使用表情/u.test(turn.description + style) &&
    !/(?:不用|禁止|无需|避免|去掉|不要|别|删除|不加).{0,6}(?:表情|emoji)/iu.test(style);
  let draft: string;
  if (previous) draft = editDraft(previous, text);
  else {
    if (!/写|文章|稿|文案|笔记|公众号|小红书|开头|开场|介绍|口播|短视频|围绕|素材/u.test(text)) throw Error(rulesHelp);
    const subject = text.replace(/^(?:请|给我|帮我|麻烦|再)*写(?:一篇|一条|个|份)?(?:介绍)?/u, "");
    const topic = /[「《“"]([^」》”"\n]{1,70})[」》”"]/u.exec(text)?.[1] ||
      /(?:主题[是为：:]*|关于|围绕|介绍|聊聊)[「《“"]?([^，。；！？\n]{1,60}?)(?:的?(?:公众号|文章|小红书|笔记)|[，。；！？\n]|$)/u.exec(text)?.[1] ||
      /^(?!公众号|小红书|文章|笔记)([^，。；！？\n]{1,45}?)的?(?:公众号|小红书|文章|笔记)/u.exec(subject)?.[1] ||
      references[0]?.split(/[。！？\n]/u)[0]?.slice(0, 45) || "从一次小合作找到合适的伙伴";
    const brief = /简洁|简短|精简|精炼|短句|短一/u.test(style);
    const lead = /先说|结论|重点|直接|开头简明/u.test(style);
    const talk = /口语|自然|聊天/u.test(style);
    const sections = /小标题|分段|层次/u.test(style);
    const partners = /伙伴|合伙人|协作|合作|独立开发|botcamp/iu.test(topic + (references[0] ?? ""));
    const point = partners ? "想知道两个人合不合拍，先一起做一件小事。" :
      talk ? "别急着拿出完整方案，先把最想解决的那件小事讲清楚。" :
        "先把问题缩小，做一次能看到结果的尝试。";
    const example = "例如，准备一页介绍时，先请一位读者看开头，再问他记住了什么。听到的答案，比反复调整措辞更能指出问题。";
    const material = references.slice(0, 3).map(r => r.split(/\n/u)[0]?.slice(0, 120)).filter(s => s && s !== topic).join("　");
    const story = /案例开篇|故事开头/u.test(style) && !lead;
    const scenario = partners
      ? "比如，约一位设计师一起改一页产品介绍。你负责讲清用户遇到的难题，对方画出解决问题的第一步。半小时后，拿给没见过产品的人试读。"
      : example;
    const intro = "说起「" + topic + "」，每个人想到的细节都不一样。";
    draft = [
      lead ? "先说结论：" + point : story ? scenario : topic,
      lead || story ? topic : point,
      material,
      !brief && (sections ? "一、从眼前的场景开始\n" : "") +
        (talk ? "你有没有发现，同一个问题，换个人来讲就会有完全不同的答案？" : intro) +
        (partners ? "用一次小合作看看彼此怎么描述需求、怎么面对分歧，也看看遇到困难时谁愿意接着想办法。" :
          "把各自的期待说清楚，再选一个能在今天做完的动作。"),
      !brief && !story && scenario,
      (!brief && sections ? "二、留下可验证的结果\n" : "") +
        (partners ? "下一步，约好复盘的时间。聊聊哪里配合得顺，哪里还要磨合，再决定要不要一起走下去。" :
          "下一步，约好什么时候回来看结果。保留管用的做法，再改不顺手的地方。"),
    ].filter(Boolean).join("\n\n");
  }
  if (!allowEmoji) draft = draft.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "");
  else if (!/\p{Extended_Pictographic}/u.test(draft)) draft = "💡 " + draft;
  const limit = /(?:不超过|控制在|缩至|缩到|压缩到|最多|限)?\s*(\d{1,5})\s*(?:个)?字/u.exec(text);
  if (limit) draft = Array.from(draft).slice(0, Number(limit[1])).join("");
  return draft.trim();
}
