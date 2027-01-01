# How the hub fits together

```
 desktop window ─┐                         ┌─ phone (web app)
                 │ HTTP + live socket      │
          device server  ◄── sync ──►  Cloudflare worker
        SQLite, files, git,           Durable Object SQLite
             T3 Code
```

| Package | What it holds |
| --- | --- |
| `packages/contracts` | The records and the RPCs, as Effect schemas. The only thing every side shares. |
| `packages/domain` | Every rule, as pure functions: from a state to a list of changes. No Effect, no I/O. |
| `packages/server-core` | The backend, without a host: record store, sign-in, files, backups, HTTP routes. |
| `packages/client-runtime` | The browser's copy of the data, undo, the offline outbox and syncing. No React. |
| `apps/server` | Hosts the backend on a computer, and adds what only a computer can do. |
| `apps/worker` | Hosts the same backend on Cloudflare. |
| `apps/web` | The interface, for the desktop app, a browser and a phone. |
| `apps/desktop` | Electron: windows, tray, global shortcut. Runs `apps/server` in its own process. |

## One backend, two hosts

`server-core` never mentions Node or Cloudflare. It asks for five services, and each host provides them:

| Service | On a computer | On Cloudflare |
| --- | --- | --- |
| `SqlClient` | `node:sqlite` | the Durable Object's SQLite |
| `ObjectStore` | files in the data folder | tables in the same SQLite |
| `Announcer` | sockets in this process | the object's hibernating sockets |
| `Server` | name and key from `identity.json` | the `HUB_KEY` secret |
| `HttpClient` | undici | `fetch` |

`DeviceRpcs` (folders, git, T3 Code) have real handlers on a computer. On Cloudflare they answer `NotOnThisServer`.

Pictures and backups are in the object's own database, cut into parts because a row can't hold a whole one. R2 would be the usual place, but Cloudflare asks for a payment method before it can be used.

It's a Durable Object and not D1 because merging needs a transaction that reads and then writes, and because the object can hold the live sockets.

## Who runs the server

One data folder has one server. `server.lock` sees to that, because two would both start the same T3 Code thread. It can be the desktop app's own, one in a terminal, or the one in the background.

- **In the background** (`Background.ts`) is the same program with `--background`. While another server has the lock it waits, and takes over when that one closes, on the same port. So turning it on never interrupts the hub you're using.
- On Linux it's a systemd user service, on Windows an entry that starts the app with `--background`, which starts the server and closes. Each data folder has a service of its own, so a development hub can't replace the real one. A server that runs from its source can't be put in the background.
- An AppImage's files exist only while it runs. `Program.ts` says how such a server is started again.
- **The desktop app** (`Backend.ts`) uses a server that already runs, and starts its own if there is none or if it stops. `running.json` has a hash of the server and the web client: a background server from another version is replaced by the app's own, which then renews what starts at login.
- **Other devices** come in through `Sharing.ts`. The server itself listens on this computer only; for each private address there is one more listener, which hands its requests to the server.

The first start (`Onboarding.tsx`, or `setup` in a terminal) sets these things through the same RPCs as Settings. It appears when the hub is empty, isn't connected and was never set up.

## The shortcut on Linux

Under Wayland a program has to ask the desktop for a shortcut, through the GlobalShortcuts portal. Electron does that, but says that it worked before it knows.

- The portal refuses programs that it can't look up. `desktopEntry.ts` adds the AppImage to the computer's programs before Electron introduces itself, which it does once per start.
- Hyprland's portal gives the shortcut a name and leaves the key to the user. `hyprland.ts` binds the key to that name over Hyprland's socket, again after its configuration reloads, and takes it back on quit. So the hub registers once per start, and another key only needs another bind. This needs a Hyprland with Lua configuration (`eval`).
- A checkout does neither, so it can't take the key from the installed app.

## Updates

`Updates.ts` in the desktop app uses `electron-updater`, which reads `latest.yml` or `latest-linux.yml` from the newest GitHub release and checks the download against the hash in it.

- An update is installed only when you ask. Installing on every quit would end the background hub on Windows until the next login.
- The updater starts the new version before the old one has closed. So `main.ts` closes the server first, and `Updates.quit` gives up the lock that allows only one app.
- The background hub isn't updated by itself. The new app replaces it when it starts, as above.
- The file names have no version in them. An AppImage then keeps its path, which the background service and starting at login point to.
- Only an AppImage or an installed Windows app can update. A checkout says so in Settings.

