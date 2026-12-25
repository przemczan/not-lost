/**
 * Writes the brand's static files in src/brand from the logo's drawing (src/brand/mark.ts and
 * src/brand/wordmark.ts) and the tokens: the mark in light, dark and one colour, the favicon, the
 * lockups for use outside the app, and the PNG icons for the places that take no SVG.
 * The files are committed; run this again whenever the drawing, its tokens or the product name change.
 *
 *   node scripts/render-brand-icons.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import { MARK_CORNER_RADIUS, MARK_SHAPE, MARK_SQUARE_SIZE, MARK_VIEW_BOX } from "../src/brand/mark.ts";
import { PRODUCT_NAME } from "../src/brand/product-name.ts";
import { LOGO_VIEW_BOX, WORDMARK_SHAPES } from "../src/brand/wordmark.ts";
import { loadTokenSource, resolveValue } from "./token-source.ts";

const brand = new URL("../src/brand/", import.meta.url);

type Theme = "light" | "dark";

/** The colours the brand reads from the tokens, in one theme. */
interface BrandColours {
  readonly square: string;
  readonly accent: string;
  readonly text: string;
}

export function brandColours(theme: Theme): BrandColours {
  const source = loadTokenSource();
  return {
    square: resolveValue(source, "surface-sunken", theme),
    accent: resolveValue(source, "accent", theme),
    text: resolveValue(source, "fg-1", theme),
  };
}

/** Paints a shape in one colour, as a presentation attribute; the favicon paints by class instead. */
function colourPaint(colour: string): string {
  return `fill="${colour}"`;
}

function squareElement(paint: string): string {
  return `<rect width="${MARK_SQUARE_SIZE}" height="${MARK_SQUARE_SIZE}" rx="${MARK_CORNER_RADIUS}" ${paint} />`;
}

function pathElement(shape: string, paint: string): string {
  return `<path d="${shape}" ${paint} />`;
}

function svgDocument(viewBox: string, body: readonly string[]): string {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" role="img" aria-label="${PRODUCT_NAME}">`,
    ...body.map((line) => `  ${line}`),
    "</svg>",
    "",
  ].join("\n");
}

function markSvg(colours: BrandColours): string {
  return svgDocument(MARK_VIEW_BOX, [squareElement(colourPaint(colours.square)), pathElement(MARK_SHAPE, colourPaint(colours.accent))]);
}

/** The favicon follows the browser's colour scheme, since a favicon can't read the page's theme. */
function faviconSvg(light: BrandColours, dark: BrandColours): string {
  const rules = (colours: BrandColours): string[] => [`.square { fill: ${colours.square}; }`, `.mark { fill: ${colours.accent}; }`];
  return svgDocument(MARK_VIEW_BOX, [
    "<style>",
    ...rules(light).map((rule) => `  ${rule}`),
    "  @media (prefers-color-scheme: dark) {",
    ...rules(dark).map((rule) => `    ${rule}`),
    "  }",
    "</style>",
    squareElement('class="square"'),
    pathElement(MARK_SHAPE, 'class="mark"'),
  ]);
}

function lockupSvg(colours: BrandColours): string {
  return svgDocument(LOGO_VIEW_BOX, [
    squareElement(colourPaint(colours.square)),
    pathElement(MARK_SHAPE, colourPaint(colours.accent)),
    pathElement(WORDMARK_SHAPES.not, colourPaint(colours.accent)),
    pathElement(WORDMARK_SHAPES.lost, colourPaint(colours.text)),
  ]);
}

export interface BrandFile {
  /** Its name in src/brand. */
  readonly file: string;
  readonly contents: string;
}

/** The brand's SVG files, as this script writes them. */
export function brandSvgs(): BrandFile[] {
  const light = brandColours("light");
  const dark = brandColours("dark");
  return [
    { file: "logo-mark.svg", contents: markSvg(light) },
    { file: "logo-mark-dark.svg", contents: markSvg(dark) },
    { file: "logo-mark-mono.svg", contents: svgDocument(MARK_VIEW_BOX, [pathElement(MARK_SHAPE, colourPaint("currentColor"))]) },
    { file: "favicon.svg", contents: faviconSvg(light, dark) },
    { file: "logo-lockup.svg", contents: lockupSvg(light) },
    { file: "logo-lockup-dark.svg", contents: lockupSvg(dark) },
  ];
}

export interface BrandIcon {
  /** The SVG it is drawn from, in src/brand. */
  readonly source: string;
  /** The PNG it writes, in src/brand. */
  readonly output: string;
  /** Width and height, in px. */
  readonly size: number;
}

/**
 * Each fills the whole square behind the drawing with the mark's square colour: iOS rounds the
 * corners itself and shows transparent corners as black, and launchers mask the 512px icon.
 */
export const brandIcons: readonly BrandIcon[] = [
  { source: "logo-mark.svg", output: "apple-touch-icon.png", size: 180 },
  { source: "logo-mark.svg", output: "icon-512.png", size: 512 },
];

/** Draws one icon as PNG bytes. */
export function renderIcon(icon: BrandIcon, directory: URL = brand): Buffer {
  const svg = readFileSync(new URL(icon.source, directory), "utf8");
  const resvg = new Resvg(svg, { fitTo: { mode: "width", value: icon.size }, background: brandColours("light").square });
  return resvg.render().asPng();
}

function write(file: string, contents: string | Buffer): void {
  const target = new URL(file, brand);
  writeFileSync(target, contents);
  console.log(`wrote ${fileURLToPath(target)}`);
}

function main(): void {
  for (const { file, contents } of brandSvgs()) write(file, contents);
  for (const icon of brandIcons) write(icon.output, renderIcon(icon));
}

if (import.meta.main) {
  main();
}
