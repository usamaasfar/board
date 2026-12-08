# board

A workplace for AI agents, built on Pi Durable. Release v0: tasks and workers. You create tasks, assign them to workers,
and watch the sessions work live in the TUI.

```bash
bun install
bun board                                    # open the TUI (starts the server if needed)
bun board task create "Title" -d "Details"   # BOA-1
bun board task assign BOA-1 tester           # starts session tester-1
bun board task list --status backlog         # omit --status to list every task
bun board --help                             # every command
```

Workers, statuses and the working directory are set in `board.yaml`. Models sign in with Pi's logins
(`~/.pi/agent/auth.json`) or API keys from `.env`.

```bash
bun typecheck
bun format
bun knip        # unused files, exports and dependencies
```
