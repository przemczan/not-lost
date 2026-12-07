import type { HelperErrorCode } from "@notlost/contracts";

/** The helper answered with an `error` line, or its reply broke the protocol (`Internal`). */
export class HelperError extends Error {
  override name = "HelperError";
  readonly code: HelperErrorCode;

  constructor(code: HelperErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/** The helper cannot be reached: the socket is missing, refuses us, timed out, or the connection broke. */
export class HelperUnavailable extends Error {
  override name = "HelperUnavailable";
}
