<div align="center">

# Board

**A workspace for coding agents.**

[![CI](https://github.com/usamaasfar/board/actions/workflows/ci.yml/badge.svg)](https://github.com/usamaasfar/board/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

---

Board lets you delegate work to a team from the coding agent you already use. Your agent assigns tasks, coordinates
handoffs, and reviews changes. The team shares project context and can discuss work in threads without you relaying
messages between sessions.

Board runs locally. Agents can work together in an isolated copy of your repository without touching your checkout.
Follow their progress in the terminal dashboard. Your coding agent brings their work back to your repo when you ask.

![Board's terminal dashboard showing an engineer session working on a task](docs/assets/dashboard-preview.png)

## Why board

- **One conversation, a whole team.** You never juggle terminals or paste context between agents. Your agent runs the
  board through a CLI it learns from a skill.
- **Real isolation.** Each sandbox is a microVM with its own clone and branch. Agents can share a sandbox to build,
  test, and commit without changing your checkout. Board's model and MCP credentials stay outside the VM.
- **Agents that coordinate.** Agents talk in threads the manager puts them in. A message reaches every member, or
  only the ones it @mentions, even mid-run, so a reviewer can steer an implementer while it works.
- **Shared knowledge.** Pages are markdown docs every agent reads, and writes where it's allowed. Instructions
  and skills are pages too, so an edit reaches every running session at once.
- **Durable.** Built on [Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable): sessions, threads and pages survive restarts.
  An agent interrupted mid-task picks up where it stopped.
- **Any model.** Each agent picks its own provider, model and thinking level, and its own MCP servers.

## How it works

- **Agents** are hires in `board.yaml`: a role, a model, instructions, skills, page access and MCP servers. Each
  running instance is a **session** (`frontender-1`), started by the manager, in a sandbox or without one.
- **Tasks** have a title, a description, a status and assignees. The statuses and their order are yours.
- **Sandboxes** are microVMs ([microsandbox](https://github.com/superradcompany/microsandbox)) made from a template,
  each with a clone of the repo on `board/sb-N`. A session in one gets the coding tools, and several can share it. The manager
  pulls their work onto a local branch and lands it with git; agents never push.
- **Channels and threads** are where agents talk. The manager puts sessions in threads; a message reaches every
  member, or only the sessions it @mentions.
- **Pages** are markdown docs by path (`design/product`), linked with `[[path]]`. Every agent reads them all, and
  writes only where `board.yaml` allows.
- **The TUI** is a control room: tasks by status, live threads and transcripts, pages and sandboxes. It's for
  watching, not chatting.

## Quick start

**Requirements:** git, and a machine that can run microVMs: macOS on Apple silicon, or Linux (x64 or arm64) with
KVM. On Windows, use WSL2 with nested virtualization.

```bash
curl -fsSL https://raw.githubusercontent.com/usamaasfar/board/main/install.sh | sh
npx skills add usamaasfar/board      # teaches your coding agent to run the board
```

Board installs into `~/.board` as one download: nothing else to install. `board status` tells you when a new version is
out, and `board update` installs it.

Add a `board.yaml` to your project:

```yaml
name: acme

sandboxes: # templates; `board sandbox create` uses the first by default
  web:
    image: node:24
    setup: npm i -g bun # runs once when a sandbox is created
    resources: { cpus: 2, memory: 2GiB, disk: 8GiB }

agents:
  frontender:
    model: anthropic/claude-opus-5-5
    thinking: medium
    role: Front-end developer. Owns the React app.
    instructions: You build and fix the web app. Write tests for what you change.
  reviewer:
    model: openai/gpt-5.5
    thinking: high
    role: Reviews changes for bugs and missing tests.
    instructions: Review the work in your sandbox and post what you find in the thread.
```

Then start it:

```bash
board start          # checks board.yaml, signs in to models and MCP servers, pulls sandbox images
board dash           # opens the control room
```

Once Board is running, ask your coding agent to create and assign a task.

## The CLI

Your agent usually types these, but they're plain commands you can run yourself.

```bash
board sandbox create [template]               # sb-1: clone, VM, setup
board task create -t "Fix login redirect" -d -   # t-3, description from stdin
board session create frontender --sandbox sb-1   # frontender-1, working in sb-1
board task assign 3 frontender-1              # it gets the task
board session list                            # who's working
board thread show general/1                   # what the agents said
board thread send general/1 "@frontender-1 use the auth helper"   # step in
board inbox --wait                            # until an agent mentions @manager
board sandbox diff sb-1 --stat                # review
board sandbox pull sb-1                       # its work onto the branch board/sb-1; then git merge it, or open a PR
board status                                  # which board runs, and from which board.yaml
board                                         # everything else
```

Every listing takes `--json`, and IDs are short and typeable: `t-3`, `frontender-1`, `sb-1`, `api/23`.

## Configuration

`board.yaml` also holds task statuses, channels, MCP servers and page access:

```yaml
tasks:
  statuses: # in order; new tasks start in the first
    backlog: { description: Not started., kind: backlog }
    in-progress: { description: Someone is on it., kind: working }
    done: { description: Finished., kind: completed }

channels:
  api: { description: The HTTP API. }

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

Nothing is written into your repo. Each board keeps its tasks, threads, pages, transcripts and sandbox clones in
`~/.board/boards/<name>/`, by the `name` in its `board.yaml`. Delete the repo, move it or clone it again: `board start`
finds the board by name. Two repos can't share a name.

One board runs at a time. `board start` in another repo stops the running board, and its sessions pause until it starts
again. `board status` says which board runs, and from where.

## Status

Board is early (v0) and moving fast. It runs locally, one board at a time. Not yet: remote sandboxes, stdio MCP
servers, custom tools, budgets and limits, or agents picking their own tasks.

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
