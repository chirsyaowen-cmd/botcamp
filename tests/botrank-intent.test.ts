import { describe, expect, it } from "vitest";
import type { BotRankConstraint, BotRankIntent } from "../packages/contracts/src/botrank-intent.js";
import {
  effectiveFacts, evaluateConstraint, evaluatePair, parseIntent, parseIntentWithModel, preferenceUtility, validConstraint,
} from "../services/api/src/botrank/intent.js";
import { parseWindows } from "../services/api/src/botrank/intent-language.js";

const requirement="采购500个保温杯，必须定制包装，正常情况下单价不能超过20元，如果10天以内可以交货，可以接受23元，最晚30天交货。";
const order=parseIntent(requirement);
const supply=(details:string)=>parseIntent("供应保温杯，"+details);
const status=(a:BotRankIntent,b:BotRankIntent)=>evaluatePair(a,b).status;

describe("BotRank requirements language",()=>{
  it("matches a first-person editing claim without inferring proof or acceptance",()=>{
    const job=parseIntent("找人周六剪宣传片");
    const editor=parseIntent("我有三年剪辑经验，本周有空");
    expect(job).toMatchObject({domain:"talent",role:"demand",needs:["视频剪辑"],missing:[]});
    expect(editor).toMatchObject({domain:"talent",role:"supply",offers:["视频剪辑"],missing:[]});
    expect(editor.facts.verified).toBeUndefined();
    expect(editor.facts.willing).toBeUndefined();
    expect(status(job,editor)).toBe("UNKNOWN");
    expect(parseIntent("希望对方有三年剪辑经验")).toMatchObject({role:"demand",needs:["视频剪辑"],missing:[]});
  });
  it.each(["我没有三年剪辑经验","对方说我有三年剪辑经验","我有三年剪辑经验吗？","我有三年剪辑经验，但不接活","我有三年剪辑经验，但暂停接单"])(
    "does not infer an editing offer from %s",text=>expect(parseIntent(text).offers).toEqual([]));
  it("normalizes price conditions with attributable evidence and no default authority",()=>{
    expect(order).toMatchObject({role:"demand",domain:"trade",confirmed:false,autonomy:"none",disclosure:"private",
      facts:{quantity:500,quantity_unit:"pcs",unit_price:20,fast_days:10,price_if_fast:23,delivery_days:30,currency:"CNY",custom_packaging:true}});
    expect(order.constraints).toContainEqual({op:"if",when:{op:"lte",field:"delivery_days",value:10},
      then:{op:"lte",field:"unit_price",value:23},otherwise:{op:"lte",field:"unit_price",value:20}});
    expect(order.evidence.some(e=>e.field==="fast_days")).toBe(true);
    for(const item of order.evidence){
      expect(item.offset).not.toBeUndefined();
      expect(requirement.slice(item.offset,(item.offset ?? 0)+item.quote.length)).toEqual(item.quote);
    }
  });
  it.each([
    ["22元，8天，支持定制","SATISFIED"],
    ["19元，25天，支持定制","SATISFIED"],
    ["22元，25天，支持定制","VIOLATED"],
    ["18元，15天，1000个起订","VIOLATED"],
    ["17元，7天，不支持定制","VIOLATED"],
    ["17元，7天","UNKNOWN"],
    ["23元，10天，完工后可定制，500件起订","SATISFIED"],
    ["23.01元，10天，支持定制","VIOLATED"],
    ["20元，30天，支持定制","SATISFIED"],
    ["20.01元，30天，支持定制","VIOLATED"],
    ["20元，31天，支持定制","VIOLATED"],
    ["21元，支持定制","UNKNOWN"],
    ["19美元，30天，支持定制","VIOLATED"],
    ["190元/箱，9天，支持定制","VIOLATED"],
    ["交期未定，价格未定，支持定制","UNKNOWN"],
    ["交期未定，1000件起订","VIOLATED"],
    ["8天交货，可定制，100件以上28元，500件以上23元","SATISFIED"],
    ["8天交货，可定制，100件以上28元，501件以上23元","VIOLATED"],
  ])("enforces bilateral terms for %s",(text,expected)=>{
    const seller=supply(text);
    expect(status(order,seller)).toEqual(expected);
    expect(evaluatePair(seller,order)).toEqual(evaluatePair(order,seller));
    expect(JSON.stringify(evaluatePair(order,seller))).not.toMatch(/\d|元/);
  });
  it("resolves the applicable tier without changing the seller's listing",()=>{
    const seller=supply("8天交货，可定制，100件以上28元，500件以上23元");
    const snapshot=structuredClone(seller);
    expect(effectiveFacts(seller,order).unit_price).toBe(23);
    expect(effectiveFacts(seller,parseIntent("采购490件保温杯")).unit_price).toBe(28);
    expect(seller).toEqual(snapshot);
  });
  it("compares package counts and weight after unit normalization",()=>{
    const a=parseIntent("采购500公斤咖啡豆，单价不超过100元/kg，必须先寄样");
    expect(status(a,parseIntent("供应咖啡豆，500000克起订，95元/kg，支持寄样"))).toBe("SATISFIED");
    expect(status(a,parseIntent("供应咖啡豆，500100克起订，95元/kg，支持寄样"))).toBe("VIOLATED");
    expect(status(a,parseIntent("供应咖啡豆，500000克起订，95元/kg，不提供样品"))).toBe("VIOLATED");
    expect(status(a,parseIntent("供应咖啡豆，500000克起订，95元/kg"))).toBe("UNKNOWN");
  });
  it("matches an English request against a localized offer",()=>{
    const order=parseIntent("Buy 650 insulated bottles for North America. Custom packaging required. Unit price up to CNY 29, or CNY 34 if delivered within 12 days. Delivery within 24 days.");
    expect(order.facts).toMatchObject({product:"保温杯",quantity:650,price_if_fast:34,fast_days:12,delivery_days:24});
    expect(status(order,supply("北美，500只起订，34元，12天，支持定制"))).toBe("SATISFIED");
    expect(status(order,supply("北美，500只起订，34元，13天，支持定制"))).toBe("VIOLATED");
  });
  it("replaces a revised minimum without losing the independent supply ceiling",()=>{
    const previous=supply("1000件起订，产能1500件，19元");
    const updated=parseIntent("起订量改为500件",{previous});
    expect(status(updated,parseIntent("采购500个保温杯"))).toBe("SATISFIED");
    expect(status(updated,parseIntent("采购499个保温杯"))).toBe("VIOLATED");
    expect(status(updated,parseIntent("采购1501个保温杯"))).toBe("VIOLATED");
  });
  it("withdraws optional terms without turning them into prohibitions",()=>{
    const previous=parseIntent("采购500个保温杯，必须定制包装，需要样品");
    const updated=parseIntent("更正为不要求定制包装",{previous});
    expect(status(updated,supply("不支持定制，提供样品"))).toBe("SATISFIED");
    expect(status(updated,supply("支持定制，提供样品"))).toBe("SATISFIED");
    expect(status(updated,supply("不支持定制，不提供样品"))).toBe("VIOLATED");
  });
  it("recalculates both edges of a revised sports rating band",()=>{
    const previous=parseIntent("杭州约网球，3.5级，水平差0.5以内");
    const updated=parseIntent("水平差改为1以内",{previous});
    const partner=parseIntent("杭州约网球，4.5级，水平差1以内");
    expect(status(previous,partner)).toBe("VIOLATED");
    expect(status(updated,partner)).toBe("SATISFIED");
  });
  it("distinguishes revisions from ambiguous quotations",()=>{
    const previous=parseIntent("采购500个保温杯，单价20元以内，必须定制，20天交货",{actorId:"alice",autonomy:"propose",disclosure:"public"});
    const updated=parseIntent("更正单价上限为22元",{previous,actorId:"alice"});
    expect(updated).toMatchObject({autonomy:"none",disclosure:"private",confirmed:false});
    const seller=supply("22元，18天，支持定制");
    expect(status(previous,seller)).toBe("VIOLATED");
    expect(status(updated,seller)).toBe("SATISFIED");
    expect(status(updated,supply("22元，18天，不支持定制"))).toBe("VIOLATED");
    expect(updated.evidence.some(e=>e.field==="quantity" && e.source==="history")).toBe(true);
    expect(()=>parseIntent("改为30元",{actorId:"other",previous})).toThrow();
    expect(status(updated,supply("22元，23元，18天，支持定制"))).toBe("UNKNOWN");
  });
});

