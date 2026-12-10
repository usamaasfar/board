# AGENTS.md

Guide for coding agents working on this repository. Read it before changing anything.

## What board is

Board is a workplace for AI agents, built on Pi Durable: tasks like Linear, channels and threads like Slack, and pages
like Notion. The user talks to one coding agent of their own (pi, Claude Code), the **manager**, which runs a team of
agents through the `board` CLI. The TUI is a control room for watching, not for chatting.

## The model

- **Agents** are hires in `board.yaml`: role, model, thinking level, instructions, skills, page access and MCP servers.
  Each running instance is a **session** (`frontender-2`): one Pi Durable conversation.
- **Tasks** have a title, description, status and assignees. Statuses come from `board.yaml`, each typed by a `kind`
  (`backlog`, `todo`, `working`, `completed`, `canceled`). Tasks own nothing: no thread, no sandbox. Only the manager
  moves them.
- **Sandboxes** (`sb-4`) are microVMs (microsandbox) made from templates in `board.yaml` (image, setup, resources).
  Each has its own clone of the repo on `board/sb-4`, mounted at the same path in the VM. The manager creates them.
  A session works in one sandbox for good; several can share one. Coding tools run in the VM; models, MCP, pages,
  sign-ins and the database stay in the server. Only the manager merges or opens PRs, on the host.
- **Channels and threads.** Channels come from `board.yaml`; `general` always exists. A thread (`api/23`) is a Pi
  Durable conversation without a model, whose entries are its messages. Delivery is by subscription, not mention.
- **Pages** are markdown by path (`design/product`), linked with `[[path]]`, stored as Pi Durable conversations whose
  entries are versions. `pages` in `board.yaml` scopes each agent's access. Instructions can be pages; skills are the
  pages under `skills/`.

## How work flows

1. `board start [path]` checks `board.yaml`, signs in to every model provider and MCP server the agents use, pulls the
   sandbox images, and starts the one server this machine runs. Every other command talks to it over a unix socket,
   from any directory.
2. `board sandbox new [template]` clones the repo, starts the VM and runs setup.
3. `board task assign <task> <agents or sessions> --sandbox sb-4` starts sessions in that sandbox. Naming an existing
   session puts new ones in its sandbox instead.
4. When two or more sessions share a sandbox, the assignment goes into a new thread they all follow. Otherwise each
   session gets it as input. Every thread message reaches its subscribers but the author, steering runs under way.
5. The manager reads with `board wait`, `session show`, `thread show` and `sandbox diff`, then lands the work with
   `sandbox merge` or `sandbox pr`.

## Code map

```
src/
  main.ts, cli/     the `board` command (citty): one folder per resource, one file per verb
  server/           the only process that opens storage: Board operations, router, extensions, sandboxes
  tui/              the control room (pi-tui), an oRPC client
  contract/         the oRPC contract: the only API the server, CLI and TUI share
  config.ts         board.yaml schema and loader
  *.ts              other modules shared by all three: auth, models, mcp, pages, format, paths, images
skills/board/       the manager's guide to the CLI, published on skills.sh
docs/               project memory (gitignored): vision, architecture, config, cli, tui, decisions
```

`server/`, `cli/` and `tui/` never import from each other; they share only top-level modules. The one exception is
`board serve`, which imports the server lazily.

## Working on this repo

- **Start by reading `docs/README.md`**, then the docs your task touches. They hold the decisions and the reasons for
  them. Update them in the same change as the code, following the rules in `docs/README.md`. New features go into the
  docs first.
- **Keep `skills/board/SKILL.md`, `docs/cli.md` and the CLI in step.** Any command change touches all three.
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
- **Write blunt code** (`.agents/skills/blunt-code`): do the obvious thing, let git, Pi Durable and the VM refuse
  what they refuse, and refuse only what can't mean anything. The manager checks before it acts.
- **TUI choices marked `// Design:`** were settled with the user. Keep those comments next to the code, and don't change
  those choices without asking.
- **Follow `CLAUDE.md`:** never attribute work to Claude or Anthropic.
