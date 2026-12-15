# Board

Multi-agent orchestration for coding agents.

![Board's terminal showing rooms, tasks and workers](docs/assets/dashboard-preview.png)

Board runs on your machine. Your coding agent connects over MCP and hands work to **rooms**. Each room has a manager that decides how to get the job done, starts workers in an isolated clone and microVM of your repository, and reports back.

The work doesn't depend on the conversation that started it. Close the terminal, and the next session, or a different coding agent, picks up from the Board: open rooms and the tasks and pages your coding agent kept.

- **Rooms** run in parallel, each on its own branch, from the local default branch’s commit when the room was created. Use `sandbox_import` to bring in work from another branch.
- **Tasks** track what your coding agent has committed to.
- **Pages** preserve what your coding agent records for future rooms.
- **Sandboxes** keep coding tools in a VM. Models, credentials and pages stay in the Board process. Review the last reported changes with `sandbox_diff` without starting the VM; use `sandbox_export` to put accepted work on a local review branch.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/usamaasfar/board/main/install.sh | sh
```

## Use

```sh
board start .        # starts the Board for this repository and prints its MCP URL
board open           # watch it in the terminal
```

Add the printed URL to your coding agent as an HTTP MCP server, then ask it to call `view`. [Get started](docs/getting-started.md) walks through a first room.

## Documentation

[Concepts](docs/concepts.md) · [Configuration](docs/configuration.md) · [MCP tools](docs/mcp.md) · [CLI](docs/cli.md) · [Security](docs/security.md) · [All docs](docs/README.md)

[Contributing](CONTRIBUTING.md) · [MIT License](LICENSE) · Built on [Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable)
❤️