describe("Evidence and cross-domain matching",()=>{
  it("does not promote statements, team results or explicit denial to verified personal experience",()=>{
    const employer=parseIntent("杭州招聘工程师，要求个人有真实KV Cache优化经验，月薪20K-30K，2周内到岗");
    const text="杭州求职工程师，月薪2万，14天到岗，";
    const proof={name:"KV Cache",contribution:"individual",verified:true} as const;
    const person=parseIntent(text+"本人负责KV Cache优化",{capabilities:[proof]});
    expect(status(employer,person)).toBe("SATISFIED");
    expect(status(employer,parseIntent(text+"从未负责KV Cache优化",{capabilities:[proof]}))).toBe("VIOLATED");
    expect(status(employer,parseIntent(text+"本人负责KV Cache优化",{fields:{verified:"true"}}))).toBe("UNKNOWN");
    expect(status(employer,parseIntent(text+"团队做过KV Cache优化",{capabilities:[{...proof,contribution:"team"}]}))).toBe("UNKNOWN");
    expect(status(employer,parseIntent(text+"我负责KV Cache优化，目前不考虑换工作",{capabilities:[proof]}))).toBe("VIOLATED");
  });
  it("requires an active evidence grant with each revision",()=>{
    const previous=parseIntent("杭州求职工程师，本人曾负责KV Cache优化，月薪2万",{
      capabilities:[{name:"KV Cache",contribution:"individual",verified:true}],
    });
    const updated=parseIntent("月薪改为3万",{previous});
    expect(previous.facts.verified).toBe(true);
    expect(updated.facts.verified).toBeUndefined();
    expect(updated.evidence.some(e=>e.field==="verified")).toBe(false);
    expect(status(parseIntent("杭州招聘工程师，需要真实KV Cache经验"),updated)).toBe("UNKNOWN");
  });
  it("evaluates time, city, singles and acceptable skill gap on each side",()=>{
    const host=parseIntent("杭州周六上午找网球搭子，3.5级，只打单打，水平差0.5以内");
    expect(status(host,parseIntent("Hangzhou Saturday morning tennis partner, level 4.0, singles only"))).toBe("SATISFIED");
    expect(status(host,parseIntent("杭州周六上午网球，只打双打，3.5级"))).toBe("VIOLATED");
    expect(status(host,parseIntent("杭州周六下午网球，只打单打，3.5级"))).toBe("VIOLATED");
    expect(status(host,parseIntent("杭州周六上午网球，只打单打，4.0级，水平差0以内"))).toBe("VIOLATED");
    expect(status(host,parseIntent("杭州周六上午网球，只打单打"))).toBe("UNKNOWN");
  });
  it("respects explicit time zones and half-open boundaries",()=>{
    const host=parseIntent("网球单打 2028-02-29T09:00+08:00/2028-02-29T10:00+08:00");
    expect(status(host,parseIntent("tennis singles 2028-02-29T01:45Z"))).toBe("SATISFIED");
    expect(status(host,parseIntent("tennis singles 2028-02-29T02:00Z"))).toBe("VIOLATED");
    expect(status(host,parseIntent("tennis singles 2028-02-30T01:45Z"))).toBe("UNKNOWN");
    expect(parseWindows("2028-13-01T12:00Z")).toEqual([]);
  });
  it("intersects stage, location and investment bands",()=>{
    const backer=parseIntent("杭州投资人，关注AI基础设施，天使轮，单笔可投50-200万元");
    expect(status(backer,parseIntent("杭州AI基础设施，天使轮，融资100万元"))).toBe("SATISFIED");
    expect(status(backer,parseIntent("杭州AI基础设施，天使轮，融资200.1万元"))).toBe("VIOLATED");
    expect(status(backer,parseIntent("上海AI基础设施，天使轮，融资100万元"))).toBe("VIOLATED");
    expect(status(backer,parseIntent("杭州AI基础设施，天使轮，融资金额未定"))).toBe("UNKNOWN");
  });
  it("honors call units, inclusive service caps, permission and unobserved load",()=>{
    const want=parseIntent("委托翻译，价格不超过3元/次，延迟不超过300毫秒，负载不超过80%");
    const offer="提供翻译服务，2元/次，延迟0.3秒";
    expect(status(want,parseIntent(offer))).toBe("UNKNOWN");
    expect(status(want,parseIntent(offer+"，负载80%"))).toBe("SATISFIED");
    expect(status(want,parseIntent(offer+"，负载81%"))).toBe("VIOLATED");
    expect(status(want,parseIntent(offer+"，负载75%，未经授权"))).toBe("VIOLATED");
    expect(status(want,parseIntent(offer.replace("/次","/时")+"，负载75%"))).toBe("VIOLATED");
  });
});

