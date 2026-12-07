import {
  passwordNotSetBodySchema,
  signInPausedBodySchema,
  signInRoute,
  wrongPasswordBodySchema,
  type SessionState,
} from "@notlost/contracts";
import { Alert, AuthLayout, Button, PasswordInput } from "@notlost/design-system";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type SyntheticEvent } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";
import { ApiError, sendJson } from "../fetch-json.ts";
import { formatTime } from "../ui/index.ts";
import { cachedTimeZone, fetchSession, safeNext, sessionQueryKey } from "./session.ts";
import { usePauseActive } from "./use-pause.ts";

const RESET_COMMAND = "sudo notlost reset-admin";

function triesLeftMessage(triesLeft: number): string {
  return `Wrong password. ${triesLeft} ${triesLeft === 1 ? "try" : "tries"} left.`;
}

/** What the last failed attempt told us, so the screen can show it. */
interface Refusal {
  triesLeft: number | null;
  pausedUntil: string | null;
  passwordNotSet: boolean;
  /** The failure is none of the known ones: say so in an alert. */
  unexpected: boolean;
}

function refusalOf(error: unknown): Refusal {
  const refusal: Refusal = { triesLeft: null, pausedUntil: null, passwordNotSet: false, unexpected: false };
  if (!(error instanceof ApiError)) return { ...refusal, unexpected: true };
  const wrong = wrongPasswordBodySchema.safeParse(error.payload);
  if (wrong.success) return { ...refusal, triesLeft: wrong.data.triesLeft };
  const paused = signInPausedBodySchema.safeParse(error.payload);
  if (paused.success) return { ...refusal, pausedUntil: paused.data.pausedUntil };
  if (passwordNotSetBodySchema.safeParse(error.payload).success) return { ...refusal, passwordNotSet: true };
  return { ...refusal, unexpected: true };
}

function laterOf(first: string | null, second: string | null): string | null {
  if (first === null || second === null) return first ?? second;
  return Date.parse(first) >= Date.parse(second) ? first : second;
}

function ResetHint() {
  return (
    <>
      Forgot the password? On the server, run <code className="font-mono">{RESET_COMMAND}</code>
    </>
  );
}

export function SignInPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));

  const session = useQuery({ queryKey: sessionQueryKey, queryFn: fetchSession });
  const [password, setPassword] = useState("");
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  const signIn = useMutation({
    mutationFn: () => sendJson(signInRoute.method, signInRoute.path, { password }),
    onSuccess: () => {
      queryClient.setQueryData<SessionState>(sessionQueryKey, {
        signedIn: true,
        pausedUntil: null,
        passwordSet: true,
        timeZone: cachedTimeZone(queryClient),
      });
      void navigate(next, { replace: true });
    },
    onError: (error) => {
      const latest = refusalOf(error);
      setRefusal(latest);
      // The last wrong password starts the pause, but its answer only says no tries are left: ask when it ends.
      if (latest.triesLeft === 0) void queryClient.invalidateQueries({ queryKey: sessionQueryKey });
    },
  });

  const pausedUntil = laterOf(session.data?.pausedUntil ?? null, refusal?.pausedUntil ?? null);
  const paused = usePauseActive(pausedUntil);
  const passwordNotSet = session.data?.passwordSet === false || refusal?.passwordNotSet === true;

  if (session.data?.signedIn === true && !signIn.isPending) return <Navigate to={next} replace />;

  const blocked = paused || passwordNotSet;
  const wrongPassword = !blocked && refusal?.triesLeft != null ? triesLeftMessage(refusal.triesLeft) : undefined;

  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    setRefusal(null);
    signIn.mutate();
  };

  return (
    <AuthLayout title="Sign in" footer={<ResetHint />}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {paused && (
          <Alert tone="warning" title="Too many attempts">
            Sign-in is paused until {formatTime(pausedUntil)}. Try again then.
          </Alert>
        )}
        {passwordNotSet && (
          <Alert tone="info" title="No password is set yet">
            Set it on the server: run <code className="font-mono">{RESET_COMMAND}</code>
          </Alert>
        )}
        {!blocked && refusal?.unexpected === true && (
          <Alert tone="danger" title="Couldn't sign in">
            The server did not answer as expected. Try again.
          </Alert>
        )}
        <PasswordInput
          label="Password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          disabled={blocked || signIn.isPending}
          required
          {...(wrongPassword === undefined ? {} : { error: wrongPassword })}
        />
        <Button type="submit" variant="accent" fullWidth loading={signIn.isPending} disabled={blocked || password === ""}>
          Sign in
        </Button>
      </form>
    </AuthLayout>
  );
}
