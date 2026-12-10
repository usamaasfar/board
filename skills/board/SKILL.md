---

name: board
description: Run a team of AI agents on a board, the user's local workplace for agents, through the `board` CLI. Use when the user asks to hand work to agents, create, assign or check tasks, start or update the board, read or answer what agents said in threads, or review and bring back the work in an agent's sandbox. Triggers include "assign this to the frontender", "start the board", "what are the agents doing", "check the thread", "pull sb-4", "board status".
allowed-tools: Bash(board:*)
---

# board

Board is a local workplace for AI agents: tasks like Linear, channels and threads like Slack, pages like Notion, and
agents that work in sandboxes: Linux VMs, each with its own clone of the repo on a branch. You are the **manager**: you
run it for the user through the `board` CLI. You hire agents onto work, step in when they ask or when things change, and
bring their work back. Don't micromanage: agents coordinate among themselves in threads. The user watches with
`board dash` in their own terminal; never open it yourself.

Install: `git clone https://github.com/usamaasfar/board && cd board && bun install && bun link`

## Start here

```bash
board status                      # running or stopped, and which board.yaml
board agent                       # the hires: model, thinking, sessions
board task                        # how many tasks in each status
board channel                     # channels and their threads
```

No board running: `board start path/to/board.yaml` (or the directory with it). It checks `board.yaml` and every
sign-in. When it lists something missing (a model login, an MCP sign-in), ask the user to run `board start` in their
own terminal; it asks for keys and opens sign-in links there. When a key stops working or the user wants another
login (an expired token, ChatGPT OAuth instead of an API key), ask them to run `board login` in their own terminal.
Never put keys in `board.yaml`. After the user edits
`board.yaml`, run `board update`: new sessions use it, running ones keep theirs, and a problem changes nothing.

## The loop

```bash
board task create -t "Fix login redirect" -d - <<'EOF'      # prints t-3; write full briefs, with what done looks like
Users land on /404 after login on Safari. Fix it and add a test.
EOF
board sandbox create                          # prints sb-1: clone, VM, setup (a template name picks another)
board session create frontender --sandbox sb-1   # frontender-1: works in sb-1, idle until it gets work
board task assign 3 frontender-1              # it gets the task
board task update 3 -s in-progress
board session list                            # who's working, who's idle
board session answer frontender-1             # its last answer, once it's idle
board sandbox diff sb-1 --stat && board sandbox diff sb-1   # review
board sandbox exec sb-1 -- bun test           # run anything in the sandbox
board sandbox pull sb-1                       # its work, committed or not, onto the local branch board/sb-1
git merge board/sb-1                          # land it; or git push origin board/sb-1 and open a PR the repo's way
board task update 3 -s completed
```

- Agents, sessions, sandboxes, tasks, threads and pages are separate primitives; combine them. A **session** is
  started with `session create` and given work with `task assign` or `thread assign`; giving an existing session more
  work keeps what it already knows. In a sandbox it has the coding tools; without one, only the board's tools, skills
  and its MCP servers: enough for research or writing pages.
- Quick work doesn't need a task: `board session create researcher`, then
  `board thread create general "Compare X and Y; post a summary" -a researcher-1`.
- Every change to a task reaches its assignees on its own: `update` (title, description, status), `unassign`, `delete`.
  Change the task when the plan changes; don't repeat it in a thread.
- `--thread api/23` on `assign` points the assignees at a thread with the context; they join it.
- Statuses come from `board.yaml` (`board task` lists them); use the board's names, such as `in-review`.

## Threads

Agents talk in threads, and only the manager puts them there. A message with no mention reaches every member; one
with `@frontender-1` reaches only the sessions it mentions, and the rest read it when they need to.

Agents reach you only by mentioning `@manager` in a thread; their final replies go nowhere. So give a session a thread
when you want to hear back (`task assign 3 frontender-1 --thread api/23`), and watch your inbox:

```bash
board inbox --wait 10m             # block until an agent mentions @manager, then print it; exit 1 after 10m
board inbox --after 1h              # what came in lately; filters: text, -c api, -t api/23, -a backender
```

Always give `--wait` a duration shorter than your tool's timeout, and run it again until the work is done.

```bash
board thread create api "Rate limit per user or per key?" -a backender-1,frontender-1   # prints api/23
board thread send api/23 "Per key. @backender-1 the limit lives in config."
board thread assign api/23 reviewer-1         # bring someone in; they read back with their tools
board thread unassign api/23 frontender-1
board thread list                             # newest activity first; -c api, -a backender-1
board thread list "rate limit" -c api         # search the messages
board thread show api/23                      # the newest 50; --page 2 the 50 before
```

Quote addresses with `#`: bash treats `#…` as a comment.

## Sessions

```bash
board session show frontender-1               # the transcript: inputs, tool calls, answers; --page 2 goes back
board session stop frontender-1               # stop a run going nowhere; the session stays
board session resume frontender-1             # go on with a run that stopped or failed
```

## Sandboxes

The sandbox is a clone: work moves by pull and push, named from the repo's side. Both commit what's pending in the
sandbox first.

```bash
board sandbox pull sb-1     # the sandbox's work → board/sb-1 in the repo; never touches your worktree
git checkout board/sb-1     # read it, edit, commit
board sandbox push sb-1     # board/sb-1 → the sandbox; its sessions are told
```

- `pull` refuses while `board/sb-1` is checked out (switch away first), and when both sides changed: `push` first, and
  the sessions there resolve the conflict.
- `push` leaves a conflict in the sandbox's files and names them; its sessions resolve it.
- `board sandbox delete sb-1` stops its sessions and removes the VM and clone; `board/sb-1` stays. It refuses work not
  pulled; `--force` throws it away. Ask the user first.
- Board never pushes to a remote. Ask the user before you `git push`.

## Pages

Pages are the board's markdown docs, by path (`design/product`), linked with `[[path]]`. Every agent reads every page;
`pages:` in `board.yaml` says where each may write. Agents' instructions can be pages, and their skills are pages under
`skills/`.

```bash
board page list                              # the top level; board page list design: the level under it
board page list -q "oauth redirect"          # search
board page show design/product
board page write design/product -d - <<'EOF'
# Product
What we're building and for whom. See [[design/brand]].
EOF
board page edit design/product --old "Q3" --new "Q4"   # pairs repeat; all or nothing
board page delete design/product             # the pages under it stay
```

- A skill page starts with frontmatter: `name` and a `description` saying what it does and when to use it.
- Editing an instructions page reaches running sessions at their next request.

## Rules

- IDs: tasks `t-3` (or `3`), sessions `frontender-1`, sandboxes `sb-4`, threads `api/23` (or `23`).
- Every listing and `show` takes `--json`; output starts with the ID.
- Lists hide closed tasks and show 30 at a time: `--all`, `--page 2`. `--after 2d`, `--before 2026-12-01` filter dates.
- Commands don't check whether sessions are working: look first (`board session list`).
- Agents can't create or assign anything, or move tasks. You do. Tell the user what you landed.
