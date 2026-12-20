import { cancelledItinerary } from "@botcamp/contracts";
import type {
  BotRankCapability, BotRankConstraint, BotRankDomain, BotRankEvidence, BotRankIntent,
  BotRankPreference, BotRankRole, BotRankValue, BotRankWindow,
} from "@botcamp/contracts";
import { validConstraint, validField, validPreference } from "./constraints.js";

export interface IntentOptions {
  domain?: BotRankDomain;
  role?: BotRankRole;
  fields?: Readonly<Record<string,string>>;
  city?: string;
  actorId?: string;
  agentId?: string;
  previous?: BotRankIntent;
  now?: number;
  expiresAt?: number;
  confirmed?: boolean;
  disclosure?: BotRankIntent["disclosure"];
  autonomy?: BotRankIntent["autonomy"];
  capabilities?: readonly BotRankCapability[];
  constraints?: BotRankConstraint[];
  preferences?: BotRankPreference[];
  /** Supply only trusted schema definitions from the active policy. */
  schema?: Readonly<Record<string,"text"|"number"|"boolean">>;
  offsetMinutes?: number;
}

export const editingSkill=/剪辑师|视频剪辑|短片剪辑|剪辑视频|剪辑短片|承接剪辑|提供剪辑|剪辑经验|剪(?:辑)?(?:一条|一部|个)?宣传片/u;
const domains: Array<[BotRankDomain,RegExp]> = [
  ["investment",/融资|可投|投资人|天使轮|创业团队|种子轮|fundrais|investment|investor|angel round|seed round|series [a-h]/i],
  ["talent",/招聘|招募|猎头|求职|应聘|工程师|设计师|摄影师|摄像师|承接拍摄|提供拍摄|技术合伙人|到岗|入职|月薪|年薪|求职意向|岗位|hiring|recruit|salary|job seeker|engineer|candidate|kv[ _-]?cache/i],
  ["talent",editingSkill],
  ["sport",/羽毛球|乒乓球|网球|台球|篮球|足球|单打|双打|球友|tennis|badminton|billiards|singles|doubles/i],
  ["agent",/agent|按次|智能体|调用|延迟|翻译|代码审查|视频生成|数据分析|latency|per call|translation|code review|video generation|data analysis/i],
  ["trade",/供应|采购|起订|报价|交货|保温杯|定制包装|交期|供货|求购|\b(?:buy|order|supplier|supply|source|purchase|moq|packaging|delivery|flasks?|tumblers?|units?|pcs)\b/i],
];
const supplier= /job seeker|applicant|I (?:optimized|worked|led)|供货|供应|工厂|起订|求职|应聘|我是.{0,8}(?:设计师|剪辑师|摄影师|摄像师|技术合伙人)|(?:愿意|可)(?:担任|做)技术合伙人|候选人|我负责|可提供|提供|承接|接单|单笔可投|投资人|投资方|可投|寻找项目|我会|我能|可做|支持定制|supplier|selling|offer(?:ing)?|provide|for sale|looking for (?:a )?(?:job|work|projects?)|investor|\bmoq\b/i;
const buyer= /求购|采购|招聘|猎头|寻找投资|找投资人|融资|买方|委托|需要|求助|要求|想找|购买|寻找|需求|求供应|想买|要买|打算买|计划买|hiring|recruit|buyer|purchase|looking (?:to buy|for)|\b(?:buy|need|seek|order|seeking|want)\b/i;

