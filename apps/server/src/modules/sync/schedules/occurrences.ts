import type { Schedule } from "@notlost/contracts";

/**
 * When a schedule falls due, in the host's time zone (sync 0002). Pure: instants in and out are UTC `Date`s, and
 * local times go through `Intl` offset lookups.
 *
 * - A local time that doesn't exist (the spring-forward gap) runs shifted by the gap: 02:30 becomes 03:30.
 * - A local time that occurs twice (the fall-back overlap) runs once, at its first occurrence.
 */

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** A transition is never closer than this to another, so the offsets half a day either side bracket a local time. */
const HALF_DAY_MS = DAY_MS / 2;
/** Day 28 of some month always falls within this many days of any day. */
const SEARCH_DAYS = 64;

/** The host's IANA time zone. Read once at server start: a change takes effect at the next restart. */
export function hostTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** A calendar day, without a zone. */
interface LocalDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** The local wall time at `instantMs`, as if it were UTC milliseconds. */
function wallClockMs(instantMs: number, timeZone: string): number {
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
  for (const part of formatterFor(timeZone).formatToParts(instantMs)) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return Date.UTC(parts.year ?? 0, (parts.month ?? 1) - 1, parts.day ?? 1, parts.hour ?? 0, parts.minute ?? 0, parts.second ?? 0);
}

/** The zone's offset from UTC at `instantMs`, to the second. */
function offsetMs(instantMs: number, timeZone: string): number {
  const wholeSecond = Math.floor(instantMs / 1000) * 1000;
  return wallClockMs(wholeSecond, timeZone) - wholeSecond;
}

/** The instant a local wall time (given as UTC milliseconds) happens, by the DST rules above. */
export function localToInstant(wallMs: number, timeZone: string): number {
  const offsetBefore = offsetMs(wallMs - HALF_DAY_MS, timeZone);
  const offsetAfter = offsetMs(wallMs + HALF_DAY_MS, timeZone);
  const matches = [wallMs - offsetBefore, wallMs - offsetAfter].filter((instant) => wallClockMs(instant, timeZone) === wallMs);
  // In the overlap both match and the earlier is the first occurrence. In the gap neither does: read with the offset
  // from before the gap, the time lands as far after the gap as it was into it.
  return matches.length > 0 ? Math.min(...matches) : wallMs - offsetBefore;
}

function localDateOf(instantMs: number, timeZone: string): LocalDate {
  const wall = new Date(wallClockMs(instantMs, timeZone));
  return { year: wall.getUTCFullYear(), month: wall.getUTCMonth() + 1, day: wall.getUTCDate() };
}

function addDays(date: LocalDate, days: number): LocalDate {
  const moved = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: moved.getUTCFullYear(), month: moved.getUTCMonth() + 1, day: moved.getUTCDate() };
}

/** 1 is Monday, 7 is Sunday. */
function isoWeekday(date: LocalDate): number {
  const weekday = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
  return weekday === 0 ? 7 : weekday;
}

function fallsOn(schedule: Schedule, date: LocalDate): boolean {
  if (schedule.kind === "weekly") return schedule.weekdays.includes(isoWeekday(date));
  if (schedule.kind === "monthly") return date.day === schedule.day;
  return true;
}

function occurrenceOn(schedule: Schedule, date: LocalDate, timeZone: string): number {
  const [hours = 0, minutes = 0] = schedule.time.split(":").map(Number);
  return localToInstant(Date.UTC(date.year, date.month - 1, date.day, hours, minutes), timeZone);
}

/** The first time the schedule falls due strictly after `after`. */
export function nextOccurrence(schedule: Schedule, after: Date, timeZone: string): Date | null {
  // From the day before: a shifted gap time can land on the day after its own.
  const start = addDays(localDateOf(after.getTime(), timeZone), -1);
  for (let offset = 0; offset <= SEARCH_DAYS; offset += 1) {
    const date = addDays(start, offset);
    if (!fallsOn(schedule, date)) continue;
    const instant = occurrenceOn(schedule, date, timeZone);
    if (instant > after.getTime()) return new Date(instant);
  }
  return null;
}

/** The last time the schedule fell due at or before `atOrBefore`. */
export function latestOccurrence(schedule: Schedule, atOrBefore: Date, timeZone: string): Date | null {
  const start = addDays(localDateOf(atOrBefore.getTime(), timeZone), 1);
  for (let offset = 0; offset <= SEARCH_DAYS; offset += 1) {
    const date = addDays(start, -offset);
    if (!fallsOn(schedule, date)) continue;
    const instant = occurrenceOn(schedule, date, timeZone);
    if (instant <= atOrBefore.getTime()) return new Date(instant);
  }
  return null;
}
