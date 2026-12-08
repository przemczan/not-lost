import type { PreparationCandidate } from "@notlost/contracts";
import { Button, EmptyState, RadioGroup, type RadioGroupOption } from "@notlost/design-system";
import { useState } from "react";
import { PageError } from "../../ui/index.ts";
import { formatSize } from "../format-bytes.ts";
import { blockLine, diskName, layoutLine } from "./prepare-labels.ts";
import { usePreparationCandidatesQuery } from "./prepare-queries.ts";
import { StepCard, type StepPlace } from "./step-card.tsx";

/** A disk Pick offers: Prepare's candidate, or Add a mirror disk's, disabled as too small for the pool. */
export type PickCandidate = PreparationCandidate & { readonly tooSmall?: boolean };

/** Why a disk can't be picked, or null when it can. */
function whyNot(candidate: PickCandidate, tooSmallLine: string): string | null {
  if (candidate.blocked !== null) return blockLine(candidate.blocked);
  return candidate.tooSmall === true ? tooSmallLine : null;
}

function candidateOption(candidate: PickCandidate, tooSmallLine: string): RadioGroupOption {
  const details = [
    formatSize(candidate.sizeBytes),
    `Port ${candidate.busId}`,
    `Serial ${candidate.serial === "" ? "none" : candidate.serial}`,
    layoutLine(candidate.layout),
  ].join(" · ");
  const why = whyNot(candidate, tooSmallLine);
  return {
    value: candidate.busId,
    label: diskName(candidate),
    // The reason on a line of its own, apart from the disk's facts.
    description:
      why === null ? (
        details
      ) : (
        <>
          <span className="block text-fg-2">{why}</span>
          <span className="block">{details}</span>
        </>
      ),
    disabled: why !== null,
  };
}

/** The disks another flow read for Pick, as Add a mirror disk reads them with the flow. */
export interface OfferedDisks {
  readonly candidates: readonly PickCandidate[];
  /** Why a `tooSmall` disk is disabled: "Smaller than the pool (2.0 TB)". */
  readonly tooSmallLine: string;
  readonly refresh: () => void;
  readonly refreshing: boolean;
}

export interface PickStepProps {
  readonly onPicked: (busId: string) => void;
  readonly onCancel: () => void;
  /** The step's name and number in another flow; Prepare's own when left out. */
  readonly place?: StepPlace;
  /** The disks to offer when another flow read them; Prepare lists its own when left out. */
  readonly offered?: OfferedDisks;
}

/** Pick a disk: the USB disks that aren't added, each with what is on it; those that can't be picked disabled, with why. */
export function PickStep({ onPicked, onCancel, place, offered }: PickStepProps) {
  const candidates = usePreparationCandidatesQuery(offered === undefined);
  const [busId, setBusId] = useState<string | null>(null);
  const tooSmallLine = offered?.tooSmallLine ?? "";
  const list: readonly PickCandidate[] = offered?.candidates ?? candidates.data?.candidates ?? [];
  const selected = list.find((candidate) => candidate.busId === busId && whyNot(candidate, tooSmallLine) === null);
  const nothing = (offered !== undefined || candidates.isSuccess) && list.length === 0;
  const refresh = offered?.refresh ?? (() => void candidates.refetch());
  const refreshing = offered?.refreshing ?? candidates.isFetching;

  return (
    <StepCard
      step={place ?? "pick"}
      backOut={{ note: "Nothing has changed on any disk.", onCancel }}
      actions={
        <Button disabled={selected === undefined} onClick={() => selected !== undefined && onPicked(selected.busId)}>
          Continue
        </Button>
      }
    >
      {offered === undefined && candidates.isPending && <p className="m-0 type-body text-fg-2">Looking for USB disks…</p>}
      {offered === undefined && candidates.isError && (
        <PageError title="Couldn't list the USB disks" error={candidates.error} onRetry={() => void candidates.refetch()} />
      )}
      {nothing && (
        <EmptyState
          compact
          icon="hard-drive"
          title="No USB disk found"
          description="Plug the disk in and switch it on, then look again."
          action={
            <Button variant="secondary" size="sm" loading={refreshing} onClick={refresh}>
              Refresh
            </Button>
          }
        />
      )}
      {list.length > 0 && (
        <RadioGroup
          label="USB disks"
          name="prepare-disk"
          options={list.map((candidate) => candidateOption(candidate, tooSmallLine))}
          value={busId ?? ""}
          onChange={setBusId}
        />
      )}
    </StepCard>
  );
}
