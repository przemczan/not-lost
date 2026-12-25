# Brand: notice

## The logo

NotLost's logo is its mark beside its name. The mark is an original work made
for NotLost: "the keep", a solid "L" that holds a square block in its corner, in
the accent colour on a rounded square. No icon set, typeface glyph or other logo
was drawn from. It is part of this repository and is covered by the repository's
licence, the GNU General Public License version 3 (`LICENSE` at the repository's
root).

The mark's drawing lives in `mark.ts`, the name's in `wordmark.ts`. `<Logo />`
draws them inline, and `scripts/render-brand-icons.ts` (`pnpm brand-icons`)
writes every static file in this folder from them: `logo-mark.svg`,
`logo-mark-dark.svg`, `logo-mark-mono.svg`, `favicon.svg`, `logo-lockup.svg`,
`logo-lockup-dark.svg`, `apple-touch-icon.png` and `icon-512.png`.

## The name in the logo

The logo writes the name in lowercase, "not" in the accent colour and "lost" in
the text colour. Its lettering was supplied with the logo as finished outlines,
which `wordmark.ts` copies exactly. No font file is needed to draw it, in the
app or in the static files.