export function inferDomain(text:string):BotRankDomain {
  return domains.find(([,re])=>re.test(text))?.[0] ?? "custom";
}
export function inferRole(text:string,domain:BotRankDomain):BotRankRole|undefined {
  if (domain==="sport") return "buddy";
  if (/而是|instead/i.test(text)) text=text.split(/而是|instead/i).at(-1) ?? text;
  if (domain==="custom" && /^\s*我是(?:一名|一位|视频|短视频)?剪辑师(?:[，,。\s]|$)/u.test(text)
      && !buyer.test(text)) return "supply";
  if (domain==="investment" && /找投资人|寻[找求]投资|寻求融资/.test(text)) return "demand";
  if (domain==="investment" && /投资人|投资方|可投|investor/i.test(text)) return "supply";
  if (domain==="talent" && editingSkill.test(text)) {
    if (/(?:^|[,，。；;！!\n])\s*(?:我)?(?:想|要|打算)?找人|(?:希望|要求)(?:对方|候选人)/u.test(text)) return "demand";
    // Check refusals before the generic supplier keyword “接单”.
    if (/(?:不(?:再|想|愿|能|打算)?|拒绝|暂停)接(?:活|单)/u.test(text)) return;
    // A first-person claim leaves acceptance of this specific job unknown.
    if (!buyer.test(text) &&
        /(?:^|[,，。；;！!\n])\s*(?:我|本人)(?:有|具备|拥有)(?:(?:[1-9]\d?|[一二两三四五六七八九十]{1,3}|多)年(?:以上|多)?的?)?(?:视频|短片)?剪辑经验(?=$|[,，。；;！!\s])/u.test(text)) return "supply";
  }
  const demand=buyer.exec(text), supply=supplier.exec(text);
  if (demand && (!supply || demand.index<=supply.index)) return "demand";
  if (supply) return "supply";
  if (domain==="trade" && /\d\s*(?:元|usd|cny)/i.test(text)) return "supply";
  if (domain==="agent" && /负载|当前并发|单次成本|current load/i.test(text)) return "supply";
  if (domain==="talent" && /负责|工作经验|入职|到岗|^(?:摄影师|摄像师|技术合伙人|剪辑师).{0,20}(?:空闲|有空|接活|报价)|I (?:led|worked)/i.test(text)) return "supply";
  return;
}

