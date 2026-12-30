import { MONTHLY_LAST_DAY } from "@notlost/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installEventSource, makeDisk, makePool, makeTwoPools, mockApi, noUnseen, renderApp, signedIn } from "../../test/index.ts";
import { setHostTimeZone } from "../ui/index.ts";
import { excludesOf, scheduleOf, trimSlashes } from "./job-form-values.ts";
import { makeJob, makeRun } from "./test-helpers.ts";

const listOf = (...list: ReturnType<typeof makeDisk>[]) =>
  Response.json({
    disks: list.map(({ id, label, model, poolName, state, pools }) => ({ id, label, model, poolName, state, pools })),
  });

const disks = () => listOf(makeDisk({ id: "d1", label: "Backup A" }), makeDisk({ id: "d2", label: "Backup B", poolName: "vault" }));

const base = { "GET /api/session": signedIn, "GET /api/notices/summary": noUnseen, "GET /api/disks": disks };

function field(label: RegExp): HTMLInputElement {
  return screen.getByLabelText<HTMLInputElement>(label);
}

function type(label: RegExp, value: string) {
  fireEvent.change(field(label), { target: { value } });
}

async function diskOptionsLoaded() {
  await screen.findByRole("option", { name: /^vault/, hidden: true });
}

const poolMenu = () => screen.getByRole("combobox", { name: /^Pool/ });

/** The option rows of the Pool menu, each as its name and its second line. */
const poolOptions = () =>
  screen
    .getAllByRole("option", { hidden: true })
    .map((option) => [...option.querySelectorAll("span span")].map((line) => line.textContent));

/** Opens the Pool menu and chooses the Pool named `name`. */
function choosePool(name: string) {
  fireEvent.click(poolMenu());
  const option = screen.getAllByRole("option").find((item) => item.querySelector("span span")?.textContent === name);
  if (option === undefined) throw new Error(`No pool ${name}.`);
  fireEvent.click(option);
}

/** Fills the fields Create needs, on disk d1. */
function fillRequired() {
  type(/^Name/, "Photos");
  type(/^Share address/, "//nas/photos");
  type(/^User name/, "backup");
  type(/^Password/, "secret");
  type(/^Folder/, "photos");
}

function repeats(kind: "None" | "Daily" | "Weekly" | "Monthly") {
  fireEvent.click(within(screen.getByRole("radiogroup", { name: "Repeats" })).getByRole("radio", { name: kind }));
}

function weekday(name: string): HTMLElement {
  return within(screen.getByRole("group", { name: "Weekdays" })).getByRole("button", { name });
}

function sentBody(calls: ReturnType<typeof mockApi>, method: string): unknown {
  return JSON.parse(calls.find((call) => call.method === method)?.body ?? "null");
}

