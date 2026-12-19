# Contributing to Board

The easiest place to start is a rough edge you’ve encountered. A clearer setup step, a reproducible bug, or a small improvement to the terminal is useful on its own.

## Report a problem

[Open an issue](https://github.com/usamaasfar/board/issues) with the outcome you expected, what happened, and the shortest steps that reproduce it. Include your OS and architecture, Board and Git versions, and the relevant client or provider. Share only sanitized configuration and log excerpts. For sensitive reports, follow [SECURITY.md](SECURITY.md).

For a larger change, start with the workflow you want to improve. Explain what the developer and their coding agent should be able to leave unattended. Discuss new MCP tools, storage changes, or permission boundaries before investing in an implementation.

## Build from source

For development or to try an unreleased version, use [Bun](https://bun.sh) 1.4.5 or later:

```sh
git clone https://github.com/usamaasfar/board.git
cd board
bun install
bun run build
export PATH="$PWD/dist/$(bun -p 'process.platform + "-" + process.arch'):$PATH"
board version
```

This puts the local build first for this shell without replacing your installation. Keep the binary beside its `runtime/` directory. You can skip the native build if you only want to run the development Board.

`scripts/smoke.sh <dir>` is the no-VM smoke the release workflow runs. On an Apple silicon Mac or a Linux machine with KVM, `scripts/smoke.sh --vm <dir>` runs the opt-in real-VM smoke against an unpacked or installed release directory and its `runtime/`. It uses a scratch repository, Board home and microsandbox home and a local loopback fake model endpoint, boots a real room, runs a command and edits a file in its VM, reads the Changes detail feed, and exports to a scratch branch without model credentials. It needs Git and Python 3.8+. GitHub-hosted runners generally don't expose hardware virtualization, so this is opt-in and not a CI gate.

## Run a development Board

Read [AGENTS.md](AGENTS.md) for the project conventions and [architecture](docs/architecture.md) for a tour of the runtime. Check the [prerequisites](docs/setup.md#1-check-the-machine) and review [board-dev.yaml](board-dev.yaml) for model access before starting.

```sh
bun install
bun dev
```

With `BOARD_HOME` unset, this starts `board-dev` under the checkout’s `.board/` directory and opens its terminal. It has its own credentials and can incur model charges. In a second shell in the same checkout:

```sh
bun board status
bun board reload board-dev
bun board stop board-dev
```

Use the URL from the development Board for MCP work. Reload applies configuration changes. Restart the development Board after changing server code. Quitting the viewer doesn’t stop it.

## Make and verify a change

- Change the capability that owns the behavior. Keep durable state changes atomic and presentation in the interface that displays it.
- Document new behavior first. For tool changes, review the [README](README.md), [MCP reference](docs/mcp.md), and [Board skill](skills/board/SKILL.md) together.
- Exercise the actual interface. For MCP, connect a coding agent; for terminal changes, inspect the live view. Use a disposable repository for transfers or merges. Never include credentials or private transcripts in examples.

Before opening a pull request:

```sh
bun format:check
bun typecheck
bun knip
git diff --check
```

Use `bun format` to apply formatting. For build or packaging changes, run `bun run build` as well. Leave the package version at `0.0.0`; releases are versioned by tag.

Describe the problem, the change, how you verified it, and what remains untested. Include a screenshot for visible changes when it helps reviewers.
