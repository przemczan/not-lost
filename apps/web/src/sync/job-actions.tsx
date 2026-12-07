import type { JobSummary } from "@notlost/contracts";
import { Icon, IconButton, Menu, type MenuItem } from "@notlost/design-system";
import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { DeleteJobDialog } from "./delete-job-dialog.tsx";
import { RunNowDialog } from "./run-now-dialog.tsx";
import { useSetJobEnabled } from "./sync-queries.ts";

export const jobPath = (jobId: string, action = "") => `/jobs/${encodeURIComponent(jobId)}${action}`;

type OpenDialog = { kind: "run"; dryRun: boolean } | { kind: "delete" } | null;

export interface JobActions {
  /** Opens Run now, with Dry run ticked for the Dry run action. */
  runNow: (dryRun?: boolean) => void;
  /** The menu's items: Dry run, Edit (unless left out), Disable or Enable, and Delete. */
  menuItems: (options?: { edit?: boolean }) => MenuItem[];
  /** The open dialog, to render beside the actions. */
  dialogs: ReactNode;
}

/** The actions of a job, shared by Sync jobs and Job: Run now, Dry run, Edit, Disable or Enable, Delete. */
export function useJobActions(job: JobSummary, { onDeleted }: { onDeleted?: () => void } = {}): JobActions {
  const navigate = useNavigate();
  const setEnabled = useSetJobEnabled();
  const [open, setOpen] = useState<OpenDialog>(null);
  const close = () => setOpen(null);
  const busy = job.activeRun !== null;

  const menuItems = ({ edit = true } = {}): MenuItem[] => [
    { label: "Dry run", onSelect: () => setOpen({ kind: "run", dryRun: true }) },
    ...(edit ? [{ label: "Edit", onSelect: () => void navigate(jobPath(job.id, "/edit")) }] : []),
    {
      label: job.enabled ? "Disable" : "Enable",
      disabled: setEnabled.isPending,
      onSelect: () => setEnabled.mutate({ jobId: job.id, enabled: !job.enabled }),
    },
    { divider: true },
    // A busy job can't be deleted (the server answers `job-busy`).
    { label: "Delete", danger: true, disabled: busy, onSelect: () => setOpen({ kind: "delete" }) },
  ];

  let dialogs: ReactNode = null;
  if (open?.kind === "run") dialogs = <RunNowDialog job={job} dryRun={open.dryRun} onClose={close} />;
  if (open?.kind === "delete") dialogs = <DeleteJobDialog job={job} onClose={close} {...(onDeleted === undefined ? {} : { onDeleted })} />;

  return { runNow: (dryRun = false) => setOpen({ kind: "run", dryRun }), menuItems, dialogs };
}

/** The ⋯ menu of a job. */
export function JobMenu({ job, items }: { readonly job: Pick<JobSummary, "name">; readonly items: MenuItem[] }) {
  return <Menu trigger={<IconButton icon={<Icon name="more-horizontal" />} label={`Actions for ${job.name}`} size="sm" />} items={items} />;
}
