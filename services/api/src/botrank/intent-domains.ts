import { booleanValue, currency, durationDays, editingSkill, inequality, type IntentReader, magnitude, parseWindows } from "./intent-language.js";
import { priceMatches } from "./intent-trade.js";

const skills: Array<[string,RegExp]>=[
  ["摄影",/摄影师|摄像师|承接拍摄|提供拍摄/u],
  ["技术合伙人",/技术合伙人/u],
  ["视频剪辑",editingSkill],
  ["设计",/设计师|产品设计|界面设计|交互设计/u],
  ["KV Cache",/kv[\s_-]?cache|键值缓存/i],["数据库性能",/数据库(?:优化|性能)|database (?:performance|optimization)/i],
  ["分布式训练",/分布式训练|distributed training/i],["故障处理",/线上故障|incident response/i],
  ["AI Agent",/AI Agent|智能体开发/i],["项目交付",/客户交付|project delivery/i],
];
const services: Array<[string,RegExp]>=[
  ["翻译",/翻译|translat(?:e|or|ion)/i],["视频生成",/视频生成|生成视频|video generation|generate video/i],
  ["代码审查",/代码审查|代码评审|审查代码|code review|review code/i],["数据分析",/数据分析|分析数据|data analysis|analy[zs]e data/i],
];
const activities: Array<[string,RegExp]>=[
  ["羽毛球",/羽毛球|badminton/i],["乒乓球",/乒乓球|table tennis|ping[- ]pong/i],["网球",/网球|tennis/i],
  ["篮球",/篮球|basketball/i],["足球",/足球|soccer|football/i],["台球",/台球|桌球|billiards/i],
];

function extract(r:IntentReader,key:string,words:string[],aliases:[string,RegExp][]) {
  const explicit=r.field(key,...words);
  const input=explicit ?? r.text;
  const hit=aliases.find(([,re])=>re.test(input));
  if(hit) r.put(key,hit[0],input.match(hit[1])?.[0] ?? input);
  else if(explicit) {
    const value=key==="capability" ? explicit.replace(/^.{0,12}(?:主营业务|主业|主要业务|服务项目|主要服务)(?:是|为|包括|:|：)\s*/,"") : explicit;
    if(value)r.put(key,value,explicit);
  }
}

export function ratingGap(text:string) {
  return (/半级/.test(text)?"0.5":undefined) ?? /(?:水平差|级差|上下浮动|差距|差值|level gap|rating gap|within)\s*(?:改为|改成|调整为|更正为|不超过|至多|最多|小于|≤|<=)?\s*(\d+(?:\.\d+)?)/i.exec(text)?.[1];
}

