export function tabRows(output: string, columns: number): string[][] {
  return output
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const cells = line.split("\t");
      if (cells.length !== columns) throw new Error(`Expected ${columns} tab-separated columns, got ${cells.length}: ${line}`);
      return cells;
    });
}

/** A `-p` number. `-` (no value) counts as 0. */
export function parseCount(text: string): number {
  if (text === "-" || text === "") return 0;
  const value = Number(text.replaceAll(",", ""));
  if (!Number.isFinite(value)) throw new Error(`Not a number: ${text}`);
  return value;
}

/** A value that a successful match or a column-checked row always has. */
export function required(value: string | undefined): string {
  if (value === undefined) throw new Error("Missing value in parsed output");
  return value;
}

export function parseOnOff(text: string): boolean {
  if (text === "on" || text === "off") return text === "on";
  throw new Error(`Not on or off: ${text}`);
}
