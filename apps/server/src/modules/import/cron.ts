import { MONTHLY_LAST_DAY, normalizeSchedule, scheduleSchema, type Schedule } from "@notlost/contracts";

export type CronConversion = { readonly ok: true; readonly schedule: Schedule } | { readonly ok: false; readonly reason: string };

const WEEKDAY_NAMES: Readonly<Record<string, number>> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

const unfit = (reason: string): CronConversion => ({ ok: false, reason });

/** A plain integer in range, or undefined: no lists, ranges, steps or names. */
function singleNumber(field: string, min: number, max: number): number | undefined {
  if (!/^\d{1,2}$/.test(field)) return undefined;
  const value = Number(field);
  return value >= min && value <= max ? value : undefined;
}

/** A cron weekday, 0 to 7 or a three-letter name, as an ISO weekday (cron's 0 and 7 are both Sunday). */
function cronWeekday(item: string): number | undefined {
  const named = WEEKDAY_NAMES[item.toLowerCase()];
  const day = named ?? singleNumber(item, 0, 7);
  return day === undefined ? undefined : day === 0 ? 7 : day;
}

/** Cron's own numbering (Sunday 0, or 7 as a number) orders a range: `5-7` works, `fri-sun` and `sat-mon` don't. */
function cronOrder(item: string): number | undefined {
  return WEEKDAY_NAMES[item.toLowerCase()] ?? singleNumber(item, 0, 7);
}

/** A list of weekdays and weekday ranges, such as `1-5` or `mon,wed,fri`, as ISO weekdays without repeats. */
function weekdays(field: string): number[] | undefined {
  const days = new Set<number>();
  for (const item of field.split(",")) {
    const [from, to, ...rest] = item.split("-");
    if (from === undefined || rest.length > 0) return undefined;
    if (to === undefined) {
      const day = cronWeekday(from);
      if (day === undefined) return undefined;
      days.add(day);
      continue;
    }
    const start = cronOrder(from);
    const end = cronOrder(to);
    if (start === undefined || end === undefined || start > end) return undefined;
    for (let day = start; day <= end; day++) days.add(day === 0 ? 7 : day);
  }
  return [...days];
}

const pad = (value: number): string => String(value).padStart(2, "0");

/**
 * A nas-sync crontab line's schedule, when its five fields are one of the forms the picker has (sync 0002):
 * `M H * * *` daily, `M H * * <weekdays>` weekly, `M H D * *` monthly with D from 1 to 28.
 */
export function cronToSchedule(line: string): CronConversion {
  const fields = line.trim().split(/\s+/);
  const [minute, hour, day, month, weekday] = fields;
  if (minute === undefined || hour === undefined || day === undefined || month === undefined || weekday === undefined) {
    return unfit("It doesn't have five schedule fields.");
  }
  if (minute.startsWith("@")) return unfit(`${minute} isn't a form the schedule picker has.`);
  const m = singleNumber(minute, 0, 59);
  const h = singleNumber(hour, 0, 23);
  if (m === undefined || h === undefined) return unfit("It runs at more than one time of day, or at a time that isn't valid.");
  if (month !== "*") return unfit("It runs only in some months.");
  const time = `${pad(h)}:${pad(m)}`;

  let schedule: Schedule;
  if (day === "*" && weekday === "*") {
    schedule = { kind: "daily", time };
  } else if (day === "*") {
    const days = weekdays(weekday);
    if (days === undefined) return unfit("Its weekdays aren't a plain list or range.");
    schedule = { kind: "weekly", weekdays: days, time };
  } else if (weekday === "*") {
    const dayOfMonth = singleNumber(day, 1, 31);
    if (dayOfMonth === undefined) return unfit("It runs on more than one day of the month, or on a day that isn't valid.");
    if (dayOfMonth > MONTHLY_LAST_DAY)
      return unfit(`Day ${dayOfMonth} isn't in every month; the picker has days 1 to ${MONTHLY_LAST_DAY}.`);
    schedule = { kind: "monthly", day: dayOfMonth, time };
  } else {
    return unfit("It sets both a day of the month and weekdays.");
  }
  const parsed = scheduleSchema.safeParse(schedule);
  return parsed.success ? { ok: true, schedule: normalizeSchedule(parsed.data) } : unfit("It doesn't fit the schedule picker.");
}
