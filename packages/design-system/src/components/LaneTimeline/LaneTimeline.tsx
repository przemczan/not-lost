import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../../lib/cn.ts";
import { toCssLength } from "../../lib/toCssLength.ts";
import { Tooltip } from "../Tooltip/index.ts";
import type {
  LaneTimelineItem,
  LaneTimelineLane,
  LaneTimelineLinkProps,
  LaneTimelineProps,
  LaneTimelineTick,
  LaneTimelineTone,
} from "./types.ts";

/** The plot's minimum width, in px (`min-w-140`); below it the chart scrolls sideways. */
const MIN_PLOT_WIDTH = 560;
/** Every block's minimum width, in px (`min-w-1.5`). */
const MIN_BLOCK_WIDTH = 6;
/** A row: a 24px block and a 2px gap. */
const ROW_HEIGHT = 26;
/** The padding at the top and at the bottom of a lane. */
const LANE_PADDING = 6;
/** A tick label this close to now, in px, is hidden: the now tag covers it. */
const NOW_TAG_CLEARANCE = 24;
/** A tick label this close to the window's end, in px, is hidden: the plot's edge would cut it. */
const END_CLEARANCE = 36;

/**
 * The fill of an ongoing item: info-subtle stripes over the block's `bg-info/20`. Tokens only;
 * set as a custom property, as Tailwind has no repeating-gradient class.
 */
const ONGOING_STRIPES = "repeating-linear-gradient(135deg, var(--info-subtle) 0 var(--space-1), transparent var(--space-1) var(--space-2))";

/**
 * The block's label shows only when the block (a size container) is at least 48px wide. A container
 * query can't read a token through var(), so the breakpoint is written here.
 */
// oxlint-disable-next-line nl-design-system/no-raw-style-values
const LABEL_WHEN_WIDE = "hidden @min-[48px]:block";

const actualTone: Record<LaneTimelineTone, string> = {
  success: "border-solid border-success bg-success-subtle text-success-fg",
  danger: "border-solid border-danger bg-danger-subtle text-danger-fg",
  warning: "border-solid border-warning bg-warning-subtle text-warning-fg",
  info: "border-solid border-info bg-info-subtle text-info-fg",
  neutral: "border-solid border-border-control bg-neutral-subtle text-neutral-fg",
};

const tickLine: Record<LaneTimelineTick["strength"], string> = {
  minor: "bg-(--chart-grid)",
  major: "bg-border",
  day: "bg-border-strong",
};

const tickMark: Record<LaneTimelineTick["strength"], string> = {
  minor: "border-(--chart-grid)",
  major: "border-border",
  day: "border-border-strong",
};

/** A share of the window as a CSS percentage, rounded to a thousandth of a percent. */
function percent(share: number): string {
  return `${Math.round(share * 100_000) / 1000}%`;
}

interface PlacedItem {
  item: LaneTimelineItem;
  /** The shares of the window it covers, clipped to it; equal for a marker. */
  from: number;
  to: number;
  clippedStart: boolean;
  clippedEnd: boolean;
  row: number;
}

/**
 * The lane's items inside the window, in start order, each in the first row where it overlaps
 * nothing. Overlap is judged on the drawn size: a block is at least `minShare` of the window wide, a
 * marker `minShare` centred on its time.
 */
function placeItems(items: LaneTimelineItem[], start: number, end: number, minShare: number): { placed: PlacedItem[]; rows: number } {
  const span = end - start;
  const visible = items
    .filter((item) => (item.end === null ? item.start >= start && item.start <= end : item.end > start && item.start < end))
    .toSorted((a, b) => a.start - b.start || (a.end ?? a.start) - (b.end ?? b.start));
  const rowEnds: number[] = [];
  const placed = visible.map((item): PlacedItem => {
    const from = (Math.max(item.start, start) - start) / span;
    const to = item.end === null ? from : (Math.min(item.end, end) - start) / span;
    const [left, right] = item.end === null ? [from - minShare / 2, from + minShare / 2] : [from, Math.max(to, from + minShare)];
    let row = rowEnds.findIndex((rowEnd) => rowEnd <= left);
    if (row === -1) row = rowEnds.length;
    rowEnds[row] = right;
    return {
      item,
      from,
      to,
      clippedStart: item.start < start,
      clippedEnd: item.end !== null && item.end > end,
      row,
    };
  });
  return { placed, rows: Math.max(1, rowEnds.length) };
}

