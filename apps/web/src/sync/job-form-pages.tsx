import { PageHeader } from "@notlost/design-system";
import { useParams, useSearchParams } from "react-router";
import { PageError, PageLoading } from "../ui/index.ts";
import { JobForm } from "./job-form.tsx";
import { useJob } from "./sync-queries.ts";

/** `/jobs/new`: Create sync job, with the first Pool of the Disk from `?diskId=` chosen first. */
export function CreateJobPage() {
  const [search] = useSearchParams();
  const diskId = search.get("diskId") ?? undefined;
  return (
    <>
      <PageHeader title="Create sync job" description="Choose a share on your NAS and the folder on a disk it is copied to." />
      <JobForm {...(diskId === undefined ? {} : { initialDiskId: diskId })} />
    </>
  );
}

/** `/jobs/:jobId/edit`: Edit sync job. */
export function EditJobPage() {
  const { jobId = "" } = useParams();
  const job = useJob(jobId);
  const data = job.data;
  return (
    <>
      <PageHeader title="Edit sync job" description={data?.name} />
      {job.isPending && <PageLoading label="Loading sync job…" />}
      {job.isError && data === undefined && (
        <PageError title="Couldn't load the sync job" error={job.error} onRetry={() => void job.refetch()} />
      )}
      {/* Keyed by the job, so a refetch doesn't overwrite what is being typed. */}
      {data !== undefined && <JobForm key={data.id} job={data} />}
    </>
  );
}
