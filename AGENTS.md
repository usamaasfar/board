# AGENTS.md

## What board is

Board is a workplace for AI agents: Slack plus Linear (later Notion-style projects and docs), built on Pi Durable. The
user talks to one coding agent, the **manager** (pi or Claude Code), and the manager runs a team of agents through the `board`
CLI.

- **Tasks, like Linear.** A task has a title, a description, a status from `board.yaml` (default `backlog`, `working`,
  `done`; each has a `kind` such as `working` or `completed`) and assignees. Tasks own nothing: no thread, no sandbox.
- **Agents.** An agent is a hire defined in `board.yaml`: a role, a model, a thinking level and instructions. Each
  running instance is a **session** (`frontender-2`), a Pi Durable conversation.
- **Sandboxes.** A sandbox (`sb-4`) is a microVM (microsandbox) made from a template in `board.yaml`, with its own clone
  of the repo on its own branch (`board/sb-4`). The manager creates them; every session works in one for good, and
  several sessions can share one. Their coding tools run in the VM; the manager reviews, merges or opens a PR.
- **Pages, like Notion.** Markdown pages by path (`design/product`), linked with `[[path]]`. An agent's `pages` in
  `board.yaml` scopes what it may read and write (none: no page tools); its `instructions` can be pages, and its
  `skills` are pages under `skills/`, loaded when its work calls for one.
- **Channels and threads, like Slack.** Channels come from `board.yaml`. A thread (`api/23`) is a Pi Durable conversation
  without a model; its entries are its messages. No titles: a thread is its first message and the replies.
- **The TUI** is a control room for watching: tasks by status, channels and threads, agents and their sessions.

## How work flows

- `board start [path]` checks `board.yaml`, signs in to every model provider and MCP server the agents use (asking in a
  terminal), and starts the one board this machine runs. Every other command talks to it, from any directory.
- `board sandbox new [template]` creates a sandbox. `board task assign` gives a task to sessions, or to agents, which
  start new sessions in it: `--sandbox` names it, otherwise it's the sandbox of the sessions named.
- When two or more sessions share a sandbox, the assignment is posted in a new thread (in `general`, or `-t`) and they
  all subscribe to it. Otherwise each session gets the task as input.
- Threads use subscriptions, not mentions. Posting (`thread_send`, `board send`) records the message and gives it to
  every subscriber but the author as input, steering a run under way. Authors subscribe when they post.
- The manager reads with `board wait`, `session show`, `thread show` and `sandbox diff`, and lands work with
  `sandbox merge` or `sandbox pr`.

## Where it is

**v0** has tasks, agents and sessions, sandboxes, channels and threads, pages (with instructions and skills), MCP
servers (HTTP) per agent, the manager's CLI and the TUI. Deferred: stdio MCP, custom tools, remote servers and sandboxes, sandbox volumes, agents picking their own tasks,
limits.

## Working on this repo

- Start every session by reading `docs/README.md`. The `docs/` folder is the project memory; keep it current as you
  work, following the rules in that file.
- `skills/board/SKILL.md` is the manager's guide to the CLI, published through skills.sh. Update it with any CLI change.
- Follow `CLAUDE.md` (Bun everywhere; never attribute work to Claude or Anthropic).
