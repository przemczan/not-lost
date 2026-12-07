import type { DiskHealth } from "@notlost/contracts";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatTimeAgo } from "../ui/index.ts";
import { DiskHealthDialog, DiskHealthIcon } from "./disk-health.tsx";
import { formatPowerOnHours } from "./health-labels.ts";
import { failingHealth, makeHealth, makeNvmeReport, unknownHealth, warningHealth } from "./test-helpers.ts";

const NOW = "2026-12-07T10:00:00.000Z";

const dialog = () => screen.getByRole("dialog", { name: "Disk health (SMART)" });
const factValue = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling;

function openDialog(health: DiskHealth | null, asleep = false) {
  render(<DiskHealthDialog open onClose={() => undefined} health={health} diskLabel="Backup A" asleep={asleep} />);
  return within(dialog());
}

describe("disk health", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it.each([
    ["good", makeHealth(), "Health: Healthy"],
    ["warning", warningHealth(), "Health: Check soon"],
    ["failing", failingHealth(), "Health: Replace soon"],
    ["unknown", unknownHealth(), "Health: Unknown"],
    ["never read", null, "Health: Not read yet"],
  ] as const)("names the %s icon by its status, with when it was read in its tooltip", (_status, health, label) => {
    render(<DiskHealthIcon health={health} diskLabel="Backup A" asleep={false} />);
    const button = screen.getByRole("button", { name: label });
    expect(screen.getByRole("tooltip", { hidden: true }).textContent).toBe(health === null ? label : `${label}, read 2 h ago`);
    expect(button.getAttribute("aria-describedby")).toBe(screen.getByRole("tooltip", { hidden: true }).id);
  });

  it("tones the icon by status", () => {
    const { container, rerender } = render(<DiskHealthIcon health={makeHealth()} diskLabel="Backup A" asleep={false} />);
    expect(container.querySelector("svg")?.getAttribute("class")).toContain("text-success-fg");
    rerender(<DiskHealthIcon health={failingHealth()} diskLabel="Backup A" asleep={false} />);
    expect(container.querySelector("svg")?.getAttribute("class")).toContain("text-danger-fg");
    rerender(<DiskHealthIcon health={null} diskLabel="Backup A" asleep={false} />);
    expect(container.querySelector("svg")?.getAttribute("class")).toContain("text-fg-2");
  });

  it("opens the dialog from the icon and closes it", () => {
    render(<DiskHealthIcon health={makeHealth()} diskLabel="Backup A" asleep={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Health: Healthy" }));
    expect(within(dialog()).getByText("Backup A")).toBeTruthy();
    const closeButtons = within(dialog()).getAllByRole("button", { name: "Close" });
    const footerClose = closeButtons.at(-1);
    if (footerClose === undefined) throw new Error("No Close button.");
    fireEvent.click(footerClose);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows a healthy disk's status, meaning, key facts with their explanations, and identity", () => {
    const body = openDialog(makeHealth());
    expect(body.getByRole("heading", { name: "Healthy" })).toBeTruthy();
    expect(body.getByText("The disk reports no problems. Nothing to do.")).toBeTruthy();
    expect(body.getByText("Read 2 h ago")).toBeTruthy();
    expect(body.queryByRole("alert")).toBeNull();
    expect(body.queryByRole("status")).toBeNull();
    expect(factValue("Temperature")?.textContent).toContain("34 °C");
    expect(factValue("Powered on for")?.textContent).toContain("2 years 3 months");
    expect(factValue("Power cycles")?.textContent).toContain("1,204");
    expect(factValue("Reallocated sectors")?.textContent).toContain(
      "Sectors the disk moved out of use because they went bad. 0 is normal; a growing number means the disk is wearing out.",
    );
    expect(factValue("Connection errors")?.textContent).toContain("not the disk itself");
    expect(factValue("Last self-test")?.textContent).toContain("Passed (Short offline), 2 days ago");
    expect(body.queryByText("Life used")).toBeNull();
    expect(factValue("Model")?.textContent).toBe("WDC WD20EARZ");
    expect(factValue("Serial")?.textContent).toBe("WD-WX12");
    expect(factValue("Firmware")?.textContent).toBe("80.00A80");
  });

  it("shows why a disk needs checking, toned, and says the values are from the last read while it sleeps", () => {
    const body = openDialog(warningHealth(), true);
    expect(body.getByRole("heading", { name: "Check soon" })).toBeTruthy();
    expect(body.getByText("Why it says Check soon")).toBeTruthy();
    expect(body.getByText("The disk was at 57 °C; it should stay under 55 °C.")).toBeTruthy();
    expect(body.getByText(/The disk is asleep: these values are from its last read\./)).toBeTruthy();
    expect(body.getByRole("status").textContent).toContain("Why it says Check soon");
    expect(factValue("Temperature")?.querySelector(".bg-warning")).not.toBeNull();
    expect(factValue("Powered on for")?.querySelector(".bg-warning")).toBeNull();
  });

  it("lists every reason of a failing disk, and its attributes with the failing ones marked", () => {
    const body = openDialog(failingHealth());
    expect(body.getByRole("heading", { name: "Replace soon" })).toBeTruthy();
    expect(
      body.getByText(
        "The disk reports problems that usually come before it fails. Copy anything that exists only on this disk and plan to replace it.",
      ),
    ).toBeTruthy();
    const reasons = within(body.getByRole("alert"));
    expect(reasons.getByText("Why it says Replace soon")).toBeTruthy();
    expect(reasons.getByText("Reallocated_Sector_Ct is below its threshold.")).toBeTruthy();
    expect(reasons.getByText("8 sectors are waiting to be moved out of use.")).toBeTruthy();

    expect(body.getByText("All SMART attributes").closest("details")?.open).toBe(false);
    fireEvent.click(body.getByText("All SMART attributes"));
    const table = within(body.getByRole("table", { name: "SMART attributes" }));
    expect(table.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "ID",
      "Attribute",
      "Value",
      "Worst",
      "Threshold",
      "Raw",
    ]);
    const rows = table.getAllByRole("row").slice(1);
    const [failingNow, failedBefore] = rows;
    if (failingNow === undefined || failedBefore === undefined) throw new Error("Expected two attribute rows.");
    expect(rows.map((row) => within(row).getAllByRole("cell")[0]?.textContent)).toEqual(["5", "197"]);
    expect(within(failingNow).getByText("Failing now")).toBeTruthy();
    expect(within(failingNow).getByText("Pre-fail")).toBeTruthy();
    expect(within(failedBefore).getByText("Failed before")).toBeTruthy();
    expect(within(failedBefore).queryByText("Pre-fail")).toBeNull();
    expect(
      within(failingNow)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["5", "Reallocated_Sector_CtFailing nowPre-fail", "120", "120", "140", "24"]);
  });

  it("shows an NVMe disk's wear and leaves out what it doesn't report", () => {
    const body = openDialog(
      makeHealth({
        report: makeNvmeReport({ nvme: { criticalWarning: 0, percentageUsed: 92, availableSparePercent: 100, mediaErrors: 0 } }),
      }),
    );
    expect(factValue("Life used")?.textContent).toContain("92 %");
    expect(factValue("Spare left")?.textContent).toContain("100 %");
    expect(factValue("Media errors")?.textContent).toContain("0");
    expect(body.queryByText("Reallocated sectors")).toBeNull();
    expect(body.queryByText("Last self-test")).toBeNull();
    expect(body.queryByText("All SMART attributes")).toBeNull();
  });

  it("explains an unknown health with the server's reason and when it is read again", () => {
    const body = openDialog(unknownHealth());
    expect(body.getByRole("heading", { name: "Unknown" })).toBeTruthy();
    expect(
      body.getByText("The USB adapter doesn't pass SMART data through. NotLost reads the disk's health when it next wakes."),
    ).toBeTruthy();
    expect(body.queryByText("Temperature")).toBeNull();
    expect(body.queryByText("All SMART attributes")).toBeNull();
  });

  it("says a disk was never read", () => {
    const body = openDialog(null);
    expect(body.getByRole("heading", { name: "Not read yet" })).toBeTruthy();
    expect(body.getByText("Not read yet. NotLost reads the disk's health when it next wakes.")).toBeTruthy();
    expect(body.queryByText(/^Read /)).toBeNull();
  });

  it("formats power-on hours and times ago in plain words", () => {
    expect(formatPowerOnHours(7)).toBe("7 hours");
    expect(formatPowerOnHours(1)).toBe("1 hour");
    expect(formatPowerOnHours(5 * 24 + 3)).toBe("5 days");
    expect(formatPowerOnHours(24 * 120)).toBe("3 months");
    expect(formatPowerOnHours(24 * 365)).toBe("1 year");
    expect(formatPowerOnHours(19_850)).toBe("2 years 3 months");
    const now = Date.parse(NOW);
    expect(formatTimeAgo("2026-12-07T09:59:40.000Z", now)).toBe("just now");
    expect(formatTimeAgo("2026-12-07T09:15:00.000Z", now)).toBe("45 min ago");
    expect(formatTimeAgo("2026-12-05T10:00:00.000Z", now)).toBe("2 days ago");
  });
});
