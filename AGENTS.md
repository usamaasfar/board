# AGENTS.md

You're working on Board, a persistent workspace for coding agents.

Read this before changing anything.

## What we're building

A developer should be able to hand work to their coding agent and
continue the conversation while that work progresses independently.

They can close their terminal, come back tomorrow with a different
coding agent, and continue where they left off.

They shouldn't have to repeat themselves, reconstruct previous
sessions, coordinate workers, or maintain the workspace.

The workspace is permanent. Conversations are temporary.

## Who owns what

    developer ↔ coding agent ↔ room manager ↔ workers

The developer works with their coding agent.

The coding agent understands the developer's intentions, delegates
outcomes through MCP, makes decisions, reviews results, and lands
the work.

Each room has its own manager. The manager decides how to accomplish
the outcome, who to involve, how to organize the work, and whether
the result is good enough to hand back.

Workers carry out assignments in the room's sandbox and report to
their manager.

Board provides the runtime, persistence, isolation, and communication
that let all of this happen independently of the original conversation.

Keep these responsibilities distinct.

## How to think about Board

**Design for coding agents.** MCP is the primary interface. Think
about what an agent needs to understand, decide, and accomplish.
The terminal UI lets the developer observe the workspace.

**Protect the developer's attention.** A feature that requires the
developer or their coding agent to supervise routine work deserves
another look.

**Give agents judgment.** Managers decide how to organize work.
The runtime provides capabilities and enforces real boundaries.
Don't turn decisions an agent can make into orchestration code.

**Make continuation natural.** A new session should be able to
understand ongoing work from the workspace itself. Keep operational
state in the system and lasting knowledge in pages.

**Keep the workspace simple.** Rooms, tasks, workers, pages, and
sandboxes are the core concepts. Start with what they already
express before introducing another concept.

When you're unsure about a design, ask:

If the developer and their coding agent walked away immediately
after delegating the work, would Board still know what to do,
keep making progress, retain what it learns, and know when it
needs their attention?

## How it fits together

Board runs locally, built on Pi Durable.

    developer ── CLI ── local process management
              └─ TUI ── private read-only streams ─┐
    coding agent ────── /mcp ─────────────────────┤
                                                  Board process
                                                    ├─ Pi Durable Harness
                                                    ├─ room managers and sessions
                                                    └─ room clones and microVMs

MCP is the only interface for operating on work. The CLI manages
local Boards. The TUI observes. There is no other API.

### Boards

One Board is one workspace: a `board.yaml`, its repository, one
background process, one Harness, one credential scope, and one
stable MCP URL, `http://127.0.0.1:<port>/mcp`. A developer runs as
many Boards as they like. There is no central daemon.

`board start <path>` registers a Board by its `name` and starts its
process. Its machine-local data lives under
`~/.board/workspaces/<name>/` (`BOARD_HOME` changes `~/.board`):

    board.json       registration: config file and port
    token            private access token for the CLI and TUI
    lock             held by the running process
    pid              the running process
    board.log        its log
    auth.json        its model and MCP sign-ins
    durable.sqlite   Pi Durable storage
    clones/          room clones

The process alone opens its storage: before writing anything, it
takes an exclusive SQLite lock on `lock` for its lifetime, which the
system releases when it ends, so a second process for the same Board
stops on any port. It binds loopback only.
Management and observation endpoints need the token; MCP checks
host and origin.

`board reload` applies a changed `board.yaml` without stopping work,
or keeps the old configuration and says why; reloads apply one at a
time. Worker roles, instructions, skills, MCP servers
and statuses apply at the next request, to existing managers and
sessions too: a grant removed is gone. Models and thinking levels apply to new sessions and rooms.
Sandbox settings apply to new rooms' sandboxes; an existing retained
sandbox keeps the image and resources it was created with. A new MCP
server or model provider must be signed in first. A changed `name` or `cwd` needs
`board restart`.

### Rooms

A room is a manager's durable conversation. Its identity and
history survive the coding agent that opened it. Rooms are numbered
`#1`, `#2`, ... and numbers are never reused.

The coding agent gives the manager direction through MCP. The
manager's final answers are what the coding agent reads. A room is
open or closed (its lifecycle), and working or idle (its activity):
working while its manager or any worker has a run. Idle isn't done:
the manager's latest answer says where it stands, including any
decision it needs.

The coding agent's messages steer the manager's run, or follow it
up. `room_read` shows a room now and its manager's latest final
answer; `page` or `limit` page through the exchange, newest page
first, by Pi Durable's own cursors.

`room_stop` aborts the manager's ownership tree with its background
work: its run, its reporters, and its sessions, each owned by an
anchor task in that tree, as Pi's background subagents are. The
room stays open; a message starts it again.

