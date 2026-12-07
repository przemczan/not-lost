import { cn, Icon } from "@notlost/design-system";

export interface StepListProps {
  /** Names the list for screen readers: "Waking the disk". */
  label: string;
  steps: readonly { key: string; label: string }[];
  /** The key of the step that runs now; null when none does. Steps before it are done. */
  current: string | null;
}

/** The steps of an operation in order: done ones checked, the current one spinning, the rest waiting. */
export function StepList({ label, steps, current }: StepListProps) {
  const at = steps.findIndex((step) => step.key === current);
  return (
    <ol aria-label={label} className="m-0 flex list-none flex-col gap-1.5 p-0">
      {steps.map((step, index) => {
        const done = at >= 0 && index < at;
        const active = index === at;
        return (
          <li
            key={step.key}
            aria-current={active ? "step" : undefined}
            className={cn("flex items-center gap-2 type-body", active ? "font-semibold text-fg-1" : done ? "text-fg-2" : "text-fg-3")}
          >
            {done ? (
              <Icon name="circle-check" className="text-success-fg" />
            ) : active ? (
              <Icon name="loader-circle" className="animate-spin text-accent" />
            ) : (
              <Icon name="circle-dot" />
            )}
            <span>{step.label}</span>
            <span className="sr-only">{done ? "done" : active ? "in progress" : "waiting"}</span>
          </li>
        );
      })}
    </ol>
  );
}
