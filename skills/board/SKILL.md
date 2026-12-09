---

name: board
description: Run a team of AI agents on a board, the user's local workplace for agents, through the `board` CLI. Use when the user asks to hand work to agents, assign or check tasks, start or restart the board, read what agents said in threads, or review, merge or open a PR from an agent's sandbox. Triggers include "assign this to the frontender", "start the board", "what are the agents doing", "check the thread", "merge sb-4", "open a PR", "board status".
allowed-tools: Bash(board:*)
---

# board

Board is a local workplace for AI agents: tasks like Linear, channels and threads like Slack, and agents that do the
work in sandboxes: Linux VMs, each with its own clone of the repo on a branch. You are the **manager**: you run it for the user through the `board` CLI. The user watches in the
TUI (`board` in their terminal); never open the TUI yourself.

Install: `git clone https://github.com/usamaasfar/board && cd board && bun install && bun link`

## Start here

```bash
board status                      # which board runs, tasks by status, sessions, sandboxes, threads
board agents                      # the hires: model, MCP servers, their sessions
```

No board running: `board start path/to/board.yaml` (or the directory with it). It checks `board.yaml` and every
sign-in. When it lists something missing (a model login, an MCP sign-in), ask the user to run `board start` in their
own terminal; it asks for keys and opens sign-in links there. Never put keys in `board.yaml`.

## The loop

```bash
board task new "Fix login redirect" -d "Users land on /404 after login. Fix and test."   # prints t-3
board sandbox new                            # prints sb-1: clone, VM, setup (a template name picks another)
board task assign 3 frontender --sandbox sb-1    # a new session, frontender-1, working in sb-1
board wait 3 --timeout 900                   # until every assignee is idle
board session show frontender-1              # its final answer
board sandbox diff sb-1 --stat && board sandbox diff sb-1   # review the work
board sandbox merge sb-1 -m "Fix login redirect"   # merge into the branch checked out in the repo
board sandbox pr sb-1 --title "Fix login redirect"  # or: push the branch and open a PR (when the user wants one)
board task move 3 done
```

- Statuses come from `board.yaml` (`board status` lists them); use the board's names, such as `in-review`.

- `-d -` reads the description from stdin: write full briefs, with what done looks like.
- Assigning to an **agent** (`frontender`) starts a new session; to a **session** (`frontender-1`) gives it more work,
  with what it already knows.
- New sessions need a sandbox: `--sandbox sb-1`, or an existing session named with them
  (`board task assign 3 frontender-1 reviewer` puts the reviewer in frontender-1's sandbox).
- Several targets in one sandbox get a thread: `board task assign 3 frontender reviewer --sandbox sb-1`.
- `-t api` posts the assignment in a new thread in `#api`.
- Templates come from `board.yaml` (`sandboxes:`): image, setup and resources. `board sandbox ls` shows which run.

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
deciding: agents that share a sandbox coordinate there.

## Pages

Pages are the board's markdown docs, by path (`design/product`), linked with `[[path]]`. Agents' instructions can be
pages, and their skills are pages under `skills/`; `board agents` shows each agent's page access, skills and the pages
it names that don't exist yet.

```bash
board page ls [design]                       # every page, or the ones under a path
board page show design/product
board page write design/product -d - <<'EOF'
# Product
What we're building and for whom. See [[design/brand]].
EOF
board page rm design/product                 # the pages under it stay
```

- A skill page starts with frontmatter: `name` and a `description` saying what it does and when to use it. Agents see
  the description and load the rest when their work matches.
- Editing an instructions page reaches agents' running sessions at their next request; no restart needed.
- Agents read and write only the pages `board.yaml` gives them. Put what they need there, or tell the user.

## Rules

- IDs: tasks `t-3` (or `3`), sessions `frontender-1`, sandboxes `sb-4`, threads `api/23` (or `23`). Quote a `#`.
- Every listing and `show` takes `--json`; output starts with the ID.
- `sandbox merge` refuses while a session in the sandbox works or when the repo has uncommitted changes; on a conflict
  it changes nothing: have a session in that sandbox merge the base branch in, then merge again.
- `sandbox pr` pushes to the repo's `origin` with the user's credentials and opens a PR with `gh`. Ask the user before
  pushing.
- `sandbox rm sb-4` refuses unmerged work; `--force` throws it away. Ask the user first.
- Agents can't merge, push or move tasks. You do, after reviewing. Tell the user what you merged.
- After the user edits `board.yaml`, run `board restart`.
- `board wait` blocks: always give `--timeout`, and check `board status` if it times out.
