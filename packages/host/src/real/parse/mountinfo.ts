export interface MountEntry {
  readonly mountPoint: string;
  readonly fileSystemType: string;
  readonly source: string;
}

/** `/proc/self/mountinfo` writes space, tab, newline and backslash as three-digit octal escapes. */
export function decodeMountInfoEscapes(text: string): string {
  return text.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)));
}

/** Format: `36 35 98:0 /root /mnt/point opts - fstype source superopts`, with optional fields before the `-`. */
export function parseMountInfo(text: string): MountEntry[] {
  const entries: MountEntry[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const fields = line.split(" ");
    // The separator follows the six fixed fields, so a mount point that is itself `-` is not taken for it.
    const separator = fields.indexOf("-", 6);
    const mountPoint = fields[4];
    const fileSystemType = fields[separator + 1];
    const source = fields[separator + 2];
    if (separator < 6 || mountPoint === undefined || fileSystemType === undefined || source === undefined) {
      throw new Error(`Cannot parse mountinfo line: ${line}`);
    }
    entries.push({
      mountPoint: decodeMountInfoEscapes(mountPoint),
      fileSystemType,
      source: decodeMountInfoEscapes(source),
    });
  }
  return entries;
}