function defaultLink({ children, ...props }: LaneTimelineLinkProps) {
  return <a {...props}>{children}</a>;
}

type RenderLink = (props: LaneTimelineLinkProps) => ReactNode;

function laneHeight(rows: number): string {
  return toCssLength(LANE_PADDING * 2 + rows * ROW_HEIGHT - (ROW_HEIGHT - 24));
}

function ItemLink({
  placed,
  laneColor,
  renderLink,
}: {
  readonly placed: PlacedItem;
  readonly laneColor: string;
  readonly renderLink: RenderLink;
}) {
  const { item, from, to, clippedStart, clippedEnd, row } = placed;
  const marker = item.end === null;
  const name = (
    <span className="sr-only">
      {item.label}, {item.tooltip}
    </span>
  );
  return (
    <li
      data-marker={marker ? "" : undefined}
      style={{
        "--nl-lane": laneColor,
        "--nl-left": percent(from),
        "--nl-width": percent(to - from),
        "--nl-top": toCssLength(LANE_PADDING + row * ROW_HEIGHT),
        "--nl-fill": item.kind === "actual" && item.ongoing === true ? ONGOING_STRIPES : undefined,
      }}
      className={cn(
        "absolute top-(--nl-top) left-(--nl-left) flex h-6 focus-within:z-2 hover:z-2 *:min-w-0 *:flex-1",
        marker ? "w-1.5 -translate-x-1/2" : "w-(--nl-width) min-w-1.5",
      )}
    >
      <Tooltip content={item.tooltip}>
        {marker
          ? renderLink({
              href: item.href,
              className: "relative min-w-0 flex-1 rounded-badge no-underline focus-visible:shadow-focus",
              children: (
                <>
                  {name}
                  <span
                    aria-hidden="true"
                    className="absolute top-1 bottom-0 left-1/2 w-0.5 -translate-x-1/2 rounded-full bg-(--nl-lane)"
                  />
                  <span
                    aria-hidden="true"
                    className="absolute top-0.5 left-1/2 size-1.5 -translate-x-1/2 rotate-45 border border-solid border-(--nl-lane) bg-surface"
                  />
                </>
              ),
            })
          : renderLink({
              href: item.href,
              className: cn(
                "@container flex min-w-0 flex-1 items-center overflow-hidden rounded-badge border no-underline",
                "outline-offset-1 hover:outline-2 hover:outline-solid hover:outline-fg-1 focus-visible:shadow-focus",
                item.kind === "planned"
                  ? "border-dashed border-(--nl-lane) bg-(--nl-lane)/12 text-fg-1"
                  : item.ongoing === true
                    ? "border-solid border-info bg-info/20 bg-(image:--nl-fill) text-info-fg"
                    : actualTone[item.tone ?? "neutral"],
                clippedStart && "rounded-l-none border-l-0",
                (clippedEnd || (item.kind === "actual" && item.ongoing === true)) && "rounded-r-none border-r-0",
              ),
              children: (
                <>
                  {name}
                  {/* type-caption sets the size; the weight goes on the text, as the font shorthand would override it. */}
                  <span aria-hidden="true" className={cn(LABEL_WHEN_WIDE, "truncate px-1.5 type-caption")}>
                    <span className="font-medium">{item.label}</span>
                  </span>
                </>
              ),
            })}
      </Tooltip>
    </li>
  );
}

