import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    name: "host",
    environment: "node",
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    // Real ZFS and loop-device tests need root: they have their own configs (vitest.zfs.config.ts, vitest.disk.config.ts).
    exclude: ["test/zfs-real/**", "test/disk-real/**", "**/node_modules/**"],
  },
});
