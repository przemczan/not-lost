import { cn, toCssLength } from "../lib/index.ts";
import { MARK_CORNER_RADIUS, MARK_SHAPE, MARK_SQUARE_SIZE, MARK_VIEW_BOX } from "./mark.ts";
import { PRODUCT_NAME } from "./product-name.ts";
import { toneClasses, type BrandTone } from "./tone.ts";
import { WordmarkShapes } from "./Wordmark.tsx";
import { LOGO_VIEW_BOX } from "./wordmark.ts";

export interface LogoProps {
  /**
   * `horizontal`: the mark and the name; `mark`: the mark alone, for the collapsed sidebar.
   * @defaultValue "horizontal"
   */
  variant?: "horizontal" | "mark";
  /**
   * `auto` follows the theme (accent mark and "not", `fg-1` "lost"); `light` / `dark` keep that
   * theme's colours; `mono-ink` / `mono-white` draw it in one colour, with no square.
   * @defaultValue "auto"
   */
  tone?: BrandTone;
  /**
   * The logo's height (the mark's side), in px.
   * @defaultValue 24
   */
  size?: number;
  className?: string;
}

/**
 * NotLost's logo: the mark and the name, or the mark alone, as one image named "NotLost". It is the
 * only way screens show the brand. The same drawing as the static files in this folder, inline so
 * it takes the theme's colours.
 *
 * @example
 * <Logo />
 * <Logo variant="mark" size={28} />
 */
export function Logo({ variant = "horizontal", tone = "auto", size = 24, className }: LogoProps) {
  const classes = toneClasses(tone);
  return (
    <svg
      viewBox={variant === "mark" ? MARK_VIEW_BOX : LOGO_VIEW_BOX}
      role="img"
      aria-label={PRODUCT_NAME}
      focusable="false"
      data-theme={classes.theme}
      style={{ "--nl-logo-size": toCssLength(size) }}
      className={cn("inline-block h-(--nl-logo-size) w-auto flex-none", className)}
    >
      {classes.square !== undefined && (
        <rect width={MARK_SQUARE_SIZE} height={MARK_SQUARE_SIZE} rx={MARK_CORNER_RADIUS} className={classes.square} />
      )}
      <path d={MARK_SHAPE} className={classes.mark} />
      {variant === "horizontal" && <WordmarkShapes classes={classes} />}
    </svg>
  );
}
