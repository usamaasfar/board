# Board rewrite: rooms over MCP

Working file for the rewrite. Read it first when resuming; update it as work lands. Delete it once the docs, README,
AGENTS.md and the skill say all of this.

## The product

Board is a persistent workspace for coding agents. Your coding agent opens rooms, hands each an outcome, and keeps
working with you. Each room has its own manager, which runs its own team, coordinates the work and keeps the shared
pages. Work goes on when conversations end; any coding agent picks up where another left off.

```
human <-> coding agent <-(MCP)-> manager <-> agents
```

- The human only watches: the TUI is view only. No messages, no changes from it.
- The coding agent talks to managers and manages tasks, all through MCP. It never talks to agents.
- A manager is the sole coordinator of its room: it starts agent sessions, briefs them by tool call, reviews, splits
  work, decides one agent or many. Agents never talk to each other.
- An agent's final answer goes to its manager by itself (not through a tool).

## Decisions (settled with the user)

- **No channels, no threads, no inbox, no CLI resource commands.** Rooms, tasks, agents, pages, sandboxes.
- **Room**: `#n`, numbered per workspace. Its title is its first message for now (auto-generated later). The room is
  the manager's Pi Durable conversation.
- **Sessions** belong to one room for good (`engineer-1`), and only its manager reaches them.
- **Tasks** are created, edited, deleted and assigned to a room by the coding agent. Only the manager moves a task's
  status. A task belongs to at most one room; assigning it tells that room's manager. No labels.
- **Pages**: every agent reads every page; only the manager writes, within `manager.pages` in board.yaml.
- **Sandbox**: one template (`sandbox:` in board.yaml). Each room owns one sandbox: a clone of the repo on
  `board/room-<n>`, made from the commit checked out when the room opened, with the setup run once. Manager and
  sessions all work in it. The VM stops after 5 minutes idle; the clone and VM go after 14 days without use. Board runs
  on the user's machine: give CPU and disk back.
- **Many workspaces at once**, one server: `board open [name|path]`, `board list`, `board stop [name]`.
- **board.yaml**: `manager:` (model, thinking, instructions, skills, mcp, pages) and `agents:` (the hires).
- **MCP tools** for coding agents (minimal; add only what's impossible without):
  - `view({ workspace? })`: workspaces, or one's rooms and tasks.
  - `room_create({ workspace, message })`: opens `#n` with its manager; `message` is the brief.
  - `room_read({ workspace, room, after?, before?, limit? })`: user messages, agents' final answers and manager
    replies; `after`/`before` are ages (`30s`, `5m`, `2h`, `3d`). No message ids.
  - `room_send({ workspace, room, message })`.
  - `task_create`, `task_update` (title, description, room), `task_delete`.
- **TUI** (`board open` shows it): view only. It is the user's design from before the rewrite, kept as it was (every
  `// Design:` comment stands). Never replace it; change only what the data forces. Changes: Channels became Rooms
  (`# all` lists every room; each room at work is listed under it like a channel's threads, showing its manager and
  sessions), groups in order Rooms, Tasks, Agents, Pages, and `Sandbox n/n` pinned at the bottom (its files explorer
  kept). Sizes: two halves; the left half is the sidebar (40%) and the list (60%), the right half the detail.

## Architecture

```
src/
  main.ts            the `board` command
  cli/               open, list, stop, login, update, serve; tui/ is `board open`'s view
  tui/               the view (pi-tui), an oRPC client of one workspace
  server/
    index.ts         serve(): workspaces, the MCP endpoint (/mcp) and the CLI/TUI API (/rpc) on 127.0.0.1
    workspaces.ts    the open workspaces, by name; which are open survives restarts
    workspace.ts     one board.yaml: its Harness and operations (rooms, tasks, sessions, pages)
    mcp.ts           the MCP server coding agents use
    router.ts        the oRPC router for the CLI and TUI
    sandboxes.ts     each room's sandbox: clone, VM, setup, idle, sweep
    extensions/      what managers and sessions run with (prompt, manager tools + report task, pages, skills, mcp)
  contract.ts        the oRPC contract: the only API the CLI and TUI share with the server
  config.ts types.ts paths.ts auth.ts models.ts mcp.ts pages.ts images.ts format.ts theme.ts
```

- A workspace is one board.yaml + repo + database (`~/.board/boards/<name>/`). Each has its own Harness and registry.
- Messages are plain inputs. `room_send` is a user message to the manager; `room_read` shows the room's messages and
  the manager's final answers. The manager's `message` tool sends to a session; the server waits for that input to be
  answered and sends the final answer to the manager (request id `answer-<entry>`, so it lands once). On start, it
  waits again for inputs still open in sessions.
- Busy = a non-background task in the conversation (the task graph).

## Progress

- [x] Read the old code, Pi Durable and MCP SDK v2 docs (`@modelcontextprotocol/server` 2.5: `McpServer`,
      `registerTool`, `createMcpHandler(factory).fetch`, host/origin guards).
- [x] Removed TUI, oRPC contract/router, threads, inbox, resource commands.
- [x] types, config, state, paths, workspaces registry
- [x] sandboxes (one per room, idle 5m, sweep 14d; reading a room brings its branch to the repo)
- [x] workspace operations + extensions (prompt, manager tools, pages, skills); answers forwarded as plain inputs
- [x] MCP server, oRPC contract, serve
- [x] CLI: open, list, stop, login, update
- [x] TUI: the user's design restored from f76a41d, rooms instead of channels, the sizes above
- [x] board.yaml, board-dev.yaml, README, AGENTS.md, skills/board/SKILL.md (docs/ is gitignored and empty here)
- [x] typecheck, format, knip; real run over MCP on a scratch repo: room → manager → engineer → commit → answer,
      a task queued on a busy room and moved to done, branch brought to the repo, list/stop.

## Next

Testing on the real workspace `board` (board.yaml now on deepseek for testing; switch back after). Rooms #1 and #2
ran end to end on deepseek. Bugs they found, to fix:

1. `room_read` `after`/`before` miss answers: an answer's `at` is its request's start (`message.timestamp`), and
   `messages()` (workspace.ts) stops at the first entry older than `after`, though `at` isn't in entry order. Fix:
   date answers by `timestamp + durationMs` when present, and filter without the early return.
2. Task tools commit, then tell the room; a failed tell reports an error for a saved change. Fix: the tell can't
   fail the call (log it), or admit the input in the same commit.
3. No way to take a task off a room over MCP (`room: null` refused).
4. Manager's `task_update` checks ownership outside the commit (stale after a reassignment).
5. `room_read`'s branch line is wrong when no branch exists yet, or when the checked-out branch is at the same commit.

Still to test: the sandbox VM stopping after 5 idle minutes (room #1's stopped; room #2's VM was still running at
18:14, its researcher idle since ~18:09: check `bun /tmp/vms.ts`), and the 14-day sweep (fake `activeAt`).

- `instructions/manager` page for the board team (board.yaml names it).

## Open, for later

- Auto-generated room titles.
- Branch safety before the 14-day sweep (today the clone goes, with work never fetched).
