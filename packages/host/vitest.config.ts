import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    name: "host",
    environment: "node",
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    // Real ZFS tests need root and a ZFS host: they have their own project (vitest.zfs.config.ts).
    exclude: ["test/zfs-real/**", "**/node_modules/**"],
  },
});
