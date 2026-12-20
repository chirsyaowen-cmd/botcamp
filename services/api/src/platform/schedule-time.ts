import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import type { BotScheduleCadenceKind, BotScheduleStatus } from "../bc-golden-paths.js";

interface ZonedDateTimeParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly weekday: number;
}

const WEEKDAY_SHORT_TO_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function isValidIanaTimeZone(timeZone: string): boolean {
  const trimmed = timeZone.trim();
  if (trimmed.length === 0 || trimmed.length > 80) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export function getZonedDateTimeParts(
  utcMs: number,
  timeZone: string,
): ZonedDateTimeParts {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let weekday = 0;
  for (const part of fmt.formatToParts(new Date(utcMs))) {
    if (part.type === "year") {
      year = Number.parseInt(part.value, 10);
    } else if (part.type === "month") {
      month = Number.parseInt(part.value, 10);
    } else if (part.type === "day") {
      day = Number.parseInt(part.value, 10);
    } else if (part.type === "hour") {
      const h = Number.parseInt(part.value, 10);
      hour = h === 24 ? 0 : h;
    } else if (part.type === "minute") {
      minute = Number.parseInt(part.value, 10);
    } else if (part.type === "second") {
      second = Number.parseInt(part.value, 10);
    } else if (part.type === "weekday") {
      weekday = WEEKDAY_SHORT_TO_INDEX[part.value] ?? 0;
    }
  }
  return { year, month, day, hour, minute, second, weekday };
}

export function zonedWallClockToUtcMs(params: {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly timeZone: string;
}): number {
  const targetAsUtc = Date.UTC(
    params.year,
    params.month - 1,
    params.day,
    params.hour,
    params.minute,
    0,
    0,
  );
  let guess = targetAsUtc;
  for (let iter = 0; iter < 3; iter += 1) {
    const zoned = getZonedDateTimeParts(guess, params.timeZone);
    const zonedAsUtc = Date.UTC(
      zoned.year,
      zoned.month - 1,
      zoned.day,
      zoned.hour,
      zoned.minute,
      zoned.second,
      0,
    );
    const diff = targetAsUtc - zonedAsUtc;
    if (diff === 0) {
      break;
    }
    guess += diff;
  }
  return guess;
}

function computeNextZonedWallClockIso(params: {
  readonly nowMs: number;
  readonly hour: number;
  readonly minute: number;
  readonly timeZone: string;
  readonly targetDow: number | null;
  readonly weekdaysOnly: boolean;
}): string {
  const nowParts = getZonedDateTimeParts(params.nowMs, params.timeZone);
  for (let dayOffset = 0; dayOffset <= 14; dayOffset += 1) {
    const cal = new Date(
      Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day + dayOffset),
    );
    const candidateMs = zonedWallClockToUtcMs({
      year: cal.getUTCFullYear(),
      month: cal.getUTCMonth() + 1,
      day: cal.getUTCDate(),
      hour: params.hour,
      minute: params.minute,
      timeZone: params.timeZone,
    });
    if (candidateMs <= params.nowMs) {
      continue;
    }
    const candParts = getZonedDateTimeParts(candidateMs, params.timeZone);
    if (params.weekdaysOnly && (candParts.weekday === 0 || candParts.weekday === 6)) {
      continue;
    }
    if (params.targetDow !== null && candParts.weekday !== params.targetDow) {
      continue;
    }
    return new Date(candidateMs).toISOString();
  }
  return new Date(params.nowMs + 24 * 3600_000).toISOString();
}

interface ParsedCronSchedule {
  readonly minutes: readonly number[];
  readonly hours: readonly number[];
  readonly doms: readonly number[];
  readonly months: readonly number[];
  readonly dows: readonly number[];
  readonly domWildcard: boolean;
  readonly dowWildcard: boolean;
}

