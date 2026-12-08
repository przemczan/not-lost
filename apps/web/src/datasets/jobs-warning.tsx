import type { DatasetSummary } from "@notlost/contracts";
import { Alert } from "@notlost/design-system";
import { listOfNames } from "./dataset-labels.ts";

/**
 * The sync jobs copying into a Dataset or below it, warned of before a rename or a destroy: each job keeps its folder
 * (sync 0008), so its next run copies into a new folder at the old path. Nothing when no job copies there.
 */
export function JobsWarning({ dataset }: { readonly dataset: Pick<DatasetSummary, "jobsCopyingInto"> }) {
  const jobs = dataset.jobsCopyingInto;
  if (jobs.length === 0) return null;
  const one = jobs.length === 1;
  return (
    <Alert tone="warning" title={one ? "A sync job copies into this dataset" : `${jobs.length} sync jobs copy into this dataset`}>
      {listOfNames(jobs.map((job) => job.name))} {one ? "keeps its" : "each keep their"} folder, so the next run of {one ? "it" : "each"}{" "}
      copies into a new folder at the old path.
    </Alert>
  );
}
