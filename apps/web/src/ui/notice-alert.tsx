import { Alert, Button } from "@notlost/design-system";
import type { ReactNode } from "react";

/** How the run ended: a failed run is an error, a skipped run or one that succeeded with a warning is a warning. */
export type NoticeKind = "failed" | "skipped" | "warning";

export interface NoticeAlertProps {
  kind: NoticeKind;
  /** What happened, as a line: "Photos to Backup failed". */
  title: string;
  /** Why, and what to do. */
  children?: ReactNode;
  onMarkSeen: () => void;
  /** Offered only where the run can start again. */
  onRunAgain?: () => void;
}

/** An alert for a notice, with Mark seen and, where it applies, Run again. */
export function NoticeAlert({ kind, title, children, onMarkSeen, onRunAgain }: NoticeAlertProps) {
  return (
    <Alert
      tone={kind === "failed" ? "danger" : "warning"}
      title={title}
      action={
        <div className="flex items-center gap-2">
          {onRunAgain !== undefined && (
            <Button variant="secondary" size="sm" onClick={onRunAgain}>
              Run again
            </Button>
          )}
          <Button variant="secondary" size="sm" onClick={onMarkSeen}>
            Mark seen
          </Button>
        </div>
      }
    >
      {children}
    </Alert>
  );
}
