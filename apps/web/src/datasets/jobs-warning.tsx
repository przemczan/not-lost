import type { DatasetSummary } from "@notlost/contracts";
import { Alert } from "@notlost/design-system";
import { listOfNames } from "./dataset-labels.ts";

type Jobs = DatasetSummary["jobsCopyingInto"];

function titleOf(jobs: Jobs): string {
  return jobs.length === 1 ? "A sync job copies into this dataset" : `${jobs.length} sync jobs copy into this dataset`;
}

/**
 * The sync jobs copying into a Dataset or below it, warned of before a rename, a destroy or a new mountpoint: each job
 * keeps its folder (sync 0008), so its next run copies into a new folder at the old path. Nothing when no job copies
 * there.
 */
export function JobsWarning({ dataset }: { readonly dataset: Pick<DatasetSummary, "jobsCopyingInto"> }) {
  const jobs = dataset.jobsCopyingInto;
  if (jobs.length === 0) return null;
  const one = jobs.length === 1;
  return (
    <Alert tone="warning" title={titleOf(jobs)}>
      {listOfNames(jobs.map((job) => job.name))} {one ? "keeps its" : "each keep their"} folder, so the next run of {one ? "it" : "each"}{" "}
      copies into a new folder at the old path.
    </Alert>
  );
}

/**
 * The sync jobs copying into a Pool's root dataset, warned of before it gets a new mountpoint: a job's folder is from
 * the root dataset's mountpoint (sync 0008), so it moves with it. Nothing when no job copies there.
 */
export function RootMountpointJobsWarning({ jobs }: { readonly jobs: Jobs }) {
  if (jobs.length === 0) return null;
  const one = jobs.length === 1;
  return (
    <Alert tone="warning" title={titleOf(jobs)}>
      {listOfNames(jobs.map((job) => job.name))} {one ? "keeps its" : "each keep their"} folder inside the pool, so the next run of{" "}
      {one ? "it" : "each"} copies into it at the new mountpoint.
    </Alert>
  );
}

/** The sync jobs copying into a Dataset about to be made read-only: their runs fail while it is. Nothing without one. */
export function ReadOnlyJobsWarning({ jobs }: { readonly jobs: Jobs }) {
  if (jobs.length === 0) return null;
  return (
    <Alert tone="warning" title={titleOf(jobs)}>
      Runs of {listOfNames(jobs.map((job) => job.name))} will fail while it is read-only.
    </Alert>
  );
}
