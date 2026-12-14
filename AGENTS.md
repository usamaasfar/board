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
time. Worker roles, instructions, skills, MCP servers, page scopes
and statuses apply at the next request, to existing managers and
sessions too: a grant removed is gone. Models and thinking levels apply to new sessions and rooms.
Sandbox settings apply to the next VM. A new MCP server or model
provider must be signed in first. A changed `name` or `cwd` needs
`board restart`.

### Rooms

A room is a manager's durable conversation. Its identity and
history survive the coding agent that opened it. Rooms are numbered
`#1`, `#2`, ... and numbers are never reused.

The coding agent gives the manager direction through MCP. The
manager's final answers are what the coding agent reads. A room is
open or closed (its lifecycle), and working or idle (its activity).
Idle isn't done. A manager asks for a decision explicitly.

The coding agent's messages steer the manager's run, or follow it
up. `room_read` shows a room now and its manager's latest final
answer; `page` or `limit` page through the exchange, newest page
first, by Pi Durable's own cursors.

`room_stop` aborts the manager's ownership tree with its background
work: its run, its reporters, and its sessions, each owned by an
anchor task in that tree, as Pi's background subagents are. The
room stays open. `room_continue` is Pi's native continue.

Closing a room stops its work the same way and its VM, in a durable
task that reports in the room's history; nothing is written to the
repository. Git transfers and closes belong to
the Board's own conversation, outside every room's abort. The room
leaves the open lists but remains readable. `room_reopen` returns
it without sending anything, and sending a message reopens it too.
A message or reopen that arrives while the close is still under way
waits with the room, and the close task reopens the room and
delivers it once it's done, so nothing sent after a close is
stopped by it. Thirty-two days after its last close, a room is
over: its sandbox is removed, and it can't open again.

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
input, once, even across a restart. A background reporter task per
message delivers each answer. Workers communicate through their
manager.

### Pages

Pages are shared Markdown documents addressed by path; folders are
implicit. Each is a Pi Durable conversation whose entries are its
versions, and an entry's id is its version.

Everyone reads them. Managers write where `manager.pages` allows.
The coding agent writes and deletes. A deleted page leaves listings
and search; its history stays, and writing the path again continues
it. Instructions and skills can be pages.

### Images

The coding agent, managers and workers send images with their
messages as native image content. Images a participant received are
labelled with references, so it forwards them without copying their
data. `share_image` attaches a sandbox file or a received image to
the participant's next answer.

### Sandboxes

Each room gets an isolated clone on its own branch,
`board/<board>/room-<n>`, recorded with the room, and a microVM
configured by `board.yaml`.

Coding tools run in the VM. Models, MCP, pages, and credentials
stay in the server.

The VM stops after five idle minutes, and when its room closes. A
sandbox lasts as long as its room is open, and is removed thirty-two
days after the room closes.

Moving work between the repository and a sandbox is explicit, and
nothing else writes to the repository:
`sandbox_pull` merges a repository branch into the room,
`sandbox_push` puts the room's work on a repository branch. Each is
a durable task that reports in the room's history. Reading a room
never starts its VM or changes Git state.

A clone is the VM's, its Git configuration included, so the host
never runs Git in it: Git that reads or changes a clone runs in its
VM, and work moves between the clone and the repository as bundles.
The VM reports the room's changes and files whenever its work may
have changed; the host keeps the report beside the clone, out of
the VM's reach, and reads only the files it lists, inside the
clone, through no link. A report from before a restart shows as of
when it was made. Host Git gets a minimal environment, never the
Board's credentials.

### The terminal

The TUI follows one Board over two private streams: an overview of
rooms, sessions, tasks and pages, and the one thing selected (a
transcript, a page, or a file in a sandbox). Closing it stops only
the observation.

## Where things live

    src/
      main.ts           CLI entry point; the only file directly under src/
      config/           board.yaml schema and loading; Board home and per-Board paths
      shared/           Shapes and rules the runtime and the TUI both read:
                        the overview, pages, tasks, sandbox files, messages
      board/            The Board runtime
        board.ts        Opens, reloads and closes one Board: composes the rest
        state.ts        The persisted state document and identities
        tasks.ts        Commitments and status rules
        pages.ts        Page versions, writes, deletion, history and search
        overview.ts     Live room and session summaries, and their watch
        observation.ts  Watch lifetimes: values now and after each change
        format.ts       Text agents read, from Board's tools and MCP alike
        rooms/          Room lifecycle and recovery, sessions, reporters,
                        visible history and answers, images
        extensions/     Extensions: workspace tools, the manager, skills,
                        outgoing MCP servers
        sandbox/        Clones and VMs, the VM's execution environment,
                        durable Git transfers, read-only clone inspection
      server/           The process: HTTP, lifecycle, private streams
      mcp/              Tools exposed to coding agents, one module per
                        capability, assembled in server.ts
      cli/              Registration, process control, setup
        commands/       Developer commands
      tui/              Read-only terminal: app (navigation and selection),
                        connection (streams and reconnect), rendering
        views/          Rooms, sessions, sandbox, tasks, pages
      integrations/     Credentials, models and outgoing MCP clients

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
bun typecheck
bun knip
```

Use `bun format` to apply formatting.

Be clear about what you verified, what you observed, and what
remains untested.

## Releases

Releases come from Git tags. The tag is the version.
`release.yml` builds and publishes it. Users install through
`install.sh`.

Keep `package.json` at `0.0.0` on main. Never reuse a version.

Follow the attribution instructions in `CLAUDE.md`.