export function parseSport(r:IntentReader) {
  r.place(true);
  extract(r,"activity",["活动"],activities);
  r.eq("activity");
  const raw=r.field("time","时间") ?? r.text;
  const windows=parseWindows(raw,r.options.offsetMinutes);
  if(windows.length) {
    r.intent.windows=windows;
    r.renamed.add("time");
    r.evidence("time",raw);
  } else if (r.field("time","时间") || /\d{4}-\d\d-\d\d/.test(r.text)) r.missing("time");
  const gap=r.field("level_gap","水平差") ?? ratingGap(r.text);
  if(gap) r.put("level_gap",Number(gap),gap);
  const partnerRange=/(?:\bpartners?\s+(?:from\s+)?levels?\s*|(?:对方|搭档|搭子|球友)(?:的)?(?:水平|级别)(?:为|在)?\s*)([0-7](?:\.\d+)?)\s*(?:-|–|~|to|至|到)\s*([0-7](?:\.\d+)?)(?!\.\d|[\d:点时])/i;
  const target=partnerRange.exec(r.text);
  const levels=r.parts.map(s=>s.replace(partnerRange,"")).filter(s=>!/水平差|差距|级差|level gap|rating gap/i.test(s)).join(" ");
  const rating=r.field("level","水平") ?? /(?:水平|等级|level|NTRP|rating)\s*[:：]?\s*([0-7](?:\.\d+)?)|(?<![\d.])([0-7](?:\.\d+)?)\s*级|(?<![\d.])([0-7]\.[05])(?![\d.])/i.exec(levels)?.slice(1).find(Boolean);
  if(rating && /^[0-7](?:\.\d+)?$/.test(rating)) r.put("level",Number(rating),rating);
  const level=r.facts.level;
  if(target) {
    const low=Number(target[1]),high=Number(target[2]);
    if(low<=high) {
      r.add({op:"between",field:"level",low,high});
      r.evidence("level",target[0]);
    } else r.missing("level");
  }
  if(typeof level==="number" && (!target || gap!==undefined)) {
    const tolerance=typeof r.facts.level_gap==="number" ? r.facts.level_gap : 0.5;
    r.add({op:"between",field:"level",low:level-tolerance,high:level+tolerance});
  } else if(gap!==undefined) r.missing("level");
  const form=r.field("format","单双打") ?? r.text;
  const singles=/单打|singles/i.test(form),doubles=/双打|doubles/i.test(form);
  if(singles || doubles) {
    const noSingle=/(?:拒绝|不打|不要|不接受|不涉及|不参与|no\s+|not\s+)(?:单打|singles)/i.test(form);
    const noDouble=/(?:拒绝|不打|不要|不接受|不涉及|不参与|no\s+|not\s+)(?:双打|doubles)/i.test(form);
    const primary=singles && !noSingle ? "singles" : "doubles";
    const strict=/(?:只打|只接受|仅限|仅打|只要|only|必须)/i.test(form);
    if(noSingle && noDouble) r.missing("format");
    else if(singles && doubles && !noSingle && !noDouble) r.put("format","either",form);
    else {
      const value=noDouble ? "singles" : primary;
      r.put("format",value,form);
      const rule={op:"in" as const,field:"format",values:[value,"either"]};
      if(!strict && /倾向|优先|prefer/i.test(form)) r.intent.preferences.push({rule,weight:1});
      else r.add(rule);
    }
  } else if(typeof r.facts.format==="string" && r.facts.format!=="either"){
    r.add({op:"in",field:"format",values:[r.facts.format,"either"]});
  }
}

const interval=/(\d+(?:\.\d+)?)\s*(亿|万|千|[mk])?\s*(?:元|美元|usd|cny)?(?:\s*(?:-|至|到|~|–|—|to)\s*(?:USD|CNY|人民币|[$¥])?\s*(\d+(?:\.\d+)?)\s*(亿|万|千|[mk])?)?/i;
function moneyRange(r:IntentReader,root:"salary"|"amount",source:string|undefined) {
  const low=root+"_low", high=root+"_high";
  if(source) {
    const parsed=interval.exec(source.replace(/(\d),(?=\d{3}(?!\d))/g,"$1"));
    if(parsed?.[1]) {
      const a=magnitude(parsed[1]+(parsed[2] ?? parsed[4] ?? ""));
      const b=parsed[3] ? magnitude(parsed[3]+(parsed[4] ?? parsed[2] ?? "")) : a;
      const min=/以上|起步|起薪|至少|at least|\+/i.test(source);
      const max=/以下|以内|至多|最多|up to|at most/i.test(source);
      if(a>b || a<0) r.missing(low);
      else {
        r.put(low,max ? 0 : a,source);
        r.put(high,min ? Number.MAX_SAFE_INTEGER : b,source);
        r.put("currency",currency(source),source);
        if(root==="salary") r.put("period",/年薪|\/年|annual|per year/i.test(source) ? "year" : "month",source);
      }
    }
  }
  for(const key of [low,high]) {
    const field=r.field(key);
    if(field) r.put(key,magnitude(field),field,true);
  }
  const amt=r.field("currency","币种");
  if(amt) r.put("currency",currency(amt,amt.toUpperCase()),amt,true);
  const lower=r.facts[low],upper=r.facts[high];
  if(typeof lower==="number") r.numeric(high,"gte",lower);
  if(typeof upper==="number") r.numeric(low,"lte",upper);
  if(typeof lower==="number" || typeof upper==="number") {
    r.eq("currency");
    if(root==="salary") r.eq("period");
  }
}

function flags(r:IntentReader,names:string[]) {
  for(const k of names) {
    const field=r.field(k);
    if(!field) continue;
    const v=booleanValue(field);
    if(v!==undefined) r.put(k,v,field,true);
    else r.missing(k);
  }
}