function parseCronFieldValues(
  rawField: string,
  fieldLabel: string,
  min: number,
  max: number,
  mapSevenToZero = false,
): { readonly values: readonly number[]; readonly isWildcard: boolean } {
  const field = rawField.trim();
  if (field.length === 0) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid cron_expr: empty ${fieldLabel} field.`,
    );
  }
  const valueSet = new Set<number>();
  const segments = field.split(",");
  const isWildcard = segments.some(
    (seg) => (seg.split("/")[0] ?? "") === "*",
  );
  for (const seg of segments) {
    if (seg.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid cron_expr: empty segment in ${fieldLabel} field "${field}".`,
      );
    }
    const slashParts = seg.split("/");
    if (slashParts.length > 2) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid cron_expr: malformed step "${seg}" in ${fieldLabel} field.`,
      );
    }
    const basePart = slashParts[0] ?? "";
    let step = 1;
    if (slashParts.length === 2) {
      const rawStep = slashParts[1] ?? "";
      if (!/^\d+$/.test(rawStep)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid cron_expr: step "${rawStep}" in ${fieldLabel} field must be a positive integer.`,
        );
      }
      step = Number.parseInt(rawStep, 10);
      if (!Number.isFinite(step) || step < 1) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid cron_expr: step "${rawStep}" in ${fieldLabel} field must be >= 1.`,
        );
      }
    }

    let rangeStart: number;
    let rangeEnd: number;
    if (basePart === "*") {
      rangeStart = min;
      rangeEnd = mapSevenToZero ? 6 : max;
    } else if (basePart.includes("-")) {
      const bounds = basePart.split("-");
      if (
        bounds.length !== 2 ||
        !/^\d+$/.test(bounds[0] ?? "") ||
        !/^\d+$/.test(bounds[1] ?? "")
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid cron_expr: malformed range "${basePart}" in ${fieldLabel} field.`,
        );
      }
      rangeStart = Number.parseInt(bounds[0] ?? "", 10);
      rangeEnd = Number.parseInt(bounds[1] ?? "", 10);
      if (
        rangeStart < min ||
        rangeStart > max ||
        rangeEnd < min ||
        rangeEnd > max ||
        rangeStart > rangeEnd
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid cron_expr: range "${basePart}" out of bounds [${String(min)}-${String(max)}] in ${fieldLabel} field.`,
        );
      }
    } else {
      if (slashParts.length === 2 || !/^\d+$/.test(basePart)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid cron_expr: invalid token "${seg}" in ${fieldLabel} field.`,
        );
      }
      const exact = Number.parseInt(basePart, 10);
      if (exact < min || exact > max) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid cron_expr: value "${basePart}" out of bounds [${String(min)}-${String(max)}] in ${fieldLabel} field.`,
        );
      }
      rangeStart = exact;
      rangeEnd = exact;
    }

    for (let v = rangeStart; v <= rangeEnd; v += step) {
      valueSet.add(mapSevenToZero && v === 7 ? 0 : v);
    }
  }
  const values = Array.from(valueSet).sort((a, b) => a - b);
  if (values.length === 0) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid cron_expr: ${fieldLabel} field "${field}" matched no values.`,
    );
  }
  return { values: Object.freeze(values), isWildcard };
}

function matchesCronCalendarDay(
  parsed: Pick<ParsedCronSchedule, "domWildcard" | "dowWildcard">,
  domSet: ReadonlySet<number>,
  dowSet: ReadonlySet<number>,
  day: number,
  weekday: number,
): boolean {
  const domMatch = domSet.has(day);
  const dowMatch = dowSet.has(weekday);
  return parsed.domWildcard || parsed.dowWildcard
    ? domMatch && dowMatch
    : domMatch || dowMatch;
}

