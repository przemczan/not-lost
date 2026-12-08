import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { categoryOfPartition, DiskLayoutBar, type DiskLayoutSegment } from "./DiskLayoutBar.tsx";

const segments: DiskLayoutSegment[] = [
  { key: "1", name: "Partition 1", sizeBytes: 2_000_000_000_000, category: 1, detail: "Photos" },
  { key: "2", name: "Partition 2", sizeBytes: 1_900_000_000_000, category: 2 },
  { key: "free", name: "Free", sizeBytes: 100_000_000_000, category: "free" },
];

function segmentsOf(bar: HTMLElement): HTMLElement[] {
  return [...bar.children].filter((child): child is HTMLElement => child instanceof HTMLElement);
}

function shareOf(segment: HTMLElement): number {
  return Number(segment.style.getPropertyValue("--nl-segment-share"));
}

describe("DiskLayoutBar", () => {
  it("names every segment and its size in the bar's text alternative", () => {
    render(<DiskLayoutBar label="Disk layout" sizeBytes={4_000_000_000_000} segments={segments} />);
    expect(screen.getByRole("img", { name: "Disk layout: Partition 1, 2 TB; Partition 2, 1.9 TB; Free, 100 GB" })).toBeTruthy();
  });

  it("draws segments in proportion to their size, in their categorical colour, free space in the track colour", () => {
    render(<DiskLayoutBar label="Disk layout" sizeBytes={4_000_000_000_000} segments={segments} />);
    const drawn = segmentsOf(screen.getByRole("img"));
    expect(drawn.map(shareOf)).toEqual([0.5, 0.475, 0.025]);
    expect(drawn[0]?.classList).toContain("bg-category-1");
    expect(drawn[1]?.classList).toContain("bg-category-2");
    expect(drawn[2]?.classList).toContain("bg-chart-track");
  });

  it("prints the size inside a segment wide enough for it", () => {
    render(<DiskLayoutBar label="Disk layout" sizeBytes={4_000_000_000_000} segments={segments} />);
    const [first, , free] = segmentsOf(screen.getByRole("img"));
    expect(first?.textContent).toBe("2 TB");
    expect(free?.textContent).toBe("");
  });

  it("lists every segment with its size and detail", () => {
    render(<DiskLayoutBar label="Disk layout" sizeBytes={4_000_000_000_000} segments={segments} />);
    const items = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual(["Partition 12 TBPhotos", "Partition 21.9 TB", "Free100 GB"]);
  });

  it("draws an over-full layout scaled to the segments' total", () => {
    render(
      <DiskLayoutBar
        label="Disk layout"
        sizeBytes={1_000}
        segments={[
          { key: "1", name: "Partition 1", sizeBytes: 1_500, category: 1 },
          { key: "2", name: "Partition 2", sizeBytes: 500, category: 2 },
        ]}
      />,
    );
    expect(segmentsOf(screen.getByRole("img")).map(shareOf)).toEqual([0.75, 0.25]);
  });

  it("leaves out empty segments", () => {
    render(
      <DiskLayoutBar
        label="Disk layout"
        sizeBytes={1_000}
        segments={[
          { key: "1", name: "Partition 1", sizeBytes: 1_000, category: 1 },
          { key: "free", name: "Free", sizeBytes: 0, category: "free" },
        ]}
      />,
    );
    expect(screen.getByRole("img", { name: "Disk layout: Partition 1, 1 KB" })).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });
});

describe("categoryOfPartition", () => {
  it.each([
    [1, 1],
    [2, 2],
    [8, 8],
    [9, 1],
    [17, 1],
  ])("gives Partition %d category %d", (partitionNumber, category) => {
    expect(categoryOfPartition(partitionNumber)).toBe(category);
  });
});
