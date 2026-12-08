import { ToastProvider } from "@notlost/design-system";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { useEffect } from "react";
import { onSignedOut } from "./fetch-json.ts";
import { appRoutes } from "./routes.tsx";
import { forgetSession, SIGN_IN_PATH, signInPath } from "./session/session.ts";

export function createQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
}

export interface AppProps {
  readonly router: ReturnType<typeof createBrowserRouter>;
  readonly queryClient: QueryClient;
}

export function App({ router, queryClient }: AppProps) {
  // The server ended the session: forget what it showed and go to Sign in, which brings the person back here.
  useEffect(
    () =>
      onSignedOut(() => {
        const { pathname, search } = router.state.location;
        if (pathname === SIGN_IN_PATH) return;
        forgetSession(queryClient);
        void router.navigate(signInPath(`${pathname}${search}`), { replace: true });
      }),
    [router, queryClient],
  );

  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>
  );
}

export function createAppRouter(): ReturnType<typeof createBrowserRouter> {
  return createBrowserRouter(appRoutes);
}
