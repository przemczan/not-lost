import { issueConfirmationRoute, type IssueConfirmationBody } from "@notlost/contracts";
import { useMutation } from "@tanstack/react-query";
import { sendJsonFor } from "../fetch-json.ts";

/**
 * Asks the helper for a confirmation of an operation on its target: the phrase to type, the preview and when it
 * expires. A POST, as each one is a new confirmation; only the latest call's answer is used.
 */
export function useIssueConfirmation() {
  return useMutation({
    mutationFn: (body: IssueConfirmationBody) => sendJsonFor(issueConfirmationRoute.response, "POST", issueConfirmationRoute.path, body),
  });
}
