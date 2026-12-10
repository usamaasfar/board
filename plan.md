# Plan: events, tools and commands

Branch `events-tools-commands`. We go through every manager command, then the agents' tools, then events, and settle
each one before building. This file holds what's agreed and what's still open; it's updated as we talk. Once a part
is settled it moves into `docs/` (cli.md, vision.md, decisions.md) and `skills/board/SKILL.md` with the code.

Status marks: ✅ agreed · 🟡 proposed, waiting on a decision · ⏸ deferred

## The model (✅ agreed)

- **A session is just an agent's run.** Nobody talks to it through its transcript: not the manager, not other agents.
  Its final reply goes nowhere. `session show` is for watching only.
- **The manager manages, agents work.** Only the manager creates and assigns tasks and threads; agents reach their own
  threads and the pages their scopes allow. (Stated by the user several times: never propose agents creating or
  assigning anything.)
- **Threads are where communication and coordination happen.** Agents post with one tool, `thread_send`, which can
  mention sessions (`@frontender-2`) and the manager (`@manager`). There's no separate `report` tool.
- **The manager has an inbox.** A thread message that mentions `@manager` lands there. The manager isn't subscribed
  to anything by default: it assigns work and steps in when needed (steering when things change), and doesn't
  micromanage. It answers in the thread with `board thread send`, mentioning whom it means.
- **A session gets a thread message** when it's a member of the thread (assigned by the manager), and the message
  mentions nobody or mentions it. See section 3.
