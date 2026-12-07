import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { LaneTimeline } from "./LaneTimeline.tsx";
import type { LaneTimelineItem, LaneTimelineLane, LaneTimelineProps, LaneTimelineTick } from "./types.ts";

const HOUR = 60 * 60 * 1000;
/** A 100-hour window, so an hour is 1%. */
const START = Date.UTC(2026, 11, 7);
const END = START + 100 * HOUR;
const at = (hours: number) => START + hours * HOUR;

const lanes: LaneTimelineLane[] = [
  { id: "a", label: "Alpha", color: "chart-1" },
  { id: "b", label: "Beta", color: "chart-2" },
];

function item(overrides: Partial<LaneTimelineItem> & Pick<LaneTimelineItem, "id">): LaneTimelineItem {
  return {
    laneId: "a",
    start: at(10),
    end: at(20),
    kind: "actual",
    label: `Item ${overrides.id}`,
    tooltip: `Tip ${overrides.id}`,
    href: `/items/${overrides.id}`,
    ...overrides,
  };
}

function renderTimeline(props: Partial<LaneTimelineProps> = {}) {
  return render(<LaneTimeline aria-label="Schedule" start={START} end={END} now={at(50)} lanes={lanes} items={[]} ticks={[]} {...props} />);
}

/** The positioned list item around the link. */
const blockOf = (link: HTMLElement) => link.closest("li")!;
const top = (name: RegExp) => blockOf(screen.getByRole("link", { name })).style.getPropertyValue("--nl-top");

