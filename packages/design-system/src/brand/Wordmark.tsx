import { cn, toCssLength } from "../lib/index.ts";
import { PRODUCT_NAME } from "./product-name.ts";
import { toneClasses, type BrandTone, type ToneClasses } from "./tone.ts";
import { WORDMARK_SHAPES, WORDMARK_VIEW_BOX } from "./wordmark.ts";

export interface WordmarkProps {
  /**
   * `auto` follows the theme; `light` / `dark` keep that theme's colours; `mono-ink` / `mono-white`
   * are one colour.
   * @defaultValue "auto"
   */
  tone?: BrandTone;
  /**
   * The drawing's height, in px.
   * @defaultValue 16
   */
  size?: number;
  className?: string;
}

/** The name's two parts, for an SVG on the logo's grid (see wordmark.ts). */
export function WordmarkShapes({ classes }: { readonly classes: ToneClasses }) {
  return (
    <>
      <path d={WORDMARK_SHAPES.not} className={classes.not} />
      <path d={WORDMARK_SHAPES.lost} className={classes.lost} />
    </>
  );
}

/**
 * The name alone, in the logo's lettering: "not" in the accent colour, "lost" in `fg-1`. An image
 * named "NotLost". No screen uses it alone: they show it through `<Logo />`. Use it only where the
 * mark would repeat a nearby one.
 *
 * @example <Wordmark size={18} />
 */
export function Wordmark({ tone = "auto", size = 16, className }: WordmarkProps) {
  const classes = toneClasses(tone);
  return (
    <svg
      viewBox={WORDMARK_VIEW_BOX}
      role="img"
      aria-label={PRODUCT_NAME}
      focusable="false"
      data-theme={classes.theme}
      style={{ "--nl-wordmark-size": toCssLength(size) }}
      className={cn("inline-block h-(--nl-wordmark-size) w-auto flex-none", className)}
    >
      <WordmarkShapes classes={classes} />
    </svg>
  );
}
