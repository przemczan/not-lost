/** nas-sync's `rsync_options` when config.json has none. */
export const NAS_SYNC_DEFAULT_RSYNC_OPTIONS = "artzh";

/** `-a` and the letters it stands for: the fixed base keeps them (sync 0004). */
const BASE_LETTERS = new Set("arlptgoD");

/** The options of nas-sync's `rsync_options` that NotLost's fixed rsync argv doesn't have, such as `-z` or `--bwlimit=1000`. */
export function rsyncOptionsOutsideBase(options: string = NAS_SYNC_DEFAULT_RSYNC_OPTIONS): string[] {
  const outside: string[] = [];
  for (const token of options.trim().split(/\s+/)) {
    if (token === "") continue;
    if (token.startsWith("--")) {
      outside.push(token);
      continue;
    }
    for (const letter of token.replace(/^-/, "")) {
      if (!BASE_LETTERS.has(letter) && !outside.includes(`-${letter}`)) outside.push(`-${letter}`);
    }
  }
  return outside;
}

const DEVICE_TAG = /#\s*nas-sync-device:(\S+)\s*$/;

/** The device a crontab line is tagged for, from its `# nas-sync-device:<id>` suffix. */
export function taggedDevice(line: string): string | undefined {
  return DEVICE_TAG.exec(line)?.[1];
}

/** nas-sync's per-disk snapshot after the run, which the import doesn't carry over. */
export function takesSnapshot(line: string): boolean {
  return line.replace(DEVICE_TAG, "").split(/\s+/).includes("--snapshot");
}
