import type { RemovalPreview, SnapshotSummary } from "@notlost/contracts";

/** A SnapshotSummary for tests: an automatic snapshot that can be removed and protected. */
export function makeSnapshot(overrides: Partial<SnapshotSummary> = {}): SnapshotSummary {
  return {
    name: "notlost-auto-20261207T100000Z",
    label: null,
    kind: "automatic",
    createdAt: "2026-12-07T10:00:00.000Z",
    usedBytes: 1_200_000_000,
    referencedBytes: 800_000_000_000,
    protection: "none",
    beingViewed: false,
    actions: ["remove", "protect"],
    ...overrides,
  };
}

export function makeRemovalPreview(overrides: Partial<RemovalPreview> = {}): RemovalPreview {
  return { removable: [], refused: [], totalReclaimBytes: 0, ...overrides };
}

export const retention =
  (days = 7, weeks = 4, months = 6) =>
  () =>
    Response.json({ days, weeks, months });
