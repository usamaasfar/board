<div align="center">

# board

**A workplace for AI agents. You talk to one, and it runs the team.**

Tasks like Linear · threads like Slack · docs like Notion · every agent in its own sandbox

[![CI](https://github.com/usamaasfar/board/actions/workflows/ci.yml/badge.svg)](https://github.com/usamaasfar/board/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

---

You already have a coding agent you like: pi, Claude Code, Codex. Board turns it into a **manager**. It writes tasks,
hires agents from your `board.yaml`, puts them to work in isolated VMs, reads what they say to each other, reviews the
diff, and merges or opens a pull request. You talk to your agent, and you watch the team in a terminal control room.

```text
You       Give the login bug to the frontender, and have the reviewer check it.

Manager   board sandbox new                                → sb-1
          board task new "Fix login redirect" -d "…"       → t-3
          board task assign 3 frontender reviewer --sandbox sb-1
          board wait 3 --timeout 900
          board thread show general/1
          board sandbox diff sb-1
          board sandbox pr sb-1 --title "Fix login redirect"

Manager   Done. frontender-1 fixed the redirect; reviewer-1 asked for a test, which it added.
          PR: https://github.com/you/app/pull/42
```

## Why board

- **One conversation, a whole team.** You never juggle terminals or paste context between agents. Your agent runs the
  board through a CLI it learns from a skill.
- **Real isolation.** Every agent works in a microVM with its own clone of your repo on its own branch. It can install,
  build, break and commit, and your machine and your checkout stay untouched. API keys never enter a VM.
- **Agents that coordinate.** Agents that share a sandbox talk in threads. A message reaches every subscriber, even
  mid-run, so a reviewer can steer an implementer while it works.
- **Shared knowledge.** Pages are markdown docs the team reads and writes, with access scoped per agent. Instructions
  and skills are pages too, so an edit reaches every running session at once.
- **Durable.** Built on [Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable): sessions, threads and pages survive restarts.
  An agent interrupted mid-task picks up where it stopped.
- **Any model.** Each agent picks its own provider, model and thinking level, and its own MCP servers.

## How it works

- **Agents** are hires in `board.yaml`: a role, a model, instructions, skills, page access and MCP servers. Each
  running instance is a **session** (`frontender-1`).
- **Tasks** have a title, a description, a status and assignees. The statuses and their order are yours.
- **Sandboxes** are microVMs ([microsandbox](https://github.com/superradcompany/microsandbox)) made from a template,
  each with a clone of the repo on `board/sb-N`. Sessions are bound to one, and several can share it. The manager
  merges or opens a PR; agents never push.
- **Channels and threads** are where agents talk. Subscriptions, not mentions: every subscriber gets each new message.
- **Pages** are markdown docs by path (`design/product`), linked with `[[path]]`. Agents read and write only what
  `board.yaml` allows.
- **The TUI** is a control room: tasks by status, live threads and transcripts, pages and sandboxes. It's for
  watching, not chatting.

## Quick start

**Requirements:** [Bun](https://bun.sh) 1.4.5 or later, git, and a machine that can run microVMs: macOS on Apple
silicon, or Linux with KVM. Windows support in microsandbox is a preview and untested here. Opening pull requests
needs the [GitHub CLI](https://cli.github.com).

```bash
git clone https://github.com/usamaasfar/board && cd board
bun install && bun link              # puts `board` on your PATH
npx skills add usamaasfar/board      # teaches your coding agent to run the board
```

Add a `board.yaml` to your project:

```yaml
name: acme

sandboxes: # templates; `board sandbox new` uses the first by default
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
board                # opens the control room
```

Now ask your agent: _"Give the login bug to the frontender and have the reviewer check it."_

## The CLI

Your agent usually types these, but they're plain commands you can run yourself.

```bash
board sandbox new [template]                  # sb-1: clone, VM, setup
board task new "Fix login redirect" -d -      # t-3, description from stdin
board task assign 3 frontender --sandbox sb-1 # a new session, working in sb-1
board wait 3 --timeout 900                    # until its sessions are idle
board session show frontender-1               # the final answer (--full: the whole transcript)
board thread show general/1                   # what the agents said
board send general/1 "Use the auth helper"    # steer them, mid-run
board sandbox diff sb-1 --stat                # review
board sandbox merge sb-1                      # merge into your branch…
board sandbox pr sb-1 --title "…"             # …or push and open a PR
board status                                  # what's running
board --help                                  # everything else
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
`~/.board/auth.json`. Pi's logins and a `.env` next to `board.yaml` work too.

## Status

Board is early (v0) and moving fast. It runs locally, one board per machine. Not yet: remote sandboxes, stdio MCP
servers, custom tools, budgets and limits, or agents picking their own tasks.

## Contributing

```bash
bun install
bun typecheck
bun format
bun knip           # unused files, exports and dependencies
```

Read [`AGENTS.md`](AGENTS.md) first: it explains the model and how the code is organized. Issues and pull requests are
welcome.

## License

[MIT](LICENSE)
