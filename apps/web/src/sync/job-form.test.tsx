import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { installEventSource, makeDisk, mockApi, noUnseen, renderApp, signedIn } from "../../test/index.ts";
import { excludesOf, trimSlashes } from "./job-form-values.ts";
import { makeJob, makeRun } from "./test-helpers.ts";

const disks = () =>
  Response.json({
    disks: [makeDisk({ id: "d1", label: "Backup A" }), makeDisk({ id: "d2", label: "Backup B" })].map(
      ({ id, label, model, poolName, state }) => ({
        id,
        label,
        model,
        poolName,
        state,
      }),
    ),
  });

const base = { "GET /api/session": signedIn, "GET /api/notices/summary": noUnseen, "GET /api/disks": disks };

function field(label: RegExp): HTMLInputElement {
  return screen.getByLabelText<HTMLInputElement>(label);
}

function type(label: RegExp, value: string) {
  fireEvent.change(field(label), { target: { value } });
}

async function diskOptionsLoaded() {
  await screen.findByRole("option", { name: "Backup B" });
}

describe("Create sync job", () => {
  beforeEach(installEventSource);

  it("chooses the disk from ?diskId= and shows each field's error without sending", async () => {
    const calls = mockApi(base);
    renderApp("/jobs/new?diskId=d2");
    await diskOptionsLoaded();
    expect(screen.getByRole("heading", { name: "Create sync job" })).toBeTruthy();
    expect(field(/^Disk/).value).toBe("d2");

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

    type(/^Name/, " Photos ");
    type(/^Share address/, "//nas/photos");
    type(/^Subfolder/, "/2024/");
    type(/^User name/, "backup");
    type(/^Password/, "secret");
    fireEvent.change(field(/^Disk/), { target: { value: "d1" } });
    type(/^Folder/, " /photos/ ");
    type(/^Exclude patterns/, "*.tmp\n\n  \n.DS_Store\n");
    fireEvent.click(screen.getByRole("switch", { name: /Mirror/ }));
    fireEvent.click(screen.getByRole("button", { name: "Create sync job" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/jobs/j1"));
    const body: unknown = JSON.parse(calls.find((call) => call.method === "POST")?.body ?? "null");
    expect(body).toEqual({
      name: "Photos",
      address: "//nas/photos",
      username: "backup",
      password: "secret",
      sourceSubpath: "2024",
      diskId: "d1",
      destinationPath: "photos",
      mirror: false,
      excludes: ["*.tmp", ".DS_Store"],
      enabled: true,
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
    expect(screen.getByText(/Leave it empty to keep the saved password/)).toBeTruthy();
    expect(screen.queryByText("A run is in progress")).toBeNull();

    type(/^Name/, "Pictures");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/jobs/j1"));
    const body: unknown = JSON.parse(calls.find((call) => call.method === "PATCH")?.body ?? "{}");
    expect(body).not.toHaveProperty("password");
    expect(body).toHaveProperty("name", "Pictures");
    expect(body).toHaveProperty("excludes", ["*.tmp", ".DS_Store"]);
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
});
