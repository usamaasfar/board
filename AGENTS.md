# AGENTS.md

Guide for coding agents working on this repository. Read it before changing anything.

## What board is

Board is a workplace for AI agents, built on Pi Durable: tasks like Linear, pages like Notion, and agents working in
sandboxes. The developer works in **sessions** in `board desk`, one per piece of work, each run by its own **manager**
inside the board. The developer judges; the board operates. The board's half of the TUI is for watching.

## The model

- **Agents** are hires in `board.yaml`: role, model, thinking level, instructions, skills, page access and MCP servers.
  `manager` is required. Each running instance is a **session** (`engineer-3`): one Pi Durable conversation, in one
  sandbox.
- **A developer's session** (`#4`) is a sandbox (`sb-4`): a microVM (microsandbox) from the first template, with its
  own clone of the repo on `board/sb-4`, its manager, and the agent sessions the manager starts there (`engineer-1`, `engineer-2`). Coding
  tools run in the VM; models, MCP, pages, sign-ins and the database stay in the server.
- **The manager** gets the developer's messages; its final answer is the message back. It reaches agents with
  `session_send`, which returns at once; each answer comes back to it later as a message from that agent. It keeps tasks and pages, pulls work onto `board/sb-4`, and
  opens a PR only when the developer asks.
- **The inbox** is every session where nothing works and whose manager's answer the developer hasn't read.
- **Tasks** have a title, description, status, labels and assignees. Statuses come from `board.yaml`, each typed by a
  `kind` (`backlog`, `todo`, `working`, `completed`, `canceled`). Only managers change them.
- **Pages** are markdown by path (`design/product`), linked with `[[path]]`, stored as Pi Durable conversations whose
  entries are versions. `pages` in `board.yaml` scopes where each agent writes; managers write everywhere.
  Instructions can be pages; skills are the pages under `skills/`.

## How work flows

1. `board start [path]` checks `board.yaml`, signs in to every model provider and MCP server the agents use, pulls the
   sandbox images, and starts the one server this machine runs. Every other command talks to it over a unix socket.
2. In `board desk`, `ctrl+n` and a message start a session: a sandbox, its manager, and the message as its first input.
3. The manager works: by itself, or with agents through `session_send`. Once nothing in the session works, its
   answer puts the session in the inbox, until the developer reads it.
4. The developer replies, or asks for a PR; the manager lands the work with `sandbox_pull` or `pr_create`.
5. `ctrl+e` settles the session: its sandbox goes, once its work is on its branch.

## Code map

```
src/
  main.ts, cli/     the `board` command (citty): start, stop, restart, reload, update, login, status, desk, view, dash, serve
  server/           the only process that opens storage: Board operations, router, extensions, sandboxes
  tui/              the TUI (pi-tui), an oRPC client: desk, view, or both (dash)
  contract/         the oRPC contract: the only API the server and TUI share
  config.ts         board.yaml schema and loader
  *.ts              other modules shared by all three: auth, models, mcp, pages, format, paths, images
docs/               gitignored; the design docs are the board's own pages (docs/*)
```

`server/`, `cli/` and `tui/` never import from each other; they share only top-level modules. The one exception is
`board serve`, which imports the server lazily.

## Working on this repo

- **Start by reading the board page `docs/readme`**, then the docs your task touches. They hold the decisions and the
  reasons for them. Update them in the same change as the code, following the rules in `docs/readme`. New features go
  into the docs first.
- **Keep the manager's prompt (`src/server/extensions/manager.ts`) and `docs/vision` in step** with what managers do.
- **Releases** come from a tag (`git tag v0.1.0 && git push --tags`): the tag is the version, and `release.yml` builds
  and publishes it; users install with `install.sh`. The job writes the tag into `package.json` without committing, so
  `main` stays `0.0.0`.
  Pre-releases (`v0.1.0-alpha.2`) for testing; never reuse a version number.
- **Use Bun for everything:** `bun install`, `bun board …`, `bun typecheck`, `bun format`, `bun knip`. CI runs
  `format:check`, `typecheck` and `knip`; run them before you finish.
- **Write idiomatic, minimal code.** Change the part that owns the behavior. Don't add parallel paths or
  abstractions for one caller. Replace what a change makes obsolete instead of keeping both.
- **Test for real** against a running board (`bun board restart` after server changes; the log is
  `.board/server.log`). `bun board` runs `board-dev.yaml` (cheap models, small sandboxes) in its own home, the repo's
  `.board`, beside the installed `board` running `board.yaml`, the team that builds board. Use a scratch repo for
  anything that merges or pushes.
- **Write blunt code** (`.pi/skills/blunt-code`): do the obvious thing, let git, Pi Durable and the VM refuse
  what they refuse, and refuse only what can't mean anything. The manager checks before it acts.
- **TUI choices marked `// Design:`** were settled with the user. Keep those comments next to the code, and don't change
  those choices without asking.
- **Follow `CLAUDE.md`:** never attribute work to Claude or Anthropic.
