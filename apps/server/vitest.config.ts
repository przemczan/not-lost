import { defineProject } from "vitest/config";

// Node tests resolve through the SSR environment, which ignores `resolve.conditions`; both are set so
// workspace packages load from source without a build.
const conditions = ["@notlost/source", "node", "development|production"];

export default defineProject({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    name: "server",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
