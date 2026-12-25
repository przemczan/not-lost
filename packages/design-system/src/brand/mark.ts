/**
 * NotLost's mark: "the keep", a solid "L" that holds a square block in its corner, so what is kept
 * stays in place. Filled shapes, in the accent colour on a rounded square. Drawn on a 32-unit grid;
 * `<Logo />` and the static files in this folder (written by scripts/render-brand-icons.ts) all
 * draw it from here.
 */
export const MARK_VIEW_BOX = "0 0 32 32";

/** The side of the mark's square, on the 32-unit grid. */
export const MARK_SQUARE_SIZE = 32;

/** The square's corner radius on the 32-unit grid. */
export const MARK_CORNER_RADIUS = 6;

/** The mark's outline: two filled subpaths, the "L" holder then the block it holds. */
export const MARK_SHAPE =
  "M9 7h1.5a2 2 0 0 1 2 2v9a1.5 1.5 0 0 0 1.5 1.5H23a2 2 0 0 1 2 2V23a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z" +
  "M17.5 7H23a2 2 0 0 1 2 2v5.5a2 2 0 0 1-2 2h-5.5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z";
