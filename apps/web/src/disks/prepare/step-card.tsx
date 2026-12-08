import type { PreparationStep } from "@notlost/contracts";
import { Button, Card, ProgressBar } from "@notlost/design-system";
import type * as React from "react";
import { stepLabels, steps } from "./prepare-labels.ts";

/** A step's Back out: what it leaves behind, and Cancel, or none when the step can't be backed out of. */
export interface BackOut {
  /** What Cancel leaves on the disk: "The disk stays wiped and empty." */
  readonly note: string;
  /** Null when the step has no Cancel, as after Start again once pools are created. */
  readonly onCancel: (() => void) | null;
  /** Cancel is busy, such as while it destroys the new pools. */
  readonly busy?: boolean;
}

/** Where a step stands in a flow other than Prepare's own, such as Add a mirror disk: its name and number. */
export interface StepPlace {
  readonly title: string;
  /** Counting from 1. */
  readonly number: number;
  readonly count: number;
}

export interface StepCardProps {
  /** One of Prepare's steps, or a step of another flow that shows Prepare's cards. */
  readonly step: PreparationStep | StepPlace;
  readonly backOut: BackOut;
  /** The step's own buttons, at the right of the foot. */
  readonly actions?: React.ReactNode;
  readonly children: React.ReactNode;
}

/** One step's card: its name and number, its content, and at its foot what Back out leaves behind, Cancel and its actions. */
export function StepCard({ step, backOut, actions, children }: StepCardProps) {
  const place = typeof step === "string" ? { title: stepLabels[step], number: steps.indexOf(step) + 1, count: steps.length } : step;
  return (
    <Card
      title={place.title}
      subtitle={`Step ${place.number} of ${place.count}`}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="m-0 type-body-sm text-fg-3">{backOut.note}</p>
          <div className="flex flex-wrap gap-2">
            {backOut.onCancel !== null && (
              <Button variant="secondary" loading={backOut.busy === true} onClick={backOut.onCancel}>
                Cancel
              </Button>
            )}
            {actions}
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-4">{children}</div>
    </Card>
  );
}

/** What the helper does while a step runs, under an indeterminate bar. */
export function Working({ label, lines }: { readonly label: string; readonly lines: readonly string[] }) {
  return (
    <div className="flex flex-col gap-2" aria-live="polite">
      <p className="m-0 type-label text-fg-1">{label}</p>
      <ProgressBar label={label} />
      {lines.length > 0 && (
        <ol className="m-0 flex list-decimal flex-col gap-0.5 pl-5 type-body-sm text-fg-2">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ol>
      )}
    </div>
  );
}
