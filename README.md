<h1 align="center"><img src="docs/assets/board-header.png" alt="Board — Run many coding agents. Talk to one."></h1>

<p align="center">Your own workspace for running many coding agents at once.</p>

![Pixel-art view of Board at work](docs/assets/dashboard-preview.png)

Board runs on your machine, beside your repository. You keep working with your usual coding agent. When there's work to hand off, it opens a **room**, and that room carries on by itself: a manager plans the work and runs workers in an isolated copy of your repository.

Close the terminal and come back tomorrow, with the same coding agent or a different one. The Board still holds its rooms, tasks and pages, so the next session picks up from there.

## Set up with your coding agent

Paste this into your coding agent from your repository:

```text
Set up Board for this repository. Read and follow
https://raw.githubusercontent.com/usamaasfar/board/main/docs/setup.md
Ask me before each choice.
```

It installs Board, looks at your project and recent work, asks which models you want, proposes a `board.yaml`, and helps you open your first room.

To set it up yourself instead:

```sh
curl -fsSL https://raw.githubusercontent.com/usamaasfar/board/main/install.sh | sh
board start .        # in your repository; prints the MCP URL
board open           # watch the Board in your terminal
```

Add the printed URL to your coding agent as an HTTP MCP server, along with the [Board skill](skills/board/SKILL.md).

## How you work with it

- **Rooms** are where work happens. Ask your coding agent to hand something off; it opens a room, briefs the manager, and checks back later. `room_read` shows where a room stands; `room_wait` can wait read-only for one or more rooms to settle and return their manager answers, or name what is still pending at its timeout (up to 900 s; set the MCP client timeout above it). Rooms run side by side. Queued messages are visible in the terminal transcript, and a current `room_read` shows them with their steer or follow-up mode. A message can carry small file attachments into the room's sandbox at `/var/lib/board`, outside Git, which `sandbox_read` reads back; `sandbox_download` and the local copy helper read one file or a directory tree out (the sandbox image needs Node.js only for `sandbox_download`; `node:24` provides it).
- **Sandboxes** keep rooms apart. Each room works in its own clone, branch and microVM, brought up before its manager starts. Reviewing a room's files or changes runs in its VM, starting it if idle; opening a room in the terminal watches its changes while selected, and ordinary room reads or sidebar highlighting never start it. If startup fails, the room stays open and reports the error until a later message retries after the fix. Start from your local default branch (including non-ignored work in its checked-out files), a committed local branch, or a freshly fetched remote branch. Changes are compared against the default branch pinned when the room opened. Room work only reaches your repository when your coding agent exports it to a branch.
- **Tasks** are your Board's own short list of what you've committed to. A room doesn't need a task, and a task doesn't need a room. Mention a task's id when you brief a room.
- **Pages** are what your agents should know: decisions, how-tos, instructions. Everyone reads them; only your coding agent writes them.

Cleanup removes a closed room's sandbox once its last close is more than 7 days old; export work you want to keep before then. Its history remains readable, but it cannot reopen after expiry. See [sandbox retention](docs/guides/2-sandboxes.md).

Tasks and pages aren't a replacement for your issue tracker or wiki. They're the Board's memory, kept for the agents doing the work.

## Make it yours

One `board.yaml` at the root of your repository describes your Board: who's on the team, the models they use, and where they run.

```yaml
name: acme

manager:
  model: openai-codex/gpt-6.2-sol
  thinking: high

workers:
  engineer:
    model: anthropic/claude-sonnet-5-5
    thinking: medium
    role: Implement changes and prove them with tests.
  reviewer:
    model: openai-codex/gpt-6.2-terra
    thinking: high
    role: Review changes for correctness and missing tests.

sandbox:
  image: node:24
  setup: npm ci
```

Instructions, skills, outside tools and task statuses go here too. See [configuration](docs/configuration.md).

## Documentation

[Setup](docs/setup.md) · [Concepts](docs/concepts.md) · [Configuration](docs/configuration.md) · [MCP tools](docs/mcp.md) · [CLI](docs/cli.md) · [Security](docs/security.md) · [All docs](docs/README.md)

[Contributing](CONTRIBUTING.md) · [MIT License](LICENSE) · Built on [Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable)
❤️