## Putting it on Cloudflare

`Hosting.ts` does it from your computer, with a token you make, through the same calls as `wrangler deploy` (`Cloudflare.ts`). There's one Worker, and one upload describes all of it, so there's no Terraform or the like and nothing to keep track of. `apps/worker/build.ts` turns `wrangler.jsonc` into what is uploaded; change things there.

- `cloudflare.json` in the data folder has the token and which Worker it is. A new hub's key is saved there before anything is uploaded, so trying again after a failure goes on with the same hub.
- Later uploads never send the key. If you changed it on Cloudflare, it stays changed.
- It never overwrites a Worker it doesn't know. If the account already has a hub, it says so.
- `ServerInfo` has the version. When `Sync.ts` finds an older one there and this computer has the token, it uploads its own before it syncs. A newer one is never replaced. After a failure it waits half an hour.
- `e2e/cloudflare.ts` plays Cloudflare in tests. It runs what was uploaded in Cloudflare's own runtime. It can't tell you when their API changes.

## Data

There is one table, `records`. A row is a kind, an id, its fields as JSON, and a clock for each field. The schemas in `contracts/model.ts` check everything that comes in.

**Merging.** For each field, the later clock wins (`domain/merge.ts`). The browser, the device and the cloud all use that one function. The result doesn't depend on order or repetition, so any side can resend anything. Clocks are hybrid logical clocks: wall time plus a counter.

**Documents** are the kind `note`, their name from before. "The later one wins" would throw away text, so each save is a record of its own that names the versions it replaces. A version nobody replaced is current. Two current versions mean two devices edited apart, and the document shows both.

- A page inside a document has its `parentId`. Two devices can each move a page into the other's; `parentOf` (`domain/notes.ts`) then breaks the circle at the same place everywhere.
- A project's own page is the document `home:<project id>`, so that two devices can't each start one. It's in no list.
- A document with `template` set is a text to start others from.

**Big tasks.** A task with a `parentId` is part of that task, and a task with parts is a big one. Nothing else marks it, so it stops being one when its last part leaves. There is one level. `domain/tasks.ts` answers every question about them, also when two devices put two tasks into each other.

- Ask `placeOf` where a big task is, not its `place`: it's wherever its parts are furthest. Today and the counts hold the parts, never the big task.
- Its plan is the document `plan:<task id>`, which starts from the task's details and replaces them. A line of it that becomes a task becomes a part.
- Finishing, deleting or moving it to another project does the same to its parts. When the last part is done the hub only asks; "Not yet" is saved in `keptAt`.

**Labels** belong to one project. A task keeps their ids in `labelIds`, but ask `labelsOf` (`domain/labels.ts`): a sub-task has the labels of its big task, and a label of another project or in the bin doesn't count. A label with a date is one you work towards; nothing else about it is different.

**Order.** A task has an `order` in its project or big task, and a `todayOrder` in Today. They're apart because positions of different projects can't be compared. A project's `sort` says what its Next list goes by. Ask `nextUp` or `sortTasks` (`domain/sorts.ts`) and not `order` for what comes first; your own order is kept and decides between equals. A sub-task goes by its big task, so sorting never changes the steps of a plan.

**What Markdown stores for the hub's own things.** A line that is a task ends in its id (`- [ ] Text ^id`). The box is drawn from the task's state, so finishing a task never edits the document. A link is `[[id|Title]]`, `[[task:id|Title]]` or `[[project:id|Name]]`: the id finds it, and the hub shows today's name. `plainMarkdown` replaces all of this for export and for T3 Code. Backlinks are read from the texts and stored nowhere.

**New fields.** A record without one of its fields is incomplete and stays hidden. So a field added later needs its value for older records in `laterFields` (`contracts/model.ts`); it's filled in when a record is read, and nothing has to be migrated.

**Deleting** sets `deletedAt`. The nightly run removes such rows after 30 days.

## Syncing

