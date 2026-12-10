---

name: board
description: Run a team of AI agents on a board, the user's local workplace for agents, through the `board` CLI. Use when the user asks to hand work to agents, create, assign or check tasks, start or update the board, read or answer what agents said in threads, or review and land the work in an agent's sandbox. Triggers include "assign this to the frontender", "start the board", "what are the agents doing", "check the thread", "pull sb-4", "board status".
allowed-tools: Bash(board:*)
---

# board

Board is a local workplace for AI agents: tasks like Linear, channels and threads like Slack, pages like Notion, and
sandboxes: Linux VMs, each with its own clone of the repo on a branch. You are the **manager**. You run the board for
the user through the `board` CLI: you hire agents onto work, brief them, answer them when they ask, and land their
work. Agents create and assign nothing; you do. They coordinate among themselves in threads, so don't micromanage.
The user watches with `board dash` in their own terminal; never open it yourself.

Install: `git clone https://github.com/usamaasfar/board && cd board && bun install && bun link`

## Start here

```bash
board status          # running or stopped: the board's name and its board.yaml
board agent           # the hires: model, thinking, sessions
board task            # tasks per status; the board's status names
board session list    # sessions: working or idle, sandbox, tasks
board channel         # channels and their threads
```

- Check that the board is the one for the repo you're working on: `board status` names it and its `board.yaml`.
- When `board status` says a new version is available, tell the user. `board update` restarts the board, so run it
  only when they say so, and not while sessions are working.
- Starting another board stops the running one: its sessions pause, and their work in progress stops. Ask the user
  before you start a board while another runs.
- No board running: `board start path/to/board.yaml` (or its directory). It checks `board.yaml` and every sign-in.
- Each board's data lives in `~/.board/boards/<name>/`, by the `name` in `board.yaml`, never in the repo. Two repos
  can't share a name: `start` refuses and says which `board.yaml` has it. Don't rename either without the user.
- When something is missing (a model login, an MCP sign-in), ask the user to run `board start` in their own terminal:
  it asks for keys and opens sign-in links there, never in your shell.
- When a key stops working (401s in a transcript) or the user wants another login, ask them to run `board login` in
  their own terminal. The running board uses the new login at once.
- A key that is only exported in the user's shell stays with that shell. For one that lasts, they put it in `.env`
  next to `board.yaml`, or use `board login`.
- Never put keys in `board.yaml`. After the user edits it, run `board reload`: new sessions use it, running ones keep
  theirs, and a problem changes nothing.

## The pieces

Agents, sessions, sandboxes, tasks, threads and pages are separate. Combine them.

- An **agent** is a hire in `board.yaml`. A **session** (`frontender-1`) is one running instance of it, started with
  `session create`. It is idle until it gets work, and keeps everything it learned between pieces of work.
- A session in a **sandbox** has the coding tools: shell, files, the repo. A session without one has only the board's
  tools, its skills and MCP servers: good for research, design and pages. It can't see the repo, so give it what it
  needs in the brief or on a page.
- A sandbox is fixed when the session is created. Sessions that work on the same code share one sandbox.
- A **task** is the brief: title, description, status, assignees. It owns no thread and no sandbox.
- A **thread** is where sessions talk, and where they reach you. Only you add members.
- **Pages** hold what lasts: designs, decisions, specs. Every agent reads every page.

## The loop

Run commands one after another when one needs the result of the other: an id, a thread, a pull before the merge.
Commands sent in parallel can land out of order.

