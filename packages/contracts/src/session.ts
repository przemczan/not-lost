import { z } from "zod";

export const sessionStateSchema = z.strictObject({
  signedIn: z.boolean(),
  /** ISO UTC time the sign-in pause ends, or null when sign-in is not paused. */
  pausedUntil: z.iso.datetime().nullable(),
  /** False until `reset-admin` has set the password. */
  passwordSet: z.boolean(),
  /** The host's IANA time zone, read when the server started; the screens show times in it. */
  timeZone: z.string(),
});

export type SessionState = z.infer<typeof sessionStateSchema>;

export const signInRequestSchema = z.strictObject({
  password: z.string().min(1),
});

export type SignInRequest = z.infer<typeof signInRequestSchema>;

export const wrongPasswordBodySchema = z.strictObject({
  code: z.literal("wrong-password"),
  message: z.string(),
  triesLeft: z.number().int().min(0),
});

export const signInPausedBodySchema = z.strictObject({
  code: z.literal("sign-in-paused"),
  message: z.string(),
  pausedUntil: z.iso.datetime(),
});

export const passwordNotSetBodySchema = z.strictObject({
  code: z.literal("password-not-set"),
  message: z.string(),
});

export type WrongPasswordBody = z.infer<typeof wrongPasswordBodySchema>;
export type SignInPausedBody = z.infer<typeof signInPausedBodySchema>;

/** The name of the session cookie. */
export const SESSION_COOKIE_NAME = "nl_session";

/** `GET /api/session`: who is asking and whether sign-in is paused. Needs no session. */
export const getSessionRoute = {
  method: "GET",
  path: "/api/session",
  response: sessionStateSchema,
} as const;

/**
 * `POST /api/session`: signs in with the password alone and sets the cookie.
 * 204 on success; 401 `wrong-password`, 429 `sign-in-paused`, 409 `password-not-set`.
 */
export const signInRoute = {
  method: "POST",
  path: "/api/session",
  body: signInRequestSchema,
  errors: {
    401: wrongPasswordBodySchema,
    429: signInPausedBodySchema,
    409: passwordNotSetBodySchema,
  },
} as const;

/** `DELETE /api/session`: signs out and ends the session. 204. */
export const signOutRoute = {
  method: "DELETE",
  path: "/api/session",
} as const;
