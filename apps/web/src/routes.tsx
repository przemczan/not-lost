import type { RouteObject } from "react-router";
import { HealthPage } from "./health-page.tsx";

export const appRoutes: RouteObject[] = [{ path: "/", element: <HealthPage /> }];
