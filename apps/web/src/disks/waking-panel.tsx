import type { DiskProgress } from "@notlost/contracts";
import { ProgressBar } from "@notlost/design-system";
import { wakeStepLabels, wakeSteps } from "./disk-labels.ts";
import { StepList } from "./step-list.tsx";
import { useNow } from "./use-now.ts";

/** A wake under way: the time it has taken of its limit, and its steps. Nothing while the disk isn't waking. */
export function WakingPanel({ progress }: { readonly progress: DiskProgress | null }) {
  const now = useNow(progress?.kind === "waking");
  if (progress?.kind !== "waking") return null;
  const elapsed = Math.min(Math.max(0, now - Date.parse(progress.startedAt)), progress.limitMs);
  const text = `${Math.floor(elapsed / 1000)} s of ${Math.round(progress.limitMs / 1000)} s`;
  return (
    <div className="flex flex-col gap-3">
      <ProgressBar label="Waking the disk" valueText={text} />
      {/* The bar's valueText already says it to screen readers. */}
      <p className="m-0 type-body-sm text-fg-3" aria-hidden="true">
        {text}
      </p>
      <StepList label="Waking the disk" steps={wakeSteps.map((key) => ({ key, label: wakeStepLabels[key] }))} current={progress.step} />
    </div>
  );
}
