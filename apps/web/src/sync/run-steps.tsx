import type { RunDetail, RunStep, RunStepRecord } from "@notlost/contracts";
import { Timeline, type IconName, type TimelineItem } from "@notlost/design-system";
import { formatTime } from "../ui/index.ts";
import { formatDuration, runStepLabels } from "./sync-labels.ts";

export type StepState = "done" | "active" | "failed" | "cancelled" | "warning" | "pending" | "not-run";

const stepStateLabels: Record<StepState, string> = {
  done: "Done",
  active: "In progress",
  failed: "Failed",
  cancelled: "Cancelled",
  warning: "Done with a warning",
  pending: "Waiting",
  "not-run": "Didn't run",
};

const stepStateLooks: Record<StepState, { icon: IconName; tone: NonNullable<TimelineItem["tone"]> }> = {
  done: { icon: "check", tone: "success" },
  active: { icon: "loader-circle", tone: "info" },
  failed: { icon: "circle-alert", tone: "danger" },
  cancelled: { icon: "circle-off", tone: "neutral" },
  warning: { icon: "triangle-alert", tone: "warning" },
  pending: { icon: "circle-dot", tone: "neutral" },
  "not-run": { icon: "minus", tone: "neutral" },
};

export interface RunStepView {
  step: RunStep;
  state: StepState;
  record: RunStepRecord | null;
}

function stateOf(record: RunStepRecord | null, ended: boolean): StepState {
  if (record === null) return ended ? "not-run" : "pending";
  if (record.outcome === null) return ended ? "cancelled" : "active";
  return record.outcome;
}

/** Every step the run goes through (`plannedSteps`), each with its record so far, oldest first. */
export function runStepViews(run: Pick<RunDetail, "plannedSteps" | "steps" | "endedAt">): RunStepView[] {
  const ended = run.endedAt !== null;
  const latest = new Map<RunStep, RunStepRecord>();
  for (const record of run.steps) latest.set(record.step, record);
  // A step that ran though it wasn't planned (should not happen) still shows, in the order it ran.
  const order = [...run.plannedSteps, ...run.steps.map((record) => record.step).filter((step) => !run.plannedSteps.includes(step))];
  return order.map((step) => {
    const record = latest.get(step) ?? null;
    return { step, record, state: stateOf(record, ended) };
  });
}

/** The run's steps as a Timeline: done, in progress, failed or waiting, with when each started and how long it took. */
export function RunSteps({ run }: { readonly run: RunDetail }) {
  const items: TimelineItem[] = runStepViews(run).map(({ step, state, record }) => {
    const took = record?.endedAt == null ? null : formatDuration(record.startedAt, record.endedAt);
    return {
      id: step,
      title: runStepLabels[step],
      description: took === null ? stepStateLabels[state] : `${stepStateLabels[state]} · ${took}`,
      ...stepStateLooks[state],
      ...(record === null ? {} : { time: formatTime(record.startedAt), dateTime: record.startedAt }),
    };
  });
  return <Timeline items={items} />;
}
