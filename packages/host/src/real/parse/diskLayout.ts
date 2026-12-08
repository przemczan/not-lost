import type { DiskLayout, DiskSignature, Partition } from "../../ports/diskPreparation.ts";

/** The `lsblk -o` columns `readLayout` asks for; `--json` names each key in lower case. */
export const LSBLK_COLUMNS = "NAME,PARTUUID,PARTTYPE,SIZE,FSTYPE,LABEL,PTTYPE";

export interface ParsedPartition extends Partition {
  /** The partition's kernel name, such as `sdb1` or `loop0p1`. */
  readonly device: string;
}

export interface ParsedLsblkLayout extends Omit<DiskLayout, "partitions" | "signatures"> {
  readonly partitions: readonly ParsedPartition[];
}

function parseJson(output: string, command: string): unknown {
  try {
    return JSON.parse(output);
  } catch (error) {
    throw new Error(`Cannot parse ${command} output as JSON:\n${output}`, { cause: error });
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const records = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const textOrNull = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/** util-linux 2.33 and later print `--bytes` sizes as JSON numbers, older ones as strings. */
function bytes(value: unknown, device: string): number {
  const size = typeof value === "string" ? Number(value) : value;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) throw new Error(`lsblk gave ${device} no size in bytes.`);
  return size;
}

/**
 * The partition number in a partition's kernel name: `sdb1` is 1 of `sdb`, `loop0p2` is 2 of `loop0`. `null` for a
 * name that is not a partition of `disk`.
 */
export function partitionNumber(disk: string, name: string): number | null {
  if (!name.startsWith(disk)) return null;
  const match = /^p?([1-9]\d*)$/.exec(name.slice(disk.length));
  // A disk whose name ends in a digit (`loop0`) separates the number with `p`; one ending in a letter (`sdb`) doesn't.
  if (match?.[1] === undefined || name.slice(disk.length).startsWith("p") !== /\d$/.test(disk)) return null;
  return Number(match[1]);
}

/** `lsblk --json --bytes -o LSBLK_COLUMNS /dev/<disk>`: the disk's size, table type and partitions. */
export function parseLsblkLayout(output: string, disk: string): ParsedLsblkLayout {
  const parsed = parseJson(output, "lsblk");
  const devices = isRecord(parsed) ? parsed["blockdevices"] : undefined;
  const root = records(devices).find((device) => device["name"] === disk);
  if (root === undefined) throw new Error(`lsblk did not list ${disk}:\n${output}`);
  const pttype = textOrNull(root["pttype"]);
  const partitions: ParsedPartition[] = [];
  for (const child of records(root["children"])) {
    const name = textOrNull(child["name"]) ?? "";
    const number = partitionNumber(disk, name);
    // Anything else below the disk, such as a device-mapper holder, is not one of its partitions.
    if (number === null) continue;
    partitions.push({
      device: name,
      number,
      uuid: textOrNull(child["partuuid"])?.toLowerCase() ?? "",
      typeGuid: textOrNull(child["parttype"])?.toUpperCase() ?? "",
      sizeBytes: bytes(child["size"], name),
      fileSystem: textOrNull(child["fstype"]),
      label: textOrNull(child["label"]),
    });
  }
  return {
    sizeBytes: bytes(root["size"], disk),
    tableType: pttype === "gpt" || pttype === "dos" ? pttype : null,
    partitions: partitions.toSorted((a, b) => a.number - b.number),
  };
}

/** `wipefs --no-act --json /dev/<device>`. wipefs prints nothing at all when it finds no signature. */
export function parseWipefsSignatures(output: string, device: string): DiskSignature[] {
  if (output.trim() === "") return [];
  const parsed = parseJson(output, "wipefs");
  const signatures = isRecord(parsed) ? parsed["signatures"] : undefined;
  if (!Array.isArray(signatures)) throw new Error(`wipefs gave no signatures list:\n${output}`);
  return signatures.map((signature: unknown) => {
    const type = isRecord(signature) ? textOrNull(signature["type"]) : null;
    if (type === null) throw new Error(`wipefs gave a signature without a type:\n${output}`);
    return { device, type };
  });
}
