# AGENTS.md

You're working on Board, a persistent workspace for coding agents.

Read this before changing anything.

## What we're building

A developer should be able to hand work to their coding agent and
continue the conversation while that work progresses independently.

They can close their terminal, come back tomorrow with a different
coding agent, and continue where they left off.

They shouldn't have to repeat themselves, reconstruct previous
sessions, coordinate agents, or maintain the workspace.

The workspace is permanent. Conversations are temporary.

## Who owns what

    developer ↔ coding agent ↔ room manager ↔ agents

The developer works with their coding agent.

The coding agent understands the developer's intentions, delegates
outcomes through MCP, makes decisions, reviews results, and lands
the work.

Each room has its own manager. The manager decides how to accomplish
the outcome, who to involve, how to organize the work, and whether
the result is good enough to hand back.

Agents carry out assignments in the room's sandbox and report to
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

**Keep the workspace simple.** Rooms, tasks, agents, pages, and
sandboxes are the core concepts. Start with what they already
express before introducing another concept.

When you're unsure about a design, ask:

If the developer and their coding agent walked away immediately
after delegating the work, would Board still know what to do,
keep making progress, retain what it learns, and know when it
needs their attention?

## How it fits together

Board runs locally, built on Pi Durable.

### Workspaces

A workspace is a `board.yaml` and its repository. One server
runs multiple workspaces, each with its own Harness and storage
under `~/.board/boards/<name>/`.

### Rooms

A room is a manager's durable conversation. Its identity and
history survive the coding agent that opened it.

The coding agent gives the manager direction through MCP.
The manager's final answers are what the coding agent reads.

Closing a room stops its sessions, preserves its work on the
room branch, and removes its sandbox. The room leaves the open
lists but remains readable. Sending a message reopens it.

### Tasks

Tasks track commitments across the workspace. The coding agent
creates, edits, assigns, and deletes them. Managers move their
assigned tasks through the configured statuses.

A room can have several tasks or none.

### Agents

Agent definitions live in `board.yaml`. A session is a running
instance of an agent, belonging to one room.

The manager briefs sessions and receives their final answers as
input. Agents communicate through their manager.

### Pages

Pages are shared Markdown documents addressed by path. Each is
a Pi Durable conversation whose entries are its versions.

Everyone can read them. Managers write where `manager.pages`
allows. Instructions and skills can be pages.

### Sandboxes

Each room gets an isolated clone on `board/room-<n>` and a
microVM configured by `board.yaml`.

Coding tools run in the VM. Models, MCP, pages, and credentials
stay in the server.

The VM stops after five idle minutes. Closing a room or leaving
its sandbox unused for fourteen days preserves the branch in the
repository and removes the clone.

Moving work between the repository and a sandbox is explicit.
Reading a room never changes Git state.

## Where things live

    src/
      main.ts             CLI entry point
      cli/                Installation-facing and workspace commands
      tui/                Read-only terminal workspace
      server/
        index.ts          Server, workspaces, MCP and RPC endpoints
        workspace.ts      Workspace operations and Pi Durable
        mcp.ts            Tools exposed to coding agents
        sandboxes.ts      Room environments and lifecycle
        extensions/       Manager and agent prompts, tools and skills
      contract.ts         RPC contract for the CLI and TUI
      config.ts           board.yaml schema and loading
      *.ts                Shared modules

    skills/board/         How coding agents use Board
    docs/                 Project memory

The server is the only process that opens workspace storage.

The server, CLI, and TUI share top-level modules rather than
importing each other's implementations. The exceptions are
`board serve` loading the server lazily and the CLI opening
the TUI.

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

`bun dev` opens the development workspace using `board-dev.yaml`,
the repository's `.board/` directory, and a separate port.
It runs beside the installed Board.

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
