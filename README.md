<div align="center">

# Board

**A persistent workspace for coding agents.**

[Get started](#get-started) · [Agent guide](skills/board/SKILL.md) · [Releases](https://github.com/usamaasfar/board/releases)

</div>

Ask your coding agent to take care of a bug while you work together on something else. Close the chat. Come back tomorrow with a different agent and ask, **“Where did we leave off?”**

Board keeps the work going on your machine. Each **room** has its own AI manager, a team it can call on, and an isolated copy of your repo. The conversation, decisions, and code stay with the room.

## One conversation, several rooms

Here's what you might ask your coding agent:

> Put a room on the login redirect bug. Reproduce it, fix it, and add a regression test. In another room, find out why startup got slower. No changes there yet. Let's keep working on the dashboard here.

The two rooms run in parallel. Each manager decides how to approach the work, which agents to bring in, and what to send back for another pass. You and your coding agent keep your checkout to yourselves.

Later, even in a fresh session, your agent can read both rooms and catch you up:

```text
#1  Login redirect      Fix ready for review. The new test failed before the fix and passes now.
#2  Slow startup        Found two calls to load the same config. No files changed.
```

> Show me the login diff. Tell the startup room to fix the duplicate read and measure the difference.

The startup manager already knows what it tried. And when a finding matters beyond one room, managers can write it down on **shared pages** that every agent in the workspace can read.

## Get started

You'll need Git 2.41 or later on the host, a coding agent that supports HTTP MCP, and a machine that can run microVMs: Apple silicon on macOS, Linux with KVM (x64 or arm64), or WSL2 with nested virtualization on Windows. Board checks the host Git version at startup. Git inside the sandbox does not have this version requirement.

### 1. Install Board and the agent skill

```bash
curl -fsSL https://raw.githubusercontent.com/usamaasfar/board/main/install.sh | sh
npx skills add usamaasfar/board
```

The [skill](skills/board/SKILL.md) teaches your coding agent how to brief a room, pick up existing work, and bring changes back for review.

### 2. Give your repo a team

Create `board.yaml` at the root of your repo. Here's a starting point for an npm project. Choose models you have access to and adjust the sandbox image and setup command for your project.

```yaml
name: acme

manager:
  model: openai/gpt-5.5
  thinking: high

agents:
  engineer:
    model: openai/gpt-5.5
    thinking: medium
    role: Reproduce bugs, implement fixes, and run tests.

sandbox:
  image: node:24 # needs git: agents commit in the sandbox
  setup: npm ci
```

Then start its Board:

```bash
board start .
```

Board checks your config, asks for any missing sign-ins, pulls the sandbox image, and starts the Board in the background. It prints the Board's name and its MCP URL, such as `http://127.0.0.1:7373/mcp`. The URL stays the same across restarts.

### 3. Connect your coding agent

Add the URL as an HTTP MCP server named `board` in your coding agent. Each Board has its own URL; connect the one for the repository you're working in.

Try a read-only first assignment:

> Open a room. Find the best place to add a regression test for a login bug. Show me a similar test and the command to run it. Don't change any files.

Start a new chat and ask **“What did the login room find?”**

### 4. Watch it work

```bash
board
```

opens a read-only terminal view of the running Board: its rooms, their sessions and sandboxes, tasks, and pages. Each room shows its sandbox's state, its changes, and what it has cost. Tab moves to its agents, where `→` opens one's session. `s` shows its changes and files. Quit with `q`; the Board keeps working.

## What stays on your machine

- **Your checkout.** Each room starts from your checked-out commit in a separate clone and [microVM](https://github.com/superradcompany/microsandbox). Uncommitted changes in your checkout aren't included.
- **Your branches.** Your coding agent puts a room's work on a branch you name for review, and only when asked. Reading a room never moves code. Board never pushes to a remote.
- **Your Boards.** Each Board keeps its history, tasks, pages, sign-ins and sandbox clones under `~/.board/workspaces/<name>/`. Give each repo a unique `name` in `board.yaml`.

Board runs locally. The models and MCP services you configure can still receive code and context. Their credentials stay outside the room's VM.

## Reference

<details>
<summary><strong>Boards and the CLI</strong></summary>

A Board is one `board.yaml` and its repository, running as its own process with its own MCP URL. Run as many as you like.

```bash
board start <path> [--port N]   # Start the Board of a board.yaml, or of a directory with one
board stop <name>               # Stop it; its rooms pick up where they were when it starts again
board restart <name>            # Stop and start it from its board.yaml, keeping its URL
board reload <name>             # Apply changes to board.yaml without stopping work
board status [name]             # Every Board, running or stopped, or one in detail
board                           # Watch the running Board (choose one when several run)
board open <name>               # Watch a running Board by name
board login [name]              # Sign a Board in to a model provider or MCP server
board logout [name]             # Remove one of a Board's sign-ins
board update                    # Install the latest release and restart running Boards
```

`stop`, `restart` and `reload` take `--all` for every running Board.

`reload` keeps the old configuration when the new one doesn't work, and says why. Roles, instructions, skills, MCP servers, page scopes and statuses apply at the next request, to existing managers and sessions too (a grant removed is gone); models and thinking levels to new sessions; sandbox settings to the next VM. A new model provider or MCP server needs `board login` first. Changing `name` or `cwd` needs `restart`.

</details>

<details>
<summary><strong>Rooms, sandboxes, and Git</strong></summary>

A room is open or closed, and working or idle. Its manager says when it needs a decision. The coding agent can name a room with `room_create` (otherwise it uses the brief's first line) or rename it with `room_rename`. Renaming leaves its history and branch alone. Passive Board notices stay in history without making a manager's answer look outdated. Queued inputs are shown in delivery order and timestamped when delivered. Passive notices show when they were created, even if they appear later in the conversation.

A room's VM stops after five idle minutes. Closing a room or leaving its sandbox unused for 14 days saves the work on its branch in your repo, `board/<board>/room-<n>` (each Board has its own, so several Boards can share a repo), and removes the sandbox. `room_reopen` brings a closed room back with its history, and sending it a message does too; while the close is still saving its work, the message waits and reopens the room once it's done. Its next sandbox is a fresh clone of that branch.

Your coding agent moves work in either direction over MCP:

- `sandbox_push({ room, branch })` commits the room's pending work and puts it on the branch you name, creating it or fast-forwarding it. A branch with commits the room doesn't have stays as it is, and the branch you have checked out is never changed.
- `sandbox_pull({ room, branch })` merges a branch of your repo into the room. Conflicts stay there for its manager to resolve.

Both report in the room's history. If a transfer is still under way when the tool returns, read its result there. Failures already known when the tool returns are MCP tool errors, including pulls that leave conflicts for the manager. If a push is refused because the target has commits the room doesn't, pull that branch into the room and resolve any conflicts before retrying, or push to a new branch.

See the [agent guide](skills/board/SKILL.md) for how a coding agent uses rooms, tasks and pages.

</details>

<details>
<summary><strong>MCP tools</strong></summary>

| Tool                                                                                 | What it does                                                                              |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `view`                                                                               | The Board at a glance: open rooms, what needs you, outstanding tasks                      |
| `room_create`, `room_send`                                                           | Open a room with a brief, or message it; both take images, and `room_send` a `followUp`   |
| `room_read`                                                                          | A room now and its manager's latest answer; with `page` or `limit`, your exchange with it |
| `room_sessions`, `room_session_read`                                                 | Its manager and agent sessions; one session's latest answer, or its record by page        |
| `room_stop`, `room_continue`                                                         | Stop a room's work, or let its manager carry on from a run that ended without an answer   |
| `room_rename`, `room_close`, `room_reopen`                                           | Rename, close or reopen a room                                                            |
| `task_list`, `task_read`, `task_create`, `task_update`, `task_delete`                | Commitments across rooms                                                                  |
| `page_list`, `page_read`, `page_write`, `page_delete`, `page_history`, `page_search` | Shared pages, with versions                                                               |
| `sandbox_pull`, `sandbox_push`                                                       | Move work between your repo and a room                                                    |

</details>

<details>
<summary><strong>Models, pages, tools, and sandbox settings</strong></summary>

Each manager and agent can use a different provider, model, thinking level, set of skills, and HTTP MCP servers. A Board's sign-ins are its own, saved in `~/.board/workspaces/<name>/auth.json`; `board login` adds one and `board logout` removes one. API keys can also come from the environment or a `.env` beside `board.yaml`. Keep secrets out of `board.yaml`.

These optional settings extend the example above. Add them to the corresponding sections rather than duplicating keys.

```yaml
manager:
  skills: [review] # Reads the skills/review page
  instructions: [instructions/manager] # Reads this page on every request
  pages: [design, notes] # Limits where managers can write
  mcp: [context7]

mcp:
  context7: { url: https://mcp.context7.com/mcp/oauth }

statuses: # New tasks start in the first status
  backlog: { description: Not started., kind: backlog }
  in-progress: { description: A room is on it., kind: working }
  done: { description: Finished., kind: completed }

sandbox:
  cpus: 2
  memory: 2GiB
  disk: 8GiB
```

Pages are shared Markdown documents by path. Every manager and agent reads them; managers write where `pages` allows, and the coding agent writes and deletes. Every version is kept, and a deleted page keeps its history.

</details>

## Development

Board is built on [Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable). It's early: remote access, stdio MCP servers, and spending limits aren't supported yet.

Read [AGENTS.md](AGENTS.md) before contributing. With Bun 1.4.5 or later:

```bash
bun install
bun dev            # Starts board-dev.yaml with the repo's .board/ as its home (asking for its sign-ins the first time), and watches it
bun board status   # Any other command, against that home
bun typecheck
bun format
bun knip
```

[MIT License](LICENSE)
