import { getSessionRoute, type SessionState } from "@notlost/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { fetchJson } from "../fetch-json.ts";

export const sessionQueryKey = ["session"] as const;

export function fetchSession(): Promise<SessionState> {
  return fetchJson(getSessionRoute.response, getSessionRoute.path);
}

export const SIGN_IN_PATH = "/sign-in";

/** The Sign in address that brings the person back to `next` afterwards; plain when `next` is the Overview. */
export function signInPath(next: string): string {
  return next === "/" ? SIGN_IN_PATH : `${SIGN_IN_PATH}?next=${encodeURIComponent(next)}`;
}

/** Where to go after signing in: `next` only when it is a path on this site (one leading slash), else the Overview. */
export function safeNext(next: string | null): string {
  if (next === null || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/";
  if (next === SIGN_IN_PATH || next.startsWith(`${SIGN_IN_PATH}?`)) return "/";
  return next;
}

/** Drops everything cached for the person who has left, and remembers that nobody is signed in. */
export function forgetSession(queryClient: QueryClient): void {
  queryClient.clear();
  queryClient.setQueryData<SessionState>(sessionQueryKey, { signedIn: false, pausedUntil: null, passwordSet: true });
}