const truthy=/^(?:true|yes|1|是|支持|需要|允许|愿意|必须|可以|可)$/i;
const falsy=/^(?:false|no|0|否|不|不支持|不需要|不愿意|不允许|不可)$/i;
export function booleanValue(raw:string):boolean|undefined {
  return truthy.test(raw.trim()) ? true : falsy.test(raw.trim()) ? false : undefined;
}
export const negative=/(?:不(?:能|愿|可|想|会)?(?:再)?(?:支持|提供|接受|允许|愿意|打|要|负责|做|定制|含|接|会|参加|开|找|考虑|供|带)|不愿|不打算|不具备|从未|并未|无(?:法|意|相关|经验)|未曾|没(?:有|做|接触|负责)|拒绝|谢绝|禁止|不含|不带|不能|不行|不要|no\b|never|not\b|without\b|cannot\b|can't|don['’]t|didn['’]t|unavailable|unsupported)/i;
const cities: [string,RegExp][]=[
  ["杭州",/杭州|hangzhou/i],["上海",/上海|shanghai/i],["北京",/北京|beijing/i],["深圳",/深圳|shenzhen/i],
  ["广州",/广州|guangzhou/i],["苏州",/苏州|suzhou/i],["义乌",/义乌|yiwu/i],["成都",/成都|chengdu/i],
  ["南京",/南京|nanjing/i],["宁波",/宁波|ningbo/i],["香港",/香港|hong kong/i],["纽约",/纽约|new york/i],
  ["伦敦",/伦敦|london/i],["东京",/东京|tokyo/i],["新加坡",/新加坡|singapore/i],
];
export function normalizeCity(city:string) {
  return cities.find(([,re])=>re.test(city))?.[0] ?? city.trim().replace(/^.{0,24}(?:坐落于|位于|在职城市为|地处|工作地点是|located in\s+)/iu,"").replace(/市$/u,"");
}

export function magnitude(s:string) {
  const m=/^(\d+(?:\.\d+)?)\s*(亿|[mM](?![sS])|[kK](?![gG])|千(?!克)|万|百)?/.exec(s.trim().replace(/,/g,""));
  if (!m) return NaN;
  const scale=m[2]?.toLowerCase();
  const factor=scale==="m" ? 1e6 : scale==="亿" ? 1e8 : scale==="万" ? 1e4 :
    scale==="千" || scale==="k" ? 1000 : scale==="百" ? 100 : 1;
  return Number((Number(m[1])*factor).toPrecision(15));
}
export function currency(s:string, fallback="CNY") {
  return /usd|us\$|美元|美金|\$/i.test(s) ? "USD" : /eur|欧元|€/i.test(s) ? "EUR" :
    /gbp|英镑|£/i.test(s) ? "GBP" : /jpy|日元/i.test(s) ? "JPY" : /人民币|rmb|cny|¥|元/i.test(s) ? "CNY" : fallback;
}
export function durationDays(value:string) {
  const n=magnitude(value);
  return /hours?|小时|hrs?\b/i.test(value) ? n/24 : /weeks?|周|星期/i.test(value) ? n*7 : n;
}

type Op="gte"|"gt"|"lt"|"lte"|"eq";
export function inequality(text:string,fallback:Op):Op {
  if (/不超过|不能超过|不得超过|最多|至多|≤|<=|以内|以下|不高于|不晚于|no more than|up to|at most|within|under or equal/i.test(text)) return "lte";
  if (/不少于|至少|不低于|≥|>=|以上|at least|no less than/i.test(text)) return "gte";
  if (/小于|少于|低于|不足|<|less than|\bunder\b|below/i.test(text)) return "lt";
  if (/大于|高于|多于|超过|>|more than|above/i.test(text)) return "gt";
  return fallback;
}
const weekday=["一","二","三","四","五","六","日"];
const enWeek=["mon","tue","wed","thu","fri","sat","sun"];
const periods:Record<string,[number,number]>={
  "上午":[5,12],"早上":[5,12],"早晨":[5,12],"中午":[12,13],"下午":[13,18],"傍晚":[18,19],"晚上":[19,24],
  morning:[5,12],afternoon:[13,18],evening:[18,24],night:[19,24],
};
function hour(raw:string):number {
  if (/^\d+$/.test(raw)) return Number(raw);
  const [hi,lo]=raw.replace("两","二").split("十");
  const digits="零一二三四五六七八九";
  return lo===undefined ? digits.indexOf(hi ?? "") : (hi ? digits.indexOf(hi) : 1)*10 + (lo ? digits.indexOf(lo) : 0);
}
function offset(raw:string,fallback:number) {
  if (raw==="Z" || raw==="UTC") return 0;
  const parts=/^(?:UTC)?([+-])(\d\d?)(?::?(\d\d))?$/i.exec(raw);
  if (!parts) return fallback;
  const mins=Number(parts[3] ?? 0), hrs=Number(parts[2]);
  return hrs>14 || mins>59 ? NaN : (parts[1]==="-" ? -1 : 1)*(hrs*60+mins);
}

/** Absolute ISO intervals as well as recurring weekdays. No host-dependent dates. */
export function parseWindows(raw:string,defaultOffset=480):BotRankWindow[] {
  const out:BotRankWindow[]=[];
  const utc=offset(raw.match(/UTC(?:[+-]\d\d?(?::?\d\d)?)?/i)?.[0] ?? "",defaultOffset);
  if (!Number.isFinite(utc) || Math.abs(utc)>14*60) return out;
  const iso=/(\d{4}-\d{2}-\d{2})(?:T| +)(\d\d?:\d\d)(Z|[+-]\d\d:\d\d)?(?:\s*(?:-|~|至|到|\/|to)\s*(?:(\d{4}-\d{2}-\d{2})(?:T| +))?(\d\d?:\d\d)(Z|[+-]\d\d:\d\d)?)?/gi;
  for(const part of raw.matchAll(iso)){
    const startZone=offset(part[3] ?? part[6] ?? "",utc),endZone=offset(part[6] ?? part[3] ?? "",utc);
    const date=(d:string,t:string,z:number)=>{
      const stamp=Date.parse(d+"T"+t.padStart(5,"0")+":00Z");
      return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0,10)===d ? stamp-z*60000 : NaN;
    };
    const start=date(part[1] ?? "",part[2] ?? "",startZone);
    const end=part[5] ? date(part[4] ?? part[1] ?? "",part[5],endZone) : start+60000;
    if(Number.isFinite(start) && Number.isFinite(end) && end>start) out.push({kind:"absolute",start,end,offsetMinutes:startZone});
  }
  if (out.length) return out;
  const forClock=raw.replace(/\b(\d\d?)(?::(\d\d))?\s*([ap])\.?m\.?\b/gi,
    (_full:string,h:string,m:string|undefined,ampm:string)=>{
      if(Number(h)<1 || Number(h)>12) return "99:00";
      return String(Number(h)%12+(ampm.toLowerCase()==="p" ? 12 : 0))+":"+(m ?? "00");
    });
  // Keep weekday windows bounded when everyday wording separates date and time.
  // Only strip parentheticals that are known city names, never an exception.
  const clock=forClock.replace(/[（(]([^()（）]{1,32})[)）]/gu, (whole:string,note:string)=>
    cities.some(([city,pattern])=>city===note || note.match(pattern)?.[0]===note) ? " " : whole);
  const day=/((?:这|下|本)?(?:周|星期|礼拜)[一二三四五六日天末]|(?:next\s+)?(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|weekend))\s*(上午|中午|下午|早晨|早上|傍晚|晚上|morning|evening|afternoon|night)?\s*(?:(?:from|at)\s+)?(?:(\d\d?|[一二两三四五六七八九十]{1,3})(?:[:点时](\d\d?|半)?分?|(?=\s*[-~到至]))\s*(?:[-~到至]|to)?\s*(?:(\d\d?|[一二两三四五六七八九十]{1,3})[:点时]?(\d\d?|半)?分?)?)?/gi;
  for(const m of clock.matchAll(day)){
    const token=m[1]?.toLowerCase() ?? "";
    const next=/^下|^next/.test(token);
    const idx=weekday.indexOf(token.slice(-1).replace("天","日"));
    const days=/末|weekend/.test(token) ? [5,6] : [idx>=0 ? idx : enWeek.indexOf(token.replace(/^next\s+/,"").slice(0,3))];
    const [from,to]=periods[m[2]?.toLowerCase() ?? ""] ?? [0,24];
    const mins=(h:string,m:string|undefined)=>{
      const n=hour(h), minute=m==="半" ? 30 : Number(m ?? 0);
      if (n<0 || n>23 || minute>=60) return NaN;
      return (n+(from>=12 && n<12 ? 12 : 0))*60+minute;
    };
    const start=m[3] ? mins(m[3],m[4]) : from*60;
    const end=m[5] ? mins(m[5],m[6]) : m[3] ? start+1 : to*60;
    if(!(start<end)) continue;
    for (const d of days) if(d>=0) out.push({kind:"weekly",start:d*1440+start,end:d*1440+end,offsetMinutes:utc,week:next ? 1 : 0});
  }
  return out;
}