A client keeps a cursor: the highest `seq` it has seen. It pushes its changes, then pulls everything after the cursor. The live socket carries only `{ head }`, which tells it when there's something to pull. A computer syncs with the cloud the same way, and marks which rows the cloud already has (`synced`).

`SCHEMA_VERSION` goes up when a field is added, or can have new values. A computer refuses to sync to an older server, because that server would drop the fields it doesn't know. A client that's older than the server drops them too, for example a tab that stayed open during an update. So browsers and computers keep a cursor for each version, and a new version reads everything once.

## Handing a task to T3 Code

The place `t3` means "in progress", whoever does it. Only a task with a `handoff` is T3 Code's; ask `isHandedOver`. What you start yourself has none, and the worker never looks at it.

Pressing `A` only writes a record: "queued, for this computer". `HandoffWorker` on that computer sees it, marks it "starting", and runs `t3 thread start`. So `A` also works from a phone, and exactly one computer acts on it. If the hub dies in between, the task says so instead of trying again, because the thread may already exist.

`Shift A`, `Ctrl A` and `Alt Shift A`, which is both, write the same record with `worktree`, `until` or both, so they too work from a phone. Trying again asks for the same.

- A worktree starts from the remote's main branch (`Git.mainBranch`), not from the branch that's checked out. Only when git doesn't know the remote's main branch is it what's checked out. T3 Code makes it, and fetches first if its own settings say so.
- `until` says how far the agent goes by itself: `merged` is a full send, `ready` a full stop. Which of them `Ctrl A` asks for is a setting (`goesUntil`), copied into the record when you press it, so changing the setting changes nothing that waits.
- It only changes the last line of the message, and replaces the project's wish for a pull request. The words "full send" and "full stop" (`untilNames`) are what an agent's own instructions listen for, so keep them.

The first message (`domain/handoff.ts`) starts with the task, because T3 Code takes the thread's title from the first line. A big task brings its plan and what's left of it; a part brings the plan of the whole, and is told to do only its part. After that come the documents that belong to it. Then it says that it was sent from Hub, and gives the project's name, goal, "finished when" and "where I stopped".

While tasks are in T3 Code, the worker runs `t3 thread list --json` every 30 seconds and reads the pull requests from it. Merged finishes the task; closed without merging returns it to Next.

A quick prompt (`Q`) isn't a hand-over. It calls `SendPrompt`, which runs `t3 thread start` with only your text and answers with the thread's address. Nothing about it is stored, so there's nothing to sync or to follow: if it fails, you still have the text in front of you. That's also why it only works in the hub of a computer, and only in folders of that computer.

On Windows, `t3` and most editors are `.cmd` files, which only `cmd.exe` can start and which misread special characters. That's why folders are always passed as the working directory and messages through standard input, never as arguments.

## Pull requests

`PullRequestWorker.ts` follows every open pull request on a task, whoever linked it, through `gh` (`GitHub.ts`). That way the hub stores no token for GitHub. It only reads the state; `pullRequestSeen` in `domain` decides what that means for the task, as for T3 Code's.

- A new link counts as open until a computer has looked, which takes about a second when one is running. After that it looks every two minutes.
- Several computers may look at the same one. They see the same, so the later one changes nothing.
- On Cloudflare nobody looks, because `gh` needs a computer.
- An address goes to `gh` as an argument, so it always has to come from `readPullRequest`.
- While a task is in T3 Code, its thread says which pull request it has (`isFromThread`), and you can't link another.

## Agents

`/mcp` is the hub for agents, on a computer and on Cloudflare alike. `McpTools.ts` in `server-core` says what the tools are called, take and answer; `Mcp.ts` does the work, on Effect's MCP server.

- The tools run the same rules from `domain` as the interface. Where the interface would ask you something, such as what leaves a full Today, the tool refuses and says what to decide.
- A refusal is a sentence for the agent. Write it so that the agent knows what to do next.
- A project is found by its id or its exact name, never by a guess.
- Replacing a document's text takes the version the agent read. If you wrote in it since, the agent has to read it again.
- Agents come in with OAuth (`Agents.ts`, `AgentRoutes.ts`), as the MCP specification describes it. A refused client reads `/.well-known/…`, introduces itself at `/oauth/register`, and sends you to `/connect`. That's a page of the web client, so you sign in there as always, and a `SameSite=Strict` cookie works although another site sent you.
- A client's id contains what it said about itself. Registering is open to anyone, so nothing is stored for it, and its name proves nothing. `/connect` therefore always shows where the answer goes.
- A token opens `/mcp` only. It's made with the hub's key, so a new key ends all of them. Each hub has its own agents, in a table that isn't synced or backed up.
- On Cloudflare a day starts at midnight UTC, because the server doesn't know your time zone.

