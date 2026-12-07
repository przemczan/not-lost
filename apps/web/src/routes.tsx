import type { RouteObject } from "react-router";
import { AuditPage } from "./audit/audit-page.tsx";
import { DiskLayout } from "./disks/disk-layout.tsx";
import { DiskOverviewPage } from "./disks/disk-overview-page.tsx";
import { DiskSettingsPage } from "./disks/disk-settings-page.tsx";
import { DiskFilesPage, DiskJobsPage, DiskSnapshotsPage } from "./disks/disk-tab-pages.tsx";
import { DisksLayout } from "./disks/disks-layout.tsx";
import { DisksPage } from "./disks/disks-page.tsx";
import { AppFrame } from "./frame/app-frame.tsx";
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
          {
            path: "disks",
            element: <DisksLayout />,
            children: [
              { index: true, element: <DisksPage /> },
              { path: "new", element: <DisksPage addingDisk /> },
              {
                path: ":diskId",
                element: <DiskLayout />,
                children: [
                  { index: true, element: <DiskOverviewPage /> },
                  { path: "jobs", element: <DiskJobsPage /> },
                  { path: "snapshots", element: <DiskSnapshotsPage /> },
                  { path: "files", element: <DiskFilesPage /> },
                  { path: "settings", element: <DiskSettingsPage /> },
                ],
              },
            ],
          },
          { path: "jobs", element: <JobsPage /> },
          { path: "runs", element: <RunsPage /> },
          { path: "audit", element: <AuditPage /> },
          { path: "*", element: <NotFoundPage /> },
        ],
      },
    ],
  },
];
