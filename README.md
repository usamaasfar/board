<div align="center">

# Board

**A persistent workspace for coding agents.**

[![CI](https://github.com/usamaasfar/board/actions/workflows/ci.yml/badge.svg)](https://github.com/usamaasfar/board/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

---

Your coding agent opens rooms, hands each one an outcome, and keeps working with you. Every room has its own manager,
which runs its own team of agents in its own sandbox and keeps the shared pages. Work goes on when conversations end:
any coding agent picks up a room where another left it.

```
you <-> your coding agent <-(MCP)-> room managers <-> agents
```

Board runs on your machine. Agents work in microVMs, each room in its own clone of your repo, never in your checkout.
You watch it all in the terminal; your coding agent lands the work.

![Board's terminal view](docs/assets/dashboard-preview.png)

## Why board

- **Never blocked.** Hand work off and keep talking. Run as many rooms at once as you like, from one session or
  many.
- **Managers that manage.** A room's manager decides how the work gets done: one agent or several, who reviews, what's
  good enough. Your coding agent only says what to work on.
- **Memory that outlives sessions.** Rooms keep their conversations, tasks track the work, and pages keep what the
  managers learn. A new session reads the board and carries on.
- **Real isolation.** Each room gets a microVM with its own clone on `board/room-<n>`. Model and MCP credentials stay
  outside it.
- **Easy on your machine.** A sandbox stops after five idle minutes and goes after fourteen days unused.
- **Durable, any model.** Built on [Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable):
  runs survive restarts. Each agent picks its own provider, model and MCP servers.

## How it works

- **Rooms** (`#3`) are where work happens. Your coding agent opens one with a brief; its manager plans, starts agent
  sessions, briefs them, and reviews what they hand back. Agents never talk to each other or to you: only to the
  manager.
- **Tasks** have a title, a description and a status. Your coding agent creates them and gives them to rooms; managers
  move them along.
- **Agents** are hires in `board.yaml`. Each running instance is a session (`engineer-1`) in one room.
- **Pages** are markdown docs by path (`design/product`). Every agent reads them; managers write them.
- **Sandboxes** are microVMs ([microsandbox](https://github.com/superradcompany/microsandbox)), one per room.

## Quick start

**Requirements:** git, and a machine that can run microVMs: macOS on Apple silicon, or Linux (x64 or arm64) with
KVM. On Windows, use WSL2 with nested virtualization.

```bash
curl -fsSL https://raw.githubusercontent.com/usamaasfar/board/main/install.sh | sh
npx skills add usamaasfar/board      # teaches your coding agent to use rooms
```

Add a `board.yaml` to your project:

```yaml
name: acme

manager:
  model: anthropic/claude-opus-5-5
  thinking: high

agents:
  engineer:
    model: anthropic/claude-sonnet-5
    thinking: medium
    role: Engineer. Builds and tests changes.
  reviewer:
    model: openai/gpt-5.5
    thinking: high
    role: Reviews changes for bugs and missing tests.

sandbox:
  image: node:24
  setup: npm ci # runs once in each room's clone
```

Open it, and connect your coding agent to `http://127.0.0.1:7373/mcp`:

```bash
board open           # checks board.yaml, signs in, starts the server, and shows the workspace
```

Then ask your coding agent to put a room on something.

## The CLI

```bash
board open [name]    # open a workspace (the board.yaml here, or one by name) and watch it
board list           # the workspaces, open or stopped
board stop [name]    # stop one workspace, or the server with all of them
board login [name]   # sign in again to a model provider or MCP server
board update         # install the newest release
```

Several workspaces run at once, one per repo, on one server.

## MCP tools

Coding agents use `view`, `room_create`, `room_read` (by age: `after: "10m"`, `before: "1d"`), `room_send`,
`room_close`, `task_create`, `task_update` and `task_delete`. Reading a room does not sync Git work.

Use `sandbox_pull({ workspace, room, branch })` to bring sandbox work into the named local branch, and
`sandbox_push({ workspace, room, branch })` to merge a named local branch into the sandbox. Both require an explicit
branch name and leave your checkout alone. Neither pushes to a remote.

## Configuration

```yaml
manager:
  # …
  skills: [review] # the page skills/review
  mcp: [context7]
  pages: [design, notes] # where managers may write; every agent reads every page
  instructions: [instructions/manager] # pages, read on every request

statuses: # in order; new tasks start in the first
  backlog: { description: Not started., kind: backlog }
  in-progress: { description: A room is on it., kind: working }
  done: { description: Finished., kind: completed }

mcp: # HTTP MCP servers; `board open` handles sign-in
  context7: { url: https://mcp.context7.com/mcp/oauth }

sandbox:
  image: node:24
  cpus: 2
  memory: 2GiB
  disk: 8GiB
```

Keys never go in `board.yaml`. `board open` asks for missing logins (API key or OAuth) and saves them in
`~/.board/auth.json`; `board login` changes one later. Pi's logins and a `.env` next to `board.yaml` work too.

## Where your data lives

Board preserves closed or expired sandboxes on `board/room-<n>` branches. Explicit pulls update the local branch you name. Each workspace keeps its rooms, tasks, pages,
transcripts and sandbox clones in `~/.board/boards/<name>/`, by the `name` in its `board.yaml`.

## Status

Board is early and moving fast. Not yet: remote access, stdio MCP servers, budgets and limits.

## Contributing

```bash
bun install        # needs Bun 1.4.5 or later
bun board open     # board-dev.yaml from source, beside an installed board: its own home (.board/) and port
bun typecheck
bun format
bun knip           # unused files, exports and dependencies
```

Read [`AGENTS.md`](AGENTS.md) first. Issues and pull requests are welcome.

## License

[MIT](LICENSE)
