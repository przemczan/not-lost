/**
 * NotLost's mark: "the shelf", two drives lying one above the other on a shelf shaped like an "L".
 * Filled shapes, in the accent colour on a rounded square. Drawn on a 32-unit grid;
 * `<Logo />` and the static files in this folder (written by scripts/render-brand-icons.ts) all
 * draw it from here.
 */
export const MARK_VIEW_BOX = "0 0 32 32";

/** The side of the mark's square, on the 32-unit grid. */
export const MARK_SQUARE_SIZE = 32;

/** The square's corner radius on the 32-unit grid. */
export const MARK_CORNER_RADIUS = 6;

/**
 * The mark's outline: the "L" shelf, then the upper and the lower drive, each with a round hole. The
 * supplied logo strokes the shelf (3.5 units, round ends); here it is that stroke's exact outline, so
 * the whole mark is one filled shape. The holes run against their drive's direction, which keeps
 * them open under the default fill rule.
 */
export const MARK_SHAPE =
  "M5.25 7a1.75 1.75 0 0 1 3.5 0v13a3.25 3.25 0 0 0 3.25 3.25h13a1.75 1.75 0 0 1 0 3.5h-13a6.75 6.75 0 0 1 -6.75 -6.75Z" +
  "M14 5.25h10.5a2.25 2.25 0 0 1 2.25 2.25v1.75a2.25 2.25 0 0 1 -2.25 2.25h-10.5a2.25 2.25 0 0 1 -2.25 -2.25v-1.75a2.25 2.25 0 0 1 2.25 -2.25Z" +
  "M23 6.975a1.4 1.4 0 1 0 0 2.8a1.4 1.4 0 0 0 0 -2.8Z" +
  "M14 14h10.5a2.25 2.25 0 0 1 2.25 2.25v1.75a2.25 2.25 0 0 1 -2.25 2.25h-10.5a2.25 2.25 0 0 1 -2.25 -2.25v-1.75a2.25 2.25 0 0 1 2.25 -2.25Z" +
  "M23 15.725a1.4 1.4 0 1 0 0 2.8a1.4 1.4 0 0 0 0 -2.8Z";
