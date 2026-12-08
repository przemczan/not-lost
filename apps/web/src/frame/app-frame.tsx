import { AppShell, Breadcrumbs, type SidebarSection } from "@notlost/design-system";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Outlet, useHref, useLocation, useNavigate } from "react-router";
import { sendJson } from "../fetch-json.ts";
import { forgetSession, SIGN_IN_PATH } from "../session/index.ts";
import { itemForPath, navigation } from "./navigation.ts";
import { fetchNoticeSummary, noticeSummaryQueryKey } from "./notices-query.ts";
import { PageBreadcrumbsContext, type PageCrumb } from "./page-breadcrumbs.ts";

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

  const [pageCrumbs, setPageCrumbs] = useState<readonly PageCrumb[] | null>(null);
  const base = useHref("/").replace(/\/$/, "");
  const current = itemForPath(location.pathname);
  const crumbs =
    pageCrumbs === null
      ? [{ label: current?.label ?? "Not found" }]
      : pageCrumbs.map((crumb) => {
          const to = crumb.to;
          return to === undefined ? { label: crumb.label } : { label: crumb.label, href: `${base}${to}`, onClick: () => void navigate(to) };
        });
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
      breadcrumbs={<Breadcrumbs items={crumbs} />}
      account={{ name: "Admin", items: [{ label: "Sign out", onSelect: () => signOut.mutate() }] }}
    >
      <PageBreadcrumbsContext value={setPageCrumbs}>
        <Outlet />
      </PageBreadcrumbsContext>
    </AppShell>
  );
}