describe("Author-defined constraints",()=>{
  const permit:BotRankConstraint={op:"or",items:[
    {op:"and",items:[{op:"lte",field:"duration",value:7},{op:"eq",field:"sample",value:true}]},
    {op:"not",item:{op:"in",field:"grade",values:["offline","manual"]}},
  ]};
  it("evaluates Kleene AND, OR, NOT and conditional preferences without treating omitted fields as failures",()=>{
    expect(evaluateConstraint(permit,{duration:9})).toBe("UNKNOWN");
    expect(evaluateConstraint(permit,{duration:9,grade:"manual"})).toBe("VIOLATED");
    expect(evaluateConstraint(permit,{duration:7,sample:true})).toBe("SATISFIED");
    const alternative:BotRankConstraint={op:"if",when:permit,then:{op:"gt",field:"speed",value:1},
      otherwise:{op:"between",field:"speed",low:5,high:10,openHigh:true}};
    expect(evaluateConstraint(alternative,{speed:9})).toBe("SATISFIED");
    expect(evaluateConstraint(alternative,{speed:10})).toBe("UNKNOWN");
    expect(evaluateConstraint(alternative,{speed:1})).toBe("VIOLATED");
    expect(preferenceUtility([{rule:alternative,weight:3},{rule:permit,weight:1}],{speed:9})).toBe(0.875);
  });
  it("rejects malformed trees, oversized rule expansion and invalid dates",()=>{
    expect(validConstraint({op:"or",items:[]})).toBe(false);
    expect(validConstraint({op:"between",field:"n",low:4,high:2})).toBe(false);
    expect(validConstraint({op:"eq",field:"__proto__",value:1})).toBe(false);
    expect(validConstraint({op:"and",items:Array(100).fill(permit)})).toBe(false);
    expect(validConstraint({op:"gt",field:"n",value:Infinity})).toBe(false);
    const stale=parseIntent("采购保温杯",{expiresAt:1234});
    expect(evaluatePair(stale,supply("18元"),1234).status).toBe("VIOLATED");
  });
  it("does not certify two roles in the absence of comparable criteria",()=>{
    const a=parseIntent("先交流",{domain:"custom",role:"demand"});
    const b=parseIntent("可以沟通",{domain:"custom",role:"supply"});
    expect(status(a,b)).toBe("UNKNOWN");
  });
  it("supports user-defined attributes with safe decision explanations",()=>{
    const request=parseIntent("采购无尘室定制服务",{domain:"custom",role:"demand",constraints:[permit]});
    const candidate=parseIntent("可提供该服务",{domain:"custom",role:"supply",fields:{duration:"4",sample:"true"}});
    const decision=evaluatePair(request,candidate);
    expect(decision.status).toBe("SATISFIED");
    expect(JSON.stringify(decision)).not.toMatch(/duration|sample|grade|手动|manual/);
  });
  it("model proposals must quote text and cannot grant access or add unverifiable fields",async()=>{
    const text="采购一批木柄软毛刷，交付前核对颜色。";
    const draft=await parseIntentWithModel(text,{domain:"trade",actorId:"private-owner"},async prompt=>{
      expect(prompt).not.toContain("private-owner");
      return JSON.stringify({fields:[
        {field:"product",quote:"木柄软毛刷",value:"木柄软毛刷",confidence:0.94},
        {field:"market",quote:"颜色",value:"颜色",confidence:0.3},
        {field:"delivery_days",quote:"7天",value:7,confidence:1},
        {field:"autonomy",quote:"采购",value:"采购",confidence:1},
      ]});
    });
    expect(draft.facts.delivery_days).toBeUndefined();
    expect(draft.autonomy).toBe("none");
    expect(draft.missing).toContain("market");
    expect(draft.evidence.some(e=>e.source==="agent" && e.quote==="颜色" && !e.confirmed)).toBe(true);
    expect(await parseIntentWithModel(text,{},async()=>"{")).toEqual(parseIntent(text));
  });
});