export function parseAndValidateCronExpr(rawCron: string): ParsedCronSchedule {
  const cleaned = rawCron.trim();
  if (cleaned.length === 0 || cleaned.length > 120) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      "Invalid cron_expr: must be a non-empty 5-field cron expression (max 120 characters).",
    );
  }
  const fields = cleaned.split(/\s+/);
  if (fields.length !== 5) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid cron_expr "${cleaned}": expected exactly 5 fields (minute hour day-of-month month day-of-week).`,
    );
  }
  const minField = parseCronFieldValues(fields[0] ?? "", "minute", 0, 59);
  const hourField = parseCronFieldValues(fields[1] ?? "", "hour", 0, 23);
  const domField = parseCronFieldValues(fields[2] ?? "", "day-of-month", 1, 31);
  const monthField = parseCronFieldValues(fields[3] ?? "", "month", 1, 12);
  const dowField = parseCronFieldValues(
    fields[4] ?? "",
    "day-of-week",
    0,
    7,
    true,
  );

  const parsedSchedule: ParsedCronSchedule = Object.freeze({
    minutes: minField.values,
    hours: hourField.values,
    doms: domField.values,
    months: monthField.values,
    dows: dowField.values,
    domWildcard: domField.isWildcard,
    dowWildcard: dowField.isWildcard,
  });

  // Verify at least one executable calendar day exists using the exact same Vixie DOM/DOW
  // date-matching predicate as `computeNextCronRunIso` (accepts `0 9 31 2 1` via union,
  // rejects impossible schedules like `0 9 31 2 *`).
  const maxDayByMonth: Readonly<Record<number, number>> = {
    1: 31,
    2: 29,
    3: 31,
    4: 30,
    5: 31,
    6: 30,
    7: 31,
    8: 31,
    9: 30,
    10: 31,
    11: 30,
    12: 31,
  };
  const domSet = new Set(domField.values);
  const dowSet = new Set(dowField.values);
  let hasPossibleCalendarDay = false;
  outer: for (const m of monthField.values) {
    const maxD = maxDayByMonth[m] ?? 31;
    for (let d = 1; d <= maxD; d += 1) {
      for (let wd = 0; wd <= 6; wd += 1) {
        if (matchesCronCalendarDay(parsedSchedule, domSet, dowSet, d, wd)) {
          hasPossibleCalendarDay = true;
          break outer;
        }
      }
    }
  }
  if (!hasPossibleCalendarDay) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid cron_expr "${cleaned}": no valid calendar day exists for the specified month and day-of-month.`,
    );
  }

  return parsedSchedule;
}

function daysInCalendarMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function computeNextCronRunIso(
  parsed: ParsedCronSchedule,
  timeZone: string,
  fromMs: number,
): string {
  const monthSet = new Set(parsed.months);
  const domSet = new Set(parsed.doms);
  const dowSet = new Set(parsed.dows);
  const hourSet = new Set(parsed.hours);
  const minuteSet = new Set(parsed.minutes);
  const firstHour = parsed.hours[0] ?? 0;
  const firstMinute = parsed.minutes[0] ?? 0;

  // Start at the next whole minute strictly after `fromMs` in target timezone
  const startMs = (Math.floor(fromMs / 60_000) + 1) * 60_000;
  const startParts = getZonedDateTimeParts(startMs, timeZone);
  let year = startParts.year;
  let month = startParts.month;
  let day = startParts.day;
  let hour = startParts.hour;
  let minute = startParts.minute;
  const maxYear = year + 28;

  const advanceDay = (): void => {
    day += 1;
    if (day > daysInCalendarMonth(year, month)) {
      day = 1;
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
    }
    hour = firstHour;
    minute = firstMinute;
  };

  let guard = 0;
  while (year <= maxYear && guard < 15_000) {
    guard += 1;

    if (!monthSet.has(month)) {
      const nextMonth = parsed.months.find((m) => m > month);
      if (nextMonth !== undefined) {
        month = nextMonth;
      } else {
        year += 1;
        month = parsed.months[0] ?? 1;
      }
      day = 1;
      hour = firstHour;
      minute = firstMinute;
      continue;
    }

    const maxDay = daysInCalendarMonth(year, month);
    if (day > maxDay) {
      day = 1;
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
      hour = firstHour;
      minute = firstMinute;
      continue;
    }

    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    const dayMatches = matchesCronCalendarDay(
      parsed,
      domSet,
      dowSet,
      day,
      weekday,
    );
    if (!dayMatches) {
      advanceDay();
      continue;
    }

    if (!hourSet.has(hour)) {
      const nextHour = parsed.hours.find((h) => h > hour);
      if (nextHour !== undefined) {
        hour = nextHour;
        minute = firstMinute;
      } else {
        advanceDay();
      }
      continue;
    }

    if (!minuteSet.has(minute)) {
      const nextMin = parsed.minutes.find((m) => m > minute);
      if (nextMin !== undefined) {
        minute = nextMin;
      } else {
        const nextHour = parsed.hours.find((h) => h > hour);
        if (nextHour !== undefined) {
          hour = nextHour;
          minute = firstMinute;
        } else {
          advanceDay();
        }
      }
      continue;
    }

    const candidateMs = zonedWallClockToUtcMs({
      year,
      month,
      day,
      hour,
      minute,
      timeZone,
    });
    const resolved = getZonedDateTimeParts(candidateMs, timeZone);
    const wallClockExists =
      resolved.year === year &&
      resolved.month === month &&
      resolved.day === day &&
      resolved.hour === hour &&
      resolved.minute === minute;

    if (candidateMs > fromMs && wallClockExists) {
      return new Date(candidateMs).toISOString();
    }

    // Move forward by 1 minute (handles DST spring-forward non-existent wall clock or <= fromMs)
    const nextMin = parsed.minutes.find((m) => m > minute);
    if (nextMin !== undefined) {
      minute = nextMin;
    } else {
      const nextHour = parsed.hours.find((h) => h > hour);
      if (nextHour !== undefined) {
        hour = nextHour;
        minute = firstMinute;
      } else {
        advanceDay();
      }
    }
  }

  throw new BotCampApiError(
    API_ERROR_CODES.VALIDATION_FAILED,
    400,
    "Unable to compute next run time for cron_expr within the next 8 years.",
  );
}