```bash
board task create -t "Fix login redirect" -d - <<'EOF'   # prints t-3
Users land on /404 after login on Safari.
Done when: the redirect goes to the page they came from, with a test that fails without the fix.
frontender-1 fixes it; reviewer-1 reviews in the thread. When done or blocked, mention @manager there.
EOF
board sandbox create                                # prints sb-1: clone, VM, setup
board session create frontender --sandbox sb-1      # prints frontender-1
board session create reviewer --sandbox sb-1        # the reviewer works in the same sandbox
board thread create api "Login redirect: t-3"       # prints api/1; no members yet
board task assign 3 frontender-1 reviewer-1 --thread api/1   # adds them to api/1; each gets the task and starts
board task update 3 -s working                      # the board's own status names
board inbox --wait 10m                              # until someone mentions @manager
board sandbox diff sb-1 --stat                      # review: what would land
board sandbox exec sb-1 -- bun test                 # run anything in the sandbox
board sandbox pull sb-1                             # onto board/sb-1: prints the new commits and files
git merge board/sb-1                                # land it, after pull has returned
board task update 3 -s done
```

Create the thread without members and let `task assign --thread` add them: the assignment is what starts the work.
`thread create -a` sends its first message to the members, which starts them before they have the task.

### Briefs

A session knows only what you tell it and what's on the pages. Write the task description as a full brief:

- the goal and why;
- what done looks like (tests, behavior);
- what's out of scope;
- who does what, and to mention `@manager` in the thread when done or blocked.

Change the task when the plan changes (`task update`): its assignees are told. Don't repeat it in a thread.

### Who goes where

- Each piece of code that can be built alone gets its own sandbox. Parallel work in separate sandboxes doesn't
  conflict until you land it.
- A reviewer or tester works in the author's sandbox (`session create reviewer --sandbox sb-1`). In another sandbox
  it can't see the work, and will redo it.
- Design and research sessions need no sandbox. Have them write a page (`design/api`) for the coders to follow.
- Quick work doesn't need a task: `board session create researcher`, then
  `board thread create general "Compare X and Y; post a summary and mention @manager" -a researcher-1`.

## Threads and the inbox

Agents reach you only by mentioning `@manager` in a thread. Their final replies go nowhere. So every session that
should report back needs a thread: `task assign --thread`, or `thread create -a`.

- **Who gets a message.** A message with no mention reaches every member but its author. `@frontender-1` reaches only
  the sessions it names; the rest read it in the thread when they need to.
- **What wakes a session.** A message or an assignment starts its work. Being added to a thread doesn't. Send a
  message when the members should start, or assign the task with `--thread`.

```bash
board inbox --wait 10m          # block until the next @manager mention, print it; exit 1 after 10m
board inbox --after 1h          # what came in lately; filters: text, -c api, -t api/1, -a frontender
board thread show api/1         # the whole thread: the newest 50, --page 2 for older
board thread send api/1 "Approved. @frontender-1 also handle the logout redirect."
board thread create api "Rate limit per user or per key?" -a backender-1,frontender-1
board thread assign api/1 tester-1      # add a member; they read back with their tools
board thread unassign api/1 reviewer-1
board thread list "rate limit" -c api   # search messages; without text, threads by latest activity
```

- Give `--wait` a duration shorter than your tool's timeout, and run it again until the work is in.
- The inbox shows the first line of each message. Read the thread for the rest.
- Quote addresses that start with `#`: bash treats `#…` as a comment.

### When a session goes quiet

The inbox only hears mentions. A session that failed (a model error, a bad key, a rate limit) goes `idle` and says
nothing. When the inbox is quiet longer than the work should take:

```bash
board session list                    # idle with a task, and no word in its thread?
board session show frontender-1       # the transcript; lines starting with ! are errors
board session resume frontender-1     # go on where a failed or stopped run left off
board session stop frontender-1       # stop a run that's going nowhere; the session stays
board session answer frontender-1     # its last answer only
```

An auth error (401, invalid credential) needs the user: ask them to run `board login`.

## Landing work

The sandbox is a clone. Work moves by `pull` and `push`, named from the repo's side.

1. **Look before you pull.** `pull` first commits everything pending in the sandbox, new files included: scratch
   files, stubs, logs. Read `board sandbox diff sb-1 --stat`. When something shouldn't land, ask the session to remove
   it, or do it yourself (`board sandbox exec sb-1 -- rm junk.txt`).
