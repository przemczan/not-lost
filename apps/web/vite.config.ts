import { createRequire } from "node:module";
import { relative, sep } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defaultClientConditions, defineConfig, type Plugin } from "vite";

const brandSpecifier = /\bhref="(@notlost\/design-system\/brand\/[\w.-]+)"/g;

/**
 * Lets `index.html` link the design system's brand files (favicon, Apple touch icon) by their
 * package export, `@notlost/design-system/brand/…`, which Vite doesn't resolve in HTML. The build
 * gets a path it bundles as a hashed asset; the dev server gets an `/@fs/` URL.
 */
function brandIcons(): Plugin {
  const require = createRequire(import.meta.url);
  let serve = false;
  let root = "";
  return {
    name: "notlost-brand-icons",
    configResolved(config) {
      serve = config.command === "serve";
      root = config.root;
    },
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        return html.replaceAll(brandSpecifier, (_match, specifier: string) => {
          const file = require.resolve(specifier);
          const url = serve ? `/@fs/${file.split(sep).join("/").replace(/^\//, "")}` : relative(root, file).split(sep).join("/");
          return `href="${url}"`;
        });
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), brandIcons()],
  resolve: {
    conditions: ["@notlost/source", ...defaultClientConditions],
  },
  server: {
    // The server's default port, see apps/server/src/config.ts.
    proxy: { "/api": "http://127.0.0.1:8480" },
  },
  build: {
    target: "es2024",
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
    sourcemap: false,
  },
});
