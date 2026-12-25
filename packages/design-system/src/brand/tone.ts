/**
 * The brand's colour treatments.
 * - `auto` follows the page's theme;
 * - `light` / `dark` keep the light or dark theme's colours, whatever the page's theme;
 * - `mono-ink` / `mono-white` draw everything in one colour, ink or white, with no square behind the mark.
 */
export type BrandTone = "auto" | "light" | "dark" | "mono-ink" | "mono-white";

export interface ToneClasses {
  /** The theme the brand's colours are read from, set as `data-theme` on its root; none for `auto`. */
  readonly theme: "light" | "dark" | undefined;
  /** The square behind the mark; none for the mono tones, which draw no square. */
  readonly square: string | undefined;
  readonly mark: string;
  /** The "not" part of the name. */
  readonly not: string;
  /** The "lost" part of the name. */
  readonly lost: string;
}

const brandColours = { square: "fill-surface-sunken", mark: "fill-accent", not: "fill-accent", lost: "fill-fg-1" } as const;
const inkOnly = { square: undefined, mark: "fill-fg-1", not: "fill-fg-1", lost: "fill-fg-1" } as const;
const whiteOnly = { square: undefined, mark: "fill-fg-inverse", not: "fill-fg-inverse", lost: "fill-fg-inverse" } as const;

const tones: Record<BrandTone, ToneClasses> = {
  auto: { theme: undefined, ...brandColours },
  light: { theme: "light", ...brandColours },
  dark: { theme: "dark", ...brandColours },
  "mono-ink": { theme: "light", ...inkOnly },
  "mono-white": { theme: "light", ...whiteOnly },
};

/** The classes and theme of a tone; an unknown tone falls back to `auto`. */
export function toneClasses(tone: BrandTone): ToneClasses {
  return tones[tone] ?? tones.auto;
}
