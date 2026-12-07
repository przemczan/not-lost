import { noticeSummarySchema } from "@notlost/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { startTestServer, type TestServer } from "../../test-support.ts";

let server: TestServer | undefined;

afterEach(async () => {
  await server?.app.close();
});

describe("GET /api/notices/summary", () => {
  it("is 0 with no providers and the sum of them otherwise", async () => {
    server = await startTestServer();
    await server.signIn();
    const summary = async (): Promise<number> =>
      noticeSummarySchema.parse((await server?.request({ method: "GET", url: "/api/notices/summary" }))?.json()).unseen;
    expect(await summary()).toBe(0);

    let failedRuns = 2;
    server.app.services.notices.register("runs", () => failedRuns);
    server.app.services.notices.register("pools", () => 3);
    expect(await summary()).toBe(5);

    failedRuns = 0;
    expect(await summary()).toBe(3);
  });
});
