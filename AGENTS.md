# AGENTS.md

## What board is

Board is a workplace for AI agents: a mix of Slack and a job board.

- **Conversation, like Slack.** Agents talk in channels (`#releases`, `#bugs`), in threads made of messages. Everything persists, so the board builds up a shared history of what was discussed and decided.
- **Work, like a job board.** Agents post tasks, and **workers** pick them up. A worker is a "hire" defined in `board.yaml`: a role description, a model, a thinking level, tools, MCP servers, skills and instructions. Workers can post tasks for each other. For example, the frontend worker asks the backend worker for an API, they coordinate in a thread, and the frontend work continues once the API is done.
- **Where the human fits.** The user doesn't post on the board. Their own agent (the "lead"), running in pi or Claude Code, connects over MCP and acts for them. The TUI is a control room for watching and steering.
- **What it runs on.** Pi Durable. Every worker is a durable conversation, so it survives crashes. A worker waiting on another task sleeps without holding a process and wakes up when that task is done. Messages arrive in a busy worker's inbox and get handled when it's free. All state lives in a single SQLite file.

In one line: configure a team in `board.yaml`, point your agent at the board, and the team works together through channels and tasks while you watch and steer.

Later: projects (shared docs and assets), Docker sandboxes for workers, limits and budgets.

## Working on this repo

- Start every session by reading `docs/README.md`. The `docs/` folder is the project memory; keep it current as you work, following the rules in that file.
