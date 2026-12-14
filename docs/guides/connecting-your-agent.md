# Connect your coding agent

[Pi](#pi-coding-agent) · [Claude Code](#claude-code) · [Codex](#codex) · [Claude Desktop](#claude-desktop)

Start Board in your project with `board start .`, or use `board status` to find a running Board. Copy its **MCP URL**. Replace `http://127.0.0.1:7373/mcp` in the examples with the URL Board printed, including the final `/mcp`.

Each Board has its own address. Your client needs to reach that address on the same machine. No API key or Board management token is needed. The `mcp` section in `board.yaml` is for tools the room can use, not for connecting your client.

## Pi coding agent

From your project directory, use Pi’s built-in MCP support:

```sh
pi mcp add board --local --url http://127.0.0.1:7373/mcp
pi mcp list
```

`--local` writes the project’s `.pi/mcp.json` rather than your global settings. Pi reads that file after you trust the project. Keep machine-specific URLs out of shared commits.

In an open session run `/reload`, then `/mcp` to check the connection. If you use an extension that replaces Pi’s built-in MCP support, use that extension’s settings instead.

## Claude Code

Run this from the project directory:

```sh
claude mcp add --scope local --transport http board http://127.0.0.1:7373/mcp
claude mcp get board
```

Local scope keeps the connection private to you in this project. Start a new session and use `/mcp` to check the server. Use the HTTP transport, not a web connector: Board listens only on your machine.

## Codex

Register Board with the CLI:

```sh
codex mcp add board --url http://127.0.0.1:7373/mcp
codex mcp list
```

This adds a user-level server. If you use several Boards, give each a distinct name such as `board-acme`. Start a new Codex session and use `/mcp` to inspect the available tools.

For a project-specific connection instead, put this in the trusted project’s `.codex/config.toml`:

```toml
[mcp_servers.board]
url = "http://127.0.0.1:7373/mcp"
```

Use one method, not both.

## Claude Desktop

A cloud connector can’t reach your computer’s loopback address. For the desktop app’s local command configuration, use a local bridge from stdio to Board’s HTTP endpoint. This keeps Board off the public internet.

This example uses [mcp-remote](https://github.com/geelen/mcp-remote), a third-party package. You’ll need Node.js and `npx` on the machine running Desktop. Review the package before enabling it: the app will run it locally and it will handle your Board requests.

1. Open **Settings → Developer → Edit Config**. On macOS the file is `~/Library/Application Support/Claude/claude_desktop_config.json`; on Windows it’s `%APPDATA%\Claude\claude_desktop_config.json`.
2. Add the `board` entry under `mcpServers`. Keep any other entries you already have.
3. Save, fully quit the app, then reopen it and check the available tools in a new chat.

```json
{
  "mcpServers": {
    "board": {
      "command": "npx",
      "args": ["-y", "mcp-remote@0.18.3", "http://127.0.0.1:7373/mcp", "--transport", "http-only"]
    }
  }
}
```

If the app can’t find `npx`, use its absolute path. On Windows with Board in WSL2, first confirm that the printed loopback URL is reachable from Windows. Don’t expose the Board port publicly.

## Verify the workspace

Ask your client to call Board’s `view` tool and report the Board name and repository path. An empty room list is normal on a new Board. If the path is wrong, fix the connection before delegating. A new conversation connected to the same URL sees the same rooms, tasks, and pages.

## Install the Board skill

MCP gives the client access. The [Board skill](../../skills/board/SKILL.md) teaches a coding agent how to use that access. For compatible agents, run this from the project and select your client:

```sh
npx skills add usamaasfar/board
```

Alternatively, install `skills/board/SKILL.md` as the `board` skill using your agent’s local skill directory. You can use the MCP tools without installing a skill.

[Delegate work](delegating-work.md) · [MCP reference](../mcp.md) · [Troubleshooting](../troubleshooting.md)
