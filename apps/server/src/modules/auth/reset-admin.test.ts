import { sessions } from "@notlost/core";
import { afterEach, describe, expect, it } from "vitest";
import { auditEntries } from "@notlost/core";
import { fakeClock, startTestServer, type TestServer } from "../../test-support.ts";
import { createPasswordHasher } from "./password-hasher.ts";
import { MIN_PASSWORD_LENGTH, PasswordTooShortError, resetAdminPassword } from "./reset-admin.ts";
import { createSessionsService } from "./sessions-service.ts";

let server: TestServer | undefined;

afterEach(async () => {
  await server?.app.close();
});

describe("resetAdminPassword", () => {
  it("sets the password, lifts the pause, signs everyone out and writes no audit entry", async () => {
    const clock = fakeClock();
    server = await startTestServer({ clock: clock.clock });
    await server.signIn();
    for (let attempt = 0; attempt < 5; attempt += 1) await server.signIn("wrong");
    const { database } = server.app;

    await resetAdminPassword(
      database,
      createPasswordHasher(),
      createSessionsService(database, clock.clock),
      "a brand new password",
      clock.clock,
    );

    expect(database.db.select().from(sessions).all()).toEqual([]);
    expect(database.db.select().from(auditEntries).all()).toEqual([]);
    expect((await server.signIn("correct horse battery")).statusCode).toBe(401);
    expect((await server.signIn("a brand new password")).statusCode).toBe(204);
  });

  it("refuses a password shorter than the minimum", async () => {
    server = await startTestServer({ withPassword: false });
    const { database } = server.app;

    await expect(
      resetAdminPassword(
        database,
        createPasswordHasher(),
        createSessionsService(database, () => new Date()),
        "x".repeat(MIN_PASSWORD_LENGTH - 1),
        () => new Date(),
      ),
    ).rejects.toThrow(PasswordTooShortError);
    expect((await server.signIn("anything")).statusCode).toBe(409);
  });
});
