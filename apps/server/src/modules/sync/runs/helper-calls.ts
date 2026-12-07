import { HelperError, HelperUnavailable, type HelperClient } from "../../../helper/index.ts";
import { SyncError } from "../types.ts";

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Asks the helper to stop a copy. A run that already ended is fine: its result says how it ended. */
export async function cancelCopy(helper: HelperClient, handle: string): Promise<void> {
  try {
    await helper.call("rsync.cancel", { handle });
  } catch (error) {
    if (error instanceof HelperError && error.code === "NotFound") return;
    if (error instanceof HelperUnavailable) {
      throw new SyncError("helper-unavailable", "The helper cannot be reached, so the copy goes on.", undefined, { cause: error });
    }
    throw error;
  }
}

/** Unmounts the run's share. Returns why it failed, or null: a failed unmount never fails a run. */
export async function unmountShare(helper: HelperClient, mountId: string): Promise<string | null> {
  try {
    await helper.call("smb.unmount", { mountId });
    return null;
  } catch (error) {
    return messageOf(error);
  }
}
