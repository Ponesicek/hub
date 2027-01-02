# Hub

The tasks and documents for all your projects, in one place. When you want an agent to do something, press `A`: the task goes to [T3 Code](https://t3.codes), and the work happens there. `Shift A` gives it a git worktree of its own, `Ctrl A` is a full send, where the agent goes on until the pull request is merged, and `Alt Shift A` is both. Settings can make that a full stop, where the merging is left to you. When you do it yourself, press `W` to put it in progress.

For something that isn't worth a task, such as "Merge all open PRs", press `Q`, write it and press `Enter`. It goes to T3 Code as you wrote it, in the project you're looking at; `#` and a name chooses another one. This needs the hub on your computer.

- **Desktop app** for Windows and Linux. It works without internet and without an account.
- **Phone**, once you put the hub on Cloudflare. It's a web app you add to your home screen, and it works offline too.

## Install it

Download it from the [latest release](https://github.com/Ponesicek/hub/releases/latest):

- **Windows**: `Hub-Setup.exe`. Windows warns about it, because it isn't signed: choose **More info**, then **Run anyway**.
- **Linux**: `Hub.AppImage`. Put it in a folder of yours, where it can stay, and make it executable.

### Updates

The app looks for a new version when it starts and every six hours, and downloads it. The sidebar then says that it's ready, and **Restart to update** in Settings installs it. Nothing is installed before you press that.

If your hub is on Cloudflare, the new version goes there by itself after the restart.

### On a server, without the app

A Linux computer without a screen can be one of your machines too, so that tasks go to T3 Code there. It needs [Node](https://nodejs.org) 24 or newer.

```sh
curl -fsSL https://raw.githubusercontent.com/Ponesicek/hub/main/install.sh | sh
hub up https://<your hub>
```

`hub up` asks for the hub's key, which **Copy key** in Settings gives you on a computer that's connected. The hub then runs in the background, from login on. Run `loginctl enable-linger` once, so that it also runs while nobody is logged in.

T3 Code can work there on the projects whose folder the server has. There are three ways to add them:

- **In a terminal there**: `hub project add ~/code/my-game`. The folder goes to the project with the same repository or name, or to a new one. `--name "My game"` says which one yourself.
- **From T3 Code**: `hub project import` adds the projects that T3 Code has on that computer. With `--auto on`, new ones come by themselves from then on. One that you delete in the hub doesn't come back.
- **In Settings**, on any of your devices: **Machines**, and **Projects** beside the server.

The hub opens port 4790 for that computer only, and prints a link to it. To see the server's own settings, open that link through SSH: `ssh -L 4790:127.0.0.1:4790 <the server>`.

It updates itself to the version of the hub that it's connected to. `hub update` installs the newest one now, and `hub update 0.5.0` a certain one. If a version doesn't start, the one before it comes back. `hub --help` lists the rest.

To remove it, run `systemctl --user disable --now hub-background`, and delete `~/.local/share/hub`, `~/.local/bin/hub` and `~/.config/systemd/user/hub-background.service`. Your data stays in `~/.hub`.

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
pnpm dist:service # the service alone, in apps/server/release
```

The first time, the hub asks where it should be: only on this computer, on Cloudflare, connected to one you already have, or hosted here for your other devices. Settings has the same choices later.

Your data is in `~/.hub`. Set `HUB_HOME` to use another folder.

### In the background, and in your browser

Your data belongs to a service that the app starts, and that stops when you quit the app. Let it **keep running in the background**, and it starts when you log in. Tasks then also go to T3 Code while the app is closed.

The service opens no port. Your browser and agents need one, so **Browser and agents on this computer**, in Settings, opens port 4790 for this computer only. **Open in your browser** turns it on for you. Scripts that use the hub's key need it too.

On Linux, in the background, this is a systemd user service, `hub-background`; `journalctl --user -u hub-background` shows its log. Otherwise the log is `service.log` in the data folder. On Windows, running in the background needs the installed app.

Without the desktop app, `hub setup` asks the same questions in a terminal ([install it](#on-a-server-without-the-app) first). `hub start`, `hub stop` and `hub status` are there too. From the source that's `pnpm build`, and then `node apps/server/dist/bin.mjs setup`.

### If Ctrl Shift Space does nothing

Another program may have the key: Settings says so, and lets you choose another one.

On Linux with Wayland the desktop hands out shortcuts, and only to installed programs. So the AppImage adds itself to your programs, as `~/.local/share/applications/hub.desktop`. On Hyprland it also binds the key while it runs, without changing your configuration, unless you've bound that key yourself.

Some desktops don't let programs register shortcuts. Add a shortcut in your system's settings that runs the app with `--capture`.

### Big tasks

When a task turns out too big for one go, open it and add a sub-task. It then has a plan, its sub-tasks and how many are done, beside the list or, with `Enter` once more, on a page of its own. In the project it's one line that you can fold with `z a`, and Today shows its sub-tasks with its name beside them. Press `m` on a task to make it part of a bigger one.

T3 Code gets the plan along with a sub-task. Give it the big task, and it gets everything that's left.

### Profiles

To keep your job and your side projects apart, make a profile for each. Press the name at the top of the sidebar, or `g f`, and choose **New profile**. Give it a name and its projects; a project can be in several profiles, or in none.

The sidebar, Today, search and everything else then show only that profile's projects. Today has room for three tasks in each. The Inbox, and documents without a project, are the same everywhere, and **All projects** shows all of it again. A new project goes into the profile you're looking at, and its settings say which ones it's in.

Your profiles are the same on all your devices, but each device remembers which one it shows.

### Labels

A label is for tasks of one project that have something in common, such as "Art" or "Demo for friends". Press `Shift L` on a task to give it one. Give the label a date if it has to be finished by a day.

The labels stand above the project's tasks, and the ring around each fills up as its tasks get done. Click one, or press `f`, to see only its tasks. What you add then gets the label too.

### Priority and order

Press `Shift P` on a task to say how much it matters: urgent, high, medium or low. Its row then shows it.

Drag a task to put it somewhere else, or press `Shift J` and `Shift K` to move it down and up. On a phone, hold the task and choose **Move up** or **Move down**. This works for what's in Today, for what's waiting in a project, and for the sub-tasks of a big task.

**Sort**, above what's waiting in a project, puts it in order of priority, of date, or with the newest first. Today then offers you the top two in that order too. Sub-tasks stay in the order you gave them. **Your own order** brings back the one you made by hand.

Under what's open, **Done** has the tasks you finished, with the latest first. Press it to show or hide them; each device remembers that.

### Canceled tasks

Press `x` on a task that you won't do after all. It's then out of the way, under **Canceled** below **Done**, and doesn't count as work you did: not in the history, and not for its label or its big task. `Space` opens it again. Canceling a big task cancels what's left of it.

### The board

Press `Shift V` in a project's tasks, or the button at the end of the line with the tabs, to see them as a board: **Next**, **Today**, **In progress** and **Done**, and **Canceled** once there is something in it. Each device remembers whether it shows the board or the list.

Drag a card to where it should go. In **In progress** you work on it yourself; press `a` to give it to T3 Code. Without the mouse, `h` `j` `k` `l` or the arrows move between the cards, and the usual keys move the task: `t`, `w`, `b`, `x` and `Space`. On a phone, swipe to the other columns, and hold a card for its menu.

A big task is one card, in the column where its sub-tasks are furthest. Drag it to **Today** and its next sub-task goes there; drag it back to **Next** and all of them go back.

### The Gantt chart

Press `Shift V` once more, or the button beside the one for the board, to see a project's tasks on a time line, with a bar for the days each is planned for.

- **Plan a task** by dragging across the days in its row. Without the mouse, press `Shift S` on it, here or in any other list. On a phone, hold the task and choose **Plan its days**.
- **Change it** by dragging its bar, or one end of it. `Esc` puts it back while you drag, and `u` undoes it.
- **A big task** goes by its sub-tasks: its bar starts with the first and ends with the last one that's planned, and fills up as they get done. Drag it to move all of them.
- **A label with a date** is a dashed line on its day.

`h` and `l` go back and forth in time. The buttons above the tasks zoom, and lead back to today. Planning a task doesn't put it in Today and doesn't remind you; a bar that's over says how late its task is.

### Documents and project pages

A project opens on its overview, which reads like a document: where you stopped, what's next, what you wrote about it, and its documents. Press `v` for its tasks, and again for its history.

Documents hold everything else, in a project or outside one, and can have pages inside them. Press `n` for a new one. While you write:

- `/` adds a task, a page, a table, a picture, a section you can fold, and more.
- `[[` or `@` links to a document, a task or a project. What you link to shows where it's linked from.
- `Ctrl Enter` turns the line into a task of the hub.

A document that belongs to a task goes to T3 Code with it. What you write is saved as Markdown; **Edit as Markdown** in a document's menu shows it.

A document can also be an HTML page, for what Markdown can't show: a mockup, a chart, or a report you can click through. Mostly an agent writes those, but you can paste one: start a new document and choose **HTML**. Its scripts run, but they can't reach your hub or the internet, so everything it needs has to be in it. The button with the brackets, at the top, shows its code.

### Pull requests

Tasks you give to T3 Code show their pull request by themselves. To any other task you can link one: right-click it and choose **Link a pull request**. An agent can do it too.

While the task is in progress, merging the pull request finishes it, and closing it without merging puts it back in Next. A computer of yours looks every two minutes, so you can link one on your phone, but something only happens once the hub runs on a computer.

The hub asks GitHub through its program, [`gh`](https://cli.github.com), so it sees the same private repositories as you do. Install it and run `gh auth login`. **Test GitHub** in Settings says whether it works.

### Agents

Agents can read and change your tasks, projects and documents over MCP, at `/mcp`. For Claude Code, with the hub on this computer and **Browser and agents on this computer** turned on in Settings:

```sh
claude mcp add --scope user --transport http hub http://localhost:4790/mcp
```

Then type `/mcp` in Claude Code and sign in. Your browser opens the hub, which asks whether you want to let it in. In Codex it's `codex mcp add hub --url http://localhost:4790/mcp`, and any other app that connects to MCP servers with OAuth works the same way. An app on the internet, such as claude.ai or Executor, needs the address of your hub on Cloudflare: `https://<your hub>/mcp`.

**Settings → Agents** shows who you let in, and takes it back. What an agent gets there only opens `/mcp`, and not the rest of the hub.

A script can use the hub's key instead, with the header `Authorization: Bearer <key>`.

What an agent deletes goes to the bin, and the older text of a document stays in its history. Agents can't give tasks to T3 Code: that stays with you. The key itself opens everything, so agents should rather sign in.

### Share a document

**Share** in a document's menu makes a link. Anyone who has it can read that document and its pictures, as they are now and as you change them. They can't change anything, and see nothing else of your hub. An HTML page looks and works there as it does in the hub. What the document links to appears by its name. Pages inside it aren't shared.

**Settings → Shared documents** lists what's shared, and turns a link off. Others only reach it when your hub is on Cloudflare. With a hub on your own computer, they have to be in your tailnet.

### Several machines

**Settings → Machines** lists the computers that run your hub, and whether they're on. **Projects** shows which folders a computer has, and adds one from wherever you are. On the computer itself, **Add projects from T3 Code** keeps adding what T3 Code has there. When more than one has a project's folder, right-click a task and choose **Give to T3 Code on…**. Or press `Alt A`, which asks for the machine and shows all of them; one that doesn't have the project yet asks for its folder.

Without that, a task goes to the machine in the project's settings, or else to your **Default computer** in **Settings → Machines**, or else to the one you're at. If that one is off or doesn't have the folder, another one takes its place. A task that waits for a machine that's off can go to another one.

### Sign out everywhere else

**Rotate key**, at the end of Settings, gives the hub a new key. The device you do it on stays signed in. All other phones, browsers, computers and agents are out until they get the new key, and so are scripts that use the old one. What they've copied stays on them, and shared documents stay shared.

On a computer, this gives a new key to your home hub and to the hub on that computer. **Copy key** and **Open on your phone** have the new one from then on. In a browser on Cloudflare's address, the hub shows the new key only once, so copy it there. Your other computers ask for it in Settings, under **Your home hub**.

If no device is signed in any more, change `HUB_KEY` on Cloudflare, in the settings of the Worker `hub`, to at least 24 other random characters. That one counts from then on.

### Keys

The hub works without a mouse, with Vim's keys: `j` `k` to move, `Enter` to open, `c` to add something, `Esc` to close or stop typing, `dd` to delete, `u` to undo, `g t` to go to Today. Press `?` for all of them.

`Ctrl +` and `Ctrl -` make everything in the app bigger or smaller, and `Ctrl 0` puts it back.

## Put it on Cloudflare

This gives you the hub on your phone and keeps several computers the same. It's free, and needs a Cloudflare account without a payment method.

Choose **Set up a new one on Cloudflare** at the first start, or **Set it up** in **Settings → Cloud**. The app opens Cloudflare's page for a token with everything filled in. Paste the token, and the app does the rest. It then shows your address and your key; **Open on your phone** shows a code to scan.

- **On another computer**, choose **Connect to a hub I already have**. The first computer copies the key for you in Settings.
- **New versions** go to Cloudflare by themselves, from the computer with the token, right after that computer updates. **Do it from here** in Settings gives the job to another one.
- **Your own domain** works too, if it's in the same Cloudflare account: **Use a domain** in Settings. Your computers move to it by themselves, and a phone moves when you scan the new code. If the domain stops working, computers go on through the old address. Keep it renewed: whoever takes it over could trick a phone.
- **If that hub has other data** than your computer, the app asks. Either it takes what's there and puts this computer's data in `~/.hub/set-aside`, or it combines both.
- **The token** is in `~/.hub/cloudflare.json`, which only you can read. It can change every Worker in your Cloudflare account. Disconnecting deletes the file; take the token itself back on [Cloudflare's page](https://dash.cloudflare.com/profile/api-tokens).
- **Whoever has the key has everything in the hub.** If it got into the wrong hands, or you lost a phone, [sign everything else out](#sign-out-everywhere-else).

Cloudflare's free plan holds 5 GB, with your pictures and backups.

### Or on a computer of your own

This needs [Tailscale](https://tailscale.com) on that computer and on your other devices, with HTTPS certificates turned on in its admin console. Choose **Host it here for my other devices** at the first start, or turn on **Host it for my other devices** in Settings. Both show the address and the key. On a server without a screen, use `hub setup` as above, and run `loginctl enable-linger` so that the hub runs while nobody is logged in.

The hub then has an address with HTTPS that only your tailnet can open. Whoever has the key can also run programs on that computer, because the key opens Settings.

Before 0.4.0 the hub answered other devices over plain HTTP. Where that's on, it still works, and Settings shows how to move. It can't be turned on any more, and a later version closes it.

If you put a proxy of your own in front of a hub on a computer, such as nginx, let it pass on the `Host` header as it is. Other computers check with it that they've found your hub.

## Work on it

```sh
pnpm dev          # server and web client with reloading; prints a link that signs you in
node scripts/demo.ts .data   # example projects
pnpm check        # types, lint and tests
pnpm build && pnpm e2e           # a day of use in a real Chrome
pnpm build && pnpm e2e:service   # the service; also works on Windows
pnpm dist:service && pnpm e2e:install   # install.sh and its updates, on Linux
pnpm build && pnpm e2e:desktop   # the real desktop app; needs a screen or xvfb-run
pnpm cloud:dev    # the hub in Cloudflare's runtime, on this computer
```

[Vite+](https://viteplus.dev) (`vp`) supplies Vite, Vitest, the linter and the type checker; pnpm installs it with the rest. `pnpm build` skips what hasn't changed.

### Release a version

Change `version` in `apps/desktop/package.json`, get that onto `main`, and push a tag with the same number:

```sh
git tag v0.2.0
git push origin v0.2.0
```

GitHub then builds the installers, makes the release, and every installed app finds it.

To try the installers without a release, give a pull request the label `build`, or run it by hand with `gh workflow run desktop.yml --ref <branch>`. You find them at the bottom of the run. The same workflow (`.github/workflows/desktop.yml`) does all of this.

### Several worktrees at once

In a linked git worktree, `pnpm dev` uses ports between 20000 and 29999 that follow from the worktree's path, so each worktree can run beside the others and keeps its address. Its data is in the worktree's own `.data`. `pnpm desktop` gets its own data and port there too, instead of your real hub. `HUB_DEV_PORT` (server) and `HUB_DEV_WEB_PORT` (web client) choose the ports of `pnpm dev` yourself.

[docs/architecture.md](docs/architecture.md) explains how it fits together, including the interface.
