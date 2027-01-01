import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

import { defineConfig, lazyPlugins } from "vite-plus";

import { devPorts } from "../../scripts/dev-ports.ts";

const ports = devPorts();

export default defineConfig({
  resolve: { alias: { "~": fileURLToPath(new URL("./src", import.meta.url)) } },
  plugins: lazyPlugins(() => [
    react(),
    tailwindcss(),
    {
      name: "hub:dev-csp",
      apply: "serve",
      // Hot reloading needs inline scripts. The built app keeps the strict policy.
      transformIndexHtml: (html) => html.replace(/<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/, ""),
    },
  ]),
  build: { target: "es2024", chunkSizeWarningLimit: 900 },
  server: { port: ports.web, strictPort: true, proxy: { "/api": { target: `http://127.0.0.1:${ports.server}`, ws: true }, ...Object.fromEntries(["/mcp", "/s/", "/oauth", "/.well-known"].map((path) => [path, `http://127.0.0.1:${ports.server}`])) } },
});
