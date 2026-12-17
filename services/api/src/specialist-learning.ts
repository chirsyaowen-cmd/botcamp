import {
  containsOtherSpeaker, extractStyles, learnStyle, maskMemoryText, privatePreferences,
  type StyleDecision,
} from "@botcamp/contracts";
import { botRankFor } from "./botrank/service.js";
import type { PlatformStore } from "./platform-store.js";

export { mergeStyle } from "@botcamp/contracts";

function unsafe(text: string) {
  return maskMemoryText(text)?.count !== 0;
}

/** Input must be the owner's plain corrections, never quoted messages,
 * handed-over documents, assistant responses or another assistant's history. */
export function learn(text: string, previousInputs: readonly string[] = []): StyleDecision {
  if (containsOtherSpeaker(text)) return { sensitive: false };
  if (unsafe(text)) return { sensitive: true };
  return learnStyle(text, previousInputs.filter(input => !containsOtherSpeaker(input) && !unsafe(input)));
}

export function extract(text: string, feedback: readonly string[] = []) {
  return extractStyles(text, feedback.filter(input => !containsOtherSpeaker(input) && !unsafe(input)));
}

// Map a complete, low-risk preference to an instruction. Never return the
// actual note, subject-specific writing rules, matching data or a partial
// match from a longer personal statement.
const general: [RegExp, string][] = [
  [/^(?:简洁|简短|精炼|精简)$/, "表达简洁"],
  [/^(?:详细|详尽)$/, "解释详细"],
  [/^直接$/, "表达直接"],
  [/^先[说给]结论$/, "先说结论"],
  [/^中文$/, "用中文表达"],
  [/^英文$/, "用英文表达"],
];

function generalStyle(text: string) {
  const normalized = text.normalize("NFKC").trim().replace(/[。!.]+$/u, "")
    .replace(/^(?:以后|今后|平时|通常|现在)?[, ]*我(?:平时|通常|一般|一直|现在|更|比较|最|很|特别){0,3}(?:喜欢|偏好|习惯|偏爱)/u,"")
    .replace(/^(?:用|看|写)?(?:表达|语言|回复|回答|沟通|解释|说话)?(?:要|更|保持)?/u,"")
    .replace(/(?:的?(?:表达|语言|回复|回答|沟通|解释))$/u,"");
  return general.find(([pattern]) => pattern.test(normalized))?.[1];
}

/** Call immediately before dispatch with the persisted permission for
 * this owned specialist. Revoking or editing the main memory applies to
 * the very next invocation without synchronizing a second copy. */
export function generalStyles(store: PlatformStore, owner: string, allowed: boolean): string[] {
  if (allowed !== true || store.getActorById(owner)?.kind !== "human") return [];
  const {items} = botRankFor(store).personal(owner, {kind: "list"});
  const result = new Set<string>();
  for (const item of privatePreferences(items)) {
    const style = generalStyle(item.text);
    if (style) result.add(style);
  }
  return [...result];
}
