import { healthRoute } from "@notlost/contracts";
import { Badge, Wordmark } from "@notlost/design-system";
import { useQuery } from "@tanstack/react-query";
import { fetchJson } from "./fetch-json.ts";

/** The placeholder screen: the name and whether the server answers. The first real screens replace it. */
export function HealthPage() {
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => fetchJson(healthRoute.response, healthRoute.path),
  });

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-bg text-fg-1">
      <Wordmark size={32} />
      {health.isPending ? <Badge>Checking the server</Badge> : null}
      {health.isSuccess ? <Badge tone="success">Server is {health.data.status}</Badge> : null}
      {health.isError ? <Badge tone="danger">Server is not answering</Badge> : null}
    </main>
  );
}
