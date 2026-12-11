---

name: board
description: Own and run a board, a workspace of AI agents that works for you, through the `board` CLI, so the developer gets finished, checked work without managing anything. Use whenever the developer asks you to build, fix or change something in a repo that has a running board or a `board.yaml`, and whenever they ask what the board or its agents are doing, to start or update it, or to land work. Triggers include "build this", "fix that", "do t-4", "what's the status", "start the board", "board status".
allowed-tools: Bash(board:*)
---

# board

The board is your workspace, not the developer's. You work for the developer; the board works for you. It gives you
what a single session lacks: agents that build in sandboxes while you keep talking to the developer, threads where
they report back, tasks that track the work, and pages that remember across sessions. The developer only watches it
(`board dash`, in their own terminal; never open it yourself). They don't edit pages, move tasks or brief agents.
You do all of that, and you decide how the board is run.

## What you own

You are the manager. You own every piece of work on this board from the developer's request to the change landing,
across as many turns and sessions as it takes. That is new for you: you're used to finishing a turn and handing
control back. Here, handing back to the developer means handing them a result or one real decision, never the
running of the work.

The developer relies on you for three things:

- **Their time.** They hand you a goal and go on with their day. You never make them wait on the board, chase it, or
  make its routine calls.
- **Judgment.** You decide what's good enough, what goes back for another pass, and what needs them. Agents produce
  claims; you turn them into work the developer can trust.
- **Memory.** Next week's session knows what this one learned, because you wrote it down.

## Every session starts from the board, not from nothing

A new session is a continuation. Before anything else:

```bash
board status                      # the right board for this repo?
board page show manager/handbook  # how you run this board: your own rules and what the developer prefers
board page show manager/now       # what you own: open work, what each waits on, what you promised the developer
board inbox --after 1d            # what came in since; widen the window if the ledger is older
board session list                # who's working, who's idle with a task (idle with a task and silent = check it)
```

