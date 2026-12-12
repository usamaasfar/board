# AGENTS.md

Guide for coding agents working on this repository. Read it before changing anything.

## What board is

Board is a persistent workspace for coding agents, built on Pi Durable. A developer's coding agent (pi, Claude Code)
opens **rooms** over MCP and hands each one an outcome. Every room has its own **manager**, which runs a team of
**agents** in the room's **sandbox**, moves its **tasks**, and keeps the shared **pages**. Work goes on when
conversations end; any coding agent picks up a room where another left it.

```
developer <-> coding agent <-(MCP)-> manager <-> agents
```

The developer only watches (`board open`); the TUI changes nothing.

## The model

- **Workspace**: one `board.yaml` and its repo. One server per machine runs any number of them; each has its own Pi
  Durable Harness and data in `~/.board/boards/<name>/`.
- **Room** (`#3`): the manager's Pi Durable conversation. The coding agent's messages are inputs to it (`[user]`);
  its final answers are what the coding agent reads. The coding agent names it (by default, the first message's first
  line), can rename it with `room_rename`, and closes it once the work has landed (`room_close`). Closing stops the
  manager and sessions, preserves the work on the room branch, and removes the sandbox. Closed rooms leave `view`
  and the sidebar’s open-room list but remain readable. Sending a message reopens the room.
- **Session** (`engineer-1`): an instance of a hire in `board.yaml`, in one room for good. Only its manager reaches
  it (`session_message`); its final answer goes back to the manager as input, by the server. Agents never talk to
  each other.
- **Task** (`t-3`): title, description, status, and the room working on it. The coding agent creates, edits, deletes
  and assigns tasks; managers only move their room's tasks' status. Statuses come from `board.yaml`.
- **Page**: markdown by path, a Pi Durable conversation whose entries are its versions. Everyone reads every page;
  only managers write, where `manager.pages` allows. Instructions and skills can be pages.
- **Sandbox**: one per room, from the one `sandbox:` in `board.yaml`: a clone of the repo on `board/room-<n>` from the
  commit checked out when the room opened, and a microVM with it mounted at the same path. The VM stops after 5 idle
  minutes; when the room closes, or after 14 days unused, the branch goes to the repo and the clone goes. Coding tools run in the VM; models,
  MCP, pages and sign-ins stay in the server.

## Code map

```
src/
  main.ts, cli/      the `board` command (citty): open, list, stop, login, update, and the hidden serve
  tui/               the view `board open` shows (pi-tui), a client of the server's /rpc
  server/            the one process that opens storage
    index.ts         the open workspaces, /mcp for coding agents, /rpc for the CLI and TUI, on 127.0.0.1
    workspace.ts     one board.yaml: its Harness and its rooms, tasks, sessions and pages
    mcp.ts           the MCP tools coding agents use
    sandboxes.ts     each room's clone and VM
    extensions/      what managers and sessions run with: prompt and page reading, manager tools, skills, MCP
  contract.ts        the oRPC contract between the server and the CLI and TUI
  config.ts types.ts paths.ts …   shared by all three
skills/board/        the coding agent's guide to board's MCP tools, published on skills.sh
docs/                project memory (gitignored)
```

`server/`, `cli/` and `tui/` never import from each other; they share only top-level modules. The exceptions are
`board serve`, which imports the server lazily, and the CLI opening the TUI.

## Working on this repo

- **Start by reading `docs/README.md`** when it exists, then the docs your task touches, and update them with the
  code. New features go into the docs first.
- **Keep `skills/board/SKILL.md`, the MCP tools and the README in step.** A tool change touches all three.
- **Releases** come from a tag (`git tag v0.1.0 && git push --tags`): the tag is the version, and `release.yml` builds
  and publishes it; users install with `install.sh`. `main` stays `0.0.0`. Never reuse a version number.
- **Use Bun for everything:** `bun install`, `bun board …`, `bun typecheck`, `bun format`, `bun knip`. CI runs
  `format:check`, `typecheck` and `knip`; run them before you finish.
- **Write idiomatic, minimal code.** Change the part that owns the behavior. Don't add parallel paths or
  abstractions for one caller. Replace what a change makes obsolete instead of keeping both.
- **Test for real.** `bun board open` runs `board-dev.yaml` (cheap models, a small sandbox) with its own home (the
  repo's `.board`) and port, beside an installed board. Drive it over MCP as a coding agent would. Use a scratch repo
  for anything that merges or pushes.
- **Write blunt code** (`.pi/skills/blunt-code`): do the obvious thing, let git, Pi Durable and the VM refuse what
  they refuse, and refuse only what can't mean anything.
- **TUI choices marked `// Design:`** were settled with the user. Keep those comments next to the code, and don't
  change those choices without asking.
- **Follow `CLAUDE.md`:** never attribute work to Claude or Anthropic.
