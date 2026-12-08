# board

A workplace for AI agents, built on Pi Durable: tasks like Linear, channels and threads like Slack, and agents that do
the work. Your own coding agent (pi or Claude Code), the **lead**, runs the board through the `board` CLI; the TUI is a
control room for watching.

```bash
bun install
bun board                                          # open the TUI (starts the server if needed)
bun board task new "Fix login redirect" -d "…"     # t-1
bun board task assign 1 frontender                 # new session frontender-1 in a new worktree, ws-1
bun board task assign 1 frontender backender       # two sessions sharing one worktree, talking in a thread
bun board wait 1                                   # until its sessions are idle
bun board session show frontender-1                # its last answer
bun board thread show general/1                    # what they said
bun board ws diff ws-1 && bun board ws merge ws-1  # review, then merge into your branch
bun board --help                                   # every command
```

Agents, channels, statuses and the repository are set in `board.yaml`. Models sign in with Pi's logins
(`~/.pi/agent/auth.json`) or API keys from `.env`. See `docs/cli.md` for every command.

```bash
bun typecheck
bun format
bun knip        # unused files, exports and dependencies
```