- **Task events go straight to the assignees, not to a thread** (threads aren't tied to tasks): assigned, details
  edited, moved, unassigned. Each one is the session's own notification: it steers a busy session and wakes an idle one.
- **Threads can be read page by page** (`thread_read` for agents, `board thread show` for the manager), so a session
  that takes over a thread (say the manager hands a bug to another agent) reads the past conversation for context.
- ⏸ **Task comments**: skipped for now (they're in the docs, but not built).
- **Why:** at 100+ threads the manager can't read everything. Mentions are the filter: the manager reads only what's
  addressed to it, and agents coordinate among themselves.

### Primitives (✅ agreed and built after step 9)

- **Board has primitives**: agents, sessions, sandboxes, tasks, channels (and threads), pages. None needs another to
  exist; the manager combines them. "Primitives" in prose; "resource" stays the CLI grammar (`board <resource> <verb>`).
- **Sessions are created on their own**: `board session create <agent> [--sandbox sb-4]` is the only way to start one.
  An idle session costs nothing until work arrives. Then the manager gives it work: `task assign 3 reviewer-1`,
  `thread assign api/23 reviewer-1`, or `thread create general "…" -a reviewer-1` for quick work with no task.
- `task assign` and `thread assign` take sessions only: no agent names, no `--sandbox`.
- **The sandbox is optional.** A session in a sandbox gets the coding tools, run in its VM. A session without one gets
  no coding tools: it works with tasks, threads, pages, skills and its MCP servers (a quick web search with Exa or
  Context7 needs no VM). The sandbox is chosen at creation, for good.
- Why: tasks are for tracking, not a gate for running an agent; quick work shouldn't fill the task list.

### Settled from the model

- ✅ A mention doesn't subscribe anyone: membership comes only from the manager assigning the thread.
- ✅ Mentions name sessions (`frontender-2`), never agents (`frontender`).
- The inbox is settled in 3b: mentions only, no read marks.

## Manager commands (✅ all settled and built)

### 1. Board: lifecycle and overview

Was: `board [path]` opened the TUI; `task ls`, `page ls`, `sandbox ls`, `session ls`, `thread ls` listed one line per
item; no `update` (a config change meant `restart`, which cuts off tool calls in flight).

#### Lifecycle

| Command              | What it does                                                                      | Status |
| -------------------- | --------------------------------------------------------------------------------- | ------ |
| `board`              | Prints the commands (help). Opens nothing.                                        | ✅     |
| `board dash`         | Opens the dashboard (the TUI). Replaces `board open` and `board [path]`.          | ✅     |
| `board start [path]` | Starts the board at a path: a `board.yaml`, or a directory with one (default `.`) | ✅     |
| `board stop`         | Stops the board                                                                   | ✅     |
| `board restart`      | `stop`, then `start` the same board                                               | ✅     |
| `board update`       | Applies `board.yaml` to the running board, in the background                      | ✅     |

- ✅ `board dash` with no board running says `No board runs. Run board start.`; starting is `board start`'s job.

##### `board update` (✅)

- Reads and checks `board.yaml` again and applies it to the running server, without stopping it.
- Only what's created after the update uses the new config. Existing sessions and data stay as they are.
- **No special cases, no prompts.** If anything fails, it prints the error plainly, the way `start` reports config
  errors, and the board keeps running on the old config. That includes a config parse error, and a model or MCP server
  that needs a sign-in (it fails, it doesn't wait or ask).
- Built blunt: no check against existing data. Removing an agent that has sessions, a status tasks are in, or a
  template sandboxes use is allowed; those keep what they have, and the manager deals with it.

```
$ board update
Updated acme.

$ board update
designer: openai isn't signed in.
Nothing changed: the board runs on its old board.yaml.
```

- ✅ Write access (`pages:`) is checked on every call against the loaded config, so after `update` it applies to
  running sessions at once: a permission, not a setting fixed at start. The one exception to "only new sessions".

#### Overview: `board status` and the lists (✅ direction: lean, a quick look, not details)

`status` is the one screen to look at first. The lists are quick looks too: counts and one short line each, no
details (details are `show`).

##### `board status` (✅ the daemon's status only)

Whether the board runs, and which one. Nothing about what's in it: that's the nouns' quick looks (`board task`,
`board agent`, `board channel`, `board page`, `board sandbox`).

```
$ board status
running  acme  ~/code/acme/board.yaml  up 2h 14m

$ board status
stopped  last: ~/code/acme/board.yaml
```

- Exits 1 when stopped, so scripts can check it. `--json` as everywhere.
- Was: a summary of tasks, sessions, sandboxes, threads and pages. Superseded proposal: inbox, agents, tasks, channels
  and sandboxes on one screen.

##### `board agents`

```
$ board agents
frontender   claude-opus-5-5 · low      2 sessions · 1 working
backender    gpt-5.2 · medium           1 session · working
reviewer     claude-opus-5-5 · medium   no sessions
```

##### `board tasks`

How many tasks are in each status, nothing more:

```
$ board tasks
planned      2
in-progress  4
in-review    1
completed    12
canceled     1
```

- ✅ (Settled in section 2: `board task list -s in-progress`.) Was: `board tasks in-progress` lists that status's
  tasks, one line each (`t-7  Fix login redirect on Safari  frontender-1, reviewer-1`).

##### `board channels`

```
$ board channels
#general  9 threads  Everything else.
#api      5 threads  The HTTP API.
```

##### `board pages`

Only top-level pages, with how many are under each:

```
$ board pages
design         Design         3 under
instructions   Instructions   2 under
notes          Notes
skills         Skills         4 under
```

- ✅ A top-level folder with no page of its own (`skills/review` exists, `skills` doesn't) still shows, without a
  title: `skills  4 under`.
- ✅ `board page list design` lists what's directly under `design`, the same way.

##### `board sandboxes`

```
$ board sandboxes
sb-1  web     running  frontender-1, reviewer-1
sb-3  web     stopped  frontender-3
sb-4  python  running  backender-2
```

##### Naming

- ✅ **Singular nouns only**: `board task`, `board agent`, `board channel`, `board page`, `board sandbox`,
  `board session`, `board thread`, `board inbox`. The bare noun is the quick look; verbs go deeper (`board task list`,
  `board task create`). One name per resource, so an agent has nothing to guess. The plural examples above
  (`board tasks`, `board agents`, …) read as `board task`, `board agent`, …

### 2. Tasks (✅ settled, written to docs/cli.md, vision.md, decisions.md, architecture.md)

CRUD for the task itself, so it's easy for an agent to follow: `create`, `list`, `show`, `update`, `delete`. Who
works on it is separate: `assign` and `unassign`. The manager creates a task first (it can sit in the backlog), and
assigns it later, when it picks the sandbox.

```sh
board task                                    # quick look: counts by status (as in `status`)
board task create -t "Fix login redirect" -d - [-s planned]
board task list ["login safari"] [-s in-progress,in-review] [-a frontender|none] [--after 2d] [--before 2026-12-01] [--all] [--limit 30] [--page 2]
board task show 3 [4 5]
board task update 3 [-t …] [-d …] [-s in-review]
board task update 3 4 5 -s completed          # several ids: status only
board task delete 3 [4 5]

board task assign 3 frontender --sandbox sb-4 [--thread api/23]   # a new session in sb-4
board task assign 3 frontender-1                                  # an existing session, in its own sandbox
board task assign 3 frontender-1 reviewer                         # a new reviewer in frontender-1's sandbox
board task unassign 3 frontender-1                                # off the task; the session stays
```

Was: `task new`, `task ls`, `task show`, `task move`, `task assign`. `new` → `create`, `ls` → `list`, `move` → `update
-s`; `update` (title, description), `delete` and `unassign` are new.

#### Flags

| Flag                  | On                   | Means                                                                                                                                                                       |
| --------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-t, --title`         | create, update       | Required on create. One id only on update.                                                                                                                                  |
| `-d, --description`   | create, update       | `-` reads stdin. One id only on update.                                                                                                                                     |
| `-s, --status`        | create, update, list | A status name from `board.yaml`; create defaults to the first. On list, a comma list.                                                                                       |
| `-a, --assignee`      | list                 | A session, or any session of an agent; `none` for unassigned.                                                                                                               |
| `[text]`              | list                 | Search: every word must appear in the title or description, any case, in any order (`board task list "login safari"`).                                                      |
| `--after`, `--before` | list                 | Last updated after / before a time: a duration back from now (`30m`, `2h`, `3d`, `2w`) or a date (`2026-12-01`, `2026-12-01T14:00`, local time). Both together are a range. |
| `--all`               | list                 | Includes closed tasks (`completed`, `canceled` kinds); hidden by default.                                                                                                   |
| `--limit`, `--page`   | list                 | Default 30, newest updated first. The last line says `30 of 112 · --page 2`.                                                                                                |
| `--sandbox`           | assign               | Where new sessions work. Not needed when existing sessions are named: new ones join their sandbox.                                                                          |
| `--thread`            | assign               | A thread with the context (`api/23`): the assignees follow it, and their event names it.                                                                                    |
| `--json`              | list, show           |                                                                                                                                                                             |

`assign` takes sessions (`frontender-1`, reused) and agents (`frontender`, a new session), and adds them to the
assignees; it never replaces them. Its sandbox rules stay as they are: new sessions need `--sandbox` or an existing
session named with them; sessions from different sandboxes are refused.

#### Output

```
$ board task create -t "Fix login redirect" -d -
t-12

$ board task assign 12 frontender --sandbox sb-4
t-12  assigned to frontender-3 in sb-4

$ board task list -s in-progress
t-7   in-progress  Fix login redirect on Safari   frontender-1, reviewer-1   2h ago
t-9   in-progress  Rate limit per user             backender-2                1d ago

$ board task show 7
t-7  Fix login redirect on Safari
status     in-progress
assignees  frontender-1, reviewer-1

Users land on /404 after login on Safari. Fix and add a test.

$ board task update 7 -s in-review
t-7  in-review

$ board task unassign 7 reviewer-1
t-7  unassigned reviewer-1

$ board task delete 4
Deleted t-4.
```

#### Events (each to the task's assignees, as their own notification; details in Events)

- `assign`: the new assignees get "assigned", with the task in full (and the thread, with `--thread`).
- `update`: the assignees get what changed (title, description, status).
- `unassign`: the sessions taken off get "unassigned; stop work on it".
- `delete`: the assignees get "deleted; stop work on it".
- `create` reaches nobody: a new task has no assignees.

#### Open

- ✅ `delete` removes the task for good: gone from lists, its ID never reused. It has nothing to do with statuses;
  `canceled` is a status like any other, set with `update -s`.
- ✅ Date filters: `--after` and `--before`, on the last-updated time. `--after 2d` is "since", `--before 2w` is
  "stale", both together are "between". No created-time filter.
- ✅ Assigning an agent (`frontender`) always starts a new session; naming a session (`frontender-1`) reuses it.
- ✅ Search: a positional text on `list`. Every word must appear in the title or description, case-insensitive, any
  order; combines with the other filters. No ranking, no index: the board's tasks are already in memory.
- ✅ `list` sorts by last update, newest first.

#### Edge rules (✅)

To build with the code: `SKILL.md`; the TUI's task page drops its empty comments half.

- No one-to-one link between sessions and tasks to guard. `assign` always sends the session the event, also when it's
  already on the task or holds other tasks; `unassign` always tells the session. Nothing is refused for that.
- Closing a task (`completed`, `canceled`) keeps its assignees; the status event tells them, and they decide (an agent
  with no work left ends its turn). Unassigning is the manager's call.
- `update` that changes nothing: says `Nothing to change` and sends no event.
- `task show` shows the task only: id, title, status, assignees, description. Nothing joined from sessions or
  sandboxes.

#### Not now (⏸, in decisions.md)

Priority, labels, due dates, sub-tasks, created-by, comments. Each waits for a need.

### 3. Channels and threads (✅ settled, written to docs/cli.md, vision.md, decisions.md)

Was: `board send api "…" [-s sessions]` (new thread or reply), `thread ls [channel]`, `thread show` (newest 50, no
paging), `thread sub|unsub`, `channels`. Sessions subscribed by posting, by assignment, or by being subscribed.

#### Rules (✅)

- **The manager manages; agents work.** Agents are hires: the manager hires them onto a task, hires more or other
  agents onto the same task or into the same thread, puts one session in several threads, and once the work is done
  it's settled. Agents create nothing and assign nothing: no tasks, no threads, no members. Besides doing the work,
  what they reach is the threads they're members of (read and post) and the pages their scopes allow.
- **Members, assigned by the manager.** A session reads and posts only in the threads it's a member of; nothing else
  makes it one (not posting, not a mention). Being added mid-work reaches it as an event: "you're added to api/23".
- **Delivery: everyone, or only who's mentioned.** A message with no mention goes to every member but the author. A
  message that mentions sessions (`@frontender-2`) goes only to them; it's still stored, so the other members read it
  when they need to. Why: with many agents in a thread, nobody can mention everyone, and a mention must not wake the
  rest.
- **Mentions name existing sessions that are members**, never agents (`frontender` is the hire, `frontender-2` the
  running instance). Mentioning a non-member or an unknown session is an error and the message isn't sent.
- **The manager** isn't a member: it reads and posts in every thread.
- **Channels come from `board.yaml` only** (changed with `board update`); no command creates or edits them. They don't
  scope access: membership is per thread.
- **`delete`** removes a thread for good (its number isn't reused) and tells its members.
- No `board thread` quick look: `board thread` prints its verbs, like any noun without one.

#### Commands

```sh
board channel                                   # channels: name, threads, description
board thread create api "Login broken on Safari" [-a frontender-2,reviewer-1]   # prints api/23
board thread send api/23 "Use the session cookie"          # every member but the author
board thread send api/23 "@frontender-2 can you check?"    # only frontender-2
board thread list [text] [-c api] [-t api/23] [-a frontender-2] [--after 2d] [--before …] [--limit 30] [--page 2]
board thread show api/23 [--page 2]             # the newest 50 messages, oldest first; --page 2 the 50 before
board thread assign api/23 frontender-2 reviewer-1   # add members; each gets an event
board thread unassign api/23 reviewer-1         # remove a member; it gets an event
board thread delete api/23
```

- `board send` goes: posting is `thread create` (new thread) and `thread send` (reply). `thread sub`/`unsub` go:
  `assign`/`unassign`, the same verbs as tasks.
- `-a` takes sessions only, never agents: a thread starts no sessions.
- `task assign 3 frontender --thread api/23` also makes the new assignees members of `api/23`.
- Assigning a task no longer opens a `general` thread on its own.
- `show` only reads: no filters, a page at a time.

#### Search (✅ build it, then exercise it until it's right)

`thread list` lists threads, newest activity first. With text it searches messages, scoped by the filters: `-c` a
channel, `-t` one thread, `-a` threads a session is in, dates on the message time. Every word must appear in a message,
any case, any order (the same rule as tasks). Results are the matching messages with their thread, so the manager
jumps to `thread show`:

```
$ board thread list "samesite cookie" -c api
api/23  frontender-2  10:14  Found it: the cookie is SameSite=Strict. @reviewer-1 can you check…
api/19  backender-1   2d ago  Sessions use a SameSite=Lax cookie; the API reads it from…
```

First version: a plain scan of each scoped thread's messages. Tune it by using it (snippets, ranking, full-text
search) before calling it done.

#### Output

```
$ board channel
#general  9 threads  Everything else.
#api      5 threads  The HTTP API.

$ board thread create api "Login broken on Safari" -a frontender-2,reviewer-1
api/23

$ board thread list -c api
api/23  frontender-2, reviewer-1   12 msgs  5m ago   Login broken on Safari
api/19  backender-1                 3 msgs  2d ago   Rate limit per user or per key?

$ board thread show api/23
api/23  frontender-2, reviewer-1  ·  12 messages, page 1 of 1

manager       10:02  Login broken on Safari
frontender-2  10:14  Found it: the cookie is SameSite=Strict. @reviewer-1 can you check the fix in sb-1?
reviewer-1    10:31  Looks right. One test missing for the redirect.
```

#### Carried to agent tools

Agents keep `thread_send` and `thread_read`, only for their own threads. `thread_list` lists only those;
`thread_subscribe` goes (membership is the manager's).

### 3b. Inbox (✅ settled and built)

- The inbox is only thread messages that mention `@manager`, written by others. A session's final reply goes
  nowhere; mentioning `@manager` in one of its threads is how an agent reaches the manager.
- No store and no read marks: `board inbox` searches thread messages (`Board.search` with `mentioning`), newest first,
  with `thread list`'s filters: `[text]`, `-c`, `-t`, `-a` (author: a session or any session of an agent),
  `--after`/`--before`, `--limit`/`--page`, `--json`. `--after 30m` is how the manager sees what's new.
- `--wait [15m]` blocks until a mention newer than the call arrives and prints it; exit 1 once the duration passes. It
  replaces `board wait`.
- `@manager` reaches no session; any member may mention it, alone or with sessions.
- Later, if wanted: read marks; an index when scanning gets slow; `--collect 15m` (watch the whole window, then print
  every mention in it at once; `--wait` returns on the first). Written to `docs/decisions.md` under Deferred.

### 4. Sessions (✅ settled)

Was: `session ls [-a]`, `session show` (last answer; `--full` the transcript's newest entries), `session stop`,
`board wait`.

```sh
board session list [-a frontender] [--limit 30] [--page 2]   # id, working/idle, sandbox, tasks
board session show frontender-2 [--page 2]     # the transcript: newest entries first page, paged back
board session answer frontender-2              # its last answer only, if there is one
board session stop frontender-2                # stop the current run; the session stays
board session resume frontender-2              # go on with a stopped or failed run, where it left off
board session delete frontender-2              # remove the session for good
```

- ✅ `list`, `show` (the transcript, newest entries, paged), `stop`, `delete`.
- ✅ `board wait` waits for the inbox (later).
- **`resume`**: Pi Durable supports it. A `continue` submission starts a run on the context as it is, so the model
  answers what the stopped run left (a tool result, an input). It only works on an idle session whose last run ended
  without an answer (stopped, model error, crash, turn limit); otherwise it says there's nothing to resume.
- **The last answer**: the agent's last text reply, without tool calls or thinking. Since answers go nowhere, this is
  for when the manager wants the bottom line without reading the transcript.

#### Settled (✅)

- `session answer` for the last answer.
- **`delete` waits for Pi Durable's `Harness.deleteConversations`** (earendil-works/pi#12562, open). It closes the
  conversation against new work, aborts its work (background included), then removes it and what it owns (forks,
  subagents) from storage: rows gone, for good, with SQLite's opt-in `secureDelete` scrubbing the file too. Until it's
  released, `board session delete` exists and fails with `Deleting sessions isn't supported yet.` Once it lands:
  - It's a force delete: a working session is stopped and deleted, no refusal.
  - The board removes the session from its lists, task assignees and thread members in the same change.
  - Its id isn't reused (the per-agent counter, and Pi Durable keeps conversation ids claimed).
  - Its sandbox stays: other sessions may share it, and the manager removes sandboxes.
- **Each delete removes only its own thing.**
  - `session delete` deletes the session's conversation (its transcript). Messages it posted stay in their threads.
  - `thread delete` deletes only the thread. Session transcripts are untouched, including the thread messages they
    got as input. Works now, no waiting on Pi Durable.
  - ✅ The thread's messages go with it: off the board now, out of storage once `deleteConversations` lands.

### 5. Pages (✅ settled, written to docs)

Was: `page ls [path]` (every page, or those under a path), `page show`, `page write -d -` (create or replace),
`page rm` (the pages under it stay). Each save is a version (a `board.page` entry); the newest is the page.

```sh
board page list [path] [text]            # top-level pages; with a path, the level under it; text searches
board page show design/product           # its markdown
board page write design/product -d -     # create, or replace the whole text
board page edit design/product --old "…" --new "…"   # change one part; the rest stays
board page delete design/product         # the page and its versions; the pages under it stay
```

#### Settled (✅)

- `write` creates or replaces; `edit` changes part of a page.
- `list` shows one level: top-level pages with how many are under each; with a path, the level under it. A folder
  with no page of its own (`skills` when only `skills/review` exists) still shows, without a title.
- Search: every word in the path, title or text, any case (the rule of tasks and threads); it ignores levels and
  lists every matching page, scoped to a path when one is given.
- `delete` takes the page's versions: off the board now, out of storage once `deleteConversations`
  lands. The pages under it stay. Links to it from other pages stay in their text and show as missing.
- No version commands. Versions stay stored (every save), nothing reads them.
- Deleting a page an agent uses (instructions, skills) is allowed; `board agent` shows it missing.

#### `edit` (✅ like a coding agent's edit tool)

Exact text replacement, as the coding agents' `edit` tool does it: each `old` must match exactly one place in the
page, and becomes its `new`. Several edits in one call, matched against the page as it was, not overlapping, saved as
one version in one commit; if any `old` doesn't match once, nothing changes.

```sh
board page edit design/product --old "Launch in Q3" --new "Launch in Q4"
board page edit design/product --old "Q3" --new "Q4" --old "Owner: TBD" --new "Owner: billing"   # pairs, in order
```

- `--new ""` deletes the text. `-` on one of them reads stdin.
- Agents: `page_edit({ path, edits: [{ old, new }] })`, the same rules.

#### Access and links (✅)

Was: `pages:` scopes read and write per path (`design: write`, `design/product: read`, `"*"`), the most specific path
wins, and an agent with no `pages` gets no page tools.

Discussed first: links grant read, in as many hops as they go (pages are context, and an agent missing a linked page
is missing context). That opened a hole: an agent with write could add `[[finance/salaries]]` to its page and read it.

**Settled: every agent reads every page; `pages:` gives write.**

- Every session gets `page_list`, `page_read` and search. `page_write` and `page_edit` only for agents with write
  somewhere.
- Links are only text: `[[path]]` in the page. Nothing about them is stored (the page record's `links` goes, and
  `page_read` stops listing them): agents read `[[…]]` as a link and open it with `page_read`; the TUI parses the text
  to show Links and Linked by. No access rules, multi-hop for free, nothing to self-grant.
- `pages:` stays a map of path to access, so blocking reads can come later without changing its shape. For now the
  only value is `write`:

  ```yaml
  frontender:
    pages:
      design: write          # writes design and the pages under it
      notes: write
      # design/pricing: none # later: can't read or write it, the most specific path wins
  reviewer:                  # no pages: reads every page, writes none
  ```

- `"*": write` is every page. `read` is gone (everything is readable); an old `read` entry is an error that says so.
- Written to docs/config.md, architecture.md, vision.md, decisions.md.
- Why: pages are the board's shared context, and a team that can't read its own docs works blind. Write is where harm
  is (an agent rewriting a design doc, or its own instructions), so that's what stays scoped.
- ⏸ Later (logged in decisions.md, Deferred): `none` to hide a page (and the pages under it) from an agent: not listed, not readable, not searchable,
  links to it shown as `(no access)`. The most specific path wins, as before. Private pages wait for a need; secrets
  don't belong in pages anyway.

### 6. Sandboxes (✅ settled, written to docs)

Was: `sandbox new [template]`, `ls`, `diff [--stat]`, `merge [-m]` (commit pending work, merge into the branch checked
out in `cwd`, touching its worktree), `pr [--title --body]` (push to `origin`, `gh pr create`), `stop`, `rm [--force]`
(refuses while sessions work; deletes the VM, the clone and the `board/sb-4` branch in `cwd`).

**Principle (✅): blunt code.** No refusals for "someone is working", no guards for every edge case: the manager checks
before it acts. Less code, fewer surprises for agents. Written up as a skill: `.agents/skills/blunt-code/SKILL.md`.

```sh
board sandbox list                          # id, template, running/stopped, sessions
board sandbox create [template]             # sb-4: clone, VM, setup
board sandbox diff sb-4 [path…] [--stat]    # the whole diff since its base, or only these paths
board sandbox exec sb-4 -- npm test         # run a command in the VM, in the repo clone, as the manager
board sandbox pull sb-4                     # the sandbox's work → the local branch board/sb-4
board sandbox push sb-4                     # board/sb-4 → the sandbox; its sessions are told
board sandbox stop sb-4                     # stop the VM; the next command starts it again
board sandbox delete sb-4 [--force]         # stops its sessions, then removes the VM and the clone
```

#### Settled (✅)

- Renames: `new` → `create`, `ls` → `list`, `rm` → `delete`.
- `delete` stops every session working in the sandbox, then deletes it. The sessions stay, without tools.
- `pr` goes. Not everyone has `gh` or uses GitHub; the work lands on a local branch, and the manager pushes it and opens
  a PR with whatever the repo uses.
- No refusals while sessions work, for any sandbox command.
- `diff` reads on the host (never starts the VM); paths narrow it, `--stat` summarizes.
- `exec` runs `bash -c` in the VM, in the clone; streams output, exits with the command's code; `--timeout 10m` kills it (a duration, like every flag that takes one).

#### Pull and push (✅, written to docs)

No PR system: the sandbox is a clone, so work moves like `git pull` and `git push`, named from the repo's side.

```sh
board sandbox pull sb-4     # the sandbox's work → the local branch board/sb-4
board sandbox push sb-4     # the local branch board/sb-4 → the sandbox; its sessions are told
```

- Both first commit everything pending in the sandbox (`Work from sb-4`), so uncommitted work travels too.
- `pull` updates `board/sb-4` in the repo (created the first time), never the worktree or the checked-out branch. Git
  refuses when `board/sb-4` is checked out, or when both sides changed and conflict: then `push` first.
- `push` merges `board/sb-4` into the sandbox. A conflict leaves its markers in the sandbox's files; `push` names them
  and the sessions resolve them. Every session in the sandbox gets an event.
- Uncommitted changes in the repo aren't on the branch: the manager commits what it pushes.
- Landing is plain git: `git merge board/sb-4`, or `git push origin board/sb-4` and a PR. Board never pushes to a remote.
- `merge`, `--into`, `pr` go. No agent push tool or command: agents use git in their sandbox as they like (commit,
  branch), say it's ready in the thread, and the manager pulls. (An earlier proposal, `sandbox_push`, was dropped once `pull` covered it.)
- `delete` leaves `board/sb-4`; `--force` when the sandbox has work the branch doesn't.
- Test it for real while building: pull, edit on `board/sb-4`, pull again, push with uncommitted work in the sandbox,
  a push conflict, pull while `board/sb-4` is checked out.

```sh
board sandbox pull sb-4            # agents' fix → board/sb-4
git checkout board/sb-4            # read, edit, commit
board sandbox pull sb-4            # their newer work, merged into board/sb-4
board sandbox push sb-4            # your edits → sb-4; the agents are told
git merge board/sb-4               # done: land it, or push to origin and open a PR
```

## Agent tools (✅ settled, written to docs; sections to tune once built)

What a session can do. Everything else (creating, assigning, moving, deleting, pulling, pushing) is the manager's.

### What sessions have now

| Tool                                                | Who gets it                 | Does                                                             |
| --------------------------------------------------- | --------------------------- | ---------------------------------------------------------------- |
| `read`, `write`, `edit`, `bash`                     | every session               | Pi's coding tools, run in the session's sandbox VM               |
| `thread_send`                                       | every session               | post in any thread, or start one in a channel; subscribes others |
| `thread_read`                                       | every session               | a thread's newest 50 messages                                    |
| `thread_list`                                       | every session               | every thread on the board                                        |
| `thread_subscribe`                                  | every session               | follow or leave any thread                                       |
| `task_list`                                         | every session               | every task                                                       |
| `task_show`                                         | every session               | any task                                                         |
| `page_list`, `page_read`, `page_write`, `page_edit` | agents with `pages`         | scoped by path, read and write                                   |
| `skill`                                             | agents with `skills`        | load a skill page                                                |
| `mcp__<server>__<tool>`                             | agents that list the server | the server's tools, called from the board server                 |

Prompt sections: who the session is and its sandbox (`board`), instructions from pages, page scopes, the skill list.

### Proposed

| Tool                                         | Who                         | Does                                                                                                           |
| -------------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `read`, `write`, `edit`, `bash`              | every session               | unchanged; git in the sandbox is plain `bash`                                                                  |
| `thread_list`                                | every session               | its own threads: address, members, messages, last activity, first line                                         |
| `thread_read({ thread, page? })`             | every session               | its own threads only; the newest 50 messages, oldest first; `page: 2` the 50 before                            |
| `thread_send({ thread, text })`              | every session               | its own threads only; `@session` mentions narrow delivery; a mention of a non-member fails and nothing is sent |
| `task_list`                                  | every session               | its own tasks (assigned to it): id, status, title                                                              |
| `task_show({ id })`                          | every session               | one of its tasks, in full                                                                                      |
| `page_list({ under?, query? })`              | every session               | one level, like `board page list`; `query` searches                                                            |
| `page_read({ path })`                        | every session               | any page                                                                                                       |
| `page_write({ path, text })`                 | agents with `pages`         | create or replace, where it may write                                                                          |
| `page_edit({ path, edits: [{ old, new }] })` | agents with `pages`         | like the coding edit tool, where it may write                                                                  |
| `skill({ name })`                            | agents with `skills`        | unchanged                                                                                                      |
| `mcp__<server>__<tool>`                      | agents that list the server | unchanged                                                                                                      |

Gone: `thread_subscribe` (membership is the manager's); `thread_send` to a channel (agents don't create threads).

### Settled (✅)

- **Own only.** A session sees the tasks assigned to it and the threads it's a member of; nothing else on the board.
  Like a hire: given work, works, settles.
- **Threads: read and search.** `thread_list({ query?, thread? })` lists its threads, or with `query` the messages
  in them where every word appears (the CLI's rule), `thread` narrowing to one; `thread_read({ thread, page? })` reads.
- **Names stay `noun_verb`**, matching the CLI's nouns and verbs.

### Extensions: tools with their own prompt (✅)

Each group of tools is a Pi Durable extension with its own prompt section. A session selects extensions by name when
it's created; the system prompt is built only from the selected extensions' sections. So a tool and the words that
explain it always come together, and an agent never reads about tools it doesn't have. (Pages, skills and MCP already
work this way; this makes it the rule.)

| Extension       | Tools                                                                 | Its section says                                                                                                              | Who gets it                           |
| --------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `board`         | none                                                                  | who the session is, its sandbox and branch, that notifications are how work arrives, end the turn when there's nothing to add | every session                         |
| `board-tasks`   | `task_list`, `task_show`                                              | `[t-7]` task events and what they mean                                                                                        | every session                         |
| `board-threads` | `thread_list`, `thread_read`, `thread_send`                           | `[api/23] author:` messages, answer with `thread_send`, mentions narrow, final replies go nowhere                             | every session                         |
| `board-pages`   | `page_list`, `page_read`; `page_write`, `page_edit` when it may write | pages are the docs, `[[links]]`, where it may write                                                                           | every session (write tools per agent) |
| `board-skills`  | `skill`                                                               | the skills it can load                                                                                                        | agents with `skills`                  |
| `mcp__<server>` | the server's tools                                                    | (the server's own)                                                                                                            | agents that list it                   |
| coding          | `read`, `write`, `edit`, `bash`                                       | (Pi's)                                                                                                                        | every session                         |
| instructions    | none                                                                  | the agent's instructions (inline, or pages read each request)                                                                 | every session                         |

- ✅ Tasks, threads (channels) and pages are separate extensions, each with its own section, in its own file.
- ✅ Write tools: `board-pages` is one extension; `page_write` and `page_edit` are left out of a session's tools
  (`tools: { remove }`) when its agent has no `pages`. The section's last line says what it may write, or that it
  may not.
- Sections are short and stable (no time, no counts), so provider prompt caches stay warm.
- Later, a per-agent `tools:` list in `board.yaml` could pick extensions by name. Not now.

#### Draft sections

```
<board>
You are frontender-2, a session of the agent "frontender" on a board, a workplace for AI agents run by a manager.
You work in sandbox sb-4: a Linux VM with a clone of the repo on branch board/sb-4. Other sessions may work in it
too. Commit as you like; the manager pulls your work from here.
Work reaches you as notifications. Post when you have something to add: a result, a question, a blocker. Otherwise
end your turn.
</board>

<tasks>
[t-7] notifications are task events: you're assigned a task, it changed (title, description, status), or you're
taken off it. task_show reads a task in full; task_list lists yours.
</tasks>

<threads>
[api/23] author: notifications are messages from threads you're a member of. Answer with thread_send to that
thread; nobody reads your final reply. A message without a mention reaches every member; @frontender-1 reaches only
them. thread_read reads back a page at a time; thread_list lists your threads and searches them.
</threads>

<pages>
Pages are the board's docs: read any with page_read, and follow [[links]]. You may write: design, notes.
</pages>
```

## Events (✅ settled, written to docs)

What reaches a session without it asking. Each is the session's own notification: an input that steers a busy
session and wakes an idle one, sent after the change is stored.

### Draft texts

Every event starts with where it's from (`[t-7]`, `[api/23]`, `[sb-4]`) and who did it, so the agent knows which tool
answers it. Texts are blunt: what happened, and the one tool to read more.

**Task assigned** (to each session named; also when it's already on the task)

```
[t-7] manager assigned you: Fix login redirect on Safari
status in-progress · assignees frontender-2, reviewer-1 · thread api/23

Users land on /404 after login on Safari. Fix and add a test.
```

**Task updated** (to its assignees; one event per update, listing every field that changed)

```
[t-7] manager changed the status: in-progress → in-review
```

```
[t-7] manager changed the title and description.
Title: Fix login redirect on Safari and Firefox
Description:
Users land on /404 after login on Safari and Firefox. Fix both and add a test each.
```

**Unassigned** (to that session)

```
[t-7] manager took you off t-7: Fix login redirect on Safari.
```

**Task deleted** (to its assignees)

```
[t-7] manager deleted t-7: Fix login redirect on Safari.
```

**Added to a thread** (to that session; with `task assign --thread`, folded into the assignment instead)

```
[api/23] manager added you. Members: frontender-2, reviewer-1. 12 messages: read them with thread_read.
```

**Removed from a thread** (to that session)

```
[api/23] manager removed you. You can no longer read or post there.
```

**Thread deleted** (to its members)

```
[api/23] manager deleted the thread.
```

**Thread message** (to every member but the author, or only the sessions mentioned)

```
[api/23] reviewer-1:
Looks right. One test missing for the redirect. @frontender-2 can you add it?

(Answer in api/23 with thread_send, or end your turn.)
```

The closing line stays: agents answered in threads reliably only once the input said how (decisions.md, Verified).

**Manager pushed to the sandbox** (to every session in it)

```
[sb-4] manager pushed 2 commits to your branch:
- Rename the redirect helper
- Add a Safari test
```

```
[sb-4] manager pushed 2 commits to your branch. They conflict in src/auth/redirect.ts and src/auth/test.ts:
resolve the conflict markers and commit.
```

**Sandbox deleted**: none; its sessions are stopped first.

### Stored as typed entries (✅)

Each event goes in as an input with its own entry, `board.event`, `{ type, by, where, text }`, through Pi Durable's
input `entry` option: the model sees the text, and the TUI and `session show` render it from the data. Replaces
reading the author back out of the text with a regex (`inputOrigin` in `format.ts`).

### Settled (✅)

- The drafted texts, to tune once built.
- Stored as `board.event` entries (`{ type, by, where, text }`), through Pi Durable's input `entry` option; replaces
  `inputOrigin`'s regex.
- "Off" events (unassigned, task deleted, removed from a thread, thread deleted) steer a busy session and wait as a
  note for an idle one, seen at its next run. Every other event wakes.
- An assignment carries the task in full; an update carries only what changed, new text in full.
- Who did it is always named (`manager` for now).
- Several events at once: one input per task per session, not merged.

## Last decisions (✅ chosen by the assistant, at the user's request)

1. Bare nouns: `board task` shows counts by status; `board agent` and `board channel` list (they have no verbs).
   Every other bare noun (`thread`, `session`, `page`, `sandbox`) prints its verbs.
2. `task update` that changes nothing: no error, no event (blunt: nothing changed, nothing to say).
3. `sandbox delete` keeps its one guard: without `--force` it refuses when the sandbox has work not pulled (data, not
   workflow).
4. `thread list`: without text, threads; with text, the matching messages.
5. The repo's `board.yaml`: `notes: write` (the `notes/decisions: read` carve-out goes).
6. Stored state migrates: thread subscribers become members.
7. TUI: the task page drops its Comments half; the task fills the page.
8. `board dash` opens the dashboard; `board` alone prints the commands.
9. TUI page view: Links and Linked by parsed from the text, same look.
10. `plan.md` stays at the root and is committed with the branch; removed before merging, once `docs/` holds
    everything.
11. `.agents/skills/blunt-code` and its line in `AGENTS.md` stay.

## Build plan

One commit per step. After each: `bun typecheck`, `bun format`, `bun knip`, `bun board restart`, and a real run on
the board. `docs/` updated in the same step; `SKILL.md` in step 9.

1. ✅ **CLI shape and lifecycle.** (done) `board` prints commands, `dash`, `status` (daemon only), `update` (apply
   `board.yaml` in place, fail plainly), renames (`list`, `create`, `delete`), bare nouns.
2. ✅ **Tasks.** (done, with typed `board.event` entries and the task events from step 8) `create`, `list` (search, `-s`, `-a`, `--after`, `--before`, `--all`, paging), `show`, `update`,
   `delete`, `assign`, `unassign`; no automatic thread on assign.
3. ✅ **Threads.** (done, with the agents' thread tools from step 7) Members (migrate subscribers), `create`, `send` with mentions, `list` with search, `show` paged,
   `assign`, `unassign`, `delete`; `board send` and `wait` go.
4. ✅ **Sessions.** (done) `list`, `show` paged, `answer`, `stop`, `resume` (Pi Durable `continue`), `delete` (fails with "not
   supported yet" until `deleteConversations` ships).
5. ✅ **Pages.** (done; the TUI shows Links, not Linked by: that needs every page's text) Every agent reads every page; `pages:` is write-only; links stop being stored; `list` one level with
   search; `edit` with several edits; `delete`.
6. ✅ **Sandboxes.** (done, tested on a scratch repo) `exec`, `pull`, `push`, `delete` stops sessions; `merge` and `pr` go. Tested on a scratch repo:
   pull, edit, pull again, push with uncommitted sandbox work, a push conflict, pull while `board/sb-4` is checked
   out.
7. ✅ **Agent extensions.** (done) `board`, `tasks`, `threads`, `pages` as separate extensions with their own sections; tools
   scoped to what the session owns; thread search and paging; `page_edit` with several edits.
8. ✅ **Events.** (done with steps 2, 3 and 6) `board.event` entries; every event with its drafted text; "off" events don't wake an idle session;
   TUI and `session show` render from the data.
9. ✅ **Manager skill.** (done; README too) `skills/board/SKILL.md` rewritten for the new commands, checked against `docs/cli.md`.
10. ✅ **Inbox** (see 3b): `@manager` mentions, `board inbox` with filters, `--wait`.

Steps 2 to 8 each touch the TUI where it shows what changed (task page, thread members, page links, transcripts).
11. ✅ **Primitives.** `session create <agent> [--sandbox]` is the only way to start a session; `task assign` takes
sessions only; a session without a sandbox has no coding tools.
12. ✅ **Durations.** `inbox --wait [15m]`, `sandbox exec --timeout 10m`; `--after`/`--before` take seconds too.
13. ✅ **`board login`.** Sign in again to a provider (API key or OAuth) or MCP server (browser, old tokens kept until
the new ones arrive). One login per provider and server for every agent; no restart.

## Where we are (after step 13)

Everything above is built and committed on `events-tools-commands`. Deferred: `board inbox --collect`, inbox read
marks, "Linked by" in the TUI, tests, `session delete` (waits on Pi Durable's `deleteConversations`).

14. ✅ **Fixes from a real run** (`temp/board-feedback.md`): git that writes in a sandbox runs in its VM (host git
    broke the VM's view of the repo); `pull` prints commits and files and refuses an unresolved conflict; `delete`
    of an untouched sandbox; joining a thread doesn't wake; prompt fixes; optional status descriptions; the skill
    rewritten around briefs, who goes where, the inbox, quiet sessions and landing.

Done: **feedback from a real manager agent that used the board.** The user brings it after compaction; go through
it point by point, settle each with the user, then build. After that: move what's left of this file into `docs/` and
remove it before merging.