Closing a room stops its work the same way and its VM, in a durable
task that reports in the room's history; nothing is written to the
repository. Git transfers and closes belong to
the Board's own conversation, outside every room's abort. The room
leaves the open lists but remains readable. `room_reopen` returns
it without sending anything, and sending a message reopens it too.
A message or reopen that arrives while the close is still under way
waits for the close task, then reopens the room, so nothing sent
after a close is stopped by it. Cleanup removes the sandbox once the last close is more than seven
days old. Once removed, the room can't open again.

Stopping the Board closes its Harness without aborting anything;
starting it resumes what was pending.

### Tasks

Tasks track commitments across the workspace: `t-1`, `t-2`, ... in
the configured statuses. Only the coding agent creates, edits, moves
and deletes them. Managers and workers read them. Rooms contribute
by mentioning a task's id; tasks aren't assigned to rooms.

### Workers

Worker definitions live in `board.yaml`. A session is a running
instance of a worker in one room, numbered within the room. The
manager is addressed as `manager`.

The manager briefs sessions and receives their final answers as
input, once, even across a restart; a stop leaves an answer queued
for its next run. A background reporter task per message delivers
each answer. Workers communicate through their manager.

### Pages

Pages are shared Markdown documents addressed by path; folders are
implicit. Only current text is retained, with an opaque edit token
for optional stale-write detection.

Everyone reads them. Only the coding agent writes and deletes. A deleted page leaves listings
and search; writing the path again creates a new page. Instructions
and skills can be pages.

### Sandboxes

Each room gets an isolated clone on its own branch,
`board/<board>/room-<n>`, recorded with the room, and a microVM
configured by `board.yaml`.

When a room starts work, its sandbox comes up before its manager
starts: for the first message and for a later message that wakes an
idle room. Room creation and messaging stay asynchronous, except a
`room_send` with files: it waits for the upload and delivery, and a
failed upload admits nothing. If startup fails, no model request runs
and no tool runs; the actual sandbox error is recorded once on the
room and shown by `view` and `room_read`. The room stays open and
readable, with no automatic retry or push notification: after fixing
the cause and reloading, a normal message retries it. Messages waiting
for startup keep their steer or follow-up mode, and stopping or
closing the room withdraws them and cancels the startup.

Coding tools run in the VM. Models, MCP, pages, and credentials
stay in the server.

The VM stops after five idle minutes, and when its room closes. An
open room explicitly viewed in the terminal holds its VM while that
room remains selected; leaving it releases the hold and normal idle
policy resumes. A sandbox lasts as long as its room is open, and is
removed by cleanup once the room has been closed for more than seven days.

A new room without a branch starts from the local default branch,
including uncommitted work and non-ignored untracked files only if
it is checked out. An explicit local branch starts from its commit.
An explicit remote branch fetches that branch before opening a room;
it never falls back to stale tracking data. Room creation does not
move local branches or change the developer’s index or checkout.

Moving work between an existing sandbox and the repository is explicit:
`sandbox_import` merges a repository branch into the room,
`sandbox_export` puts the room's work on a repository branch. Each is
a durable task that reports in the room's history. Reading a room's
transcript or the overview never starts its VM or changes Git state.

A clone is the VM's, its Git configuration included, so the host
never runs Git in it and never reads its files: Git that reads or
changes a clone runs in its VM, and work moves between the clone
and the repository as bundles. Host Git gets a minimal environment,
never the Board's credentials.

Reviewing a room's files or changes happens in its VM. New rooms
compare against the merge base of their current HEAD and the default
branch tip pinned at creation, including committed and fresh
uncommitted work. Older rooms retain their original comparison. MCP `sandbox_diff` and explicit Files reads are fresh on-demand
reads, starting the VM first if it was idle. `room_send` can carry
files into the room's `/var/lib/board` area outside `/work`, and
`sandbox_read` reads one `/work` or `/var/lib/board` file as text or an
image through the VM's canonical-path checks. There is no persistent
or server-side diff cache. Ordinary room reads, transcripts, the
overview, passive MCP reads and sidebar highlighting never start a VM
or change Git state. Inspecting a closed room's retained sandbox may
start its VM without reopening the room; it stops again after the
idle timeout. An expired room's sandbox is never recreated.

When the developer explicitly opens an open room in the terminal, the
terminal starts or reuses that room's VM in the background and watches
the working tree and Git metadata from inside the VM while the same
room remains selected across its conversation, Files and Changes
views, including sidebar focus on that room and worker-session detail.
It attaches the watcher before the first diff and works out the live
state through the same diff logic as on-demand reads. Coalesced edits
recompute one summary at a time and publish one state and revision to
both the room header and the Changes list. The header shows
`● Sandbox · +12 −3 · 2 files` (or `· no changes` after a successful
empty snapshot) once a count is known; a first visit before any
successful snapshot shows just `● Sandbox`. A failure keeps the last
successful count if there is one, rendered identically; otherwise it
shows just `● Sandbox`, never a fake zero or `no changes`. Only the
last summary count per room is kept in memory for the TUI session, not
file lists or patches across room switches. Selecting a changed file
reads only that file's patch and never re-runs the summary; a stale
patch is never shown as current. Switching rooms, closing the room,
disconnecting or quitting stops observation and releases any scoped VM
hold back to normal idle policy, including a startup abandoned midway.
A closed room's conversation never starts a live stream; a closed
room's explicit Changes view takes one fresh snapshot and ends, without
a watcher, and its retained sandbox's patches may still be read lazily.

