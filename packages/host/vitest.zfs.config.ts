import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "host-zfs",
    environment: "node",
    include: ["test/zfs-real/**/*.test.ts"],
    globalSetup: ["test/zfs-real/globalSetup.ts"],
    // One pool at a time keeps the kernel's ZFS state and the cleanup simple.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
