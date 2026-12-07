import type { ReactNode } from "react";

/** A chart series token, `--chart-1` … `--chart-6`. */
export type ChartColor = "chart-1" | "chart-2" | "chart-3" | "chart-4" | "chart-5" | "chart-6";

export type LaneTimelineTone = "success" | "danger" | "warning" | "info" | "neutral";

export interface LaneTimelineLane {
  id: string;
  label: ReactNode;
  color: ChartColor;
}

export interface LaneTimelineItem {
  id: string;
  laneId: string;
  /** Epoch ms. */
  start: number;
  /** Epoch ms; null draws a marker (a pin) at `start` instead of a block. */
  end: number | null;
  /** `planned`: dashed in the lane's colour. `actual`: solid-bordered in its `tone`. */
  kind: "planned" | "actual";
  /** Actual items only; neutral when left out. */
  tone?: LaneTimelineTone;
  /** A striped fill for an item still going on. */
  ongoing?: boolean;
  /** Shown inside the block when it fits, and the start of its accessible name. */
  label: string;
  /** Shown on hover and focus. */
  tooltip: ReactNode;
  href: string;
}

export interface LaneTimelineTick {
  /** Epoch ms. */
  at: number;
  label?: ReactNode;
  strength: "minor" | "major" | "day";
}

/** What `renderLink` gets for an item: spread it on the router's link. */
export interface LaneTimelineLinkProps {
  href: string;
  className: string;
  children: ReactNode;
}

export interface LaneTimelineProps {
  /** Epoch ms. */
  start: number;
  /** Epoch ms. */
  end: number;
  /** Epoch ms; the now line. */
  now: number;
  lanes: LaneTimelineLane[];
  items: LaneTimelineItem[];
  ticks: LaneTimelineTick[];
  /** For a single lane, where its label would repeat the page's subject. */
  hideLaneLabels?: boolean;
  /**
   * Renders an item's link with the app's router link instead of a plain `<a>`; spread the props it
   * gets (map `href` to the router's prop).
   */
  renderLink?: (props: LaneTimelineLinkProps) => ReactNode;
  "aria-label": string;
  className?: string;
}
