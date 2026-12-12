<div align="center">

# Board

**A workspace for coding agents.**

[![CI](https://github.com/usamaasfar/board/actions/workflows/ci.yml/badge.svg)](https://github.com/usamaasfar/board/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

---

Board gives you a team of coding agents you manage like email. Start a session with what you want done: its manager
plans it, brings in agents, checks their work and comes back with a result to try or one decision for you. Reply, and
it goes on. Settle it when you're happy.

Board runs locally. Each session works in an isolated copy of your repository, in a microVM, without touching your
checkout. Its manager brings the work back to a branch in your repo, or opens a pull request when you ask.

![Board's terminal dashboard showing an engineer session working on a task](docs/assets/dashboard-preview.png)

## Why board

- **You judge, the board operates.** You never brief agents, move tasks or relay messages. A session reaches your
  inbox only when its manager has something for you.
- **Many sessions, one place.** Switch between pieces of work like email threads; settled work disappears.
- **Real isolation.** Each session's sandbox is a microVM with its own clone and branch. Model and MCP credentials
  stay outside the VM.
- **Shared knowledge.** Pages are markdown docs every agent reads, and writes where it's allowed. Instructions and
  skills are pages too, so an edit reaches every running session at once.
- **Durable.** Built on [Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable): managers,
  agents and pages survive restarts. A manager waiting on an agent picks up where it stopped.
- **Any model.** Each agent picks its own provider, model and thinking level, and its own MCP servers.

## How it works

- **Sessions** (`#4`) are your pieces of work: a conversation with a manager, a sandbox, and the agents it brings in.
- **The manager** is an agent in `board.yaml`. It talks to each agent in that agent's own session, waits for the
  answer, keeps the tasks and pages, and lands the work.
- **Agents** are hires in `board.yaml`: a role, a model, instructions, skills, page access and MCP servers.
- **Sandboxes** are microVMs ([microsandbox](https://github.com/superradcompany/microsandbox)) with a clone of the
  repo on `board/sb-N`. Agents never push; the manager pulls onto your local branch, or opens a PR when you ask.
- **Tasks and pages** are the board's record: what's being done and what the team knows. Managers keep them; you
  watch them beside your sessions.

## Quick start

**Requirements:** git, and a machine that can run microVMs: macOS on Apple silicon, or Linux (x64 or arm64) with
KVM. On Windows, use WSL2 with nested virtualization.

```bash
curl -fsSL https://raw.githubusercontent.com/usamaasfar/board/main/install.sh | sh
```

Board installs into `~/.board` as one download: nothing else to install. `board status` tells you when a new version is
out, and `board update` installs it.

Add a `board.yaml` to your project:

```yaml
name: acme

sandboxes: # every session's sandbox uses the first
  web:
    image: node:24
    setup: npm i -g bun # runs once when a sandbox is created
    resources: { cpus: 2, memory: 2GiB, disk: 8GiB }

agents:
  manager: # required: runs each session
    model: anthropic/claude-opus-5-5
    thinking: high
    role: Runs one piece of work and brings it back ready to test.
  frontender:
    model: anthropic/claude-opus-5-5
    thinking: medium
    role: Front-end developer. Owns the React app.
    instructions: You build and fix the web app. Write tests for what you change.
  reviewer:
    model: openai/gpt-5.5
    thinking: high
    role: Reviews changes for bugs and missing tests.
    instructions: Review the work in your sandbox and answer with what you find.
```

Then start it:

```bash
board start          # checks board.yaml, signs in to models and MCP servers, pulls sandbox images
board desk           # your sessions with their managers
board view           # watch the board: agents, tasks, pages (another terminal, or instead)
board dash           # both side by side
```

In the desk, `ctrl+n` starts a session: write what you want done. `↑↓ ⏎` open a session waiting for you, `ctrl+o`
lists them all, `ctrl+e` settles the open one; in `dash`, `ctrl+l` moves to the board to look around.

## Configuration

`board.yaml` also holds task statuses, MCP servers and page access:

```yaml
tasks:
  statuses: # in order; new tasks start in the first
    backlog: { description: Not started., kind: backlog }
    in-progress: { description: Someone is on it., kind: working }
    done: { description: Finished., kind: completed }

mcp: # HTTP MCP servers; `board start` handles sign-in
  context7: { url: https://mcp.context7.com/mcp/oauth }

agents:
  reviewer:
    # …
    mcp: [context7]
    skills: [review] # the page skills/review
    pages: { design: read, notes: write }
    instructions: [instructions/engineer, instructions/reviewer] # pages, read on every request
```

Keys never go in `board.yaml`. `board start` asks for missing logins (API key or OAuth) and saves them in
`~/.board/auth.json`; `board login` changes one later. Pi's logins and a `.env` next to `board.yaml` work too.

## Where your data lives

Nothing is written into your repo but the `board/sb-N` branches managers pull onto. Each board keeps its tasks,
pages, transcripts and sandbox clones in `~/.board/boards/<name>/`, by the `name` in its `board.yaml`. Delete the
repo, move it or clone it again: `board start` finds the board by name. Two repos can't share a name.

One board runs at a time. `board start` in another repo stops the running board, and its sessions pause until it starts
again. `board status` says which board runs, and from where.

## Status

Board is early (v0) and moving fast. It runs locally, one board at a time. Not yet: remote sandboxes, stdio MCP
servers, custom tools, budgets and limits.

## Contributing

```bash
bun install        # needs Bun 1.4.5 or later
bun board start    # board-dev.yaml from source, beside an installed `board`: its data stays in the repo's .board/
bun typecheck
bun format
bun knip           # unused files, exports and dependencies
```

Read [`AGENTS.md`](AGENTS.md) first: it explains the model and how the code is organized. Issues and pull requests are
welcome.

## License

[MIT](LICENSE)
