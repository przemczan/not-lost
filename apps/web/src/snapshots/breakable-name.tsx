import { Fragment } from "react";

/**
 * A snapshot's name or a `dataset@name`, allowed to wrap only between its parts (after `/`, `@` and `_`), so a long
 * Other name such as `autosnap_2026-12-01_00:00:01_monthly` wraps between its parts, never in the middle of one.
 */
export function BreakableName({ text }: { readonly text: string }) {
  return text.split(/(?<=[/@_])/).map((part, index) => (
    // The parts of one name never reorder, so their place is their key.
    <Fragment key={index}>
      {index > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}
