# Hub

Tasks and notes for all projects: a desktop app, a web app and a Cloudflare worker. [docs/architecture.md](docs/architecture.md) explains how it fits together, [README.md](README.md) how to run it.

## Commands

[Vite+](https://viteplus.dev) (`vp`) supplies Vite, Vitest, the linter, the formatter and the type checker. The root `vite.config.ts` configures the last four. Import test functions from `vite-plus/test`, or from `@effect/vitest` for Effects.

- `pnpm check`: types, lint and tests. Run it before you finish. `pnpm test <file>` runs one test file.
- `pnpm build && pnpm e2e`: the built hub in a real Chrome. `pnpm build && xvfb-run -a pnpm e2e:desktop`: the desktop app. `pnpm e2e:service`: the service. `pnpm dist:service && pnpm e2e:install`: `install.sh` and its updates.
- The code isn't formatted by `vp fmt`, and `check` doesn't ask for it. Don't reformat files that you only edit.

## Dev servers

- `pnpm dev` runs the server and the web client, and prints `Open http://localhost:<port>/#key=…` once both answer. That link signs you in.
- Every git worktree has its own ports, the same each time, and its own data in `.data`. Many can run at once, also next to the installed hub. Read the port from the output; don't assume 5190.
- If the hub already runs from your worktree, `pnpm dev` prints its link and exits. Other ports in use belong to someone else: don't stop those processes.
- `node scripts/demo.ts .data` fills an empty hub with example projects while `pnpm dev` runs. Delete `.data` to start over.
- `pnpm desktop` in a worktree uses `.data/desktop`. Never point a development hub at `~/.hub`: that is the user's real data.
- Stop your dev server when you are done, with SIGTERM or Ctrl C, so that it can close its database.
