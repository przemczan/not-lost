import type { ReactNode } from "react";
import { cn } from "../../lib/cn.ts";
import { formatBytes } from "../../lib/formatBytes.ts";

/** One of the eight categorical colours (`category-1` … `category-8`), in their fixed order. */
export type DiskLayoutCategory = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

/** A segment's colour: a categorical colour, or `free` for unused space, drawn in the track colour. */
export type DiskLayoutSegmentColour = DiskLayoutCategory | "free";

export interface DiskLayoutSegment {
  /** Stable React key. */
  key: string;
  /** The segment's name, in the legend and the text alternative: "Partition 1", "Free". */
  name: string;
  sizeBytes: number;
  category: DiskLayoutSegmentColour;
  /** More about the segment, after its size in the legend: the Pool on it, as a link. */
  detail?: ReactNode;
}

export interface DiskLayoutBarProps {
  /** The bar's name, starting its text alternative: "Disk layout". */
  label: string;
  /** The disk's size; segments adding up to more are drawn scaled to their total. */
  sizeBytes: number;
  /** In the disk's order: partitions by number, then free space. */
  segments: readonly DiskLayoutSegment[];
  className?: string;
}

const categories: readonly DiskLayoutCategory[] = [1, 2, 3, 4, 5, 6, 7, 8];

/** The share of the bar from which a segment prints its size inside itself. */
const SIZE_INSIDE_SHARE = 0.12;

const fillClasses: Readonly<Record<DiskLayoutSegmentColour, string>> = {
  1: "bg-category-1 text-fg-on-category",
  2: "bg-category-2 text-fg-on-category",
  3: "bg-category-3 text-fg-on-category",
  4: "bg-category-4 text-fg-on-category",
  5: "bg-category-5 text-fg-on-category",
  6: "bg-category-6 text-fg-on-category",
  7: "bg-category-7 text-fg-on-category",
  8: "bg-category-8 text-fg-on-category",
  free: "bg-chart-track text-fg-2",
};

/**
 * The categorical colour of a disk's partition, by its number, so a Partition has the same colour
 * on every screen: Partition 1 is `category-1`, Partition 9 wraps round to `category-1` again.
 */
export function categoryOfPartition(partitionNumber: number): DiskLayoutCategory {
  return categories[(Math.max(1, Math.trunc(partitionNumber)) - 1) % categories.length] ?? 1;
}

export interface CategorySwatchProps {
  category: DiskLayoutSegmentColour;
  className?: string;
}

/**
 * A small square in a categorical colour, beside a name that the same colour marks elsewhere,
 * such as "Partition 2" in a table under its DiskLayoutBar. Decorative: the name says it all.
 *
 * @example
 * <CategorySwatch category={categoryOfPartition(2)} /> Partition 2
 */
export function CategorySwatch({ category, className }: CategorySwatchProps) {
  return <span aria-hidden="true" className={cn("inline-block size-3 shrink-0 rounded-badge", fillClasses[category], className)} />;
}

/** "Disk layout: Partition 1, 2 TB; Free, 100 GB". */
function textAlternativeOf(label: string, segments: readonly DiskLayoutSegment[]): string {
  if (segments.length === 0) return label;
  return `${label}: ${segments.map((segment) => `${segment.name}, ${formatBytes(segment.sizeBytes)}`).join("; ")}`;
}

/**
 * A disk's layout as one horizontal bar: a segment per partition, in proportion to its size and in
 * its categorical colour, and free space in the track colour; a segment wide enough prints its size.
 * Under the bar, a legend lists every segment with its swatch, name, size and detail, so colour is
 * never the only carrier. The bar's text alternative names every segment and its size.
 *
 * An over-full layout is drawn scaled to the segments' total; saying so is the screen's job.
 *
 * @example
 * <DiskLayoutBar
 *   label="Disk layout"
 *   sizeBytes={disk.sizeBytes}
 *   segments={[
 *     { key: "1", name: "Partition 1", sizeBytes: 2e12, category: categoryOfPartition(1), detail: <Link to="/pools/p1">Photos</Link> },
 *     { key: "free", name: "Free", sizeBytes: 1e11, category: "free" },
 *   ]}
 * />
 */
export function DiskLayoutBar({ label, sizeBytes, segments, className }: DiskLayoutBarProps) {
  const drawn = segments.filter((segment) => segment.sizeBytes > 0);
  const total = Math.max(
    sizeBytes,
    drawn.reduce((sum, segment) => sum + segment.sizeBytes, 0),
    1,
  );
  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div
        // A segmented bar of spans, named as one picture; an <img> can't hold the segments.
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role
        role="img"
        aria-label={textAlternativeOf(label, drawn)}
        className="flex h-8 w-full gap-0.5 overflow-hidden rounded-card bg-surface"
      >
        {drawn.map((segment) => {
          const share = segment.sizeBytes / total;
          return (
            <span
              key={segment.key}
              data-category={segment.category}
              style={{ "--nl-segment-share": share }}
              className={cn(
                "flex min-w-1.5 basis-0 grow-(--nl-segment-share) items-center justify-center overflow-hidden",
                fillClasses[segment.category],
              )}
            >
              {share >= SIZE_INSIDE_SHARE && (
                <span aria-hidden="true" className="type-caption truncate px-2 font-medium tabular-nums">
                  {formatBytes(segment.sizeBytes)}
                </span>
              )}
            </span>
          );
        })}
      </div>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {drawn.map((segment) => (
          <li key={segment.key} className="type-body-sm flex items-center gap-2">
            <CategorySwatch category={segment.category} />
            <span className="text-fg-1">{segment.name}</span>
            <span className="text-fg-2 tabular-nums">{formatBytes(segment.sizeBytes)}</span>
            {segment.detail !== undefined && <span className="text-fg-2">{segment.detail}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
