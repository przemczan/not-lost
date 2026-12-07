import { Card, Icon } from "@notlost/design-system";

export interface PageLoadingProps {
  /** What is loading, as one line: "Loading disks…". */
  label: string;
}

/** The loading state shared by every screen: a spinning icon and one line, in a card under the page header. */
export function PageLoading({ label }: PageLoadingProps) {
  return (
    <Card>
      <output className="flex items-center justify-center gap-2 py-8 text-fg-2 type-body">
        <Icon name="loader-circle" className="animate-spin" />
        <span>{label}</span>
      </output>
    </Card>
  );
}
