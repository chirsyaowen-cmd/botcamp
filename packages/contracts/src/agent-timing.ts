// Pure policy shared by interactive clients and the private message scheduler.
// Absolute deadlines are instants. Briefing dates and calendar-day leads are local.
export const timingDefaults = {
  zone: "Asia/Shanghai",
  start: 9 * 60,
  maxLeadDays: 30,
  meeting: 15,
  delivery: 1440,
  quick: 5,
  preparation: 45,
  samples: 3,
  history: 14,
  deadline: 18 * 60,
  earliest: 240,
  latest: 960,
};
type Kind = "meeting" | "delivery";
export type TimingAdvice = { kind: Kind; minutes: number };
type Item = {
  id: string;
  kind: Kind;
  due: number;
  title: string;
  smart: number;
  lead?: number;
  at?: number;
  sent?: number;
};
export type Timing = {
  habits?: Partial<Record<Kind | "work", number>>;
  zone: string;
  leads: Partial<Record<Kind, number>>;
  items: Item[];
  starts: Record<string, number>;
  work?: number;
  brief?: number;
  once?: { day: string; minute: number };
  focus?: string;
};
export function newTiming(zone = timingDefaults.zone): Timing {
  return { zone, leads: {}, items: [], starts: {} };
}
const names = { meeting: "会议", delivery: "交付" };
const minuteMs = 60000;
const clocks = new Map<string, Intl.DateTimeFormat>();
export function localClock(ms: number, zone: string) {
  let fmt = clocks.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("sv-SE", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    clocks.set(zone, fmt);
  }
  const p = Object.fromEntries(fmt.formatToParts(ms).map(({ type, value }) => [type, value]));
  return { day: [p.year, p.month, p.day].join("-"), minute: Number(p.hour) * 60 + Number(p.minute) };
}
function shift(day: string, n: number) {
  return new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
}
function instant(day: string, minute: number, zone: string) {
  const target = Date.parse(day) + minute * minuteMs;
  let guess = target;
  for (let i = 0; i < 4; i++) {
    const local = localClock(guess, zone);
    const delta = target - Date.parse(local.day) - local.minute * minuteMs;
    if (!delta) return guess;
    guess += delta;
  }
  return NaN; // Nonexistent wall time during a spring transition
}
export function hhmm(n: number) {
  return [Math.floor(n / 60), n % 60].map((x) => String(x).padStart(2, "0")).join(":");
}
function when(ms: number, s: Timing) {
  const { day, minute } = localClock(ms, s.zone);
  return day.slice(5) + " " + hhmm(minute);
}
function duration(n: number) {
  if (!n) return "准时";
  return "提前" + (n % 1440 === 0 ? n / 1440 + "天" : n % 60 === 0 ? n / 60 + "小时" : n + "分钟");
}
export function observeStart(s: Timing, now: number) {
  const { day, minute } = localClock(now, s.zone);
  if (minute < timingDefaults.earliest || minute >= timingDefaults.latest || s.starts[day] !== undefined)
    return;
  s.starts[day] = minute;
  s.starts = Object.fromEntries(Object.entries(s.starts).sort().slice(-timingDefaults.history));
}
function start(s: Timing) {
  const samples = Object.values(s.starts).sort((a, b) => a - b);
  return (
    s.work ??
    s.habits?.work ??
    (samples.length >= timingDefaults.samples
      ? (samples[Math.floor(samples.length / 2)] ?? timingDefaults.start)
      : timingDefaults.start)
  );
}
export function briefingMinute(s: Timing, day: string) {
  return s.once?.day === day ? s.once.minute : (s.brief ?? start(s));
}
export function reminderAt(s: Timing, item: Item) {
  if (item.at !== undefined) return item.at;
  const lead = item.lead ?? s.leads[item.kind] ?? s.habits?.[item.kind] ?? item.smart;
  if (lead && lead % 1440 === 0) {
    const { day, minute } = localClock(item.due, s.zone);
    const at = instant(shift(day, -lead / 1440), minute, s.zone);
    if (Number.isFinite(at)) return at;
  }
  return item.due - lead * minuteMs;
}
// A punctual request is valid during its minute. Never catch up after that.
export function activeItem(s: Timing, i: Item, now: number) {
  return i.due > now || (now < i.due + minuteMs && reminderAt(s, i) === i.due);
}
export function dueReminders(s: Timing, now: number) {
  return s.items
    .filter((i) => activeItem(s, i, now) && i.sent !== i.due && reminderAt(s, i) <= now)
    .map((i) => ({
      item: i,
      text:
        i.kind === "meeting"
          ? "会议提醒 · " + when(i.due, s) + "\n" + i.title + "，请准备参会。"
          : "交付确认 · " + when(i.due, s) + "\n" + i.title + "，已经交付了吗？",
    }));
}
export function reminderPlan(s: Timing, i: Item, now: number) {
  const due = when(i.due, s);
  const at = reminderAt(s, i);
  const stamp = when(at, s);
  const time = stamp.slice(0, 5) === due.slice(0, 5) ? stamp.slice(6) : stamp;
  const status = i.sent === i.due ? "已提醒" : at <= now ? "即将提醒" : time + " 提醒";
  return due + " " + i.title + "，" + status;
}
export function timingDetails(kind: Kind, event: string) {
  const title =
    kind === "meeting"
      ? (event.match(/设计会|评审会|例会|面试|晨会|站会/)?.[0] ?? "会议")
      : event.includes("脚本")
        ? "交脚本"
        : event.includes("方案")
          ? "交方案"
          : event.includes("报告")
            ? "交报告"
            : "交付";
  const smart =
    kind === "delivery"
      ? /方案|报告|交稿|交付|提交|交脚本/.test(event)
        ? timingDefaults.delivery
        : timingDefaults.meeting
      : /面试|评审|线下|准备/.test(event)
        ? timingDefaults.preparation
        : /站会|晨会/.test(event)
          ? timingDefaults.quick
          : timingDefaults.meeting;
  return { title, smart };
}
function num(t: string) {
  if (/^\d+$/.test(t)) return Number(t);
  const d = (x: string) => "零一二三四五六七八九".indexOf(x.replace("两", "二"));
  if (!/^(?:[零一二两三四五六七八九]|[一二三四五六七八九]?十[一二三四五六七八九]?)$/.test(t)) return NaN;
  const [a, b] = t.split("十");
  return b === undefined ? d(t) : (a ? d(a) : 1) * 10 + (b ? d(b) : 0);
}
function clock(t: string) {
  t = t.replace(/(?:周|星期)[一二三四五六日天]/g, " ");
  const m =
    /(凌晨|早上|上午|中午|下午|晚上|晚)?([零一二两三四五六七八九十\d]+)(?:[：:](\d{1,2})|[点时](半|[零一二两三四五六七八九十\d]+)?)/.exec(
      t,
    );
  if (!m) return;
  let h = num(m[2] ?? "");
  const min = m[3] ?? m[4],
    n = min === "半" ? 30 : min ? num(min) : 0;
  if (h < 12 && /中午|下午|晚/.test(m[1] ?? "")) h += 12;
  if (h === 12 && /凌晨|上午/.test(m[1] ?? "")) h = 0;
  return h >= 0 && h < 24 && n >= 0 && n < 60 ? h * 60 + n : NaN;
}
function dayOf(t: string, today: string) {
  const m = /(下)?(?:周|星期)([一二三四五六日天])/.exec(t);
  if (m) {
    const weekday = (new Date(today).getUTCDay() + 6) % 7;
    const diff = "一二三四五六日".indexOf((m[2] ?? "").replace("天", "日")) - weekday;
    return shift(today, diff + (m[1] || diff < 0 ? 7 : 0));
  }
  return shift(today, t.includes("后天") ? 2 : t.includes("明天") ? 1 : 0);
}
function advance(t: string) {
  if (/准时|不提前/.test(t)) return 0;
  const m = /提前(半|[零一二两三四五六七八九十\d]+)个?(分钟?|小时|刻钟?|天)/.exec(t);
  if (!m) return;
  const value =
    (m[1] === "半" ? 0.5 : num(m[1] ?? "")) *
    (m[2] === "天" ? 1440 : m[2] === "小时" ? 60 : m[2]?.startsWith("刻") ? 15 : 1);
  return Number.isInteger(value) && value >= 0 && value <= timingDefaults.maxLeadDays * 1440 ? value : NaN;
}
function summary(s: Timing, now: number) {
  const today = localClock(now, s.zone).day;
  const lines = (["meeting", "delivery"] as const).map(
    (k) =>
      names[k] +
      (s.leads[k] === undefined
        ? "智能安排（通常" + duration(s.habits?.[k] ?? timingDefaults[k]) + "）"
        : duration(s.leads[k] ?? timingDefaults[k])),
  );
  lines.push(
    "每日简报 " +
      hhmm(s.brief ?? start(s)) +
      (s.brief === undefined ? "（智能安排）" : "") +
      (s.once && s.once.day >= today ? "，" + s.once.day.slice(5) + " 单次 " + hhmm(s.once.minute) : ""),
  );
  return (
    lines.join("\n") +
    "，有新进展才发。\n时区 · " +
    s.zone +
    s.items
      .filter((i) => i.due > now && i.sent !== i.due)
      .slice(0, 5)
      .map((i) => "\n" + reminderPlan(s, i, now))
      .join("")
  );
}
const invalid = "请确认日期和时间，例如「明天上午 10 点开会」。";
const missing = "没有找到对应的安排，请告诉我事项和时间。";
export function timingTurn(
  s: Timing,
  body: string,
  now: number,
  id: string,
  briefSent = false,
  advice?: TimingAdvice,
): string | undefined {
  const t = body.trim().replace(/\s/g, "").replace(/明早/g, "明天早上");
  const quoted =
    /[“”「」"『』>＞]|转述|转发|(?:他说|她说|说[：:]|听说|据说)|^(?:他|她|对方)|提醒(?:他|她|别人)/;
  const example =
    /我请|我让|我叫|他说|对方|(?:今天|明天|后天)(?:他|她|你)|转告|暂定|答应我|如果|假如|比如|举例|可能|帮我写|写一|假设|例如|要是|改稿|^你(?:明天|今天|后天|要)/;
  const negative =
    /不要|不参加|我不|取消不了|不要取消|还没|没有|不是|不需要|不用|不想|别再|无需|尚未|暂不|别记|不保存|不要记|不希望|不准|暂时不要|不改/;
  if (/\n/.test(body) || t.length > 120 || quoted.test(t) || example.test(t) || negative.test(t)) return;
  const { day } = localClock(now, s.zone);
  const kind: Kind | undefined =
    advice?.kind ??
    (/开会|会议|例会|设计会|评审会|面试|晨会|站会/.test(t)
      ? "meeting"
      : /交付|交稿|交方案|提交|方案|脚本|交报告|发给/.test(t)
        ? "delivery"
        : /提醒我/.test(t) && clock(t) !== undefined && /今天|明天|后天|星期|周/.test(t)
          ? "meeting"
          : undefined);
  const brief = /简报|晨报/.test(t);
  const work = /上班|开工|开始工作/.test(t) && /平时|通常|一般|每天|习惯/.test(t);
  const reset = /恢复智能|改回智能|恢复默认(?:提醒|简报|安排)|(?:删除|清除).*(?:提醒|简报)偏好/.test(t);
  const query =
    /提醒|简报|晨报|智能安排/.test(t) &&
    /查看|怎么安排|什么时候|几点|多久|查询|什么时间|如何安排|有哪些|我的安排|偏好|安排是什么/.test(t);
  if (reset && !/[？?]|怎么|能否|是否/.test(t)) {
    if (!kind && (brief || !t.includes("提醒"))) {
      delete s.brief;
      delete s.once;
    }
    if (work || /开工|上班|开始工作/.test(t)) delete s.work;
    else if (kind === "meeting") delete s.leads.meeting;
    else if (kind === "delivery") delete s.leads.delivery;
    else if (!brief) s.leads = {};
    return "已恢复智能安排，单次指定的提醒不变。\n" + summary(s, now);
  }
  if (query || /^(提醒与简报|提醒安排|我的提醒|每日简报时间|提醒设置)[？?。]?$/.test(t))
    return summary(s, now);
  if (/[？?]|吗|能否|是否|他的|她的|取消简报/.test(t)) return;
  if (/(?:这次|今天|明天|后天).*(?:开工|开始工作|上班)/.test(t) && !brief) return;
  const time = clock(t);
  if ((brief || work) && time !== undefined) {
    if (!Number.isFinite(time)) return invalid;
    if (work) s.work = time;
    else if (/今天|明天|后天|这次|仅本次/.test(t)) {
      const target = dayOf(t, day);
      if (target === day && briefSent) return "今天的简报已发送，不会重复发。";
      s.once = { day: target, minute: time };
    } else s.brief = time;
    return (
      (work ? "已记下平时的开工时间。" : "已调整简报时间。") +
      (briefSent ? "今天已发过，不再重复。" : "") +
      "\n" +
      summary(s, now)
    );
  }
  let lead = advance(t);
  if (lead !== undefined && !Number.isFinite(lead)) return invalid;
  const change =
    /改到|改为|推迟到|延期到|改期到|改成|改至/.test(t) &&
    lead === undefined &&
    !/改(?:到|成|为).{1,10}提醒/.test(t);
  const done = /取消|已(?:经)?完成|已经发了|已经交了|发完了|交完了|已交付|已发了|开完了/.test(t);
  if (
    done &&
    !kind &&
    !/^(?:这次|这场|本次|我|已经|已|请)?(?:取消|完成|交了|发了|发完了|交完了|开完了)(?:这次|这场|本次|了|提醒|吧|。)*$/.test(
      t,
    )
  )
    return;
  if (change && !kind && !/^(?:这次|这场|本次|请)?(?:改|推迟|延期)/.test(t)) return;
  const once = /这次|本次|这场|这回|仅此/.test(t);
  const forever = /以后|今后|每次|默认|平时|通常|一般|所有|习惯/.test(t) && !once;
  const pending = s.items.filter((i) => i.due > now && (!kind || kind === i.kind));
  const focus = pending.find((i) => i.id === s.focus);
  if (forever && kind && lead !== undefined) {
    s.leads[kind] = lead;
    const next = pending.find((i) => i.sent !== i.due);
    if (next) s.focus = next.id;
    return (
      "以后" +
      names[kind] +
      duration(lead) +
      "提醒，单次指定优先。" +
      (next ? "\n下一次：" + reminderPlan(s, next, now) : "")
    );
  }
  const atMatch =
    /((?:凌晨|早上|上午|中午|下午|晚上)?[零一二两三四五六七八九十\d]+(?:[点时](?:半|\d+分?)?|[:：]\d{1,2}))(?:再|准时)?提醒/.exec(
      t,
    );
  let specific = atMatch ? clock(atMatch[1] ?? "") : undefined;
  const event = atMatch ? t.replace(atMatch[0], "") : t;
  const [original, updated] = event.split(/改到|改为|改成|推迟到|延期到|改期到|改至/);
  const destination = change ? (updated ?? event) : event;
  if (/\d[月-]\d|(?:周|星期)[一二三四五六日天]前|之内/.test(destination)) return;
  let dueTime = clock(destination);
  const dated = /今天|明天|后天|周[一二三四五六日天]|星期[一二三四五六日天]/.test(destination);
  // “明天九点提醒我交方案” specifies the alert itself, not a deadline
  // from which to subtract a second preparation interval.
  if (
    kind &&
    !change &&
    !once &&
    specific !== undefined &&
    dueTime === undefined &&
    (dated || !pending.length)
  ) {
    dueTime = specific;
    specific = undefined;
    lead = 0;
  }
  const create =
    kind && !change && !done && (dueTime !== undefined || (dated && !once && specific === undefined));
  if (create && !/提醒我/.test(t) && !advice) {
    const subject = event.replace(
      /^(?:今天|今日|明天|后天|(?:本|下)?(?:周|星期)[一二三四五六日天])?(?:上午|早上|中午|下午|晚上|凌晨)?(?:[零一二两三四五六七八九十0-9]+(?:点(?:半|[零一二两三四五六七八九十0-9]+分?)?|[:：]\d{2}))?(?:之前|前)?[，,]?/,
      "",
    );
    if (
      !/^(?:我|请记下|记下|把|和|跟|开会|会议|设计会|评审会|例会|面试|站会|晨会|交|提交|要交|发给)/.test(
        subject,
      )
    )
      return;
  }
  if (kind === "delivery" && create && !advice && !/提醒|交|发|给|要做|完成/.test(t)) return;
  if (!create && !change && !done && lead === undefined && specific === undefined) return;
  if (!kind && !focus && !/提醒|提前/.test(t)) return;
  if (!create && !kind && !/^(?:这次|这场|本次|改到|改为|取消|已|推迟|提前|请|就|明天|今天)|提醒/.test(t))
    return;
  const named = event.match(/设计会|评审会|晨会|站会|例会|面试|脚本|方案|报告/)?.[0];
  const priorTime = change ? clock(original ?? "") : undefined;
  const candidates = pending.filter(
    (i) =>
      (!named || i.title.includes(named)) &&
      (priorTime === undefined || localClock(i.due, s.zone).minute === priorTime) &&
      (!done || !dated || localClock(i.due, s.zone).day === dayOf(event, day)) &&
      (!done || dueTime === undefined || localClock(i.due, s.zone).minute === dueTime),
  );
  const item = focus && candidates.includes(focus) ? focus : candidates[0];
  if (!create && candidates.length > 1 && !((once || !kind) && focus && candidates.includes(focus)))
    return "有多项安排，请指定要调整的事项。";
  if (!create && !item) return missing;
  if (done && item) {
    s.items = s.items.filter((x) => x !== item);
    delete s.focus;
    return "已停止这次" + names[item.kind] + "的提醒，其他安排不变。";
  }
  if (!create && !change && (lead !== undefined || specific !== undefined) && item && item.sent === item.due)
    return "这次已经提醒过，不会重复发送。";
  const old = item ? localClock(item.due, s.zone) : undefined;
  const targetDay = create || (change && dated) ? dayOf(destination, day) : (old?.day ?? day);
  const minute =
    dueTime ?? (!create ? old?.minute : kind === "delivery" ? timingDefaults.deadline : undefined);
  if (minute === undefined || !Number.isFinite(minute)) return invalid;
  const due = instant(targetDay, minute, s.zone);
  if (!Number.isFinite(due) || due <= now) return "这个时间已过或不存在。" + invalid;
  const { title: label, smart } = timingDetails(kind ?? "meeting", event);
  const current = create
    ? s.items.find(
        (i) =>
          i.due === due &&
          i.title === label &&
          (i.id === id || (i.id === s.focus && (specific !== undefined || lead !== undefined))),
      )
    : item;
  if (!current && pending.length >= 100) return "待提醒事项过多，请先清理已完成的安排。";
  const next: Item = current
    ? { ...current, due }
    : {
        id,
        kind: kind ?? "meeting",
        due,
        title: label,
        smart: advice?.minutes ?? smart,
      };
  if (change && specific === undefined && !dated && dueTime === undefined) return invalid;
  if (lead !== undefined) {
    next.lead = lead;
    delete next.at;
  }
  if (specific !== undefined) {
    const at = instant(targetDay, specific, s.zone);
    if (!Number.isFinite(at) || at >= due || at <= now) return "请指定事项开始前、尚未过去的提醒时间。";
    next.at = at;
    delete next.lead;
  } else if (change && next.at !== undefined && current) {
    next.at = due - (current.due - next.at);
  }
  s.items = s.items
    .filter((i) => i !== current && i.due > now)
    .concat(next)
    .sort((a, b) => a.due - b.due);
  s.focus = next.id;
  return (
    (change && specific === undefined
      ? "已改期。"
      : lead !== undefined || specific !== undefined
        ? "仅这次调整。"
        : "已安排，只在这里提醒你。") +
    reminderPlan(s, next, now) +
    "。"
  );
}

export { clock as parseClockMinute, instant as timingInstant };
