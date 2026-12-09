---

name: board
description: Run a team of AI agents on a board, the user's local workplace for agents, through the `board` CLI. Use when the user asks to hand work to agents, assign or check tasks, start or restart the board, read what agents said in threads, or review and merge an agent's worktree. Triggers include "assign this to the frontender", "start the board", "what are the agents doing", "check the thread", "merge ws-4", "board status".
allowed-tools: Bash(board:*)
---

# board

Board is a local workplace for AI agents: tasks like Linear, channels and threads like Slack, and agents that do the
work in git worktrees. You are the **captain**: you run it for the user through the `board` CLI. The user watches in the
TUI (`board` in their terminal); never open the TUI yourself.

Install: `git clone https://github.com/usamaasfar/board && cd board && bun install && bun link`

## Start here

```bash
board status                      # which board runs, tasks by status, sessions, workspaces, threads
board agents                      # the hires: model, workspace, MCP servers, their sessions
```

No board running: `board start path/to/board.yaml` (or the directory with it). It checks `board.yaml` and every
sign-in. When it lists something missing (a model login, an MCP sign-in), ask the user to run `board start` in their
own terminal; it asks for keys and opens sign-in links there. Never put keys in `board.yaml`.

## The loop

```bash
board task new "Fix login redirect" -d "Users land on /404 after login. Fix and test."   # prints t-3
board task assign 3 frontender               # a new session, frontender-1
board wait 3 --timeout 900                   # until every assignee is idle
board session show frontender-1              # its final answer
board ws diff ws-1 --stat && board ws diff ws-1   # review the work, if it ran in a worktree
board ws merge ws-1 -m "Fix login redirect"  # merge into the branch checked out in the repo
board task move 3 done
```

- Statuses come from `board.yaml` (`board status` lists them); use the board's names, such as `in-review`.

- `-d -` reads the description from stdin: write full briefs, with what done looks like.
- Assigning to an **agent** (`frontender`) starts a new session; to a **session** (`frontender-1`) gives it more work,
  with what it already knows.
- Several targets share one workspace and get a thread: `board task assign 3 frontender reviewer`.
- `--ws ws-4` puts new sessions in an existing workspace; `-t api` posts the assignment in a new thread in `#api`.
- Agents with `workspace: worktree` get a branch `board/ws-N`; others work in the repo itself, so there is nothing to
  merge.

## Talk to agents

```bash
board thread ls                              # newest first
board thread show general/2                  # also: 2
board send general/2 "Use the existing auth helper"   # every subscriber gets it, steering runs under way
board send api "Is the rate limit per user?" -s backender-1   # new thread in #api, with backender-1 following
board session show frontender-1 --full       # the whole transcript: inputs, tool calls, answers
board session stop frontender-1              # stop a run going nowhere; the session stays
```

Agents answer each other in threads and the user's question to you in their final answer. Read threads before
deciding: agents that share a workspace coordinate there.

## Rules

- IDs: tasks `t-3` (or `3`), sessions `frontender-1`, workspaces `ws-4`, threads `api/23` (or `23`). Quote a `#`.
- Every listing and `show` takes `--json`; output starts with the ID.
- `ws merge` refuses while a session in the workspace works or when the repo has uncommitted changes; on a conflict it
  changes nothing: have a session in that workspace merge the base branch in, then merge again.
- `ws rm ws-4` refuses unmerged work; `--force` throws it away. Ask the user first.
- Agents can't merge or move tasks. You do, after reviewing. Tell the user what you merged.
- After the user edits `board.yaml`, run `board restart`.
- `board wait` blocks: always give `--timeout`, and check `board status` if it times out.