export function parseTalent(r:IntentReader) {
  r.place(true);
  const salary=r.field("月薪","salary","年薪") ??
    /(?:月薪|年薪|薪资|薪酬|工资|salary)\s*(?:期望|为|是|范围)?\s*[:：]?\s*[^,。;\n]+/i.exec(r.text)?.[0];
  moneyRange(r,"salary",salary);
  extract(r,"skill",["技能"],skills);
  const skill=r.facts.skill;
  const day=r.field("start_days","到岗时间") ?? /(\d+\s*(?:天|日|周|星期|days?|weeks?))\s*(?:内|后)?(?:即可|可)?(?:到岗|入职|上岗|notice)|(?:到岗时间|入职时间|available in|start(?:ing)? in|start within)\s*[:：]?\s*(\d+\s*(?:天|周|days?|weeks?))/i.exec(r.text)?.slice(1).find(Boolean);
  if(day) r.put("start_days",durationDays(day),day);
  if(/随时到岗|立即入职|immediately/i.test(r.text)) r.put("start_days",0,r.text);
  if(r.demand) {
    r.numeric("start_days","lte");
    r.eq("skill");
    if(skill && /负责|独立|个人|亲自|本人|主导|owned|independent|personally|individual/i.test(r.text)){
      r.put("responsibility","individual",r.text);
      r.eq("responsibility");
    }
    if(/真实|证明|凭证|证据|可验证|verified|proven|proof|evidence/i.test(r.text)) {
      r.put("verified",true,r.text);
      r.eq("verified");
    }
    r.eq("willing",true);
    return;
  }
  const unwilling=/不是(?:摄影师|摄像师|技术合伙人)|不(?:再|想|愿|能|会)?(?:担任技术合伙人|接拍|拍摄|摄影|接活)|(?:不再|不想|不考虑|不会|暂停|无意|不愿|不打算|不接受|拒绝)(?:应聘|求职|换工作|找工作|入职|跳槽|工作|新机会)|not (?:open|looking)|unavailable/i.test(r.text);
  if(unwilling || /求职|简历|应聘|找工作|愿意|可接受|考虑换工作|入职|到岗|open to|applying|available|interested/i.test(r.text)) r.put("willing",!unwilling,r.text);
  flags(r,["willing"]);
  const denial=/(?:从未|未曾|没(?:有)?|并未|不)(?:独立|亲自|直接|实际)?(?:负责|做过|参与|优化|接触|做|承担|主导)|没有.{0,16}经验|never (?:worked|owned|optimized|led|responsible)|no experience|not responsible/i.test(r.text);
  const individual=/(?:本人|我|个人|独立|曾(?:经)?)(?:曾(?:经)?)?(?:独立|亲自|直接)?(?:负责|主导|实施|完成|优化)|I (?:owned|led|optimized|implemented)|personally responsible/i.test(r.text);
  const proof=(r.options.capabilities ?? []).find(c=>c.contribution==="individual" &&
    (c.name===skill || skills.some(([key,re])=>(key===skill || skill===undefined) && re.test(c.name))));
  if(denial) {
    r.put("responsibility","none",r.text);
    r.put("verified",false,r.text);
    if(skill) r.put("skill","none",r.text,true);
    return;
  }
  if(individual || proof) r.put("responsibility","individual",r.text);
  if(proof) {
    if(skill===undefined) r.put("skill",skills.find(([,re])=>re.test(proof.name))?.[0] ?? proof.name,proof.name);
    if(proof.verified){
      r.facts.verified=true;
      r.evidence("verified",proof.name,"verified");
    }
  }
  if(r.field("responsibility")==="individual" && !proof) r.put("responsibility","individual","individual");
}

export function parseInvestment(r:IntentReader) {
  r.place(true);
  const amount=r.field("金额","投资金额","融资金额","amount") ??
    /(?:单笔可投|融资(?:金额)?|投资金额|投资额|可投|单笔|计划投资|投资|raising|invest(?:ing)?|funding)\s*(?:为|是|约|范围)?\s*[:：]?\s*(?:约|CNY|USD|人民币|[¥$])?\s*\d[^,。;\n]*/i.exec(r.text)?.[0];
  moneyRange(r,"amount",amount);
  extract(r,"stage",["轮次"],[
    ["天使轮",/天使轮|angel(?: round)?/i],["种子轮",/种子轮|seed(?: round)?/i],
    ["Pre-A轮",/pre[- ]?a轮|pre[- ]?series a/i],
    ...Array.from("ABCDEFGH",l=>[l+"轮",new RegExp(l+"轮|series "+l+"\\b","i")] as [string,RegExp]),
  ]);
  extract(r,"industry",["领域","行业"],[
    ["AI基础设施",/(?:ai|人工智能)\s*(?:基础设施|基建|infra(?:structure)?)/i],["机器人",/机器人|robotics/i],
    ["消费",/消费|consumer/i],["半导体",/半导体|semiconductor/i],
  ]);
  r.eq("stage");
  r.eq("industry");
  const technical=/(?:技术能力|自研能力|技术团队|技术实力|核心技术|technical ability|engineering team)/i.exec(r.text);
  if(technical) r.put("technical",!/无(?:自研|技术|核心)|没有技术|without technical/i.test(r.text),technical[0]);
  flags(r,["technical","willing"]);
  if(!r.demand) r.eq("technical");
}