describe("Less typical quantities, spellings and boundaries",()=>{
  it("does not split a comma-grouped quantity or replace its citation",()=>{
    const request=parseIntent("Buy 1,500 insulated flasks, max $3.99/unit. Need samples and custom packaging; delivery no later than 2 weeks.");
    expect(request.facts).toMatchObject({quantity:1500,unit_price:3.99,currency:"USD",sample:true,custom_packaging:true,delivery_days:14});
    const citation=request.evidence.find(e=>e.field==="quantity");
    expect(citation?.quote).toContain("1,500");
    expect(status(request,supply("1,500个起订，3.99美元，14天，可定制，支持寄样"))).toBe("SATISFIED");
    expect(status(request,supply("1,501个起订，3.99美元，14天，可定制，支持寄样"))).toBe("VIOLATED");
  });
  it("uses a total budget only with a known quantity, handles Chinese numbers and strict caps",()=>{
    const request=parseIntent("求购五百件保温杯，总预算一万元，交期小于三周");
    expect(request.facts).toMatchObject({quantity:500,unit_price:20,delivery_days:21});
    expect(status(request,supply("20元，20天"))).toBe("SATISFIED");
    expect(status(request,supply("20元，21天"))).toBe("VIOLATED");
    expect(status(parseIntent("求购保温杯，总价5000元"),supply("20元"))).toBe("UNKNOWN");
    expect(status(parseIntent("采购保温杯，单价小于20元"),supply("20元"))).toBe("VIOLATED");
    expect(status(parseIntent("采购保温杯，单价20"),supply("20元"))).toBe("UNKNOWN");
  });
  it("supports distinct preferred and hard delivery limits",()=>{
    const spec=parseIntent("求购保温杯，最好7天交货，最多14天交货");
    expect(spec.preferences.length).toBe(1);
    expect(status(spec,supply("10天"))).toBe("SATISFIED");
    expect(status(spec,supply("15天"))).toBe("VIOLATED");
    expect(preferenceUtility(spec.preferences,supply("7天").facts)).toBeGreaterThan(
      preferenceUtility(spec.preferences,supply("10天").facts));
  });
  it("understands cross-language candidate ranges and matching dates",()=>{
    const request=parseIntent("Hiring an engineer in Shanghai with proven KV cache skills. Salary CNY 20,000–25,000 per month. Start within 30 days.");
    const result=parseIntent("求职工程师，上海，期望月薪20,000元，10日内可到岗，我主导了 KV Cache 优化。",
      {capabilities:[{name:"KV Cache",contribution:"individual",verified:true}]});
    expect(result.facts).toMatchObject({salary_low:20000,salary_high:20000,start_days:10});
    expect(status(request,result)).toBe("SATISFIED");
    const other=parseIntent("I optimized KV cache in Shanghai. Job seeker. Salary CNY 24,000/month, available in two weeks.");
    expect(other.facts).toMatchObject({start_days:14,salary_low:24000});
    expect(status(request,other)).toBe("UNKNOWN");
  });
  it("parses a.m./p.m. windows and avoids matching a touching endpoint",()=>{
    const host=parseIntent("Tennis in Shanghai this Saturday 9am to 11am, NTRP 3.5, singles only.");
    expect(status(host,parseIntent("上海周六9点到11点，约网球单打，NTRP 3.5，水平差正负半级"))).toBe("SATISFIED");
    expect(status(host,parseIntent("上海周六11点到13点，约网球单打，NTRP 3.5，水平差正负半级"))).toBe("VIOLATED");
  });
  it("retains both ends of currency-prefixed ranges",()=>{
    expect(parseIntent("投资人，北京，早期项目A轮；单笔 $100,000-$800,000").facts).toMatchObject({
      amount_low:100000,amount_high:800000,currency:"USD",stage:"A轮",
    });
  });
  it("handles reversed English percentages and subsecond latency",()=>{
    expect(parseIntent("I offer translation at USD 0.10 per call, <200ms, 35% load.").facts).toMatchObject({
      currency:"USD",latency_ms:200,load:0.35,call_cost:0.1,price_basis:"call",
    });
    expect(parseIntent("视频生成 Agent，单次成本0.8美元，P95延时1.5秒，当前负载45%").facts).toMatchObject({
      currency:"USD",latency_ms:1500,load:0.45,call_cost:0.8,price_basis:"call",
    });
  });
});

it("keeps the new destination with its literal offset after a cancelled plan",()=>{
  for (const [text,city] of [
    ["计划改了，取消上海。这次只在杭州找周末网球搭子，只打单打。","杭州"],
    ["取消南京的计划。我现在只在苏州，周四晚7点到9点打单打，水平4.0。","苏州"],
    ["取消北京的行程，改去深圳打网球，周六上午。","深圳"],
  ] as const) {
    const intent=parseIntent(text);
    expect(intent.facts.city).toBe(city);
    expect(intent.constraints).toContainEqual({op:"eq",field:"city",value:city});
    expect(intent.evidence).toContainEqual(expect.objectContaining({field:"city",quote:city,offset:text.indexOf(city)}));
  }
  expect(parseIntent("周六上海或杭州打网球").constraints).toContainEqual(
    {field:"city",op:"in",values:expect.arrayContaining(["杭州","上海"])});
  expect(parseIntent("取消南京的行程？周六苏州网球").missing).toContain("city");
});
