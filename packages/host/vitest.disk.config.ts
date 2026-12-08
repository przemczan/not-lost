import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "host-disk",
    environment: "node",
    include: ["test/disk-real/**/*.test.ts"],
    globalSetup: ["test/disk-real/globalSetup.ts"],
    // One loop device at a time keeps udev's events and the cleanup simple.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