### The terminal

The TUI follows one Board over the private overview stream plus the
selected detail and the selected room's scoped changes and patch
streams. The overview streams rooms, sessions, tasks and pages; the
detail shows a transcript, a page, or files in a sandbox; the room's
changes stream is shared by its conversation header and Changes view.
Sandbox reads and the in-VM change watcher run directly in the room's
VM; `Ctrl+R` refreshes the open Files view or forces a fresh Changes
snapshot without dropping the active watcher. Closing the terminal or
leaving the room stops observation, not execution.

## Where things live

    src/
      main.ts           CLI entry point; the only file directly under src/
      config/           board.yaml schema and loading; Board home and per-Board paths
      integrations/     Credentials, models and outgoing MCP clients
      shared/           Shapes the terminal and the server both read
      board/            The Board runtime
        board.ts        Opens, reloads and closes one Board: composes the rest
        tasks.ts        Commitments and status rules
        pages.ts        Current pages, writes, deletion and search
        observation.ts  Watch: a value now, then after each change
        rooms/          Room lifecycle and recovery, sessions, reporters,
                        closing, visible history and answers
        extensions/     Workspace tools, the manager, worker role prompts
        sandbox/        Clones and VMs, the execution environment,
                        durable Git transfers
      server/           The process: HTTP, lifecycle, private streams
      mcp/              Tools exposed to coding agents, one module per
                        capability, assembled in server.ts
      cli/              Registration, process control, setup
        commands/       Developer commands
      tui/              Read-only terminal: app and connection

    skills/board/       How coding agents use Board
    docs/               Project memory

The runtime doesn't import the server, MCP, CLI or TUI. The server
hosts one runtime. The CLI loads the server lazily for
`board serve` and opens the TUI, which reads `shared/` and the
private streams, never the runtime.

Each capability owns its decisions: `Tasks` its status rules,
`History` what counts as an answer or a page of history, `Rooms`
each room's commits, `Overview` activity and cost. `Board` only
composes them and hands each the dependencies it uses; nothing
reaches back to it. Extensions and durable tasks take what they
need when they're made, and read state through the reader Pi
gives them.

## How we write code

Understand the existing behavior before deciding what to change.
Find the part of the system that owns it.

Write the simplest code that expresses the intended behavior.

- Change the owner of the behavior rather than working around it.
- Replace what a change makes obsolete.
- Prefer existing capabilities over parallel implementations.
- Let Git, Pi Durable, and the VM enforce their own constraints.
- Add a refusal only when the request cannot mean anything.
- Keep abstractions proportional to the problem they solve.
- Make each durable change one visible commit at its owner.
- Use classes for capabilities with state or dependencies, factories
  for Pi definitions that need them, plain functions otherwise.
- Present in the interface: the runtime decides what an answer or
  item is, MCP and the TUI decide how it reads.

Read `.pi/skills/blunt-code` when working on commands, tools,
or server operations.

TUI choices marked `// Design:` were settled with the developer.
Keep those comments beside the code and ask before changing
those decisions.

## Working on a change

Read `docs/README.md` when it exists, then the documentation
relevant to the work. Document new features before implementing
them and keep the documentation current.

Keep the MCP tools, `skills/board/SKILL.md`, and `README.md`
in step. A tool change touches all three.

Use Bun for everything.

```sh
bun install
bun dev
```

`bun dev` starts the development Board from `board-dev.yaml` with
the repository's `.board/` as its home, and opens its terminal. It
runs beside your installed Boards, with its own sign-ins, which
its first start asks for. `bun board <command>` runs any other
command against that home.

Test the behavior through the interface that uses it. For
agent-facing changes, drive a running Board over MCP as a coding
agent would. Use a scratch repository for anything that merges
or pushes.

Before finishing, run:

```sh
bun format:check
bun lint
bun typecheck
bun knip
```

Use `bun format` to apply formatting.

Be clear about what you verified, what you observed, and what
remains untested.

## Releases

Releases come from Git tags. The tag is the version.
`release.yml` builds every platform. Pre-release tags (containing
`-`) skip smoke tests. Stable tags publish only after every build
passes `scripts/smoke.sh` on its own platform, including macOS.
Users install through `install.sh`.

Release an alpha (`v0.1.0-alpha.3`) first, test it on a real
machine, then tag the stable version. Keep `package.json` at
`0.0.0` on main. Never reuse a version.

A user's `durable.sqlite` outlives each version. Once a release is
out, change what a durable task or document stores only with a new
`version` and its migration, and upgrade Pi Durable deliberately.

Follow the attribution instructions in `CLAUDE.md`.
