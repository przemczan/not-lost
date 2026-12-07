import { SESSION_COOKIE_NAME } from "@notlost/contracts";

const ATTRIBUTES = "HttpOnly; SameSite=Strict; Path=/";

/** The session's value from a `Cookie` header. */
export function readSessionToken(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator !== -1 && part.slice(0, separator).trim() === SESSION_COOKIE_NAME) {
      return part.slice(separator + 1).trim();
    }
  }
  return undefined;
}

/** A session cookie lasts until the browser closes; the server's timeouts end the session. `Secure` only over HTTPS, so plain-HTTP LAN use works. */
export function sessionCookie(token: string, secure: boolean): string {
  return `${SESSION_COOKIE_NAME}=${token}; ${ATTRIBUTES}${secure ? "; Secure" : ""}`;
}

export function clearedSessionCookie(secure: boolean): string {
  return `${SESSION_COOKIE_NAME}=; ${ATTRIBUTES}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secure ? "; Secure" : ""}`;
}
