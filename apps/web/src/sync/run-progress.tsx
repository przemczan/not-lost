import type { RunSummary } from "@notlost/contracts";
import { DescriptionList, ProgressBar } from "@notlost/design-system";
import { formatSize, useNow } from "../disks/index.ts";
import { MISSING_VALUE } from "../ui/index.ts";
import { formatCount, formatElapsed, formatSpeed, runStepLabels } from "./sync-labels.ts";

/** The step a run is at: "Copying"; an em dash once it ended. */
export function runStepText(run: Pick<RunSummary, "step">): string {
  return run.step === null ? MISSING_VALUE : runStepLabels[run.step];
}

/**
 * The live numbers of a queued or running run: its step and, while copying, an indeterminate bar with the files
 * and data copied so far, files deleted, speed, elapsed time and the current file. There is no percentage: the
 * total isn't known until rsync ends.
 */
export function RunProgress({ run }: { readonly run: RunSummary }) {
  const progress = run.progress;
  const now = useNow(run.startedAt !== null && run.endedAt === null);
  const elapsed = run.startedAt === null ? MISSING_VALUE : formatElapsed(now - Date.parse(run.startedAt));

  return (
    <div className="flex flex-col gap-3">
      {run.step === "copying" && (
        <ProgressBar
          label="Copying"
          valueText={progress === null ? "Starting" : `${formatCount(progress.files, "file")} · ${formatSize(progress.bytes)} copied`}
        />
      )}
      <DescriptionList
        items={[
          { label: "Step", value: runStepText(run) },
          { label: "Elapsed", value: elapsed },
          ...(progress === null
            ? []
            : [
                { label: "Copied so far", value: `${formatCount(progress.files, "file")} · ${formatSize(progress.bytes)}` },
                { label: "Deleted", value: formatCount(progress.deleted, "file") },
                { label: "Speed", value: formatSpeed(progress.bytesPerSecond) },
                { label: "Current file", value: progress.currentFile ?? MISSING_VALUE, mono: true },
              ]),
        ]}
      />
    </div>
  );
}
