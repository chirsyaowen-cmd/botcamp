import { collaborationTurn } from "@botcamp/contracts";
import type { PlatformStore } from "./platform-store.js";

// Calendar boundaries in China standard time, consistent with the platform's
// default timezone. Apply the range to the delivery, before counting/limiting.
function deliveryRange(period: string, now: Date) {
  const offset = 8 * 3600_000;
  const local = new Date(now.getTime() + offset);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth();
  const day = local.getUTCDate();
  const iso = (m: number, d: number) => new Date(Date.UTC(year, m, d) - offset).toISOString();
  if (period === "今天" || period === "昨天") {
    const start = day - Number(period === "昨天");
    return { from: iso(month, start), until: iso(month, start + 1) };
  }
  const start = month - Number(period.startsWith("上"));
  return { from: iso(start, 1), until: iso(start + 1, 1) };
}

// Only route explicit retrieval requests in the owner's main DM. Never send
// a lookup (including a miss) to a writing bot or save the result in IM.
export function lookupArtifacts(store: PlatformStore, viewerActorId: string, text: string) {
  const input = text.trim();
  const intent = input.match(/^(?:请你?|麻烦你?|帮我|帮忙|能不能|能否|可以|我想|给我)*\s*(查找|搜索|找回|找找?|搜搜?|查一下)(?:出|一下|下)?\s*([\s\S]*)$/u);
  if (!intent || collaborationTurn(input)) return null;
  const raw = intent[2] ?? "";
  // Leave requests to find collaborators with the regular assistant.
  if (/(?:帮我|一起|适合|擅长|会).*(?:的人|的伙伴|的朋友|的合伙人)$/u.test(raw)) return null;
  if (intent[1] === "找" && /^(?:个|一位|人|谁|伙伴|合伙人|朋友|设计师|Codex|Claude)/iu.test(raw) &&
      !/清单|稿件|文件|任务|成果|原稿|提到|包含|文档/u.test(raw)) return null;
  const period = raw.match(/上个月|这个月|上月|本月|今天|昨天/u)?.[0];
  const query = raw.replace(period ?? "", "").trim()
    .replace(/^(?:那份|一份|之前|以前|的|里面|正文中?|提到过?|提过|写着|写了|包含|关于|有|(?:文件名|任务名|稿件名)(?:为|叫|是)|叫做?|名为|关键词是|\s)+/u, "")
    .replace(/[「」“”"《》]/gu, "").replace(/[？?。！!]+$/u, "")
    .replace(/的(?:那份)?(?:拍摄器材清单|拍摄清单|器材清单|清单|稿件|文档|文件|任务成果|成果|原稿|任务|稿子|邀请函)$/u, "")
    .replace(/^(.{2,})清单$/u, "$1 清单").trim();
  const result = store.searchPlatform({
    viewerActorId, query, scope: "artifacts",
    ...(period ? { delivery: deliveryRange(period, new Date()) } : {}),
  });
  const count = result.counts.artifacts;
  const body = !query ? "请告诉我任务名、文件名或稿件中的关键词。" :
    !count ? "没有找到符合条件的稿件。试试换个关键词，或去掉时间限制。" :
    count === 1 ? "找到了，点开可以看原稿。" :
    count > result.artifacts.length ? `找到 ${count} 份稿件，先显示最近的 ${result.artifacts.length} 份。` :
    `找到 ${count} 份稿件，请按任务和版本选择。`;
  return { status: "final", body, artifact_search: result };
}
