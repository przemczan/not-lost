import { AppShell, Breadcrumbs, type SidebarSection } from "@notlost/design-system";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Outlet, useLocation, useNavigate } from "react-router";
import { sendJson } from "../fetch-json.ts";
import { forgetSession, SIGN_IN_PATH } from "../session/index.ts";
import { itemForPath, navigation } from "./navigation.ts";
import { fetchNoticeSummary, noticeSummaryQueryKey } from "./notices-query.ts";

/** The admin frame every screen but Sign in sits in: sidebar, top bar with breadcrumbs, theme switch and account menu. */
export function AppFrame() {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const summary = useQuery({ queryKey: noticeSummaryQueryKey, queryFn: fetchNoticeSummary });
  const signOut = useMutation({
    mutationFn: () => sendJson("DELETE", "/api/session"),
    onSuccess: () => {
      forgetSession(queryClient);
      void navigate(SIGN_IN_PATH, { replace: true });
    },
  });

  const current = itemForPath(location.pathname);
  const unseen = summary.data?.unseen ?? 0;
  const sections: SidebarSection[] = [
    {
      items: navigation.map((item) => ({
        id: item.id,
        label: item.label,
        icon: item.icon,
        ...(item.id === "runs" && unseen > 0 ? { badge: unseen } : {}),
      })),
    },
  ];

  return (
    <AppShell
      variant="admin"
      sections={sections}
      {...(current === undefined ? {} : { activeId: current.id })}
      onSelect={(id) => {
        const item = navigation.find((candidate) => candidate.id === id);
        if (item !== undefined) void navigate(item.path);
      }}
      breadcrumbs={<Breadcrumbs items={[{ label: current?.label ?? "Not found" }]} />}
      account={{ name: "Admin", items: [{ label: "Sign out", onSelect: () => signOut.mutate() }] }}
    >
      <Outlet />
    </AppShell>
  );
}
