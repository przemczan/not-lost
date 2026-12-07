import type { DiskSummary } from "@notlost/contracts";
import { QuotaMeter } from "@notlost/design-system";
import { MISSING_VALUE } from "../ui/index.ts";
import { formatSize } from "./format-bytes.ts";

/** The pool's space as last read: a meter of used against size, or a dash when the disk was never read. */
export function DiskSpace({ disk }: { readonly disk: DiskSummary }) {
  const space = disk.state.space;
  if (space === null) return MISSING_VALUE;
  if (space.sizeBytes <= 0) return `${formatSize(space.allocatedBytes)} used`;
  return <QuotaMeter label="Space" usedBytes={space.allocatedBytes} limitBytes={space.sizeBytes} />;
}
