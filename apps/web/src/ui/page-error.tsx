import { Alert, Button } from "@notlost/design-system";
import { ApiError } from "../fetch-json.ts";

export interface PageErrorProps {
  /** What failed: "Couldn't load the audit log". */
  title: string;
  /** Why: the server's message when it sent one. */
  error: unknown;
  /** Loads the screen again. */
  onRetry: () => void;
}

function reasonOf(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof TypeError) return "The server is not answering.";
  return error instanceof Error ? error.message : "Something went wrong.";
}

/** The error state shared by every screen: a danger alert saying what failed and why, with Try again. */
export function PageError({ title, error, onRetry }: PageErrorProps) {
  return (
    <Alert
      tone="danger"
      title={title}
      action={
        <Button variant="secondary" size="sm" onClick={onRetry}>
          Try again
        </Button>
      }
    >
      {reasonOf(error)}
    </Alert>
  );
}
