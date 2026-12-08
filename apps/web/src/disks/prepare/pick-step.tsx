import type { PreparationCandidate } from "@notlost/contracts";
import { Button, EmptyState, RadioGroup, type RadioGroupOption } from "@notlost/design-system";
import { useState } from "react";
import { PageError } from "../../ui/index.ts";
import { formatSize } from "../format-bytes.ts";
import { blockLine, diskName, layoutLine } from "./prepare-labels.ts";
import { usePreparationCandidatesQuery } from "./prepare-queries.ts";
import { StepCard } from "./step-card.tsx";

function candidateOption(candidate: PreparationCandidate): RadioGroupOption {
  const details = [
    formatSize(candidate.sizeBytes),
    `Port ${candidate.busId}`,
    `Serial ${candidate.serial === "" ? "none" : candidate.serial}`,
    layoutLine(candidate.layout),
  ].join(" · ");
  return {
    value: candidate.busId,
    label: diskName(candidate),
    description: candidate.blocked === null ? details : `${blockLine(candidate.blocked)}. ${details}`,
    disabled: candidate.blocked !== null,
  };
}

export interface PickStepProps {
  readonly onPicked: (busId: string) => void;
  readonly onCancel: () => void;
}

/** Pick a disk: the USB disks that aren't added, each with what is on it; those that can't be picked disabled, with why. */
export function PickStep({ onPicked, onCancel }: PickStepProps) {
  const candidates = usePreparationCandidatesQuery(true);
  const [busId, setBusId] = useState<string | null>(null);
  const list = candidates.data?.candidates ?? [];
  const selected = list.find((candidate) => candidate.busId === busId && candidate.blocked === null);
  const nothing = candidates.isSuccess && list.length === 0;

  return (
    <StepCard
      step="pick"
      backOut={{ note: "Nothing has changed on any disk.", onCancel }}
      actions={
        <Button disabled={selected === undefined} onClick={() => selected !== undefined && onPicked(selected.busId)}>
          Continue
        </Button>
      }
    >
      {candidates.isPending && <p className="m-0 type-body text-fg-2">Looking for USB disks…</p>}
      {candidates.isError && (
        <PageError title="Couldn't list the USB disks" error={candidates.error} onRetry={() => void candidates.refetch()} />
      )}
      {nothing && (
        <EmptyState
          compact
          icon="hard-drive"
          title="No USB disk found"
          description="Plug the disk in and switch it on, then look again."
          action={
            <Button variant="secondary" size="sm" loading={candidates.isFetching} onClick={() => void candidates.refetch()}>
              Refresh
            </Button>
          }
        />
      )}
      {list.length > 0 && (
        <RadioGroup label="USB disks" name="prepare-disk" options={list.map(candidateOption)} value={busId ?? ""} onChange={setBusId} />
      )}
    </StepCard>
  );
}
