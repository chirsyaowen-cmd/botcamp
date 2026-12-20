/** A single reply is an immutable edition, including when it has no task card. */
export interface DraftContribution {
  readonly actor_id: string;
  readonly name: string;
  readonly role: "draft" | "revision" | "summary" | "review" | "feedback";
}

export interface DraftActivity {
  readonly revision: number;
  readonly progress: string | null;
  readonly contributors: readonly DraftContribution[];
  readonly review: "none" | "incomplete" | "partial" | "verified";
  readonly issue: string | null;
  readonly review_topic?: "release" | "feature" | "statement";
}

const roles = { draft: "起草", revision: "改稿", summary: "汇总", review: "核对功能", feedback: "提供核对意见" };

export function draftByline(contributors: readonly DraftContribution[]): string {
  return contributors.map(c => c.name + " " + roles[c.role]).join(" · ");
}

// A selection must be an explicit, standalone instruction. Questions, negations
// and quoted examples never imply permission to select or revise a manuscript.
export function draftSelection(body: string): { revision: number | null } | null {
  if (!body.includes("定稿")) return null;
  const match = body.replace(/\s/gu, "").match(
    /^请?(?:帮我)?(?:就用|就选|把|用|选)?(?:第?([一二三四五六七八九十]|\d+)版|v(\d+))(?:就|作为|设为|标为|标记为|可以)?定稿[了吧啦]?[。！!]*$/iu,
  );
  const n = match?.[1] ?? match?.[2];
  if (!n) return { revision: null };
  return { revision: /^\d+$/u.test(n) ? Number(n) : "零一二三四五六七八九十".indexOf(n) };
}

// The UI and API must agree before a request can be sent to a revision endpoint.
export function draftReviewIntent(body: string): "review" | "skip" | undefined {
  const text = body.replace(/[“「"][^”」"]*[”」"]/gu, "").trim();
  if (/(?:不用|不要|别|不必|先不|无需|不需要|暂不)(?:再|帮我|\s|请|让|codex|claude){0,8}(?:复核|检查|核实|核对|查证|查)/iu.test(text)) {
    return /改成|换成|缩短|精简|改为|替换|润色|改得|改短|改写|改稿/u.test(text) ? undefined : "skip";
  }
  if (/复核清单|核对清单|核对表|谁.{0,8}(核对|复核|检查|核实)|为什么.{0,6}没核对|核对过吗/u.test(text)) return;
  if (/复核|检查|核实|核对|查证|查一?下|查查|审查|校对|有没有问题|上线了?吗|是否.{0,5}上线|确认.{0,16}(上线|发布|支持)|fact[- ]?check|verify/iu.test(text)) return "review";
}

export interface DraftSource {
  readonly task_id: string;
  readonly revision: number;
  readonly artifact_id: string;
  readonly expected_revision: number;
  /** UTF-16 offset and exact selected text within the specified artifact. */
  readonly selection?: { readonly start: number; readonly text: string };
}
