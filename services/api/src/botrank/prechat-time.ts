import { parseWindows } from "./intent-language.js";
import { maxNegotiationSeconds } from "./negotiation.js";

const hour = 3_600_000, day = 24 * hour;

// Use only the reviewed listing and shareable schedule. Do not expose a
// private deadline through the displayed expiry. Match the intent parser's
// UTC+8 default, respecting explicit time zones and absolute intervals.
export function prechatExpiry(now: number, text: string, intentEnd: number) {
  const goal = text.normalize("NFKC");
  const horizon = /长期|长线|合伙人|不限时间|不着急|long.term|co.?founder/iu.test(goal) ? 7 * day : 3 * day;
  let end = Math.min(intentEnd, now + horizon, now + maxNegotiationSeconds * 1000);
  if (/今天|今日|今晚|马上|紧急|加急|asap|today|urgent/iu.test(goal)) end = Math.min(end, now + 4 * hour);
  else if (/明天|明早|明晚|次日|tomorrow/iu.test(goal)) end = Math.min(end, now + 12 * hour);
  else if (/后天|本周内|这两天/u.test(goal)) end = Math.min(end, now + 36 * hour);
  for (const match of goal.matchAll(/(\d{1,3})\s*(小时|天|hours?|days?)\s*(?:内|以内|之内|期限|交付|交稿|完成)/giu)) {
    end = Math.min(end, now + Number(match[1]) * (/小时|hour/iu.test(match[2] ?? "") ? hour : day));
  }
  for (const window of parseWindows(goal)) {
    if (window.kind === "absolute") {
      end = Math.min(end, window.start);
      continue;
    }
    const shift = window.offsetMinutes * 60_000;
    const local = new Date(now + shift);
    const monday = Math.floor((now + shift) / day) * day - shift - ((local.getUTCDay() + 6) % 7) * day;
    let start = monday + (window.week ?? 0) * day * 7 + window.start * 60_000;
    const duration = (window.end - window.start) * 60_000;
    if (start + duration <= now) start += 7 * day;
    end = Math.min(end, start > now ? start : start + duration, now + 48 * hour);
  }
  return end;
}
