import { applyInitialTheme } from "@notlost/design-system";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App, createAppRouter, createQueryClient } from "./app.tsx";
import "./main.css";

const container = document.getElementById("root");
if (container === null) {
  throw new Error("The page has no #root element.");
}

applyInitialTheme();
createRoot(container).render(
  <StrictMode>
    <App router={createAppRouter()} queryClient={createQueryClient()} />
  </StrictMode>,
);
