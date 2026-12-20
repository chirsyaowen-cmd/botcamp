/** Only short, self-contained questions. Project proposals, quoted text and
 * ongoing searches stay in the existing intent/confirmation flow. */
export function contactQuestion(text: string) {
  const query = text.normalize("NFKC").trim();
  if (query.length > 160 || /[“”「」"'\n]|假如|如果|也许|可能|以后|不要|不用|不想|别帮|持续|长期/u.test(query)) return;
  const request = query.replace(/^(?:我(?:这次)?(?:想|需要|希望|要))?(?:请你?|能否|可以|能不能|能)?(?:帮我看看|帮我|给我|为我)?/u,"")
    .replace(/^[为给][\p{L}\d -]{1,32}?(?=推荐|找|寻找)/u,"").trim();
  const match = /^(?:推荐|找找|找|寻找)(?:一下)?\s*(?:几个|[一几]?[位个名些])?(?:合适的?|适合我的|我的)?((?:有创业(?:经验|经历|背景)的)?(?:(?:产品|平面|视觉|交互|品牌|包装|网页|UI|UX)?设计师|工程师|开发者|产品经理)|合作伙伴|合伙人|搭档|伙伴)[吗吧呢?。!]*$/iu.exec(request);
  return match?.[1];
}

export interface ContactEvidence {
  id: string;
  name: string;
  handle: string;
  role: string;
  bio: string;
  career: string;
  doing: string;
  experience: string;
  works: readonly {title:string;summary:string}[];
}
export interface ContactSuggestion {
  name: string;
  handle: string;
  evidence: string[];
}

const normalize = (s:string) => s.normalize("NFKC").toLowerCase().replace(/\s+/gu,"");
function termsFor(criteria:string) {
  const role = /(?:产品|平面|视觉|交互|品牌|包装|网页|ui|ux)?设计师|工程师|开发者|产品经理/u.exec(normalize(criteria));
  return [...(criteria.includes("创业") ? ["创业"] : []), ...(role ? [role[0]] : [])];
}

/** Match current, viewer-visible evidence only. Do not treat a person's
 * request for a teammate as evidence that they have that teammate's skills. */
export function suggestContacts(criteria:string, contacts:Iterable<ContactEvidence>): ContactSuggestion[] {
  const terms = termsFor(criteria);
  if (!terms.length) return [];
  const matches: {id:string; score:number; suggestion:ContactSuggestion}[] = [];
  for (const person of contacts) {
    const fields = [
      ["职业",person.role], ["工作经历",person.career], ["简介",person.bio],
      ["近况",person.doing], ["经历",person.experience],
      ...person.works.map(work=>["公开作品",work.title+"。"+work.summary] as const),
    ] as const;
    const hits = new Map<string,Map<string,string>>();
    for (const [label,value] of fields) {
      for (const part of value.split(/[，,。；;！!？?\n]/u)) {
        const clause = normalize(part);
        if (/不是|并非|没有|从未|未创业|无创业|不做|不会|招募|招聘|寻找|在找|求助|想找|需要/u.test(clause)) continue;
        for (const term of terms) {
          // A work can demonstrate a skill without declaring a job title.
          // Name only the wording the viewer could find on the profile.
          const skill = term==="设计师" ? /(?:产品|平面|视觉|交互|品牌|包装|网页|ui|ux)设计/u.exec(clause)?.[0] :
            term.endsWith("设计师") ? term.slice(0,-1) : undefined;
          const found = clause.includes(term) ? term : skill && clause.includes(skill) ? skill : undefined;
          if (!found) continue;
          const sources = hits.get(term) ?? new Map<string,string>();
          if (!sources.has(label) || found===term) sources.set(label,found);
          hits.set(term,sources);
        }
      }
    }
    if (hits.size !== terms.length) continue;
    const evidence:string[] = [];
    let score = 0;
    for (const [term,sources] of hits) {
      const strongest = [...sources].find(([,word])=>word===term) ?? [...sources][0];
      if (!strongest) continue;
      evidence.push(strongest[0]+"提到"+strongest[1]);
      score += sources.size + Number(strongest[1]===term) + Number(sources.has("职业") || sources.has("工作经历"));
    }
    matches.push({id:person.id, score, suggestion:{name:person.name,handle:person.handle,evidence}});
  }
  return matches.sort((a,b)=>b.score-a.score || a.id.localeCompare(b.id)).slice(0,3).map(m=>m.suggestion);
}

export function contactAnswer(suggestions:readonly ContactSuggestion[]) {
  return suggestions.length ? "可以先看看这些人：\n"+suggestions.map(({name,handle,evidence})=>
    name+(handle?"（@"+handle+"）":"")+" · "+evidence.join("，")).join("\n") :
    "现有联系人的可见资料里，还没找到同时符合这些条件的人。";
}
