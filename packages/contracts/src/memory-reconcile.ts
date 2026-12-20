import {containsOtherSpeaker, importMemory, memoryTextKey} from "./memory-import.js";
import {reviewMemory} from "./memory-review.js";
import {isMemorySyncText, redirectSync} from "./memory-sync-guard.js";
import {parsePersonalSummary, type PersonalEntry} from "./personal-agent.js";

// This is an alignment aid for local review only. It cannot create an edit,
// assign any part of a summary to a user or select an archive record.
function terms(value:string) {
  const words = new Set<string>();
  for (const word of memoryTextKey(value).match(/\p{Script=Han}+|\p{N}+|(?:(?!\p{Script=Han})\p{L})+/gu) ?? []) {
    if (!/^\p{Script=Han}/u.test(word)) words.add(word);
    else for (let i=1; i<word.length; i++) words.add(word.slice(i-1,i+1));
  }
  return words;
}

function align(originals:string[], drafts:PersonalEntry[]) {
  const sets = drafts.map(({text})=>({text,tokens:terms(text)}));
  const candidates = originals.map(original=>{
    const words = terms(original);
    return sets.map(({text,tokens},index)=>{
      let overlap = 0;
      for (const term of tokens) if (words.has(term)) overlap++;
      const score = text===original ? 2 :
        overlap<2 ? 0 : 2*overlap/(tokens.size+words.size);
      return {index,score};
    }).sort((a,b)=>b.score-a.score);
  });
  // A draft that could fit multiple requests (or vice versa) stays
  // unassigned. Returning both originals is safer than merging their terms.
  return candidates.map((row,i)=>{
    const best = row[0];
    if (!best || best.score<0.4 || best.score-(row[1]?.score??0)<0.08) return;
    if (candidates.some((other,j)=>j!==i && other.some(
      hit=>hit.index===best.index && best.score-hit.score<0.08))) return;
    return best.index;
  });
}

/** One local operation shared by the editor, CLI stdin and the scoped MCP
 * bridge. The file and summary are supplied explicitly, never fetched. A
 * malformed summary or a fabricated fact cannot contribute text to items. */
export function reconcileMemory(input:unknown) {
  if (!input || typeof input!=="object" || Array.isArray(input) ||
      Object.keys(input).some(key=>!["text","summary","source","recent","known"].includes(key)))
    throw new Error("请只提供所选原话、摘要、来源和筛选条件。");
  const {text,summary,source="AI",recent=false,known=[]} = input as Record<string,unknown>;
  if (typeof text!=="string" || typeof summary!=="string" || summary.length>40_000 ||
      typeof source!=="string" || typeof recent!=="boolean" || !Array.isArray(known))
    throw new Error("请检查原话、摘要和来源格式。");
  if (isMemorySyncText(summary)) throw new Error(redirectSync);
  const preview = importMemory(text,source,{recent,known});
  const {items,warnings} = preview;
  let drafts:PersonalEntry[]=[];
  try { drafts=parsePersonalSummary(summary,source); }
  catch {
    warnings.push("摘要格式无法识别，已仅按本人原话生成候选。");
  }
  const indices = align(items.map(c=>c.item.text),drafts);
  const checks = items.map(({item},i)=>{
    const index=indices[i];
    const draft=index===undefined?undefined:drafts[index];
    if (!draft || containsOtherSpeaker(draft.text)) return {status:"missing" as const};
    const review=reviewMemory(item.text,draft.text);
    if (review.issues.some(v=>v.code==="privacy")) return {status:"missing" as const};
    return {status:draft.text===item.text?"exact" as const:"changed" as const,
      summaryIndex:index,issues:review.issues};
  });
  const missing=checks.filter(c=>c.status==="missing").length;
  const changed=checks.filter(c=>c.status==="changed").length;
  const unlinked=drafts.length-(checks.length-missing);
  if (missing) warnings.push(missing+" 段原话没有明确对应的摘要，已补入本机预览，请逐条核对。");
  if (changed) warnings.push(changed+" 段摘要与原话不同，请核对遗漏或变更。");
  if (unlinked) warnings.push(unlinked+" 条摘要未对应可用的新原话，未作为新资料导入。");
  return {...preview,checks,missing,changed,unlinked,status:"pending_owner_review" as const};
}