function Lane({
  lane,
  placed,
  rows,
  labelId,
  renderLink,
}: {
  readonly lane: LaneTimelineLane;
  readonly placed: PlacedItem[];
  readonly rows: number;
  readonly labelId: string;
  readonly renderLink: RenderLink;
}) {
  const laneColor = `var(--${lane.color})`;
  return (
    <ul
      // Tailwind's list-none drops the list role in Safari; it is named, so it stays a list.
      // oxlint-disable-next-line jsx-a11y/no-redundant-roles
      role="list"
      aria-label={typeof lane.label === "string" ? lane.label : undefined}
      aria-labelledby={typeof lane.label === "string" ? undefined : labelId}
      style={{ "--nl-lane-h": laneHeight(rows) }}
      className="relative m-0 h-(--nl-lane-h) list-none border-b border-solid border-border-subtle p-0"
    >
      {placed.map((entry) => (
        <ItemLink key={entry.item.id} placed={entry} laneColor={laneColor} renderLink={renderLink} />
      ))}
    </ul>
  );
}

/**
 * A horizontal chart of blocks on a time axis, one lane per series, like a schedule: planned
 * blocks dashed in the lane's colour, actual ones in their tone, markers (an item with no end) as a
 * pin. Overlapping items in a lane stack in rows. A line marks now, with the time before it shaded.
 * Each lane is a list of links, in time order, each showing its Tooltip on hover and focus.
 *
 * It knows nothing about time zones: the caller works out the `ticks` and their labels. Below 560px
 * the plot scrolls sideways, with the lane labels pinned, and starts scrolled to now. Pass
 * `renderLink` to use the router's link.
 *
 * @example
 * <LaneTimeline
 *   aria-label="Schedule"
 *   start={from} end={to} now={Date.now()}
 *   lanes={[{ id: "a", label: "Archive", color: "chart-2" }]}
 *   items={[{ id: "r1", laneId: "a", start, end, kind: "actual", tone: "success",
 *     label: "Photos", tooltip: "Photos · 02:00 – 03:41", href: "/runs/r1" }]}
 *   ticks={[{ at: midnight, label: "Tue 8", strength: "day" }]}
 * />
 */
