# Brand: notice

## The logo

NotLost's logo is an original work made for NotLost: a lowercase "nl" drawn as
one unbroken route, the "n" arch flowing into the tall "l" stem, which ends at a
node, in the accent colour on a rounded square. No icon set, typeface glyph or
other logo was drawn from. It is part of this repository and is covered by the
repository's licence, the GNU General Public License version 3 (`LICENSE` at the
repository's root).

Its drawing lives in `mark.ts`. `<Logo />` draws it inline, and
`scripts/render-brand-icons.ts` (`pnpm brand-icons`) writes every static file in
this folder from it: `logo-mark.svg`, `logo-mark-dark.svg`, `logo-mark-mono.svg`,
`favicon.svg`, `logo-lockup.svg`, `logo-lockup-dark.svg`, `apple-touch-icon.png`
and `icon-512.png`.

## The name in the lockups

In `logo-lockup.svg` and `logo-lockup-dark.svg`, the name "NotLost" is
drawn as outlines of Geist SemiBold, taken from `../fonts/Geist-Variable.woff2`.
Geist is Copyright 2026 The Geist Project Authors (the vercel/geist-font
project) and is used under the SIL Open Font License, Version 1.1. The licence's
full text is in `../fonts/OFL.txt`.

In the app, the name is live text in Geist (`<Wordmark />`), not outlines.
