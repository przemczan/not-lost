import { useEffect, useState } from "react";

/** True from now until `pausedUntil` (an ISO time), then false again by itself. */
export function usePauseActive(pausedUntil: string | null): boolean {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (pausedUntil === null) return undefined;
    // Also when the pause has ended already: the clock the render read may be older than the pause's end.
    const remaining = Math.max(Date.parse(pausedUntil) - Date.now(), 0);
    const timer = setTimeout(() => setNow(Date.now()), remaining);
    return () => clearTimeout(timer);
  }, [pausedUntil]);

  return pausedUntil !== null && Date.parse(pausedUntil) > now;
}