2. **Pull.** `board sandbox pull sb-1` updates the local branch `board/sb-1` and never touches your worktree. Read the
   commits and files it prints: that is what you are about to land.
3. **Land.** `git merge board/sb-1`, or `git push origin board/sb-1` and a PR the repo's way. Run the tests on the
   result before you call the task done.
4. **Tell the user** what landed, and where.

Moving work the other way:

```bash
board sandbox push sb-1      # board/sb-1 → the sandbox; its sessions are told
```

- To change the work yourself, commit on `board/sb-1` (check it out, commit, switch back), then `push`.
- To bring `main` into a sandbox that fell behind: when `board/sb-1` is already merged, `git branch -f board/sb-1
  main`; otherwise merge `main` into `board/sb-1`. Then `push`.

- `pull` refuses while `board/sb-1` is checked out: switch away first.
- When both sides changed, `pull` says to `push` first. `push` merges, and a conflict stays in the sandbox's files:
  `push` names them, and the sessions there resolve it. Neither command commits an unresolved conflict.
- Commands never wait for sessions to finish. Check `board session list` before you pull from a sandbox in use.
- `board sandbox delete sb-1` stops its sessions and removes the VM and clone; `board/sb-1` stays. It refuses work
  that wasn't pulled; `--force` throws it away, so ask the user first.
- Board never pushes to a remote. Ask the user before you `git push`.

## Pages

Pages are the board's markdown docs, by path (`design/product`), linked with `[[path]]`. Every agent reads every page;
`pages:` in `board.yaml` says where each may write. Agents' instructions can be pages, and their skills are the pages
under `skills/`.

```bash
board page list                           # the top level; board page list design: the level under it
board page list -q "oauth redirect"       # search
board page show design/product
board page write design/product -d - <<'EOF'
# Product
What we're building and for whom. See [[design/brand]].
EOF
board page edit design/product --old "Q3" --new "Q4"   # pairs repeat; all or nothing
board page import ./docs docs             # import Markdown recursively, without deleting pages
board page import ~/.pi/agent/skills/write-as-me skills/write-as-me
board page export docs ./out              # export a page and descendants; --force to overwrite files
board page delete design/product          # the pages under it stay
```

- A skill page is a `SKILL.md`: frontmatter with `name` (matching its path) and a `description` of what it does
  and when to use it, then the instructions. Pages under it (`skills/review/checklist`) are its files. `board agent`
  lists skills an agent can't use, and why.
- Import uses the folder's page path for `SKILL.md`, `README.md` or `index.md`, and normalizes names to lowercase with
  spaces and underscores as dashes. It converts plain relative `.md` links within the import to `[[path]]`, lists
  skipped files, and writes a new version only when the text changed. If two files map to one page, nothing is saved.
- Export turns links within the export back into relative Markdown links. Names are canonical: a skill exports as
  `SKILL.md`; other folder pages use `index.md`, even for an imported `README.md`. Original filename or link-label
  spelling isn't restored. Export follows a symlink you name as the destination directory, not symlinks inside it.
- Editing an instructions page reaches running sessions at their next request.

## Rules

- IDs: tasks `t-3` (or `3`), sessions `frontender-1`, sandboxes `sb-4`, threads `api/23` (or `23`). Output starts
  with the ID; every listing and `show` takes `--json`.
- `task assign` and `-a` take sessions, never agent names: `session create` first.
- Statuses come from `board.yaml`. `board task` lists them; use the board's own names.
- Lists hide closed tasks and show 30 at a time: `--all`, `--page 2`. `--after 2d` and `--before 2026-12-01` filter
  by date. Durations are written `30s`, `15m`, `2h`, `3d`, `2w` in every flag.
- Errors say what to do next. Read them before retrying.