export function LaneTimeline({
  start,
  end,
  now,
  lanes,
  items,
  ticks,
  hideLaneLabels = false,
  renderLink = defaultLink,
  "aria-label": ariaLabel,
  className,
}: LaneTimelineProps) {
  const idPrefix = useId();
  const scrollerRef = useRef<HTMLElement>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const [plotWidth, setPlotWidth] = useState(0);
  const span = Math.max(1, end - start);
  const nowShare = (now - start) / span;
  const nowInWindow = nowShare >= 0 && nowShare <= 1;
  const width = plotWidth > 0 ? plotWidth : MIN_PLOT_WIDTH;

  useLayoutEffect(() => {
    const plot = plotRef.current;
    if (!plot) return undefined;
    setPlotWidth(plot.clientWidth);
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => setPlotWidth(plot.clientWidth));
    observer.observe(plot);
    return () => observer.disconnect();
  }, []);

  // On mount, scroll a narrow chart so now is in view. jsdom has no layout: its widths are 0.
  useEffect(() => {
    const scroller = scrollerRef.current;
    const plot = plotRef.current;
    if (!scroller || !plot || !nowInWindow || scroller.scrollWidth <= scroller.clientWidth) return;
    // The plot's left edge inside the scrolled content; offsetLeft would count from the nearest positioned ancestor.
    const plotLeft = plot.getBoundingClientRect().left - scroller.getBoundingClientRect().left + scroller.scrollLeft;
    const target = plotLeft + nowShare * plot.offsetWidth - scroller.clientWidth / 2;
    scroller.scrollLeft = Math.max(0, Math.min(target, scroller.scrollWidth - scroller.clientWidth));
    // Only on mount: later refetches move now, and the user's own scrolling wins.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const minShare = MIN_BLOCK_WIDTH / width;
  const laneLayouts = lanes.map((lane) => ({
    lane,
    labelId: `${idPrefix}-lane-${lane.id}`,
    ...placeItems(
      items.filter((item) => item.laneId === lane.id),
      start,
      end,
      minShare,
    ),
  }));
  const visibleTicks = ticks.filter((tick) => tick.at >= start && tick.at <= end);
  const clearance = (NOW_TAG_CLEARANCE / width) * span;
  const endClearance = (END_CLEARANCE / width) * span;

  return (
    <figure ref={scrollerRef} aria-label={ariaLabel} className={cn("m-0 overflow-x-auto overscroll-x-contain type-body-sm", className)}>
      <div className="flex">
        {hideLaneLabels ? (
          laneLayouts.map(({ lane, labelId }) => (
            <span key={lane.id} id={labelId} className="sr-only">
              {lane.label}
            </span>
          ))
        ) : (
          <div className="sticky left-0 z-3 flex w-30 flex-none flex-col bg-surface">
            <div aria-hidden="true" className="h-7 border-b border-solid border-border" />
            {laneLayouts.map(({ lane, labelId, rows }) => (
              <div
                key={lane.id}
                style={{ "--nl-lane": `var(--${lane.color})`, "--nl-lane-h": laneHeight(rows) }}
                className="flex h-(--nl-lane-h) min-w-0 items-start gap-2 border-b border-solid border-border-subtle pt-2.25 pr-3 type-label text-fg-1"
              >
                <span aria-hidden="true" className="mt-1.25 size-2 flex-none rounded-full bg-(--nl-lane)" />
                <span id={labelId} className="min-w-0 truncate">
                  {lane.label}
                </span>
              </div>
            ))}
          </div>
        )}
        <div
          ref={plotRef}
          style={{ "--nl-now": percent(Math.min(1, Math.max(0, nowShare))) }}
          className="relative min-w-140 flex-1 overflow-hidden"
        >
          <div aria-hidden="true" className="relative h-7 border-b border-solid border-border">
            {visibleTicks.map((tick) => (
              <span
                key={tick.at}
                data-tick={tick.strength}
                style={{ "--nl-at": percent((tick.at - start) / span) }}
                className={cn(
                  "absolute bottom-0 left-(--nl-at) h-7 border-l border-solid pt-1.25 pl-1.25 whitespace-nowrap text-(length:--text-2xs) leading-tight text-(--chart-axis)",
                  tickMark[tick.strength],
                  tick.strength === "day" && "font-medium text-fg-1",
                  ((nowInWindow && Math.abs(tick.at - now) <= clearance) || end - tick.at < endClearance) && "invisible",
                )}
              >
                {tick.label}
              </span>
            ))}
            {nowInWindow && (
              <span
                data-now-tag=""
                className="absolute top-1 left-(--nl-now) z-2 -translate-x-1/2 rounded-badge bg-accent-fill px-1.5 py-1 font-mono text-(length:--text-2xs) leading-none font-medium whitespace-nowrap text-fg-on-accent"
              >
                Now
              </span>
            )}
          </div>
          <div className="relative">
            {nowShare > 0 && <div aria-hidden="true" data-past="" className="absolute inset-y-0 left-0 w-(--nl-now) bg-surface-sunken" />}
            {visibleTicks.map((tick) => (
              <div
                key={tick.at}
                aria-hidden="true"
                style={{ "--nl-at": percent((tick.at - start) / span) }}
                className={cn("absolute inset-y-0 left-(--nl-at) w-px", tickLine[tick.strength])}
              />
            ))}
            <div className="relative z-1">
              {laneLayouts.map(({ lane, labelId, placed, rows }) => (
                <Lane key={lane.id} lane={lane} placed={placed} rows={rows} labelId={labelId} renderLink={renderLink} />
              ))}
            </div>
          </div>
          {nowInWindow && (
            <div
              aria-hidden="true"
              data-now-line=""
              className="pointer-events-none absolute inset-y-0 left-(--nl-now) z-1 w-0.5 -translate-x-1/2 bg-accent"
            />
          )}
        </div>
      </div>
    </figure>
  );
}