describe("LaneTimeline", () => {
  it("is a named figure with one named list per lane", () => {
    renderTimeline();
    expect(screen.getByRole("figure", { name: "Schedule" })).toBeTruthy();
    expect(screen.getByRole("list", { name: "Alpha" })).toBeTruthy();
    expect(screen.getByRole("list", { name: "Beta" })).toBeTruthy();
    expect(screen.getByText("Alpha")).toBeTruthy();
  });

  it("names a lane by its label element when the label is not a string", () => {
    renderTimeline({ lanes: [{ id: "x", label: <strong>Rich lane</strong>, color: "chart-3" }] });
    expect(screen.getByRole("list", { name: "Rich lane" })).toBeTruthy();
  });

  it("makes each item a link named by its label and tooltip, pointing at its href", () => {
    renderTimeline({ items: [item({ id: "1", tone: "success" })] });
    const list = screen.getByRole("list", { name: "Alpha" });
    const link = within(list).getByRole("link", { name: "Item 1, Tip 1" });
    expect(link.getAttribute("href")).toBe("/items/1");
    expect(link.className).toContain("bg-success-subtle");
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
  });

  it("renders each item's link with renderLink, the router's link in an app", () => {
    renderTimeline({
      items: [item({ id: "1" }), item({ id: "pin", start: at(40), end: null })],
      renderLink: ({ href, children, ...rest }) => (
        <a data-router-to={href} href={href} {...rest}>
          {children}
        </a>
      ),
    });
    for (const link of screen.getAllByRole("link")) expect(link.getAttribute("data-router-to")).toBe(link.getAttribute("href"));
    expect(screen.getAllByRole("link")).toHaveLength(2);
  });

  it("places blocks by their share of the window, at least 6px wide", () => {
    renderTimeline({ items: [item({ id: "1", start: at(10), end: at(35) })] });
    const block = blockOf(screen.getByRole("link", { name: /Item 1/ }));
    expect(block.style.getPropertyValue("--nl-left")).toBe("10%");
    expect(block.style.getPropertyValue("--nl-width")).toBe("25%");
    expect(block.className).toContain("min-w-1.5");
  });

  it("cuts items square where they run past an edge, and drops items outside the window", () => {
    renderTimeline({
      items: [
        item({ id: "left", start: at(-5), end: at(5) }),
        item({ id: "right", start: at(95), end: at(110) }),
        item({ id: "before", start: at(-20), end: at(-10) }),
        item({ id: "after", start: at(101), end: at(120) }),
        item({ id: "pin-after", start: at(105), end: null }),
      ],
    });
    const left = screen.getByRole("link", { name: /Item left/ });
    expect(blockOf(left).style.getPropertyValue("--nl-left")).toBe("0%");
    expect(blockOf(left).style.getPropertyValue("--nl-width")).toBe("5%");
    expect(left.className).toContain("rounded-l-none");
    expect(left.className).not.toContain("rounded-r-none");

    const right = screen.getByRole("link", { name: /Item right/ });
    expect(blockOf(right).style.getPropertyValue("--nl-width")).toBe("5%");
    expect(right.className).toContain("rounded-r-none");
    expect(right.className).not.toContain("rounded-l-none");

    expect(screen.getAllByRole("link")).toHaveLength(2);
  });

  it("draws an item without an end as a marker at its start", () => {
    renderTimeline({ items: [item({ id: "pin", start: at(40), end: null, kind: "planned" })] });
    const link = screen.getByRole("link", { name: "Item pin, Tip pin" });
    expect(blockOf(link).hasAttribute("data-marker")).toBe(true);
    expect(blockOf(link).style.getPropertyValue("--nl-left")).toBe("40%");
    expect(blockOf(link).style.getPropertyValue("--nl-lane")).toBe("var(--chart-1)");
  });

  it("styles planned items dashed in the lane colour and ongoing ones striped", () => {
    renderTimeline({
      items: [
        item({ id: "plan", kind: "planned", laneId: "b" }),
        item({ id: "run", tone: "info", ongoing: true, start: at(30), end: at(50) }),
      ],
    });
    const plan = screen.getByRole("link", { name: /Item plan/ });
    expect(plan.className).toContain("border-dashed");
    expect(plan.className).toContain("bg-(--nl-lane)/12");
    expect(blockOf(plan).style.getPropertyValue("--nl-lane")).toBe("var(--chart-2)");
    const run = screen.getByRole("link", { name: /Item run/ });
    expect(run.className).toContain("bg-(image:--nl-fill)");
    expect(blockOf(run).style.getPropertyValue("--nl-fill")).toContain("repeating-linear-gradient");
  });

  it("stacks overlapping items in rows and grows the lane", () => {
    renderTimeline({
      items: [
        item({ id: "1", start: at(10), end: at(30) }),
        item({ id: "2", start: at(20), end: at(40) }),
        item({ id: "3", start: at(35), end: at(45) }),
        item({ id: "4", start: at(50), end: at(60), laneId: "b" }),
      ],
    });
    expect(top(/Item 1/)).toBe("6px");
    expect(top(/Item 2/)).toBe("32px");
    expect(top(/Item 3/)).toBe("6px");
    expect(screen.getByRole("list", { name: "Alpha" }).style.getPropertyValue("--nl-lane-h")).toBe("62px");
    expect(screen.getByRole("list", { name: "Beta" }).style.getPropertyValue("--nl-lane-h")).toBe("36px");
  });

  it("orders a lane's links by start time", () => {
    renderTimeline({
      items: [item({ id: "late", start: at(60), end: at(70) }), item({ id: "early", start: at(5), end: at(8) })],
    });
    const names = within(screen.getByRole("list", { name: "Alpha" }))
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));
    expect(names).toEqual(["/items/early", "/items/late"]);
  });

  it("shows the tooltip on focus", async () => {
    renderTimeline({ items: [item({ id: "1" })] });
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole("link", { name: /Item 1/ }));
    expect(screen.getByRole("tooltip").textContent).toBe("Tip 1");
  });

  it("draws the now line and shades the time before it", () => {
    const { container } = renderTimeline({ now: at(25) });
    const plot = container.querySelector<HTMLElement>("[data-now-line]")!.parentElement!;
    expect(plot.style.getPropertyValue("--nl-now")).toBe("25%");
    expect(container.querySelector("[data-past]")).not.toBeNull();
    expect(container.querySelector("[data-now-tag]")!.textContent).toBe("Now");
  });

  it("leaves out the now line when now is outside the window", () => {
    const { container } = renderTimeline({ now: at(150) });
    expect(container.querySelector("[data-now-line]")).toBeNull();
    expect(container.querySelector("[data-now-tag]")).toBeNull();
  });

  it("renders ticks with their labels and strengths, hiding a label next to now or the window's end", () => {
    const ticks: LaneTimelineTick[] = [
      { at: at(25), label: "06:00", strength: "minor" },
      { at: at(50.5), label: "12:00", strength: "major" },
      { at: at(75), label: "Tue 8", strength: "day" },
      // 3 h of 100 is about 17px of the 560px plot jsdom measures: the plot's edge would cut it.
      { at: at(97), label: "Edge", strength: "major" },
      { at: at(120), label: "Outside", strength: "major" },
    ];
    const { container } = renderTimeline({ ticks });
    expect(screen.getByText("06:00").style.getPropertyValue("--nl-at")).toBe("25%");
    expect(screen.getByText("06:00").getAttribute("data-tick")).toBe("minor");
    expect(screen.getByText("Tue 8").className).toContain("font-medium");
    expect(screen.getByText("12:00").className).toContain("invisible");
    expect(screen.getByText("06:00").className).not.toContain("invisible");
    expect(screen.getByText("Tue 8").className).not.toContain("invisible");
    expect(screen.getByText("Edge").className).toContain("invisible");
    expect(screen.queryByText("Outside")).toBeNull();
    expect(container.querySelectorAll(".bg-border-strong")).toHaveLength(1);
  });

  it("leaves out the lane label column with hideLaneLabels, keeping the lists named", () => {
    const { container } = renderTimeline({ hideLaneLabels: true, lanes: [lanes[0]!] });
    expect(screen.getByRole("list", { name: "Alpha" })).toBeTruthy();
    expect(container.querySelector(".sticky")).toBeNull();
    expect(screen.getByText("Alpha").className).toContain("sr-only");
  });

  it("merges className onto the outer element", () => {
    renderTimeline({ className: "mt-4" });
    expect(screen.getByRole("figure", { name: "Schedule" }).className).toContain("mt-4");
  });
});
