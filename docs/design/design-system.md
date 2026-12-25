# Design system

`packages/design-system` (`@notlost/design-system`) is NotLost's design
system: tokens, components, layouts, writing rules and the lint rules that
enforce them. Its own README is the reference for using it.

## Where it came from

It is a copy of not-unreachable's `packages/design-system` at commit
[`cfaf7b9`](https://github.com/przemczan/not-unreachable/tree/cfaf7b9512fa4b39c488a6eadaecf4ece3f22aea/packages/design-system)
(2 December 2026), with `packages/tsconfig` beside it. NotLost uses the same UI,
so the tokens, components, layouts, writing rules and lint rules are unchanged.
How the package is built, how tokens reach Tailwind and what each lint rule
enforces are described in not-unreachable's
[design-system.md](https://github.com/przemczan/not-unreachable/blob/cfaf7b9512fa4b39c488a6eadaecf4ece3f22aea/docs/design/design-system.md);
section names quoted in the package's comments ("Enforcement", "Tokens →
Tailwind") point there. not-unreachable's design system itself came from
NotNullSoft's.

## What is renamed

| In not-unreachable | In NotLost |
|---|---|
| `@not-unreachable/design-system`, `@not-unreachable/tsconfig`, the `@not-unreachable/source` export condition | `@notlost/design-system`, `@notlost/tsconfig`, `@notlost/source` |
| `PRODUCT_NAME = "NotUnreachable"`, the name in the README, `tokens.json`, TSDoc examples and tests | `PRODUCT_NAME = "NotLost"` |
| `nu-` prefixes: the oxlint plugin `nu-design-system`, `@keyframes nu-spin`, the `nu-theme` localStorage key and the `--nu-*` component custom properties | `nl-`: `nl-design-system`, `nl-spin`, `nl-theme`, `--nl-*` |
| The "nu" mark in `src/brand/mark.ts` and every static brand file | NotLost's own mark (below), with the files generated again |
| `src/brand/NOTICE.md` | Rewritten for NotLost's mark and the repository's GPL-3.0 licence |

Nothing was removed from the package.

**Check that nothing is left.** `scripts/check-brand.ts`, the second step of
`pnpm lint`, fails if this case-insensitive pattern matches the contents or the
name of any file git tracks or would track under `apps/`, `packages/` or
`nas-sync/` (binary files by name only):

```
notnullsoft|not[-_ ]null[-_ ]soft|\bnns[-_]|nnsoft|notunreachable|not[-_ ]unreachable|\bnu[-_]
```

`docs/design/` is excluded: it has to name the sources.

## NotLost's name and mark

- **Name:** "NotLost", one word, capital N and L, in copy and in `<title>`.
  The logo writes it in lowercase lettering, "not" in `--accent` and "lost" in
  `--fg-1`, drawn as outlines from `src/brand/wordmark.ts`, not as live text;
  screen readers still hear "NotLost".
- **Mark: the shelf.** Two drives lying one above the other on a shelf shaped
  like an "L". It is drawn as filled shapes, not a stroked route, so it stays
  apart from not-unreachable's "nu" route mark. `--accent` on a rounded square of
  `--surface-sunken`, a 32-unit grid: a 21.5-unit drawing with a 3.5-unit shelf
  with round ends, two drives of 15 by 6.25 units with 2.25-unit corner radii and
  a round hole each, 2.5 units between the drives and 3 between them and the
  shelf. The favicon draws the same mark. `scripts/contrast.test.ts` checks the
  accent against the square and the backgrounds.

## Regenerating

Run these in `packages/design-system` (or with
`pnpm --filter @notlost/design-system`):

- `pnpm tokens` writes `src/tokens.css`, `src/theme.css` and the README's token
  reference from `tokens/tokens.json`; `pnpm tokens:check` fails when they are
  out of date. After a change to `theme.css`, update its snapshot with
  `pnpm test -u` from the root.
- `pnpm brand-icons` writes every static file in `src/brand/` (the mark in
  light, dark and mono, the favicon, the lockups and the PNG icons) from
  `mark.ts`, `wordmark.ts`, the tokens and `PRODUCT_NAME`. Run it whenever one
  of them changes, and commit the files.
