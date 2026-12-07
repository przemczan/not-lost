import type { RouteObject } from "react-router";
import { AuditPage } from "./audit/audit-page.tsx";
import { AppFrame } from "./frame/app-frame.tsx";
import { DisksPage } from "./pages/disks-page.tsx";
import { JobsPage } from "./pages/jobs-page.tsx";
import { NotFoundPage } from "./pages/not-found-page.tsx";
import { OverviewPage } from "./pages/overview-page.tsx";
import { RunsPage } from "./pages/runs-page.tsx";
import { RequireSession } from "./session/require-session.tsx";
import { SignInPage } from "./session/sign-in-page.tsx";

export const appRoutes: RouteObject[] = [
  { path: "/sign-in", element: <SignInPage /> },
  {
    element: <RequireSession />,
    children: [
      {
        element: <AppFrame />,
        children: [
          { index: true, element: <OverviewPage /> },
          { path: "disks", element: <DisksPage /> },
          { path: "jobs", element: <JobsPage /> },
          { path: "runs", element: <RunsPage /> },
          { path: "audit", element: <AuditPage /> },
          { path: "*", element: <NotFoundPage /> },
        ],
      },
    ],
  },
];
