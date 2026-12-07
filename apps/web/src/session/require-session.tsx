import { Navigate, Outlet, useLocation } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { PageError, PageLoading } from "../ui/index.ts";
import { fetchSession, sessionQueryKey, signInPath } from "./session.ts";

/** Renders the signed-in app, or sends the visitor to Sign in with the page they asked for as `next`. */
export function RequireSession() {
  const location = useLocation();
  const session = useQuery({ queryKey: sessionQueryKey, queryFn: fetchSession });

  if (session.isPending) {
    return (
      <main className="grid min-h-screen place-items-center bg-bg text-fg-1">
        <PageLoading label="Loading…" />
      </main>
    );
  }
  if (session.isError) {
    return (
      <main className="grid min-h-screen place-items-center bg-bg p-6 text-fg-1">
        <PageError title="Couldn't check the session" error={session.error} onRetry={() => void session.refetch()} />
      </main>
    );
  }
  if (!session.data.signedIn) {
    return <Navigate to={signInPath(`${location.pathname}${location.search}`)} replace />;
  }
  return <Outlet />;
}
