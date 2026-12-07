import { EmptyState, PageHeader } from "@notlost/design-system";

export function NotFoundPage() {
  return (
    <>
      <PageHeader title="Page not found" />
      <EmptyState icon="search-x" title="There is nothing at this address" description="Use the navigation to find what you need." />
    </>
  );
}
