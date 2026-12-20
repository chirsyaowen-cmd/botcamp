import { hhmm, parseClockMinute, timingInstant } from "./agent-timing.js";

export interface ScheduleChoices {
  readonly groups: readonly { id: string; name: string }[];
  readonly assistants: readonly { handle: string; name: string }[];
}

const frequency = /每个?\s*(?:(?:星期|周)\s*([一二三四五六日天])?|工作日|天|日)/;
const time = /(?:(?:凌晨|早上|上午|中午|下午|晚上|晚)\s*)?[零一二两三四五六七八九十\d]{1,3}\s*(?:[：:]\s*\d{1,2}|[点时](?:\s*(?:半|[零一二两三四五六七八九十\d]{1,3}\s*分?))?)/;
const delivery = /(?:不要|不用|别|不)?(?:发(?:送)?到|发(?:送)?给|推送到)([^，。！？,；;]+)/;
const deadline = /(授权|自动发送|外发|任务)?(?:截至|截止到?|持续到|执行到|有效至)\s*(\d{4})[-年](\d{1,2})[-月](\d{1,2})日?(?:\s*(\d{1,2})[:：](\d{2}))?/g;
const compact = (s: string) => s.replace(/\s+/g, "");

export function isSchedule(text: string): boolean {
  const raw = compact(text);
  if (/提醒我|提前提醒|简报|通常|习惯|^我每(?:天|周|日).*(?:上班|开始工作)/.test(raw)) return false;
  return /定时任务/.test(raw) || frequency.test(raw);
}

// This proposal never carries read or send consent. Leave uncertain choices
// unresolved, including an ambiguous group name or a missing repository.
export function parseSchedule(text: string, options: ScheduleChoices,
  timezone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  const raw = compact(text);
  const period = raw.match(frequency);
  const day = period?.[1]?.replace("天", "日");
  if (raw.includes("北京时间")) timezone = "Asia/Shanghai";
  let end_at = "", grant_until = "";
  const instruction = text.trim().replace(frequency, "").replace(/定时任务/, "").replace(/北京时间/, "")
    .replace(deadline, (part:string, kind:string, y:string, m:string, d:string, hour?:string, min?:string) => {
      const date = [y, m.padStart(2,"0"), d.padStart(2,"0")].join("-");
      if (!Number.isFinite(Date.parse(date)) || !new Date(date).toISOString().startsWith(date) ||
          Number(hour) >= 24 || Number(min) >= 60) return part;
      const minute = hour ? Number(hour) * 60 + Number(min) : 1439;
      const ms = timingInstant(date, minute, timezone);
      if (!Number.isFinite(ms)) return part;
      const iso = new Date(ms + (hour ? 0 : 59999)).toISOString();
      if (kind && kind !== "任务") grant_until = iso;
      else end_at = iso;
      return "";
    });
  const clock = instruction.match(time)?.[0];
  const minute = clock && parseClockMinute(compact(clock));
  const address = raw.match(delivery)?.[1]?.replace(/[「」“”]/g, "");
  const external = address && !/^(?:我|本人|我自己|我的私聊)$/.test(address) && !/不要发|不用发|别发|不发|仅自己|仅本人/.test(raw);
  const groups = options.groups.filter(g => external && compact(g.name) === address);
  const target = external ? (groups.length === 1 && groups[0] ? groups[0].id : "?") : "";
  const repo = raw.match(/(?:github\.com\/|仓库[：:]?)([\w.-]+\/[\w.-]+)/i)?.[1];
  const source = repo || /代码仓库|GitHub|仓库提交/i.test(raw) ? "github"
    : /合作机会|找人|匹配/.test(raw) ? "matches"
    : /私人任务|我的任务/.test(raw) ? "tasks"
    : target || /群聊|群内|群里/.test(raw) ? "group" : "";
  const content = instruction.replace(clock || "", "").replace(delivery, "")
    .replace(/^[\s，,：:]+|[\s，,。]+$/g, "");
  const named = options.assistants.filter(a => raw.includes("@"+a.handle) || raw.includes(compact(a.name.split(" · ")[0] || a.name)));
  return {
    title: content.slice(0, 32), instruction: content,
    cadence_kind: day ? "weekly" : period?.[0].endsWith("工作日") ? "weekdays"
      : /每个?[天日]/.test(raw) ? "daily" : "",
    weekday: day ? "日一二三四五六".indexOf(day) : null,
    run_time_local: typeof minute === "number" && Number.isFinite(minute) ? hhmm(minute) : "",
    timezone,
    bot_handle: (named.length === 1 ? named[0] : options.assistants[0])?.handle || "",
    source, source_id: source === "github" ? repo || "" : source === "group" && target !== "?" ? target : "",
    target, end_at, grant_until, purpose: /会前|会议材料/.test(raw) ? "meeting" : "report",
  };
}
