import type { DatasetPropertyName, HelperErrorCode, HelperErrorReason } from "@notlost/contracts";

/** The helper answered with an `error` line, or its reply broke the protocol (`Internal`). */
export class HelperError extends Error {
  override name = "HelperError";
  readonly code: HelperErrorCode;
  /** A finer reason the helper gave for a refusal, such as `source-empty`. */
  readonly reason: HelperErrorReason | undefined;
  /** The property a property operation refused, so the UI can show the refusal on its field. */
  readonly property: DatasetPropertyName | undefined;

  constructor(
    code: HelperErrorCode,
    message: string,
    options?: ErrorOptions & { reason?: HelperErrorReason; property?: DatasetPropertyName },
  ) {
    super(message, options);
    this.code = code;
    this.reason = options?.reason;
    this.property = options?.property;
  }
}

/** The helper cannot be reached: the socket is missing, refuses us, timed out, or the connection broke. */
export class HelperUnavailable extends Error {
  override name = "HelperUnavailable";
}
