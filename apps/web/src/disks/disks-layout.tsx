import { Outlet } from "react-router";
import { DiskConnectionContext } from "./disk-queries.ts";
import { useDiskEvents } from "./use-disk-events.ts";

/** Every disk screen: it opens the live stream once and the screens below read the cache it fills. */
export function DisksLayout() {
  const connection = useDiskEvents();
  return (
    <DiskConnectionContext value={connection}>
      <Outlet />
    </DiskConnectionContext>
  );
}
