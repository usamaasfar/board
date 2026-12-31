# Set up Board

This guide is written for a coding agent setting up Board with a developer. A developer can follow it by hand too.

You're helping the developer get a Board running for their repository, ending with a first room at work. Talk with them as you go: ask before each choice, keep questions short, and suggest a default they can accept. Some steps need their terminal; say so when one does.

## 1. Check the machine

Board needs:

- macOS on Apple silicon, Linux on x64 or arm64 with KVM, or WSL2 with nested virtualization. Rooms run in microVMs.
- Git 2.31 or newer on the host: `git --version`.
- `curl`, `tar`, and `sha256sum` or `shasum`.
- A Git repository with at least one commit.

If something's missing, say what and stop there.

## 2. Install Board

Skip this if `board version` already works.

```sh
curl -fsSL https://raw.githubusercontent.com/usamaasfar/board/main/install.sh | sh
export PATH="$HOME/.board/bin:$PATH"
board version
```

The installer puts `board` in `~/.board/bin` (or `$BOARD_HOME/bin` when set) and adds it to the shell's profile for bash and zsh; the `export` covers the current shell.

## 3. Learn the project

Read enough to propose a fitting Board:

- The stack and package manager, from lockfiles and manifests.
- How it builds and tests, from scripts and CI.
- What the developer has been doing: `git log --oneline -30`.
- Any agent instructions, such as `AGENTS.md` or `CLAUDE.md`.

Summarize what you found in a few lines.

## 4. Choose the team

Ask the developer:

1. Which model providers they use, and which models they'd like for the manager and the workers. Run `board models` to list providers, and `board models <provider>` for exact `provider/model` IDs and thinking levels. A capable model suits the manager, which plans and judges.
2. What kind of work they expect to hand off, based on their recent commits.

Then suggest two or three workers that fit that work, each with a one-line role. For example: an engineer who implements and tests, and a reviewer who checks the result. Fewer is better to start.

## 5. Write `board.yaml`

Propose the file at the repository root, and write it once the developer agrees:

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

- `name` is unique among the developer's Boards: lowercase letters, digits and dashes.
- `sandbox.image` is an image with Git and the project's toolchain. `setup` installs dependencies from committed files; rooms don't see uncommitted files.

Everything else is optional. See [configuration](configuration.md).

## 6. Start the Board

The developer runs this in their terminal:

```sh
board start .
```

It checks the configuration and sign-ins, and prints the MCP URL. If it reports a missing sign-in, have them run `board login` and start it again. Ask them for the URL.

## 7. Connect

Add the URL to the coding agent as an HTTP MCP server. Use the steps for your client:

**Pi**

```sh
pi mcp add board --local --url <url>
```

Pi's per-server timeout is `mcpServers.board.timeout` in seconds (default 60). `pi mcp add` has no `--timeout` flag, so edit the entry in Pi's MCP config (the trusted project file `.pi/mcp.json` with a full server entry, or `~/.pi/agent/mcp.json`) and set `timeout` above any `room_wait` you will use — for example 910 or 930 for Board's 900 s maximum. Then `/reload` in the session.

**Claude Code**

```sh
claude mcp add --scope local --transport http board <url>
```

Then start a new session.

**Codex**

```sh
codex mcp add board --url <url>
```

Then start a new session. If the developer uses several Boards, give each a distinct name, such as `board-acme`.

**Claude Desktop** needs a local bridge, since a cloud connector can't reach the developer's machine. Add this to `claude_desktop_config.json` under `mcpServers`, then quit and reopen the app:

```json
"board": { "command": "npx", "args": ["-y", "mcp-remote@0.18.3", "<url>", "--transport", "http-only"] }
```

Then install the Board skill, which teaches a coding agent how to use Board:

```sh
npx skills add usamaasfar/board
```

Or copy [`skills/board/SKILL.md`](../skills/board/SKILL.md) into the client's skill directory.

Many clients see a new MCP server only in a new session. If so, tell the developer and pick up from step 8 there. Call `view` to check: a new Board has no rooms, tasks or pages.

## 8. Suggest what the team should know

Offer, in a line each, what could help the team from day one, and write only what the developer accepts:

- **An instructions page** for the manager, from the project's agent instructions: how to build, test and commit. Write it as a page, such as `instructions/manager`, and add `instructions: [instructions/manager]` to the manager.
- **A skill or two** for a worker, for a procedure it should load only when relevant, such as running the test suite. Write it as a page under `skills/`, and add its name to the worker's `skills`. See [pages](guides/4-pages.md).

Then `board reload <name>`.

## 9. Open the first room

Suggest a small, real first job from what you learned, such as finding and running one fast test and explaining what it covers, without changing code. Open it with `room_create` once the developer agrees.

Show them `board open` to watch it work. Board brings the sandbox up before the manager starts; the first sandbox takes a little longer while its image is pulled and setup runs.

Tell them the Board is ready, and what to try next: [rooms](guides/1-rooms.md).

If anything fails, see [troubleshooting](troubleshooting.md).
