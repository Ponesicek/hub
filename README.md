# Hub

The tasks and notes for all your projects, in one place. When you want an agent to do something, press `A`: the task goes to [T3 Code](https://t3.codes), and the work happens there.

- **Desktop app** for Windows and Linux. It works without internet and without an account.
- **Phone**, once you put the hub on Cloudflare. It's a web app you add to your home screen, and it works offline too.

## Run it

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

Your data is in `~/.hub`. Set `HUB_HOME` to use another folder.

### If Ctrl Shift Space does nothing

Some Linux desktops don't let programs register shortcuts. Add a shortcut in your system's settings that runs the app with `--capture`.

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

Then open the hub on your computer, go to **Settings → Cloud**, and enter the address that the last command printed and your key. **Open on your phone** shows a code to scan.

Whoever has the key has everything in the hub. To lock everyone out, run `secret put HUB_KEY` again with a new key.

When you update the hub, deploy to Cloudflare first and update your computers after that.

### Or on a computer of your own

The same server runs on any machine:

```sh
pnpm build
node apps/server/dist/bin.mjs --host 0.0.0.0 --web apps/web/dist
node apps/server/dist/bin.mjs key   # prints its key
```

It speaks plain HTTP, so only do this inside a private network such as Tailscale.

## Work on it

```sh
pnpm dev          # server and web client with reloading; prints a link that signs you in
node scripts/demo.ts .data   # example projects
pnpm check        # types, lint and tests
pnpm build && pnpm e2e           # a day of use in a real Chrome
pnpm build && pnpm e2e:desktop   # the real desktop app; needs a screen or xvfb-run
```

[docs/architecture.md](docs/architecture.md) explains how it fits together, including the interface.