export function computeNextScheduleRunAt(params: {
  readonly status: BotScheduleStatus;
  readonly cadenceKind: BotScheduleCadenceKind;
  readonly runTimeLocal: string;
  readonly timezone?: string | null;
  readonly weekday: number | null;
  readonly intervalHours: number | null;
  readonly intervalMinutes: number | null;
  readonly cronExpr: string | null;
  readonly fromMs?: number;
}): string | null {
  if (params.status !== "active") {
    return null;
  }
  const nowMs = params.fromMs ?? Date.now();
  const effectiveTimeZone =
    params.timezone && isValidIanaTimeZone(params.timezone)
      ? params.timezone.trim()
      : "Asia/Shanghai";

  if (params.cronExpr && params.cronExpr.trim().length > 0) {
    const parsedCron = parseAndValidateCronExpr(params.cronExpr);
    return computeNextCronRunIso(parsedCron, effectiveTimeZone, nowMs);
  }

  if (
    params.intervalMinutes !== null &&
    Number.isFinite(params.intervalMinutes) &&
    params.intervalMinutes >= 1
  ) {
    return new Date(nowMs + params.intervalMinutes * 60_000).toISOString();
  }

  if (
    params.cadenceKind === "interval_hours" &&
    params.intervalHours !== null &&
    params.intervalHours >= 1
  ) {
    return new Date(nowMs + params.intervalHours * 3600_000).toISOString();
  }

  const timeMatch = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(
    params.runTimeLocal.trim(),
  );
  const targetHour = timeMatch?.[1] ? Number.parseInt(timeMatch[1], 10) : 9;
  const targetMinute = timeMatch?.[2] ? Number.parseInt(timeMatch[2], 10) : 0;
  const targetDow =
    params.cadenceKind === "weekly" &&
    params.weekday !== null &&
    params.weekday >= 0 &&
    params.weekday <= 6
      ? params.weekday
      : null;

  return computeNextZonedWallClockIso({
    nowMs,
    hour: targetHour,
    minute: targetMinute,
    timeZone: effectiveTimeZone,
    targetDow,
    weekdaysOnly: params.cadenceKind === "weekdays",
  });
}
