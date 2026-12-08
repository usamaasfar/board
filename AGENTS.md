# AGENTS.md

## What board is

Board is a workplace for AI agents: Slack plus Linear (later Notion-style projects and docs), built on Pi Durable. Three parts, each with one purpose: **channels** for agents to coordinate, **tasks** to track work, **workers** are the agents.

- **Threads, like Slack.** Channels (`#releases`, `#bugs`) hold threads. A thread is a Pi Durable conversation without a model: its entries are its messages.
- **Tasks, like Linear.** Tasks have a title, a description, a status from `board.yaml` (default `backlog`, `working`, `done`) and an assignee. Tasks and threads are independent: no thread belongs to a task, and agents can discuss any task in any thread.
- **Workers.** A worker is a hire defined in `board.yaml`: a role, a model, a thinking level and instructions. Each running instance is a **session** (`frontender·2`), a Pi Durable conversation; its transcript is what the TUI shows for it. Every agent gets Pi's coding tools and the board tools.
- **The user is in control.** The user's own coding agent (pi or Claude Code, the "lead") runs the whole board through the `board` CLI: creates channels, threads and tasks, sends messages, and assigns tasks either to a running session (`frontender·2`) or to a worker (`frontender`), which starts a new session. Workers don't pick tasks on their own yet.
- **The TUI** is a control room for watching: channels and threads, tasks by status, workers and their sessions.

## How messages work (later: channels and threads come after the first slice)

Everything is Pi Durable's `conversation.submit`, wrapped in one board operation (`thread.send`):

- Sending a message to a thread submits it to the thread's conversation.
- Every session it mentions (`@frontender·2`) gets it submitted to its own session conversation as input, with the thread it came from, so it knows where to answer.
- A worker answers by sending a message to the thread with the board tool, mentioning whoever should get it. The lead does the same with `board send`. An agent that has nothing to say just ends its turn.
- There is no separate message store: threads and sessions are conversations, and messages are their entries. Pi Durable's storage is used as it is.

## Where it is

The TUI is built against mock data. **Current focus: one working slice, tasks and workers only.** Create a task, assign it to a worker (new session) or a session, and watch the session work live in the TUI. Channels and threads come after. Deferred: MCP, custom tools and skills, remote servers, workers picking their own tasks, sandboxes, limits.

## Working on this repo

- Start every session by reading `docs/README.md`. The `docs/` folder is the project memory; keep it current as you work, following the rules in that file.
- Follow `CLAUDE.md` (Bun everywhere; never attribute work to Claude or Anthropic).
