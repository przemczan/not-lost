import type { RouteObject } from "react-router";
import { AuditPage } from "./audit/audit-page.tsx";
import { DatasetsPage } from "./datasets/datasets-page.tsx";
import { DiskLayout } from "./disks/disk-layout.tsx";
import { DiskOverviewPage } from "./disks/disk-overview-page.tsx";
import { DiskSettingsPage } from "./disks/disk-settings-page.tsx";
import { DiskFilesPage, DiskJobsPage, DiskSnapshotsPage } from "./disks/disk-tab-pages.tsx";
import { DisksLayout } from "./disks/disks-layout.tsx";
import { DisksPage } from "./disks/disks-page.tsx";
import { PreparePage } from "./disks/prepare/prepare-page.tsx";
import { AppFrame } from "./frame/app-frame.tsx";
import { OverviewPage } from "./overview/overview-page.tsx";
import { NotFoundPage } from "./pages/not-found-page.tsx";
import { PoolLayout } from "./pools/pool-layout.tsx";
import { PoolOverviewPage } from "./pools/pool-overview-page.tsx";
import { RequireSession } from "./session/require-session.tsx";
import { SignInPage } from "./session/sign-in-page.tsx";
import { CreateJobPage, EditJobPage } from "./sync/job-form-pages.tsx";
import { JobPage } from "./sync/job-page.tsx";
import { JobsPage } from "./sync/jobs-page.tsx";
import { RunPage } from "./sync/run-page.tsx";
import { RunsPage } from "./sync/runs-page.tsx";
import { SyncLayout } from "./sync/sync-layout.tsx";
import { ZvolsPage } from "./zvols/zvols-page.tsx";

export const appRoutes: RouteObject[] = [
  { path: "/sign-in", element: <SignInPage /> },
  {
    element: <RequireSession />,
    children: [
      {
        element: <AppFrame />,
        children: [
          {
            // The runs stream opens once for the whole app, so every screen shows live runs and the notice count follows.
            element: <SyncLayout />,
            children: [
              { index: true, element: <OverviewPage /> },
              {
                path: "disks",
                element: <DisksLayout />,
                children: [
                  { index: true, element: <DisksPage /> },
                  { path: "new", element: <DisksPage addingDisk /> },
                  { path: "prepare", element: <PreparePage /> },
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
              {
                // The Pool reads the disk event stream too: each Disk's state carries its Pools.
                path: "pools/:poolId",
                element: <DisksLayout />,
                children: [
                  {
                    element: <PoolLayout />,
                    children: [
                      { index: true, element: <PoolOverviewPage /> },
                      { path: "datasets", element: <DatasetsPage /> },
                      { path: "zvols", element: <ZvolsPage /> },
                    ],
                  },
                ],
              },
              {
                path: "jobs",
                children: [
                  { index: true, element: <JobsPage /> },
                  { path: "new", element: <CreateJobPage /> },
                  { path: ":jobId", element: <JobPage /> },
                  { path: ":jobId/edit", element: <EditJobPage /> },
                ],
              },
              {
                path: "runs",
                children: [
                  { index: true, element: <RunsPage /> },
                  { path: ":runId", element: <RunPage /> },
                ],
              },
              { path: "audit", element: <AuditPage /> },
              { path: "*", element: <NotFoundPage /> },
            ],
          },
        ],
      },
    ],
  },
];