export function parseAgent(r:IntentReader) {
  extract(r,"capability",["服务"],services);
  if(!r.renamed.has("capability")) {
    const phrase=/(?:主营业务|主业|主要业务|服务项目|主要服务|指定能力)(?:是|为|:|：)\s*([\p{L}\d -]{2,32})(?=,|。|$)/u.exec(r.text)?.[1];
    if(phrase) r.put("capability",phrase.trim(),phrase);
  }
  if(r.demand) {
    const wanted=services.filter(([,re])=>re.test(r.text)).map(([k])=>k);
    if(wanted.length>1 && /或|任选|任一|\bor\b/i.test(r.text)) r.add({op:"in",field:"capability",values:wanted});
    else r.eq("capability");
  }
  for(const [k,pattern] of [
    ["latency_ms",/(\d+(?:\.\d+)?)\s*(毫秒|ms|秒|seconds?|s\b)/i],
    ["load",/(?:负载|load)\D{0,14}(\d+(?:\.\d+)?)\s*(%)?|(\d+(?:\.\d+)?)\s*%\s*load/i],
    ["quality",/(?:质量|quality)\D{0,12}(\d+(?:\.\d+)?)\s*(%)?/i],
    ["success_rate",/(?:完成率|履约率|成功率|success rate)\D{0,12}(\d+(?:\.\d+)?)\s*(%)?/i],
  ] as const) {
    const source=r.parts.find(s=>pattern.test(s));
    const found=source?.match(pattern);
    const field=r.field(k);
    if(found || field) {
      const raw=field ?? found?.[0] ?? "";
      const n=field ? Number(field.replace(/%$/,"")) : Number(found?.[1] ?? found?.[3]);
      const value=k==="latency_ms" ? n*(!field && /^(?:秒|seconds?|s)$/i.test(found?.[2] ?? "") ? 1000 : 1) :
        raw.includes("%") ? n/100 : n;
      if(value<0 || !Number.isFinite(value) || (k==="load" || k==="success_rate") && value>1) r.missing(k);
      else r.put(k,value,raw);
      if(r.demand) r.numeric(k,inequality(source ?? "",k==="latency_ms" || k==="load" ? "lte" : "gte"));
    }
  }
  const source=r.field("call_cost","预算","价格","报价") ?? r.parts.find(s=>priceMatches(s).length);
  const fee=source ? priceMatches(source)[0] : undefined;
  if(source){
    r.put("call_cost",fee ? Number(fee[1] ?? fee[2]) : magnitude(source),source);
    const cur=r.field("currency","币种") ?? source;
    r.put("currency",currency(cur),cur);
    const basis=r.field("price_basis") ?? (/每小时|\/时|per hour/i.test(source) ? "hour" :
      /每分钟|per minute/i.test(source) ? "minute" : /token/i.test(source) ? "token" : "call");
    r.put("price_basis",basis,source);
    if(r.demand) {
      r.numeric("call_cost",inequality(r.parts.find(s=>priceMatches(s).length) ?? source,"lte"));
      r.eq("currency");
      r.eq("price_basis");
    }
  }
  if(/不允许调用|拒绝授权|未经授权|未授权|无权限|unauthorized|not authorized/i.test(r.text)) r.put("authorized",false,r.text);
  else if(/已授权|允许调用|授权调用|authorized/i.test(r.text)) r.put("authorized",true,r.text);
  if(/离线|不可用|暂停接单|已满载|offline|unavailable/i.test(r.text)) r.put("available",false,r.text);
  flags(r,["authorized","available","willing"]);
  if(r.demand && /需要授权|要求授权|仅限授权|authorization required/i.test(r.text)) r.eq("authorized",true);
}