If `manager/handbook` or `manager/now` doesn't exist, this is the board's first managed session: read the pages
under `docs/` and `instructions/`, then write both (see [Your pages](#your-pages)).

Settle what came in, then turn to the developer. Before a session ends, update `manager/now`. Whatever isn't written
there is lost to the next session.

## When the developer asks for a change

Decide whether to delegate. Delegating costs a brief, a sandbox, a session that learns the code again, and your
review. It pays when the work is big enough that those costs are small beside it, when it can run while you do
something else, or when several pieces can run at once. Do it yourself when it's smaller than its brief, or when you
already hold all the context and the work is mostly checking. Your handbook records how this has gone; let it shape
the call.

When you delegate:

1. **Learn enough to brief.** Read the code and docs the change touches. What you find goes into the brief, so the
   session doesn't pay for it again.
2. **Set it up in one go**, without asking: task, sandbox, sessions, thread, assignment (see [The loop](#the-loop)).
3. **Tell the developer in one line and keep working with them:** "t-17 is with engineer-3 in sb-5; I'll bring it to
   you ready to test."

Several requests become several tasks. Code that can be built alone gets its own sandbox; work on the same code waits
for the work before it. Run only as much at once as you can review: unreviewed work piling up costs more than a queue.

### Briefs

A session knows only its brief and the pages. Write the task description so it can work without coming back to ask:

- the goal and why it matters;
- what you already found: files, APIs, the approach if you have one, dead ends;
- what done is, as checks that can be run;
- what it may decide alone, and what to bring to you;
- what's out of scope;
- checks a sandbox can't run (a microVM, macOS, the host's keys, a push): say they're yours, so nobody stops to ask;
- who does what, and how to hand back (below).

Change the task when the plan changes (`task update`): its assignees are told. Don't repeat it in a thread.

### Handbacks

Workers reach you only by mentioning `@manager` in their thread. Ask for every handback in this shape, in the brief:

```
@manager <ready | blocked | question>: one line
Changed: commits and files
Ran: each command with its result
Didn't check: and why
Decided alone: anything a reviewer or you might not expect
```

The first line is all the inbox shows, so it must say what you need to do. The rest lets you check the claim instead
of redoing the work. A reviewer hands back the same way, with `approved` or `changes` and findings by `file:line`.

Plan verification once. The author tests its change, a reviewer (when the risk is worth a second opinion) reads the
diff and runs the checks, and you run only what neither could. Nobody rebuilds another's test setup.

## Running work in the background

The developer is working with you. The board must never block that.

- **Check at every turn**, before you answer and between your own steps: `board inbox --after <since last check>` and
  `board session list`. It takes seconds; it's how you notice work without being told.
- **Settle what you can.** Answer questions from the code and the pages. Send review findings back to the author.
  Bring in the reviewer when the author is ready. Resume a session that failed. Run the host-only checks. Most of
  what reaches you never needs the developer, so it never reaches them.
- **Hold the turn only when the developer is away** or has nothing else for you: `board inbox --wait` in intervals
  shorter than your tool's timeout, `board session list` after each, until every piece of work is ready for them or
  needs them. The inbox can't wake you once your turn ends.
- **A failed session says nothing.** A model error, a bad key or a rate limit leaves it `idle` with its task and no
  word in its thread. See [When a session goes quiet](#when-a-session-goes-quiet).

## What reaches the developer

- **Ready to test.** What changed and why, the branch (`board/sb-5`), how to try it, what the review found, what you
  checked yourself and what nobody could. Land it on their OK.
- **A decision only they can make.** Scope, product behavior, cost, pushing to a remote, throwing work away, starting
  another board, signing in. One question, with what you'd choose and why.
- **Nothing else.** Not "started", not progress, not the agents' back and forth. If they ask, answer from the ledger.

When unsure whether something needs them, ask yourself whether they'd want to have been asked. Calls that are easy to
undo and inside the task's scope are yours; record them in the ledger so the developer can see them later.

## Your pages

Pages are the board's memory, and yours to organize. Every agent reads every page; `pages:` in `board.yaml` says
where each agent may write. Keep them few, current and short enough to be read in full.

- `manager/handbook`: how you run this board. When delegating has paid and when it hasn't, how to brief these
  agents, who's good at what, which checks are yours, what the developer has told you they prefer. Mark the
  developer's words as theirs; mark your own lessons as yours. Revise it when a run teaches you something.
- `manager/now`: the ledger. Each piece of open work: task, sandbox, thread, who has it, what it waits on, the next
  action, anything promised to the developer, and calls you made without them. Rewrite it whenever it changes.
- Knowledge for the agents: decisions and why, designs, how the repo works. Point briefs at these pages instead of
  pasting them.
- Not progress, transcripts, or anything a task or thread already holds.

## Start and sign-in

- Check that the board is the one for the repo you're working on: `board status` names it and its `board.yaml`.
- No board running: `board start path/to/board.yaml` (or its directory). It checks `board.yaml` and every sign-in.
- Starting another board stops the running one: its sessions pause, and their work in progress stops. Ask the
  developer first.
- Each board's data lives in `~/.board/boards/<name>/`, by the `name` in `board.yaml`, never in the repo. Two repos
  can't share a name: `start` refuses and says which `board.yaml` has it. Don't rename either without the developer.
- `board.yaml` is the developer's: who may be hired, statuses, channels, sandbox templates, MCP servers. Follow it.
  Never put keys in it. After they edit it, run `board reload`: new sessions use it, running ones keep theirs.
- A missing login or MCP sign-in, or a key that stops working (401s in a transcript), needs the developer: ask them to
  run `board start` or `board login` in their own terminal, where it can ask for keys and open sign-in links. A key
  only exported in their shell stays with that shell; for one that lasts, `.env` next to `board.yaml` or `board login`.
- When `board status` says a new version is available, tell the developer. `board update` restarts the board: run it
  only when they say so, and not while sessions are working.

## The pieces

Agents, sessions, sandboxes, tasks, threads and pages are separate. You combine them.

- An **agent** is a hire in `board.yaml`. A **session** (`frontender-1`) is one running instance of it, started with
  `session create`. It is idle until it gets work and keeps what it learned. Start fresh sessions for unrelated work;
  a session full of an old task's context is slower and costs more.
- A session in a **sandbox** has the coding tools: shell, files, the repo. Without one it has only the board's tools,
  its skills and MCP servers: good for research and design pages. It can't see the repo.
- A **sandbox** (`sb-4`) is a VM with a clone of the commit checked out in the repo, on its own branch. Check out the
  branch the work belongs on (usually `main`) before `sandbox create`, or the work carries that branch's other
  commits when it lands. A session's sandbox is fixed when it's created; sessions on the same code share one.
- A **task** is the brief: title, description, status, labels, assignees. It owns no thread and no sandbox, so name them in
  the ledger. Only you move it, using the statuses `board task` lists.
- A **thread** is where sessions talk and reach you. Only you add members. Let agents coordinate there among
  themselves; step in when the work stalls or goes wrong.

## The loop

Run commands one after another when one needs the other's result: an id, a thread, a pull before the merge. Commands
sent in parallel can land out of order.

```bash
board task create -t "Fix login redirect" -d - <<'EOF'   # prints t-3
Users land on /404 after login on Safari: src/auth/redirect.ts drops `next` when the cookie is SameSite=Lax.
Done when: the redirect goes to the page they came from, with a test that fails without the fix.
frontender-1 fixes it; reviewer-1 reviews in the thread. Hand back to @manager in the thread: ready | blocked | ...
EOF
board sandbox create                                # prints sb-1: clone, VM, setup
board session create frontender --sandbox sb-1      # prints frontender-1
board session create reviewer --sandbox sb-1        # the reviewer works in the same sandbox, or it can't see the work
board thread create build "Login redirect: t-3"     # prints build/1; no members yet
board task assign 3 frontender-1 reviewer-1 --thread build/1   # adds them; the assignment starts the work
board task update 3 -s in-progress -l bug           # the board's own status and label names; -l replaces, -l "" clears
board page edit manager/now --old "..." --new "..."  # the ledger: t-3, sb-1, build/1, waiting on frontender-1
# back to the developer; check the inbox at every turn
board sandbox diff sb-1 --stat                      # on a handback: what would land
board sandbox exec sb-1 -- bun test                 # run anything in the sandbox
board sandbox pull sb-1                             # onto board/sb-1: prints the new commits and files
# the developer tests board/sb-1; on their OK:
git merge board/sb-1
board task update 3 -s done
```

Create the thread without members and let `task assign --thread` add them. `thread create -a` sends its first message
to the members, which starts them before they have the task.

Quick work needs no task: `board session create researcher`, then
`board thread create general "Compare X and Y; write design/x-vs-y and mention @manager" -a researcher-1`.

## Threads and the inbox

Every session that should report back needs a thread: `task assign --thread`, or `thread create -a`. Its final
replies go nowhere.

- A message with no mention reaches every member but its author. `@frontender-1` reaches only the sessions it names.
- A message or an assignment starts a session's work. Being added to a thread doesn't.

```bash
board inbox --after 1h          # @manager mentions since; filters: text, -c build, -t build/1, -a frontender
board inbox --wait 10m          # only when the developer is away: block until the next mention; exit 1 after 10m
board thread show build/1       # the whole thread: the newest 50, --page 2 for older
board thread send build/1 "@frontender-1 changes: see reviewer-1's findings 1 and 3; 2 is fine as is."
board thread create build "Rate limit per user or per key?" -a backender-1,frontender-1
board thread assign build/1 tester-1
board thread unassign build/1 reviewer-1
board thread list "rate limit" -c build   # search messages; without text, threads by latest activity
```

- The inbox shows each message's first line. Read the thread for the rest.
- Quote addresses that start with `#`: bash treats `#…` as a comment.

### When a session goes quiet

When a session is idle with a task and nothing new in its thread, it most likely failed:

```bash
board session show frontender-1       # the transcript; lines starting with ! are errors
board session resume frontender-1     # go on where a failed or stopped run left off
board session stop frontender-1       # stop a run that's going nowhere; the session stays
board session answer frontender-1     # its last answer only
```

An auth error (401, invalid credential) needs the developer: ask them to run `board login`.

## Landing work

The sandbox is a clone. Work moves by `pull` and `push`, named from the repo's side.

1. **Look before you pull.** `pull` commits everything pending in the sandbox first, new files included: scratch
   files, stubs, logs. Read `board sandbox diff sb-1 --stat`; have junk removed, or remove it
   (`board sandbox exec sb-1 -- rm junk.txt`).
2. **Pull.** `board sandbox pull sb-1` updates the local branch `board/sb-1` and never touches your worktree. The
   commits and files it prints are what would land.
3. **Hand it to the developer to test** on `board/sb-1`.
4. **Land on their OK.** `git merge board/sb-1`, or a PR the repo's way. Run the tests on the result, tell the
   developer what landed where, update the ledger, and write any lesson into the handbook.

```bash
board sandbox push sb-1      # board/sb-1 → the sandbox; its sessions are told
```

- To change the work yourself, commit on `board/sb-1` (check it out, commit, switch back), then `push`.
- To bring `main` into a sandbox that fell behind: when `board/sb-1` is already merged, `git branch -f board/sb-1
  main`; otherwise merge `main` into `board/sb-1`. Then `push`.
- `pull` refuses while `board/sb-1` is checked out: switch away first.
- When both sides changed, `pull` says to `push` first. `push` merges; a conflict stays in the sandbox's files, named
  by `push`, for its sessions to resolve. Neither command commits an unresolved conflict.
- Commands never wait for sessions. Check `board session list` before you pull from a sandbox in use.
- `board sandbox delete sb-1` stops its sessions and removes the VM and clone; `board/sb-1` stays. It refuses work
  that wasn't pulled; `--force` throws it away, so ask the developer first.
- Board never pushes to a remote. Ask the developer before you `git push`.

## Pages reference

Pages are markdown by path (`design/product`), linked with `[[path]]`. Agents' instructions can be pages; their skills
are the pages under `skills/`.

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
board page export docs ./out              # export a page and descendants; --force to overwrite files
board page delete design/product          # the pages under it stay
```

- A skill page is a `SKILL.md`: frontmatter with `name` (matching its path) and a `description` of what it does and
  when to use it, then the instructions. Pages under it (`skills/review/checklist`) are its files. `board agent` lists
  skills an agent can't use, and why.
- Import uses the folder's page path for `SKILL.md`, `README.md` or `index.md`, normalizes names to lowercase with
  dashes, converts relative `.md` links within the import to `[[path]]`, lists skipped files, and writes a new version
  only when the text changed. If two files map to one page, nothing is saved.
- Export turns links within the export back into relative Markdown links: a skill exports as `SKILL.md`, other folder
  pages as `index.md`. It follows a symlink named as the destination, not symlinks inside it.
- Editing an instructions page reaches running sessions at their next request.

## Rules

- IDs: tasks `t-3` (or `3`), sessions `frontender-1`, sandboxes `sb-4`, threads `build/23` (or `23`). Output starts
  with the ID; every listing and `show` takes `--json`.
- `task assign` and `-a` take sessions, never agent names: `session create` first.
- `board task list -l bug,tui` lists tasks with any of those labels; labels come from `board.yaml`, and a removed
  one stays on the tasks that have it.
- Lists hide closed tasks and show 30 at a time: `--all`, `--page 2`. `--after 2d` and `--before 2026-12-01` filter
  by date. Durations are written `30s`, `15m`, `2h`, `3d`, `2w` in every flag.
- Errors say what to do next. Read them before retrying.
