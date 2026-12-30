import { cpSync } from "node:fs";

import { build, type BuildOptions } from "esbuild";

const shared: BuildOptions = { bundle: true, platform: "node", target: "node24", format: "cjs", external: ["electron"], logLevel: "warning" };

await Promise.all([
  build({ ...shared, entryPoints: ["src/main.ts"], outfile: "dist/main.cjs" }),
  // Sandboxed preloads can't load other files, so this one is a single file as well.
  build({ ...shared, entryPoints: ["src/preload.ts"], outfile: "dist/preload.cjs" }),
]);
cpSync("resources/tray.png", "dist/tray.png");
cpSync("resources/icon.png", "dist/icon.png");
