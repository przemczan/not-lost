const units = ["B", "KB", "MB", "GB", "TB", "PB"] as const;

/** The digits after the point a value is shown with: none for bytes or from 100 up, else one. */
const digitsOf = (value: number, unit: number): number => (unit === 0 || value >= 100 ? 0 : 1);

/**
 * A size in bytes as people read it: "1.8 TB"; an em dash when it is not known. A size that rounds up to 1000 of a
 * unit takes the next one: a 1 TB partition rounded down to whole MiB shows as "1.0 TB", not "1000 GB".
 */
export function formatSize(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "—";
  let value = Math.max(0, bytes);
  let unit = 0;
  while (Number(value.toFixed(digitsOf(value, unit))) >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value.toFixed(digitsOf(value, unit))} ${units[unit] ?? "B"}`;
}
