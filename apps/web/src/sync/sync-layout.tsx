import { Outlet } from "react-router";
import { SyncConnectionContext } from "./sync-queries.ts";
import { useRunsEvents } from "./use-runs-events.ts";

/** Every sync screen: it opens the runs stream once and the screens below read the cache it fills. */
export function SyncLayout() {
  const connection = useRunsEvents();
  return (
    <SyncConnectionContext value={connection}>
      <Outlet />
    </SyncConnectionContext>
  );
}
