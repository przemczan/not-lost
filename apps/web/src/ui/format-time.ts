export const MISSING_VALUE = "—";

function hostFormatIn(timeZone: string | undefined): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", ...(timeZone === undefined ? {} : { timeZone }) });
}

function clockFormatIn(timeZone: string | undefined): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-GB", { timeStyle: "short", ...(timeZone === undefined ? {} : { timeZone }) });
}

let hostFormat = hostFormatIn(undefined);
let clockFormat = clockFormatIn(undefined);
const utcFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "medium", timeZone: "UTC" });

/**
 * Shows times in the host's IANA time zone from now on, as the session reports it; null goes back to the browser's.
 * A zone the browser doesn't know leaves the browser's in place.
 */
export function setHostTimeZone(timeZone: string | null): void {
  try {
    hostFormat = hostFormatIn(timeZone ?? undefined);
    clockFormat = clockFormatIn(timeZone ?? undefined);
  } catch {
    hostFormat = hostFormatIn(undefined);
    clockFormat = clockFormatIn(undefined);
  }
}

/** The zone `formatTime` uses: the host's once the session has loaded, else the browser's. */
export function hostTimeZone(): string {
  return hostFormat.resolvedOptions().timeZone;
}

function format(formatter: Intl.DateTimeFormat, value: string | null | undefined): string {
  if (value === null || value === undefined) return MISSING_VALUE;
  const time = Date.parse(value);
  return Number.isNaN(time) ? value : formatter.format(time);
}

/** A time in the host's time zone, for lists and details; an em dash when there is none. */
export function formatTime(value: string | null | undefined): string {
  return format(hostFormat, value);
}

/** Only the time of day ("14:05") in the host's time zone, for a time within the next hours; an em dash when there is none. */
export function formatClock(value: string | null | undefined): string {
  return format(clockFormat, value);
}

/** How long ago a time was, against `now` in ms: "just now", "5 min ago", "2 h ago", "3 days ago"; an em dash when there is none. */
export function formatTimeAgo(value: string | null | undefined, now: number): string {
  if (value === null || value === undefined) return MISSING_VALUE;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return value;
  const minutes = Math.floor(Math.max(0, now - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

/** A time in UTC, for the audit log; an em dash when there is none. */
export function formatUtcTime(value: string | null | undefined): string {
  return format(utcFormat, value);
}
