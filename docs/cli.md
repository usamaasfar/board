# CLI and terminal

The CLI manages local Board processes. Use the [MCP tools](mcp.md) through your coding agent to operate on work.

## Start and find Boards

```sh
board start .
board status
board status acme
```

`board start <path> [--port N]` accepts a directory containing `board.yaml` or a YAML file. The first start registers its name, prepares sign-ins and the image, and chooses a free port unless you supply one. Subsequent starts reuse the port. Starting the same running Board shows its address. It also shows who rooms commit as: your Git `user.name` and `user.email` for that repository, or `Board <board@localhost>` with a hint if either is missing.

`board status [name]` lists registered Boards, including stopped ones, or shows a specific Board. Use the name from the YAML, not the directory name. A running Board without your Git identity says so, with who its rooms commit as.

To change ports, stop the Board, start it with `--port`, then update the URL in your coding agent.

## Watch work

Run `board`. With one running Board you go straight in; with several you can choose. With none running you’ll see startup guidance. `board open <name>` goes directly to a running Board.

The terminal is read-only. Select a room to see its conversation and workers. Follow the key hints at the bottom; they depend on the focused panel.

The Rooms list shows each room’s cost, including its manager and workers. The footer totals open and closed rooms, model tokens (including cached tokens), and cost across the list. If a room’s cost is unknown, both its row and the total show `$–`.

| Keys               | Action                                     |
| ------------------ | ------------------------------------------ |
| ↑ / ↓ or `k` / `j` | Select or scroll                           |
| →, Enter or `l`    | Open the selection                         |
| ←, Esc or `h`      | Go back or up a level                      |
| Tab                | Move to a room’s workers when available    |
| `t`                | Show or hide conversation activity         |
| `s`                | Switch between conversation and sandbox    |
| `d`                | Switch between files and changes           |
| `e`                | Expand or collapse changes                 |
| `q` or Ctrl+C      | Quit the viewer, leaving the Board running |

## Manage the process

| Command                | Effect                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------ |
| `board reload <name>`  | Apply [configuration changes](configuration.md#apply-changes) without stopping work. |
| `board stop <name>`    | Shut down the process. Pending work can resume on the next start.                    |
| `board restart <name>` | Stop and start from the registered configuration, keeping the URL.                   |

Replace the name with `--all` to target every running Board. To cancel a particular room’s work instead, use `room_stop` through MCP.

## Find models

```sh
board models
board models anthropic
board models sonnet --board acme
```

`board models [provider or filter] [--board <name>]` lists providers and their model counts, signed-in providers first. An exact provider ID lists that provider’s models; otherwise the filter matches provider IDs, `provider/model` IDs, and model names without regard to case. Copy the exact `provider/model` ID and pick a supported thinking level for [your configuration](configuration.md#manager-and-workers). Each model row shows the context window and base input/output prices in USD per million tokens.

Without `--board`, only environment credentials count. With it, the command also reads that registered Board’s `auth.json`; the Board need not be running. Signed-in providers with account-specific catalogs are refreshed. If a refresh fails, the provider’s row says so and shows the last known catalog, if any.

Start and reload reject unknown model IDs and unsupported thinking levels and tell you what to use instead.

## Sign-ins and versions

- `board login [name]` signs a Board in to a provider or external MCP service. `board logout [name]` removes a sign-in. Omit the name to choose a Board. It need not be running.
- `board version` prints the version. `board --help` lists commands.
- `board update [version]` installs a published release and restarts running Boards. For a source checkout, update the checkout and [rebuild](../CONTRIBUTING.md#build-from-source) instead.

Board uses `~/.board` by default. Set `BOARD_HOME` to use a separate home. Use the same absolute path across invocations or you’ll see a different set of Boards.
