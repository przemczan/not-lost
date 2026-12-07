/**
 * NotLost's mark: "the keep", a solid "L" that holds a square block in its corner, so what is kept
 * stays in place. Filled shapes, in the accent colour on a rounded square. Drawn on a 32-unit grid;
 * `<Logo />` and the static files in this folder (written by scripts/render-brand-icons.ts) all
 * draw it from here.
 */
export interface MarkCut {
  /** The mark's outline: two filled subpaths, the "L" holder then the block it holds. */
  readonly shape: string;
}

export const MARK_VIEW_BOX = "0 0 32 32";

/** The square's corner radius on the 32-unit grid: radius-control (6px) at 32px. */
export const MARK_CORNER_RADIUS = 6;

/** The mark as screens and the lockup show it, 20px and up: an 18-unit drawing, 3 units between the parts. */
export const markCut: MarkCut = {
  shape:
    "M9 7h1.5a2 2 0 0 1 2 2v9a1.5 1.5 0 0 0 1.5 1.5H23a2 2 0 0 1 2 2V23a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z" +
    "M17.5 7H23a2 2 0 0 1 2 2v5.5a2 2 0 0 1-2 2h-5.5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z",
};

/** The favicon's cut: a larger 20-unit drawing with thicker arms, so the parts read at 16px. */
export const faviconCut: MarkCut = {
  shape:
    "M8 6h2a2 2 0 0 1 2 2v10.5a1.5 1.5 0 0 0 1.5 1.5H24a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z" +
    "M17 6h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z",
};
