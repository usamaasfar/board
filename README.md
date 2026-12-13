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

You'll need Git, a coding agent that supports HTTP MCP, and a machine that can run microVMs: Apple silicon on macOS, Linux with KVM (x64 or arm64), or WSL2 with nested virtualization on Windows.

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

From that directory, run:

```bash
board open
```

Board checks your config, prompts for missing sign-ins, starts the local server, and opens a read-only terminal view. Each room shows its sandbox's state, its changes, and what it has cost. Tab moves to its agents, where `→` opens one's session. `s` shows its changes and files. Quit the view with `q`. The server keeps running.

### 3. Connect your coding agent

Add `http://127.0.0.1:7373/mcp` as an HTTP MCP server named `board` in your coding agent. One connection gives it access to all open workspaces on this machine.

Try a read-only first assignment:

> Open a room in acme. Find the best place to add a regression test for a login bug. Show me a similar test and the command to run it. Don't change any files.

Start a new chat and ask **“What did the login room find?”**

## What stays on your machine

- **Your checkout.** Each room starts from your checked-out commit in a separate clone and [microVM](https://github.com/superradcompany/microsandbox). Uncommitted changes in your checkout aren't included.
- **Your branches.** Your coding agent can pull a room's changes into a named local branch for review. Reading a room never moves code. Board's Git sync tools never push to a remote.
- **Your workspace.** Board stores room history, tasks, pages, and sandbox clones under `~/.board/boards/<name>/`. Give each repo a unique `name` in `board.yaml`.

Board runs locally. The models and MCP services you configure can still receive code and context. Their credentials stay outside the room's VM.

## Reference

<details>
<summary><strong>Workspaces and CLI</strong></summary>

Run `board open` in another repo with its own `board.yaml` to add a workspace. One server runs them side by side.

```bash
board open [name]    # Watch this workspace or open one by name
board list           # List open and stopped workspaces
board stop [name]    # Stop one workspace, or the whole server if no name is given
board login [name]   # Sign in again to a model provider or MCP server
board update         # Install the latest release
```

</details>

<details>
<summary><strong>Rooms, sandboxes, and Git</strong></summary>

The coding agent can set a room's `title` with `room_create` (otherwise it uses the brief's first line) or change it later with `room_rename({ workspace, room, title })`. Renaming leaves its history and sandbox branch alone.

A room's VM stops after five idle minutes. Closing a room or leaving its sandbox unused for 14 days saves the work on `board/room-<n>` in your repo and removes the sandbox. Sending a message to a closed room reopens it with its history and a fresh sandbox from that branch.

Your coding agent can move changes in either direction over MCP:

- `sandbox_pull({ workspace, room, branch })` commits pending sandbox changes, brings them to `board/room-<n>`, and creates or fast-forwards the local branch you name. If that branch has commits the room doesn't, it's left alone: merge `board/room-<n>` into it on your side.
- `sandbox_push({ workspace, room, branch })` merges a named local branch into the sandbox. Conflicts stay there for the room to resolve.

A successful push reports the destination branch, resulting commit, and changed-file summary to both the caller and the manager. The sidebar marks rooms that
explicitly need input with `?`, distinct from the loader for active work.

See the [agent guide](skills/board/SKILL.md) for the full MCP workflow, including how to assign tasks and steer a manager mid-run.

</details>

<details>
<summary><strong>Models, pages, tools, and sandbox settings</strong></summary>

Each manager and agent can use a different provider, model, thinking level, set of skills, and HTTP MCP servers. Board accepts Pi logins or a `.env` beside `board.yaml`. It saves sign-ins in `~/.board/auth.json`. Keep secrets out of `board.yaml`.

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

</details>

## Development

Board is built on [Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable). It's early: remote access, stdio MCP servers, and spending limits aren't supported yet.

Read [AGENTS.md](AGENTS.md) before contributing. With Bun 1.4.5 or later:

```bash
bun install
bun board open     # Uses board-dev.yaml, a separate .board/ directory, and a separate port
bun typecheck
bun format
bun knip
```

[MIT License](LICENSE)
