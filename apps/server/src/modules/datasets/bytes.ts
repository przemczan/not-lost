/** Decimal units, as disks are sold and as the web app shows sizes. */
const byteUnits = ["B", "KB", "MB", "GB", "TB", "PB"] as const;

const amount = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

/** "1.2 TB", "512 MB", "0 B": a size in decimal units, as the web app's `formatBytes` writes it, for audit details. */
export function formatBytes(bytes: number): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1000 && unit < byteUnits.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${amount.format(value)} ${byteUnits[unit] ?? "B"}`;
}
