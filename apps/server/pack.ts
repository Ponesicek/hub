/** Packs the built service for computers without the desktop app. `install.sh` and `hub update` download it. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const NAME = "hub-server.tar.gz";
const folder = "release/hub-server";
rmSync("release", { recursive: true, force: true });
mkdirSync(`${folder}/server`, { recursive: true });
// The same places as in the desktop app, where `Program.ts` looks for them.
cpSync("dist/bin.mjs", `${folder}/server/bin.mjs`);
cpSync("../web/dist", `${folder}/web`, { recursive: true });
cpSync("../worker/dist", `${folder}/worker`, { recursive: true });
cpSync("hub", `${folder}/hub`);
execFileSync("tar", ["--owner=0", "--group=0", "--sort=name", "-czf", `release/${NAME}`, "-C", folder, "."]);
const hash = createHash("sha256").update(readFileSync(`release/${NAME}`)).digest("hex");
writeFileSync(`release/${NAME}.sha256`, `${hash}  ${NAME}\n`);
