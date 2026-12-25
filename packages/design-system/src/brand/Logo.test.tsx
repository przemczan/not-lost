import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Logo } from "./Logo.tsx";
import { MARK_SHAPE } from "./mark.ts";
import { Wordmark } from "./Wordmark.tsx";
import { WORDMARK_SHAPES } from "./wordmark.ts";

/** The drawn shapes' outlines, in order. */
function outlines(container: Element): (string | null)[] {
  return [...container.querySelectorAll("path")].map((path) => path.getAttribute("d"));
}

/** The drawn shapes' colour classes, in order. */
function colours(container: Element): (string | null)[] {
  return [...container.querySelectorAll("path")].map((path) => path.getAttribute("class"));
}

describe("Logo", () => {
  it("draws the mark and the two-part name as one image named NotLost", () => {
    const { container } = render(<Logo />);
    const logo = screen.getByRole("img", { name: "NotLost" });

    expect(container.querySelectorAll("svg")).toHaveLength(1);
    expect(logo.getAttribute("viewBox")).toBe("0 0 124.22 32");
    expect(outlines(container)).toEqual([MARK_SHAPE, WORDMARK_SHAPES.not, WORDMARK_SHAPES.lost]);
    expect(container.textContent).toBe("");
  });

  it("draws only the mark, named NotLost, with variant mark", () => {
    const { container } = render(<Logo variant="mark" />);

    expect(screen.getByRole("img", { name: "NotLost" }).getAttribute("viewBox")).toBe("0 0 32 32");
    expect(outlines(container)).toEqual([MARK_SHAPE]);
  });

  it.each(["horizontal", "mark"] as const)("%s: has no raw colour or <style>", (variant) => {
    const { container } = render(<Logo variant={variant} />);

    expect(container.querySelector("style, [fill]")).toBeNull();
    expect(container.innerHTML).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i);
  });

  it("is as high as the size prop, with the square's corners on the drawing's grid", () => {
    const { container } = render(<Logo size={32} />);

    expect(screen.getByRole("img").style.getPropertyValue("--nl-logo-size")).toBe("32px");
    expect(container.querySelector("rect")?.getAttribute("rx")).toBe("6");
  });

  it.each([
    ["auto", null],
    ["light", "light"],
    ["dark", "dark"],
  ] as const)('tone %s: the mark and "not" in the accent colour, "lost" in the text colour, on the square', (tone, theme) => {
    const { container } = render(<Logo tone={tone} />);

    expect(screen.getByRole("img").getAttribute("data-theme")).toBe(theme);
    expect(container.querySelector("rect")?.getAttribute("class")).toBe("fill-surface-sunken");
    expect(colours(container)).toEqual(["fill-accent", "fill-accent", "fill-fg-1"]);
  });

  it.each([
    ["mono-ink", "fill-fg-1"],
    ["mono-white", "fill-fg-inverse"],
  ] as const)("tone %s: the whole logo in one colour, with no square", (tone, colour) => {
    const { container } = render(<Logo tone={tone} />);

    expect(screen.getByRole("img").getAttribute("data-theme")).toBe("light");
    expect(container.querySelector("rect")).toBeNull();
    expect(colours(container)).toEqual([colour, colour, colour]);
  });
});

describe("Wordmark", () => {
  it("draws the two-colour name alone, as an image named NotLost", () => {
    const { container } = render(<Wordmark size={18} />);
    const name = screen.getByRole("img", { name: "NotLost" });

    expect(name.getAttribute("viewBox")).toBe("37.89 5.13 86.33 20.63");
    expect(name.style.getPropertyValue("--nl-wordmark-size")).toBe("18px");
    expect(outlines(container)).toEqual([WORDMARK_SHAPES.not, WORDMARK_SHAPES.lost]);
    expect(colours(container)).toEqual(["fill-accent", "fill-fg-1"]);
  });

  it("draws the name in one colour with a mono tone", () => {
    const { container } = render(<Wordmark tone="mono-white" />);

    expect(colours(container)).toEqual(["fill-fg-inverse", "fill-fg-inverse"]);
  });
});
