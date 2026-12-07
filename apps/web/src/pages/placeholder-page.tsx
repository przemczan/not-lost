import { EmptyState, PageHeader, type IconName } from "@notlost/design-system";

export interface PlaceholderPageProps {
  title: string;
  description: string;
  icon: IconName;
}

/** A screen that a later Task builds: its header and a line saying so. */
export function PlaceholderPage({ title, description, icon }: PlaceholderPageProps) {
  return (
    <>
      <PageHeader title={title} description={description} />
      <EmptyState icon={icon} title={`${title} is not built yet`} description="It will appear here in a later version." />
    </>
  );
}
