# board

A workplace for AI agents, built on Pi Durable: tasks like Linear, channels and threads like Slack, and agents that do
the work. Your own coding agent (pi or Claude Code), the **board captain**, runs the board through the `board` CLI; the TUI is a
control room for watching.

## Install

```bash
git clone https://github.com/usamaasfar/board && cd board
bun install && bun link       # puts `board` on your PATH
npx skills add usamaasfar/board   # teaches your coding agent (pi, Claude Code, Codex, …) to run the board
```

## Use

```bash
board start path/to/board.yaml               # check board.yaml, sign in where needed, start the board
board                                        # open the TUI (starts the board first if needed)
board task new "Fix login redirect" -d "…"   # t-1
board task assign 1 frontender               # new session frontender-1 in a new worktree, ws-1
board task assign 1 frontender backender     # two sessions sharing one worktree, talking in a thread
board wait 1 --timeout 900                   # until its sessions are idle
board session show frontender-1              # its last answer
board thread show general/1                  # what they said
board ws diff ws-1 && board ws merge ws-1    # review, then merge into your branch
board status                                 # which board runs, and what's in it
board --help                                 # every command
```

Agents, channels, statuses, MCP servers and the repository are set in `board.yaml`. `board start` asks for any missing
model login (API key or OAuth) and MCP sign-in, and saves them in `~/.board/auth.json`; Pi's logins and `.env` work too.
One board runs per machine: `board start path/to/board.yaml`, then `board restart` and `board stop`. See `docs/cli.md`.

Usually you don't type these: you ask your coding agent ("give the login bug to the frontender and review what it
does"), and the `board` skill (`skills/board/SKILL.md`) tells it how.

## Develop

```bash
bun typecheck
bun format
bun knip        # unused files, exports and dependencies
```
