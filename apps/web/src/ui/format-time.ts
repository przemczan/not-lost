export const MISSING_VALUE = "—";

const hostFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });
const utcFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "medium", timeZone: "UTC" });

function format(formatter: Intl.DateTimeFormat, value: string | null | undefined): string {
  if (value === null || value === undefined) return MISSING_VALUE;
  const time = Date.parse(value);
  return Number.isNaN(time) ? value : formatter.format(time);
}

/** A time in the host's time zone, for lists and details; an em dash when there is none. */
export function formatTime(value: string | null | undefined): string {
  return format(hostFormat, value);
}

/** A time in UTC, for the audit log; an em dash when there is none. */
export function formatUtcTime(value: string | null | undefined): string {
  return format(utcFormat, value);
}
