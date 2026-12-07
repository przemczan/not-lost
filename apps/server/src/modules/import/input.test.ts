import { describe, expect, it } from "vitest";
import { parseImportInput } from "./input.ts";
import { rsyncOptionsOutsideBase, taggedDevice, takesSnapshot } from "./legacy.ts";

const SECRET = "hunter2-very-secret";

const task = {
  id: "photos",
  device_id: "2-1",
  source: "//nas/photos",
  destination: "/tank/photos",
  username: "me",
  password: SECRET,
  enabled: true,
};

const config = {
  mount_path: "/mnt/sync_share",
  devices: [{ id: "2-1", label: "Backup A", pool: "tank", identity: "0781:5583:S1" }],
  sync_tasks: [task],
  rsync_options: "artzh",
};

const frame = (json: string, cron: readonly string[] = []): string => [json, "#notlost-crontab", ...cron, ""].join("\n");

describe("parseImportInput", () => {
  it("reads config.json, ignoring unknown fields, and the crontab lines after the marker", () => {
    const parsed = parseImportInput(frame(JSON.stringify(config, null, 2), ["0 2 * * * x # nas-sync-device:2-1", "  "]));

    expect(parsed).toEqual({
      ok: true,
      input: {
        config: { devices: config.devices, sync_tasks: [task], rsync_options: "artzh" },
        cronLines: ["0 2 * * * x # nas-sync-device:2-1"],
      },
    });
  });

  it("names the field path of each problem and never the value", () => {
    const bad = {
      ...config,
      devices: [{ id: "2-1", pool: "" }],
      sync_tasks: [task, task, { ...task, password: 42, enabled: SECRET }],
    };

    const parsed = parseImportInput(frame(JSON.stringify(bad)));

    expect(parsed).toEqual({
      ok: false,
      errors: [
        "devices.0.label: should be a string.",
        "devices.0.pool: can't be empty.",
        "sync_tasks.2.password: should be a string.",
        "sync_tasks.2.enabled: should be a boolean.",
      ],
    });
    expect(JSON.stringify(parsed)).not.toContain(SECRET);
  });

  it("refuses JSON that doesn't parse without quoting it", () => {
    const parsed = parseImportInput(frame(`{"password": "${SECRET}",`));

    expect(parsed).toEqual({ ok: false, errors: ["config.json isn't valid JSON."] });
  });

  it("needs the marker line", () => {
    expect(parseImportInput(JSON.stringify(config))).toMatchObject({ ok: false, errors: [expect.stringContaining("#notlost-crontab")] });
  });
});

describe("nas-sync's own settings", () => {
  it("lists the rsync options outside -a", () => {
    expect(rsyncOptionsOutsideBase("artzh")).toEqual(["-z", "-h"]);
    expect(rsyncOptionsOutsideBase("-rlptgoD")).toEqual([]);
    expect(rsyncOptionsOutsideBase("-avz --bwlimit=1000 --snapshot")).toEqual(["-v", "-z", "--bwlimit=1000", "--snapshot"]);
    expect(rsyncOptionsOutsideBase()).toEqual(["-z", "-h"]);
  });

  it("reads a crontab line's device tag and snapshot flag", () => {
    const line = "0 2 * * * /opt/sync-to-usb.sh --yes --device 2-1 --snapshot >> log 2>&1 # nas-sync-device:2-1";

    expect(taggedDevice(line)).toBe("2-1");
    expect(takesSnapshot(line)).toBe(true);
    expect(takesSnapshot("0 2 * * * /opt/sync-to-usb.sh --yes # nas-sync-device:2-1")).toBe(false);
    expect(taggedDevice("0 2 * * * backup.sh")).toBeUndefined();
  });
});
