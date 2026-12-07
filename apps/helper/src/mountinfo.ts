export interface MountEntry {
  readonly mountPoint: string;
  readonly fileSystemType: string;
  readonly source: string;
}

function decodeEscapes(text: string): string {
  return text.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)));
}

/** `/proc/self/mountinfo`: `36 35 98:0 /root /mnt/point opts - fstype source superopts`. Unparsable lines are skipped. */
export function parseMountInfo(text: string): MountEntry[] {
  const entries: MountEntry[] = [];
  for (const line of text.split("\n")) {
    const fields = line.split(" ");
    const separator = fields.indexOf("-", 6);
    const mountPoint = fields[4];
    const fileSystemType = fields[separator + 1];
    const source = fields[separator + 2];
    if (separator < 6 || mountPoint === undefined || fileSystemType === undefined || source === undefined) continue;
    entries.push({ mountPoint: decodeEscapes(mountPoint), fileSystemType, source: decodeEscapes(source) });
  }
  return entries;
}
