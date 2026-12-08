import { Button, Dialog } from "@notlost/design-system";
import type { AskingWrite } from "./use-disk-action.ts";

/** What the dialog reads of an asking write; a screen with its own write gives the same shape. */
export type AskDialogAction = Pick<AskingWrite, "ask" | "confirm" | "cancel"> & { readonly write: { readonly isPending: boolean } };

export interface AskDialogProps {
  readonly action: AskDialogAction;
  /** The action in the ask's words: "sleep", "export". */
  readonly verb: string;
  /** What happens once the person agrees: "puts the disk to sleep". */
  readonly outcome: string;
  /** What is browsed or scrubbed: "this disk's", "this pool's". */
  readonly whose: string;
}

/** The asks "End browsing and sleep?" and "Stop the scrub and sleep?" of a sleep or an export. */
export function AskDialog({ action, verb, outcome, whose }: AskDialogProps) {
  const { ask } = action;
  const browse = ask === "browse-open";
  const title = browse ? `End browsing and ${verb}?` : `Stop the scrub and ${verb}?`;
  const description = browse
    ? `Someone is browsing ${whose} files. Ending the session closes it and ${outcome}.`
    : `A scrub is checking ${whose} data. Stopping it ${outcome}; you can start the scrub again later.`;
  return (
    <Dialog
      open={ask !== null}
      title={title}
      description={description}
      onClose={action.cancel}
      actions={
        <>
          <Button variant="secondary" onClick={action.cancel}>
            Cancel
          </Button>
          <Button loading={action.write.isPending} onClick={action.confirm}>
            {browse ? `End browsing and ${verb}` : `Stop the scrub and ${verb}`}
          </Button>
        </>
      }
    />
  );
}
