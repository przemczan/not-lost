import { useState } from "react";
import type { AskDialogAction } from "../disks/index.ts";

/**
 * The "End browsing and …?" ask of a dataset change, as the sleep dialog asks it: a write calls `open` instead of
 * sending while the Pool is known to be browsed, and on a `browse-open` refusal; `actionFor` gives the AskDialog its
 * answer, where agreeing sends with `endBrowsing`.
 */
export function useEndBrowsingAsk() {
  const [asking, setAsking] = useState(false);
  const close = () => setAsking(false);
  return {
    asking,
    open: () => setAsking(true),
    close,
    actionFor: (onAgree: () => void, pending: boolean): AskDialogAction => ({
      ask: asking ? "browse-open" : null,
      confirm: onAgree,
      cancel: close,
      write: { isPending: pending },
    }),
  };
}
