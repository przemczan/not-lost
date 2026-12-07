import { Badge } from "@notlost/design-system";

/** Marks a run that is still a notice, beside its status. */
export function NewBadge() {
  return (
    <Badge tone="accent" size="sm">
      New
    </Badge>
  );
}