## The interface

It follows Linear: neutral greys, 13px text, one inset panel, and status icons instead of checkboxes. The tokens and type scale are at the top of `apps/web/src/index.css`; the greys and sizes come from what Linear's own site uses.

- `components/ui` is [shadcn](https://ui.shadcn.com) on [UI SDK](https://ui-sdk.dev), restyled. These files are ours to edit. Running `shadcn add --overwrite` on one throws the styling away.
- UI SDK is a beta, so both of its packages are pinned to one exact version. Read its changelog before you move them.
- `components/status-icon.tsx` draws the five places. Their shapes differ, so they work without colour.
- Rows, group headers and buttons share one edge: a row is inset by 8px and its content by another 12px. A project’s mark is as wide as a status icon.
- The accent is for the main button, focus, and the T3 Code and Done icons. Nothing else.

### The document editor

`features/DocumentEditor.tsx` is [Plate](https://platejs.org), and `features/editor` has our plugins, menus and blocks for it. Markdown is what's saved: Plate keeps the source of each block and writes back unchanged what you didn't touch.

- Plate 54 is a beta that changes daily, so it's pinned to one exact version. Before you move it, run `pnpm e2e`; `e2e/documents.e2e.ts` uses the editor for real.
- Don't add its plugins for Chinese and Japanese text (`remark-cjk-friendly`). They make it drop the boxes of checklists.
- `features/SourceEditor.tsx` edits the same text as plain Markdown, with CodeMirror. It's the way out if Plate fails on some device, and keeps nothing of its own.
- The editor is large, so it loads when the hub is idle. Nothing outside `DocumentBody.tsx` may import it.

### Keys

The keys follow Vim and run on [TanStack Hotkeys](https://tanstack.com/hotkeys).

- `ui/keys.ts` lists every key once. The bindings, the labels on buttons, the `?` help and Settings all read it. Bind with `useKeys`, never with `keydown`.
- The innermost place wins: an open dialog or menu turns off all keys outside it, a page's keys (scope `page`) win over the hub's own in `Shell.tsx`.
- `ui/cursor.ts` knows where you are. A list takes part when its rows have `data-row`. Task keys act on the open task, or else on the row with the focus. Pointing at a row gives it the focus, so a key always acts on the row it’s shown on.
- `features/Board.tsx` shows a project's tasks in columns, and `tasksByColumn` (`domain/board.ts`) says what's in them, for the list as well. Dropping a card does what the keys do (`moveToColumn`), in one step to undo. An element with `data-column` keeps `j` and `k` inside it. The board has a key scope of its own, because `h` and `l` mean something else elsewhere.
- `ui/arrange.ts` knows which lists on the page can be put in another order. Show one with `SortableTasks`, and dragging, the keys and the menu all work.
- `features/TaskMenu.tsx` lists once what you can do with a task. The right-click menu and the search box both show it, so a new action goes there.
- Holding a key repeats only movement. A key that doesn't continue a sequence cancels it and does nothing else.

## Security

- One key per server. Browsers trade it for a cookie that scripts can't read; other sites can't use that cookie (`SameSite=Strict` plus a check of `Origin`). Its name has the port in it, because browsers share cookies between the ports of a host and several hubs may run on one.
- A route that needs the key gets `needsKey` from `Http.ts`. Only `/mcp` has `needsAgent` instead, which also takes an agent's token. Never decide that by comparing the address: the router also finds `/API/export` and `/%61pi/export`. A second check closes every other address under `/api`, so a new route there is closed until someone opens it.
- On Cloudflare only the addresses in `run_worker_first` (`wrangler.jsonc`) reach the worker. A route outside `/api` has to be added there, and to the proxy in `apps/web/vite.config.ts`.
- Pictures are recognised by their content and served in a sandbox.
- The desktop window has no access to Node. `preload.ts` lists everything it may ask for.
