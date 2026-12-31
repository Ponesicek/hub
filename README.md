# Hub

The tasks and documents for all your projects, in one place. When you want an agent to do something, press `A`: the task goes to [T3 Code](https://t3.codes), and the work happens there. When you do it yourself, press `W` to put it in progress.

- **Desktop app** for Windows and Linux. It works without internet and without an account.
- **Phone**, once you put the hub on Cloudflare. It's a web app you add to your home screen, and it works offline too.

## Install it

Download it from the [latest release](https://github.com/Ponesicek/hub/releases/latest):

- **Windows**: `Hub-Setup.exe`. Windows warns about it, because it isn't signed: choose **More info**, then **Run anyway**.
- **Linux**: `Hub.AppImage`. Put it in a folder of yours, where it can stay, and make it executable.

### Updates

The app looks for a new version when it starts and every six hours, and downloads it. The sidebar then says that it's ready, and **Restart to update** in Settings installs it. Nothing is installed before you press that.

If your hub is on Cloudflare, deploy the new version there first.

## Run it from the source

You need [Node](https://nodejs.org) 24 or newer and [pnpm](https://pnpm.io).

```sh
pnpm install
pnpm desktop      # builds everything and opens the app
```

Installers end up in `apps/desktop/release`:

```sh
pnpm dist:linux   # an AppImage
pnpm dist:win     # a Windows installer (on Linux this needs Wine)
```

The first time, the hub asks where it should be: only on this computer, on Cloudflare, connected to one you already have, or hosted here for your other devices. Settings has the same choices later.

Your data is in `~/.hub`. Set `HUB_HOME` to use another folder.

### In the background, and in your browser

Let the hub run in the background, and it starts when you log in. You can then use it in your browser, and tasks go to T3 Code, also while the app is closed. The app uses the hub that's already running. **Open in your browser**, in Settings and in the tray menu, signs your browser in.

On Linux this is a systemd user service, `hub-background`; `journalctl --user -u hub-background` shows its log. On Windows it needs the installed app.

Without the desktop app, answer the same questions in a terminal:

```sh
pnpm build
node apps/server/dist/bin.mjs setup
```

### If Ctrl Shift Space does nothing

Some Linux desktops don't let programs register shortcuts. Add a shortcut in your system's settings that runs the app with `--capture`.

### Big tasks

When a task turns out too big for one go, open it and add a sub-task. It then has a plan, its sub-tasks and how many are done, beside the list or, with `Enter` once more, on a page of its own. In the project it's one line that you can fold with `z a`, and Today shows its sub-tasks with its name beside them. Press `m` on a task to make it part of a bigger one.

T3 Code gets the plan along with a sub-task. Give it the big task, and it gets everything that's left.

### Labels

A label is for tasks of one project that have something in common, such as "Art" or "Demo for friends". Press `Shift L` on a task to give it one. Give the label a date if it has to be finished by a day.

The labels stand above the project's tasks, and the ring around each fills up as its tasks get done. Click one, or press `f`, to see only its tasks. What you add then gets the label too.

### Documents and project pages

A project opens on its overview, which reads like a document: where you stopped, what's next, what you wrote about it, and its documents. Press `v` for its tasks, and again for its history.

Documents hold everything else, in a project or outside one, and can have pages inside them. Press `n` for a new one. While you write:

- `/` adds a task, a page, a table, a picture, a section you can fold, and more.
- `[[` or `@` links to a document, a task or a project. What you link to shows where it's linked from.
- `Ctrl Enter` turns the line into a task of the hub.

A document that belongs to a task goes to T3 Code with it. Everything is saved as Markdown; **Edit as Markdown** in a document's menu shows it.

### Keys

The hub works without a mouse, with Vim's keys: `j` `k` to move, `Enter` to open, `c` to add something, `Esc` to close or stop typing, `dd` to delete, `u` to undo, `g t` to go to Today. Press `?` for all of them.

## Put it on Cloudflare

This gives you the hub on your phone and keeps several computers the same. It needs a Cloudflare account with R2 turned on (R2 asks for a payment method, also for its free allowance).

```sh
cd apps/worker
pnpm wrangler login
pnpm wrangler r2 bucket create hub-objects
node -p "crypto.randomBytes(32).toString('base64url')"   # makes a key; keep it
pnpm wrangler secret put HUB_KEY   # paste the key
cd ../..
pnpm cloud:deploy
```

Then open the hub on your computer, go to **Settings → Cloud** (or use the questions of the first start, which also show these steps), and enter the address that the last command printed and your key. **Open on your phone** shows a code to scan.

Whoever has the key has everything in the hub. To lock everyone out, run `secret put HUB_KEY` again with a new key.

When you update the hub, deploy to Cloudflare first and update your computers after that. The desktop app downloads new versions by itself, but waits for you to install them.

### Or on a computer of your own

Choose **Host it here for my other devices** at the first start, or turn on **Let my other devices in** in Settings. Both show the address and the key. On a server without a screen, use `setup` as above, and run `loginctl enable-linger` so that the hub runs while nobody is logged in.

The hub then answers on this computer's private addresses, such as those of your home network and Tailscale. It speaks plain HTTP, so only do this in a network you trust. Whoever has the key can also run programs on that computer, because the key opens Settings.

## Work on it

```sh
pnpm dev          # server and web client with reloading; prints a link that signs you in
node scripts/demo.ts .data   # example projects
pnpm check        # types, lint and tests
pnpm build && pnpm e2e           # a day of use in a real Chrome
pnpm build && pnpm e2e:desktop   # the real desktop app; needs a screen or xvfb-run
```

[Vite+](https://viteplus.dev) (`vp`) supplies Vite, Vitest, the linter and the type checker; pnpm installs it with the rest. `pnpm build` skips what hasn't changed.

### Release a version

Change `version` in `apps/desktop/package.json`, get that onto `main`, and push a tag with the same number:

```sh
git tag v0.2.0
git push origin v0.2.0
```

GitHub then builds the installers, makes the release, and every installed app finds it. The same workflow (`.github/workflows/desktop.yml`) builds both installers for pull requests; you find them at the bottom of its run.

### Several worktrees at once

In a linked git worktree, `pnpm dev` uses ports between 20000 and 29999 that follow from the worktree's path, so each worktree can run beside the others and keeps its address. Its data is in the worktree's own `.data`. `pnpm desktop` gets its own data and port there too, instead of your real hub. `HUB_DEV_PORT` (server) and `HUB_DEV_WEB_PORT` (web client) choose the ports of `pnpm dev` yourself.

[docs/architecture.md](docs/architecture.md) explains how it fits together, including the interface.
