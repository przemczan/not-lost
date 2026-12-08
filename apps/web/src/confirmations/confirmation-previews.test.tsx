import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MirrorDiskReplaceBody, renderConfirmationPreview } from "./confirmation-previews.tsx";

describe("Confirmation previews", () => {
  it("shows a wipe's disk, each partition with its size and file system, and the pools found", () => {
    render(
      <div>
        {renderConfirmationPreview({
          operation: "disk.wipe",
          busId: "2-1",
          fingerprint: "1058:25a3:WX44",
          model: "WD Elements 25A3",
          sizeBytes: 4_000_000_000_000,
          product: "Elements 25A3",
          goes: {
            partitions: [
              { number: 1, sizeBytes: 500_000_000_000, fileSystem: "ext4" },
              { number: 2, sizeBytes: 3_500_000_000_000, fileSystem: null },
            ],
            pools: ["old-backup"],
          },
        })}
      </div>,
    );

    expect(screen.getByText("WD Elements 25A3")).toBeTruthy();
    expect(screen.getByText("4.0 TB")).toBeTruthy();
    expect(screen.getByText("1058:25a3:WX44")).toBeTruthy();
    const partitions = within(screen.getByRole("region", { name: "Partitions" }));
    expect(partitions.getByText("Partition 1 · 500 GB · ext4")).toBeTruthy();
    expect(partitions.getByText("Partition 2 · 3.5 TB · no file system")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Pools" })).getByText("old-backup")).toBeTruthy();
  });

  it("names a wiped disk with no model by its USB product name, and says when nothing is on it", () => {
    render(
      <div>
        {renderConfirmationPreview({
          operation: "disk.wipe",
          busId: "2-1",
          fingerprint: "f",
          model: null,
          sizeBytes: null,
          product: "Elements 25A3",
          goes: { partitions: [], pools: [] },
        })}
      </div>,
    );
    expect(screen.getByText("Elements 25A3")).toBeTruthy();
    expect(screen.getByText("No partition or pool was found on it.")).toBeTruthy();
  });

  it("shows a destroyed pool's label clear: the disk, the Partition and the old pool's name and GUID", () => {
    render(
      <div>
        {renderConfirmationPreview({
          operation: "partition.clearDestroyedPool",
          busId: "2-1",
          fingerprint: "1058:2621:WX12",
          disk: "WD Elements 2TB",
          partition: { number: 3, uuid: "c3-uuid", sizeBytes: 600_000_000_000 },
          oldPool: { name: "old-backup", guid: "4242" },
        })}
      </div>,
    );
    expect(screen.getByText("WD Elements 2TB")).toBeTruthy();
    const partition = within(screen.getByRole("region", { name: "Partition" }));
    expect(partition.getByText("3")).toBeTruthy();
    expect(partition.getByText("600 GB")).toBeTruthy();
    expect(partition.getByText("c3-uuid")).toBeTruthy();
    const pool = within(screen.getByRole("region", { name: "Destroyed pool" }));
    expect(pool.getByText("old-backup")).toBeTruthy();
    expect(pool.getByText("4242")).toBeTruthy();
  });

  it("shows a pool destroy's name, GUID, sizes, disks and what is in it", () => {
    render(
      <div>
        {renderConfirmationPreview({
          operation: "pool.destroy",
          pool: "media",
          guid: "987654321",
          sizeBytes: 2_000_000_000_000,
          allocatedBytes: 600_000,
          disks: ["WD Elements 25A3"],
          datasets: 1,
          zvols: 0,
          snapshots: 0,
        })}
      </div>,
    );
    expect(screen.getByText("media")).toBeTruthy();
    expect(screen.getByText("987654321")).toBeTruthy();
    expect(screen.getByText("2.0 TB")).toBeTruthy();
    expect(screen.getByText("WD Elements 25A3")).toBeTruthy();
    expect(screen.getByText("1 dataset, 0 zvols, 0 snapshots")).toBeTruthy();
  });

  const replacePreview = {
    operation: "pool.replaceMirrorDisk",
    pool: "documents",
    guid: "987654321",
    leaving: { vdevGuid: "5555", disk: "Samsung T7" },
    newDisk: { busId: "2-1", fingerprint: "1058:25a3:WX44", model: "WD Elements 25A3", sizeBytes: 4_000_000_000_000 },
  } as const;

  it("shows a mirror disk replace's pool, the side that leaves and the new disk", () => {
    render(<div>{renderConfirmationPreview(replacePreview)}</div>);
    expect(screen.getByText("documents")).toBeTruthy();
    expect(screen.getByText("987654321")).toBeTruthy();
    const leaves = within(screen.getByRole("region", { name: "Leaves the pool" }));
    expect(leaves.getByText("Samsung T7")).toBeTruthy();
    expect(leaves.getByText("5555")).toBeTruthy();
    const disk = within(screen.getByRole("region", { name: "New disk" }));
    expect(disk.getByText("WD Elements 25A3")).toBeTruthy();
    expect(disk.getByText("4.0 TB")).toBeTruthy();
    expect(disk.getByText("2-1")).toBeTruthy();
    expect(disk.getByText("1058:25a3:WX44")).toBeTruthy();
  });

  it("names the side that leaves by its Disk when the page knows it, and a missing side as Missing", () => {
    render(<MirrorDiskReplaceBody preview={{ ...replacePreview, leaving: { vdevGuid: "5555", disk: null } }} leavingLabel="Backup B" />);
    expect(within(screen.getByRole("region", { name: "Leaves the pool" })).getByText("Backup B (Missing)")).toBeTruthy();
  });
});
