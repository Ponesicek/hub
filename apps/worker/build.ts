/** Makes what the app uploads to your Cloudflare account: the program, and how Cloudflare should run it. */
import { writeFileSync } from "node:fs";

import { build } from "esbuild";
import { unstable_readConfig } from "wrangler";

await build({
  entryPoints: ["src/index.ts"],
  outfile: "dist/index.js",
  bundle: true,
  minify: true,
  // Error messages and logs use these names.
  keepNames: true,
  format: "esm",
  target: "es2024",
  conditions: ["workerd", "worker", "browser"],
  external: ["cloudflare:*"],
  logLevel: "warning",
});

// `wrangler dev` reads the same file, so both run the hub in the same way.
const config = unstable_readConfig({ config: "wrangler.jsonc" });
const upload = {
  metadata: {
    main_module: "index.js",
    compatibility_date: config.compatibility_date,
    observability: config.observability,
    bindings: [
      ...config.durable_objects.bindings.map(({ name, class_name }) => ({ type: "durable_object_namespace", name, class_name })),
      { type: "assets", name: config.assets?.binding },
    ],
  },
  assets: { not_found_handling: config.assets?.not_found_handling, run_worker_first: config.assets?.run_worker_first },
  migrations: config.migrations,
};
writeFileSync("dist/upload.json", JSON.stringify(upload, null, 2));
