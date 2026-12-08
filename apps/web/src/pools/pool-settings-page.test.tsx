import { screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  installEventSource,
  makePartitionPool,
  makePoolDetail,
  mockApi,
  noUnseen,
  renderApp,
  retention,
  signedIn,
} from "../../test/index.ts";

type Answers = Parameters<typeof mockApi>[0];

function serve(pool: ReturnType<typeof makePoolDetail>, extra: Answers = {}) {
  mockApi({
    "GET /api/session": signedIn,
    "GET /api/notices/summary": noUnseen,
    "GET /api/pools/p1": () => Response.json(pool),
    "GET /api/pools/p1/status": () => Response.json({ status: null }),
    "GET /api/pools/p1/retention": retention(),
    ...extra,
  });
}

const identity = () => within(screen.getByRole("region", { name: "Identity" }));
function value(label: string): HTMLElement {
  const element = identity().getByText(label, { selector: "dt" }).nextElementSibling;
  if (!(element instanceof HTMLElement)) throw new Error(`No value for ${label}.`);
  return element;
}

describe("Pool › Settings", () => {
  beforeEach(installEventSource);

  it("shows the Pool's name, GUID, Layout and Disk, as the Settings tab", async () => {
    serve(makePoolDetail());
    renderApp("/pools/p1/settings");

    await screen.findByRole("region", { name: "Identity" });
    expect(value("Name").textContent).toBe("tank");
    expect(value("GUID").textContent).toBe("1234567890123456789");
    expect(value("Layout").textContent).toBe("Single");
    const disks = value("Disks");
    expect(disks.textContent).toBe("Backup A · Whole disk");
    expect(within(disks).getByRole("link", { name: "Backup A" }).getAttribute("href")).toBe("/disks/d1");
    const tabs = within(screen.getByRole("navigation", { name: "Pool sections" }));
    expect(tabs.getByRole("link", { name: "Settings" }).getAttribute("aria-current")).toBe("page");
  });

  it("shows the Partition a Pool is on", async () => {
    serve({ ...makePartitionPool(2), createdAt: "2026-11-01T09:00:00.000Z" });
    renderApp("/pools/p1/settings");

    await screen.findByRole("region", { name: "Identity" });
    expect(value("Disks").textContent).toBe("Backup A · Partition 2");
  });

  it("shows each Disk of a Mirror", async () => {
    const pool = makePoolDetail({ layout: "mirror" });
    serve({
      ...pool,
      members: [...pool.members, { ...pool.members[0]!, diskId: "d2", diskLabel: "Backup B", partitionNumber: 3, wholeDisk: false }],
    });
    renderApp("/pools/p1/settings");

    await screen.findByRole("region", { name: "Identity" });
    expect(value("Layout").textContent).toBe("Mirror");
    const disks = within(value("Disks"));
    expect(disks.getByRole("link", { name: "Backup B" }).getAttribute("href")).toBe("/disks/d2");
    expect(value("Disks").textContent).toBe("Backup A · Whole diskBackup B · Partition 3");
  });

  it("shows the Pool's retention, which datasets have their own, and Edit in Snapshots", async () => {
    serve(makePoolDetail(), {
      "GET /api/pools/p1/retention": retention({ weeks: 1 }, [
        { path: "backups", policy: { days: 7, weeks: 4, months: 12, years: 3 } },
        { path: "pve", policy: { days: 14, weeks: 0, months: 0, years: 0 } },
      ]),
    });
    renderApp("/pools/p1/settings");

    const card = within(await screen.findByRole("region", { name: "Retention" }));
    expect(await card.findByText("7 days, 1 week, 6 months, 0 years")).toBeTruthy();
    expect(card.getByText("2 datasets have their own: backups and pve")).toBeTruthy();
    expect(card.getByRole("link", { name: "Edit in Snapshots" }).getAttribute("href")).toBe("/pools/p1/snapshots");
  });

  it("shows an em dash for retention, still linking to Snapshots, until it loads", async () => {
    serve(makePoolDetail(), { "GET /api/pools/p1/retention": () => new Promise<Response>(() => undefined) });
    renderApp("/pools/p1/settings");

    const card = within(await screen.findByRole("region", { name: "Retention" }));
    expect(card.getByText("—")).toBeTruthy();
    expect(card.getByRole("link", { name: "Edit in Snapshots" }).getAttribute("href")).toBe("/pools/p1/snapshots");
  });
});