function numericWord(value:string):string {
  if(value==="，") return ",";
  if(value.length>1 && /^[a-z]+$/i.test(value)){
    const n=["one","two","three","four","five","six","seven","eight","nine","ten"].indexOf(value.toLowerCase())+1;
    return n>0 ? String(n) : value;
  }
  if(!/^[一二两三四五六七八九十百千万]+$/.test(value))return value;
  const scales:Record<string,number>={十:10,百:100,千:1000,万:10000};
  let large=0,subtotal=0,remainder=0;
  for(const c of value){
    const scale=scales[c];
    if(!scale) remainder="零一二三四五六七八九".indexOf(c.replace("两","二"));
    else if(scale===10000){large=(subtotal+remainder || 1)*scale;subtotal=0;remainder=0;}
    else {subtotal+=(remainder || 1)*scale;remainder=0;}
  }
  return String(large+subtotal+remainder);
}

const correction=/(?:改为|改成|更正(?:为)?|调整(?:为)?|最新(?:为)?|instead|correction|actually)/i;
export class IntentReader {
  readonly intent: BotRankIntent;
  readonly options: IntentOptions;
  readonly text: string;
  readonly parts: string[];
  readonly fields: Record<string,string>;
  readonly renamed=new Set<string>();
  private readonly rawOffset:number[]=[];
  private readonly rawEnd:number[]=[];
  constructor(raw:string,options:IntentOptions) {
    if(typeof raw!=="string" || !raw.trim() || raw.length>8000 || raw.includes("\0")) throw new TypeError("请提供最多 8000 字的意图");
    this.options=options;
    // Keep an offset map for transformed thousands separators and numeric words
    // so citation text is always an exact span of what the author supplied.
    const clean=raw.replace(/[０-９Ａ-Ｚａ-ｚ－＋～／：．＄￥％]/g,c=>c.normalize("NFKC"));
    let normalized="";
    const token=/((?<=\d),(?=\d{3}(?!\d)))|(\b(?:one|two|three|four|five|six|seven|eight|nine|ten)\b(?=\s+(?:days?|weeks?|hours?|units?|months?)\b)|(?<![\d周])(?:[一二三四五六七八九十两百千万]{1,10})(?=天|小时|件|个|周|元|日内|公斤|千克|只|箱))|./gis;
    for(const m of clean.matchAll(token)){
      const part=m[0];
      const numeric=m[1] ? "" : m[2] ? numericWord(part) : part==="，" ? "," : part;
      normalized+=numeric;
      for(let i=0;i<numeric.length;i++){
        this.rawOffset.push(m.index);
        this.rawEnd.push(m.index+part.length);
      }
    }
    this.text=normalized;
    this.parts=this.text.split(/[,，。；;!！?？\n]|(?<!\d)\.(?: +|$)/u).map(s=>s.trim()).filter(Boolean);
    this.fields=Object.create(null) as Record<string,string>;
    const fields=Object.entries(options.fields ?? {});
    if(fields.length>64) throw new TypeError("意图字段过多");
    for(const [k,v] of fields){
      if (!validField(k) || typeof v!=="string" || v.length>240) throw new TypeError("意图字段格式错误");
      if(v.trim()) this.fields[k]=v.trim();
    }
    const prior=options.previous;
    const context=this.text+" "+Object.values(this.fields).join(" ");
    const domain=options.domain ?? prior?.domain ?? inferDomain(context);
    const role=options.role ?? prior?.role ?? inferRole(context,domain);
    this.intent={
      domain,role:role ?? "demand",goal:raw,offers:[],needs:[],
      facts:{...prior?.facts},constraints:[],preferences:[],windows:prior?.windows.slice() ?? [],
      tiers:prior?.tiers.slice() ?? [],evidence:[],missing:[],confirmed:options.confirmed===true,
      disclosure:options.disclosure ?? "private",autonomy:options.autonomy ?? "none",
    };
    if(!role) this.missing("role");
    if (options.actorId) this.intent.actorId=options.actorId;
    if (options.agentId) this.intent.agentId=options.agentId;
    const expires=options.expiresAt ?? prior?.expiresAt;
    if(expires!==undefined) this.intent.expiresAt=expires;
  }
  get facts(){ return this.intent.facts; }
  get demand(){ return this.intent.role==="demand"; }
  field(...keys:string[]) { return keys.map(k=>this.fields[k]).find(Boolean); }
  missing(key:string) { if(!this.intent.missing.includes(key)) this.intent.missing.push(key); }
  evidence(key:string,quote:string,source:BotRankEvidence["source"]="explicit",confidence=1) {
    const at=this.text.indexOf(quote);
    const offset=this.rawOffset[at];
    const text=offset!==undefined ? this.intent.goal.slice(offset,this.rawEnd[at+quote.length-1]) : quote;
    if(!this.intent.evidence.some(e=>e.field===key && e.quote===text)){
      this.intent.evidence.push({field:key,quote:text,source,confidence,confirmed:this.intent.confirmed && source==="explicit",
        ...(offset!==undefined ? {offset} : {})});
    }
  }
  withdraw(key:string,quote:string) {
    if(!Object.hasOwn(this.facts,key) && !this.options.previous?.missing.includes(key)) return;
    this.renamed.add(key);
    Reflect.deleteProperty(this.facts,key);
    this.evidence(key,quote);
    this.intent.missing=this.intent.missing.filter(k=>k!==key);
  }
  put(key:string,value:BotRankValue,quote:string,overrides=false) {
    if(!validField(key) || typeof value==="number" && !Number.isFinite(value)) { this.missing(key); return; }
    this.evidence(key,quote);
    if(overrides || correction.test(quote) || /而是/.test(quote)) {
      this.intent.missing=this.intent.missing.filter(k=>k!==key);
    } else if(this.renamed.has(key) && value!==this.facts[key]) {
      // Contradictory readings cannot be promoted into a hard exclusion.
      this.missing(key);
      Reflect.deleteProperty(this.facts,key);
      return;
    }
    this.renamed.add(key);
    this.facts[key]=value;
  }
  add(rule:BotRankConstraint){this.intent.constraints.push(rule);}
  eq(key:string,value:BotRankValue | undefined=this.facts[key]){
    if(value!==undefined) this.add({op:"eq",field:key,value});
  }
  numeric(key:string,op:Op,limit?:number){
    const n=limit ?? this.facts[key];
    if(typeof n==="number") this.add({op,field:key,value:n});
  }
  applyOptions() {
    for(const [key,kind] of Object.entries(this.options.schema ?? {})) {
      const field=this.field(key);
      if(!validField(key) || !field) continue;
      const value=kind==="number" ? Number(field) : kind==="boolean" ? booleanValue(field) : field;
      if(value===undefined) this.missing(key);
      else this.put(key,value,field);
    }
    const {constraints=[],preferences=[]}=this.options;
    if(!Array.isArray(constraints) || constraints.length>32 || !constraints.every(validConstraint) ||
       !Array.isArray(preferences) || preferences.length>32 || !preferences.every(validPreference)){
      throw new TypeError("无法识别指定的匹配条件或权重");
    }
    this.intent.constraints.push(...constraints);
    this.intent.preferences.push(...preferences);
  }
  place(match:boolean) {
    const explicit=this.options.city || this.field("city","城市","地点");
    const cancelled=cancelledItinerary(this.text);
    const location=cancelled && cities.some(([city])=>city===cancelled.subject) ? cancelled.rest : this.text;
    const found=cities.filter(([,re])=>re.test(location));
    if(explicit) this.put("city",normalizeCity(explicit),explicit,true);
    else if(found.length===1 && found[0]) this.put("city",found[0][0],this.text.match(found[0][1])?.[0] ?? found[0][0]);
    if(/不限地区|不[限分]城市|异地也可|全球不限|anywhere|remote only|不限地域/i.test(this.text)) return;
    if(!match && !/仅限|只限|只在|仅在|必须在|限(?:杭州|上海|北京|深圳|广州|成都|义乌)|only in/i.test(this.text)) return;
    if(found.length>1 && !explicit){
      if(/或|或者|均可|\bor\b/i.test(this.text)) this.add({op:"in",field:"city",values:found.map(([s])=>s)});
      else this.missing("city");
    } else this.eq("city");
  }
}
