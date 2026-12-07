export const MISSING_VALUE = "—";

function hostFormatIn(timeZone: string | undefined): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", ...(timeZone === undefined ? {} : { timeZone }) });
}

let hostFormat = hostFormatIn(undefined);
const utcFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "medium", timeZone: "UTC" });

/**
 * Shows times in the host's IANA time zone from now on, as the session reports it; null goes back to the browser's.
 * A zone the browser doesn't know leaves the browser's in place.
 */
export function setHostTimeZone(timeZone: string | null): void {
  try {
    hostFormat = hostFormatIn(timeZone ?? undefined);
  } catch {
    hostFormat = hostFormatIn(undefined);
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

/** A time in UTC, for the audit log; an em dash when there is none. */
export function formatUtcTime(value: string | null | undefined): string {
  return format(utcFormat, value);
}