describe("Create sync job", () => {
  beforeEach(installEventSource);

  it("lists every pool once, with its disks, its place and its problem", async () => {
    const mirror = makePool({
      id: "p9",
      name: "shared",
      layout: "mirror",
      members: [
        {
          diskId: "d1",
          diskLabel: "Backup A",
          partitionUuid: "u1",
          partitionNumber: 2,
          wholeDisk: false,
          vdevGuid: null,
          missingSince: null,
        },
        {
          diskId: "d2",
          diskLabel: "Backup B",
          partitionUuid: "u2",
          partitionNumber: 2,
          wholeDisk: false,
          vdevGuid: null,
          missingSince: null,
        },
      ],
      problem: { code: "pool-in-use-elsewhere", message: "In use.", at: "2026-12-07T10:00:00.000Z" },
    });
    const a = makeDisk({ id: "d1", label: "Backup A" });
    const b = makeDisk({ id: "d2", label: "Backup B", poolName: "vault" });
    mockApi({
      ...base,
      "GET /api/disks": () => listOf({ ...a, pools: [...a.pools, mirror] }, { ...b, pools: [mirror, ...b.pools] }),
    });
    renderApp("/jobs/new?diskId=d2");
    await diskOptionsLoaded();

    expect(poolOptions()).toEqual([
      ["tank", "on Backup A · Whole disk"],
      ["shared", "on Backup A, Backup B · Partition 2 · In use elsewhere"],
      ["vault", "on Backup B · Whole disk"],
    ]);
    // The Disk holds two Pools, so none is chosen for the user.
    expect(poolMenu().textContent).toBe("Choose a pool");
  });

  it("chooses the pool from ?poolId=, on a disk with two pools", async () => {
    const [tank, media] = makeTwoPools();
    mockApi({
      ...base,
      "GET /api/disks": () => listOf(makeDisk({ id: "d1", label: "Backup A", pools: [tank, media] })),
    });
    renderApp("/jobs/new?poolId=p2");
    await screen.findByRole("option", { name: /^media/, hidden: true });
    expect(poolMenu().textContent).toBe("media");
  });

  it("leaves the pool empty from ?diskId= when the disk holds two pools", async () => {
    const [tank, media] = makeTwoPools();
    mockApi({
      ...base,
      "GET /api/disks": () => listOf(makeDisk({ id: "d1", label: "Backup A", pools: [tank, media] })),
    });
    renderApp("/jobs/new?diskId=d1");
    await screen.findByRole("option", { name: /^media/, hidden: true });
    expect(poolMenu().textContent).toBe("Choose a pool");
  });

  it("chooses the disk's pool from ?diskId= and shows each field's error without sending", async () => {
    const calls = mockApi(base);
    renderApp("/jobs/new?diskId=d2");
    await diskOptionsLoaded();
    expect(screen.getByRole("heading", { name: "Create sync job" })).toBeTruthy();
    expect(poolMenu().textContent).toBe("vault");

    fireEvent.click(screen.getByRole("button", { name: "Create sync job" }));
    for (const message of [
      "Enter a name.",
      "Write the address as //host/share.",
      "Enter the user name.",
      "Enter the password.",
      "Enter a folder on the disk.",
    ]) {
      expect(screen.getByText(message)).toBeTruthy();
    }
    expect(calls.some((call) => call.method === "POST")).toBe(false);

    // Typing in a field clears its error.
    type(/^Name/, "Photos");
    expect(screen.queryByText("Enter a name.")).toBeNull();
  });

  it("says which exclude line is wrong", async () => {
    mockApi(base);
    renderApp("/jobs/new?diskId=d1");
    await diskOptionsLoaded();
    type(/^Exclude patterns/, `*.tmp\n${"x".repeat(1100)}`);
    fireEvent.click(screen.getByRole("button", { name: "Create sync job" }));
    expect(screen.getByText("Line 2: Use at most 1 KiB per pattern.")).toBeTruthy();
  });

  it("sends the job with folders trimmed of slashes and one exclude per line, then opens it", async () => {
    const calls = mockApi({
      ...base,
      "POST /api/jobs": () => Response.json(makeJob(), { status: 201 }),
      "GET /api/jobs/j1": () => Response.json(makeJob()),
    });
    const router = renderApp("/jobs/new");
    await diskOptionsLoaded();
    expect(screen.getByRole<HTMLInputElement>("switch", { name: /Mirror/ }).checked).toBe(true);
    expect(screen.getByText(/never deletes when the share couldn't be mounted or is empty/)).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>("switch", { name: /Automatic snapshots/ }).checked).toBe(true);
    expect(
      screen.getByText(/already taken stay until you remove them, and other jobs copying into the same dataset can still/),
    ).toBeTruthy();

    type(/^Name/, " Photos ");
    type(/^Share address/, "//nas/photos");
    type(/^Subfolder/, "/2024/");
    type(/^User name/, "backup");
    type(/^Password/, "secret");
    choosePool("tank");
    type(/^Folder/, " /photos/ ");
    type(/^Exclude patterns/, "*.tmp\n\n  \n.DS_Store\n");
    fireEvent.click(screen.getByRole("switch", { name: /Mirror/ }));
    fireEvent.click(screen.getByRole("switch", { name: /Automatic snapshots/ }));
    fireEvent.click(screen.getByRole("button", { name: "Create sync job" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/jobs/j1"));
    const body: unknown = JSON.parse(calls.find((call) => call.method === "POST")?.body ?? "null");
    expect(body).toEqual({
      name: "Photos",
      address: "//nas/photos",
      username: "backup",
      password: "secret",
      sourceSubpath: "2024",
      poolId: "p1",
      destinationPath: "photos",
      mirror: false,
      automaticSnapshots: false,
      excludes: ["*.tmp", ".DS_Store"],
      enabled: true,
      schedule: null,
    });
  });

  it("shows the server's field errors under their fields", async () => {
    mockApi({
      ...base,
      "POST /api/jobs": () =>
        Response.json(
          {
            code: "destination-overlaps",
            message: "The folder overlaps another job's.",
            fields: { destinationPath: "Music already copies to music/." },
          },
          { status: 409 },
        ),
    });
    renderApp("/jobs/new?diskId=d1");
    await diskOptionsLoaded();
    type(/^Name/, "Photos");
    type(/^Share address/, "//nas/photos");
    type(/^User name/, "backup");
    type(/^Password/, "secret");
    type(/^Folder/, "music/photos");
    fireEvent.click(screen.getByRole("button", { name: "Create sync job" }));
    expect(await screen.findByText("Music already copies to music/.")).toBeTruthy();
    expect(screen.queryByText("Couldn't save the sync job")).toBeNull();
  });

  it("puts a refusal without fields under the field its code names", async () => {
    mockApi({
      ...base,
      "POST /api/jobs": () => Response.json({ code: "name-in-use", message: "Another job has this name." }, { status: 409 }),
    });
    renderApp("/jobs/new?diskId=d1");
    await diskOptionsLoaded();
    type(/^Name/, "Photos");
    type(/^Share address/, "//nas/photos");
    type(/^User name/, "backup");
    type(/^Password/, "secret");
    type(/^Folder/, "photos");
    fireEvent.click(screen.getByRole("button", { name: "Create sync job" }));
    expect(await screen.findByText("Another job has this name.")).toBeTruthy();
    expect(field(/^Name/).getAttribute("aria-invalid")).toBe("true");
  });
});

describe("Create sync job › Schedule", () => {
  beforeEach(installEventSource);
  afterEach(() => setHostTimeZone(null));

  const created = { "POST /api/jobs": () => Response.json(makeJob(), { status: 201 }), "GET /api/jobs/j1": () => Response.json(makeJob()) };

  it("starts on None, without a time", async () => {
    mockApi(base);
    renderApp("/jobs/new?diskId=d1");
    await diskOptionsLoaded();
    expect(screen.getByRole("radio", { name: "None" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByLabelText(/^Time/)).toBeNull();
    expect(screen.queryByText(/Times are in the host's time zone/)).toBeNull();
  });

  it("sends a daily schedule at 02:00 by default, and says times are in the host's time zone", async () => {
    const calls = mockApi({
      ...base,
      ...created,
      "GET /api/session": () => Response.json({ signedIn: true, pausedUntil: null, passwordSet: true, timeZone: "Asia/Tokyo" }),
    });
    const router = renderApp("/jobs/new?diskId=d1");
    await diskOptionsLoaded();
    fillRequired();
    repeats("Daily");
    expect(field(/^Time/).value).toBe("02:00");
    expect(screen.getByText("Times are in the host's time zone (Asia/Tokyo).")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Create sync job" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/jobs/j1"));
    expect(sentBody(calls, "POST")).toHaveProperty("schedule", { kind: "daily", time: "02:00" });
  });

  it("sends a weekly schedule with the chosen weekdays, Monday first", async () => {
    const calls = mockApi({ ...base, ...created });
    const router = renderApp("/jobs/new?diskId=d1");
    await diskOptionsLoaded();
    fillRequired();
    repeats("Weekly");
    expect(
      within(screen.getByRole("group", { name: "Weekdays" }))
        .getAllByRole("button")
        .map((tag) => tag.textContent),
    ).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    expect(weekday("Mon").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(weekday("Sat"));
    fireEvent.click(weekday("Thu"));
    fireEvent.click(weekday("Mon"));
    expect(weekday("Mon").getAttribute("aria-pressed")).toBe("false");
    type(/^Time/, "21:30");
    fireEvent.click(screen.getByRole("button", { name: "Create sync job" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/jobs/j1"));
    expect(sentBody(calls, "POST")).toHaveProperty("schedule", { kind: "weekly", weekdays: [4, 6], time: "21:30" });
  });

  it("sends a monthly schedule on the chosen day, 1 to 28", async () => {
    const calls = mockApi({ ...base, ...created });
    const router = renderApp("/jobs/new?diskId=d1");
    await diskOptionsLoaded();
    fillRequired();
    repeats("Monthly");
    const day = screen.getByLabelText<HTMLSelectElement>(/^Day of the month/);
    expect(day.value).toBe("1");
    expect(within(day).getAllByRole("option")).toHaveLength(MONTHLY_LAST_DAY);
    fireEvent.change(day, { target: { value: "15" } });
    type(/^Time/, "07:05");
    fireEvent.click(screen.getByRole("button", { name: "Create sync job" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/jobs/j1"));
    expect(sentBody(calls, "POST")).toHaveProperty("schedule", { kind: "monthly", day: 15, time: "07:05" });
  });

  it("shows the schedule's errors under its fields without sending", async () => {
    const calls = mockApi(base);
    renderApp("/jobs/new?diskId=d1");
    await diskOptionsLoaded();
    fillRequired();
    repeats("Weekly");
    fireEvent.click(weekday("Mon"));
    type(/^Time/, "25:00");
    fireEvent.click(screen.getByRole("button", { name: "Create sync job" }));

    expect(screen.getByText("Choose at least one weekday.")).toBeTruthy();
    expect(screen.getByText("Enter a time as HH:MM, such as 02:00.")).toBeTruthy();
    expect(field(/^Time/).getAttribute("aria-invalid")).toBe("true");
    expect(calls.some((call) => call.method === "POST")).toBe(false);

    // Changing the schedule clears its errors.
    type(/^Time/, "02:00");
    expect(screen.queryByText("Enter a time as HH:MM, such as 02:00.")).toBeNull();
    expect(screen.queryByText("Choose at least one weekday.")).toBeNull();
  });

  it("shows the server's schedule errors under their fields", async () => {
    mockApi({
      ...base,
      "POST /api/jobs": () =>
        Response.json(
          {
            code: "invalid-request",
            message: "Check the fields.",
            fields: { "schedule.time": "The server wants another time.", "schedule.weekdays": "The server wants other weekdays." },
          },
          { status: 400 },
        ),
    });
    renderApp("/jobs/new?diskId=d1");
    await diskOptionsLoaded();
    fillRequired();
    repeats("Weekly");
    fireEvent.click(screen.getByRole("button", { name: "Create sync job" }));

    expect(await screen.findByText("The server wants another time.")).toBeTruthy();
    expect(field(/^Time/).getAttribute("aria-invalid")).toBe("true");
    expect(within(screen.getByRole("group", { name: "Weekdays" })).getByText("The server wants other weekdays.")).toBeTruthy();
    expect(screen.queryByText("Couldn't save the sync job")).toBeNull();
  });

  it("shows the server's day error, and a schedule error of no one field under Repeats", async () => {
    let answer = 0;
    mockApi({
      ...base,
      "POST /api/jobs": () =>
        Response.json(
          {
            code: "invalid-request",
            message: "Check the fields.",
            fields:
              ++answer === 1 ? { "schedule.day": "The server wants another day." } : { schedule: "The server wants another schedule." },
          },
          { status: 400 },
        ),
    });
    renderApp("/jobs/new?diskId=d1");
    await diskOptionsLoaded();
    fillRequired();
    repeats("Monthly");
    fireEvent.click(screen.getByRole("button", { name: "Create sync job" }));
    expect(await screen.findByText("The server wants another day.")).toBeTruthy();
    expect(screen.getByLabelText(/^Day of the month/).getAttribute("aria-invalid")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Create sync job" }));
    expect(await screen.findByText("The server wants another schedule.")).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "Repeats" }).getAttribute("aria-describedby")).toBe(
      screen.getByText("The server wants another schedule.").id,
    );
  });
});

describe("Edit sync job", () => {
  beforeEach(installEventSource);

  it("saves without the password when it is left empty, and says the saved one is kept", async () => {
    const calls = mockApi({
      ...base,
      "GET /api/jobs/j1": () => Response.json(makeJob({ excludes: ["*.tmp", ".DS_Store"] })),
      "PATCH /api/jobs/j1": () => Response.json(makeJob({ name: "Pictures" })),
    });
    const router = renderApp("/jobs/j1/edit");
    await diskOptionsLoaded();
    expect(field(/^Name/).value).toBe("Photos");
    expect(field(/^Exclude patterns/).value).toBe("*.tmp\n.DS_Store");
    expect(field(/^Password/).value).toBe("");
    expect(poolMenu().textContent).toBe("tank");
    expect(screen.getByText(/Leave it empty to keep the saved password/)).toBeTruthy();
    expect(screen.queryByText("A run is in progress")).toBeNull();

    type(/^Name/, "Pictures");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/jobs/j1"));
    const body: unknown = JSON.parse(calls.find((call) => call.method === "PATCH")?.body ?? "{}");
    expect(body).not.toHaveProperty("password");
    expect(body).toHaveProperty("name", "Pictures");
    expect(body).toHaveProperty("excludes", ["*.tmp", ".DS_Store"]);
    expect(body).toHaveProperty("poolId", "p1");
  });

  it("shows the saved automatic snapshots setting and sends it changed", async () => {
    const calls = mockApi({
      ...base,
      "GET /api/jobs/j1": () => Response.json(makeJob({ automaticSnapshots: false })),
      "PATCH /api/jobs/j1": () => Response.json(makeJob()),
    });
    const router = renderApp("/jobs/j1/edit");
    await diskOptionsLoaded();
    const automaticSnapshots = screen.getByRole<HTMLInputElement>("switch", { name: /Automatic snapshots/ });
    expect(automaticSnapshots.checked).toBe(false);

    fireEvent.click(automaticSnapshots);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/jobs/j1"));
    const body: unknown = JSON.parse(calls.find((call) => call.method === "PATCH")?.body ?? "{}");
    expect(body).toHaveProperty("automaticSnapshots", true);
  });

  it("sends a typed password", async () => {
    const calls = mockApi({
      ...base,
      "GET /api/jobs/j1": () => Response.json(makeJob()),
      "PATCH /api/jobs/j1": () => Response.json(makeJob()),
    });
    renderApp("/jobs/j1/edit");
    await diskOptionsLoaded();
    type(/^Password/, "new-secret");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
    expect(JSON.parse(calls.find((call) => call.method === "PATCH")?.body ?? "{}")).toHaveProperty("password", "new-secret");
  });

  it("shows password-required on the password field when the address changes without one", async () => {
    mockApi({
      ...base,
      "GET /api/jobs/j1": () => Response.json(makeJob()),
      "PATCH /api/jobs/j1": () =>
        Response.json(
          { code: "password-required", message: "Enter the password again to change the address or user name." },
          { status: 400 },
        ),
    });
    renderApp("/jobs/j1/edit");
    await diskOptionsLoaded();
    type(/^Share address/, "//nas2/photos");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Enter the password again to change the address or user name.")).toBeTruthy();
    expect(field(/^Password/).getAttribute("aria-invalid")).toBe("true");
  });

  it("says changes apply from the next run while a run is in progress", async () => {
    mockApi({ ...base, "GET /api/jobs/j1": () => Response.json(makeJob({ activeRun: makeRun() })) });
    renderApp("/jobs/j1/edit");
    expect(await screen.findByText("A run is in progress")).toBeTruthy();
    expect(screen.getByText(/Changes apply from the next run/)).toBeTruthy();
  });

  it("fills in the job's weekly schedule and sends None as null", async () => {
    const calls = mockApi({
      ...base,
      "GET /api/jobs/j1": () => Response.json(makeJob({ schedule: { kind: "weekly", weekdays: [1, 4], time: "03:15" } })),
      "PATCH /api/jobs/j1": () => Response.json(makeJob()),
    });
    const router = renderApp("/jobs/j1/edit");
    await diskOptionsLoaded();
    expect(screen.getByRole("radio", { name: "Weekly" }).getAttribute("aria-checked")).toBe("true");
    expect(weekday("Mon").getAttribute("aria-pressed")).toBe("true");
    expect(weekday("Thu").getAttribute("aria-pressed")).toBe("true");
    expect(weekday("Tue").getAttribute("aria-pressed")).toBe("false");
    expect(field(/^Time/).value).toBe("03:15");

    repeats("None");
    expect(screen.queryByRole("group", { name: "Weekdays" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/jobs/j1"));
    expect(sentBody(calls, "PATCH")).toHaveProperty("schedule", null);
  });

  it("fills in the job's monthly schedule and sends it changed", async () => {
    const calls = mockApi({
      ...base,
      "GET /api/jobs/j1": () => Response.json(makeJob({ schedule: { kind: "monthly", day: 15, time: "02:00" } })),
      "PATCH /api/jobs/j1": () => Response.json(makeJob()),
    });
    renderApp("/jobs/j1/edit");
    await diskOptionsLoaded();
    expect(screen.getByLabelText<HTMLSelectElement>(/^Day of the month/).value).toBe("15");
    fireEvent.change(screen.getByLabelText(/^Day of the month/), { target: { value: "28" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
    expect(sentBody(calls, "PATCH")).toHaveProperty("schedule", { kind: "monthly", day: 28, time: "02:00" });
  });

  it("keeps a schedule untouched when other fields change", async () => {
    const calls = mockApi({
      ...base,
      "GET /api/jobs/j1": () => Response.json(makeJob({ schedule: { kind: "daily", time: "23:59" } })),
      "PATCH /api/jobs/j1": () => Response.json(makeJob()),
    });
    renderApp("/jobs/j1/edit");
    await diskOptionsLoaded();
    type(/^Name/, "Pictures");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
    expect(sentBody(calls, "PATCH")).toHaveProperty("schedule", { kind: "daily", time: "23:59" });
  });

  it("shows an error when the job can't be loaded", async () => {
    mockApi(base);
    renderApp("/jobs/j1/edit");
    expect(await screen.findByText("Couldn't load the sync job")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Edit sync job" })).toBeTruthy();
  });
});

describe("job form values", () => {
  it("trims slashes and drops blank exclude lines", () => {
    expect(trimSlashes(" //photos/2024// ")).toBe("photos/2024");
    expect(trimSlashes("/")).toBe("");
    expect(excludesOf("a\r\n\n   \nb ")).toEqual(["a", "b "]);
  });

  it("sends only the fields a schedule's kind has, weekdays sorted and the time trimmed", () => {
    const form = { kind: "none" as const, time: " 02:00 ", weekdays: [5, 1], day: 3 };
    expect(scheduleOf(form)).toBeNull();
    expect(scheduleOf({ ...form, kind: "daily" })).toEqual({ kind: "daily", time: "02:00" });
    expect(scheduleOf({ ...form, kind: "weekly" })).toEqual({ kind: "weekly", weekdays: [1, 5], time: "02:00" });
    expect(scheduleOf({ ...form, kind: "monthly" })).toEqual({ kind: "monthly", day: 3, time: "02:00" });
  });
});
