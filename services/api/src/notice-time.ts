import {timingDefaults} from "@botcamp/contracts";
import { getZonedDateTimeParts as local, zonedWallClockToUtcMs } from "./platform-store.js";

export const noticeDefaults = {timezone:timingDefaults.zone, lead_minutes:timingDefaults.meeting, brief_time:"09:00"};
const pad = (n:number) => String(n).padStart(2,"0");
export function wallTime(ms:number, zone:string) {
  const p=local(ms,zone);
  return {day:[p.year,pad(p.month),pad(p.day)].join("-"), time:pad(p.hour)+":"+pad(p.minute)};
}

// Resolve calendar dates in the owner's zone, including across a DST change.
// Ignore an invalid or nonexistent local time instead of silently moving it.
export function deadline(raw:string, now:number, zone:string, previous?:number) {
  const text=raw.normalize("NFKC").replace(/\s/g,"");
  const p=local(now,zone);
  const old=previous ? local(previous,zone) : undefined;
  const clock=/(上午|早上|中午|下午|晚上)?(\d{1,2})(?:点(半|\d{1,2}分?)?|:(\d{2}))/u.exec(text);
  const weekday=/(下|本|这)?(?:周|星期)([一二三四五六日天])/u.exec(text);
  const date=/(?:(\d{4})[-年])?(\d{1,2})[月-](\d{1,2})[日号]?/u.exec(text);
  const relative=/今天|今日|明天|明早|后天/u.exec(text)?.[0];
  if(/\d{3,}[:点]|[:点]\d{3,}|\d点[一二三四五六七八九十]/u.test(text))return;
  if(!clock && !weekday && !date && !relative)return;
  let hour=clock?Number(clock[2]):old?.hour??23;
  const minute=clock?Number(clock[3]==="半"?30:clock[4]||clock[3]?.replace("分","")||0):old?.minute??59;
  if(clock && /中午|下午|晚上/u.test(clock[1]??"") && hour<12)hour+=12;
  if(hour>23 || minute>59)return;
  let offset=relative==="后天"?2:relative?.startsWith("明")?1:0;
  if(weekday){
    const delta="一二三四五六日天".indexOf(weekday[2]==="天"?"日":weekday[2]??"")-(p.weekday+6)%7;
    offset=delta+(weekday[1]==="下"||(!weekday[1]&&delta<0)?7:0);
  }
  if(weekday && !clock && /(?:周|星期)[一二三四五六日天]前/u.test(text))offset--;
  const base=old && !weekday && !relative && !date ? old:p;
  const dt=new Date(Date.UTC(Number(date?.[1]??base.year),Number(date?.[2]??base.month)-1,Number(date?.[3]??base.day)+offset));
  if(date && (dt.getUTCMonth()+1!==Number(date[2])||dt.getUTCDate()!==Number(date[3])))return;
  const target={year:dt.getUTCFullYear(),month:dt.getUTCMonth()+1,day:dt.getUTCDate(),hour,minute,timeZone:zone};
  const ms=zonedWallClockToUtcMs(target);
  const resolved=local(ms,zone);
  if(resolved.day!==target.day || resolved.hour!==hour || resolved.minute!==minute)return;
  return ms;
}

export function classify(text:string,now:number,zone:string) {
  const s=text.trim().replace(/\s+/g,"");
  if(!s || text.includes("\n") || s.length>220 || /[?？“”「」"\n]|如果|假如|假设|要是|可能|也许|比如|转述|听说|他说|她说|表示|说[过:：，]|取消|已经|已发|不用|不要|不再|能否|是否|帮我|请|我让|我叫|他要|你来|能不能|我不|无法|没法|不去|不参加|的话|吗/u.test(s))return;
  const meeting=/开会|会议|设计会|讨论会|评审会|例会|见面/u.test(s);
  if(meeting && !/\d\s*(?:点|[:：]\d)/u.test(s))return;
  const implicit=s.replace(/^(?:今天|今日|明天|后天|(?:本|下)?(?:周|星期)[一二三四五六日]|(?:\d{4}[-年])?\d{1,2}[月-]\d{1,2}[日号]?)?(?:上午|早上|中午|下午|晚上)?(?:\d{1,2}(?:点(?:半|\d{1,2}分?)?|[:：]\d{2}))?(?:之前|之内|前|内)?[，,]?/u,"");
  const personal=/^(?:我|把|提交|交付|发给|发你|开会|和.{1,12}(?:开会|见面)|要交|交稿|交方案|交脚本|发脚本|截止|设计会|会议|例会|评审会)/u.test(implicit);
  if(!personal && !/^(?:项目|报告|稿件|报名|材料|申请|脚本).{0,18}(?:截止|到期)/u.test(s))return;
  if(/(?:他|她|对方|你)(?:会|将|答应|负责|要)|说|转发|答应我|不发|还没定|暂定|要求|转告|我猜|我觉得|我以为|我听/u.test(s))return;
  const kind=meeting?"meeting":/截止|到期/u.test(s)?"deadline":/发给|发你|交给|提交|交付|交方案|发出|完成|交稿|交脚本|发脚本|发送|答应|承诺/u.test(s)?"promise":null;
  const due=kind && deadline(s,now,zone);
  if(kind && due && due>now)return {kind,due} as const;
}
