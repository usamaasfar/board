<div align="center">

# Board

**A persistent workspace for coding agents.**

[Get started](docs/getting-started.md) · [Documentation](docs/README.md) · [Contributing](CONTRIBUTING.md)

</div>

![Board’s terminal dashboard showing work in progress](docs/assets/dashboard-preview.png)

## The workspace is permanent. Conversations are temporary.

Software projects last longer than the conversations we have about them. Start a new session and you’re often the one explaining what changed, why it changed, and what’s still waiting for a decision. Run several coding agents and you’re also the one passing work between them.

Board gives the coding agent you already use a place to work beyond the current conversation. Hand off an investigation or a feature and keep working together on something else. You can close your terminal, come back tomorrow with a different agent, and pick up where you left off.

## How it works

Board runs on your machine. Your coding agent connects through MCP and opens a **room** for each independent piece of work.

Each room has a manager. You and your coding agent decide what a good result looks like. The manager decides how to get there, brings in workers as needed, and checks their work. When it needs a decision, your coding agent can see what’s waiting and why.

Rooms work in parallel, each in an isolated copy of your repository. Your checkout stays yours. You can follow progress in the terminal, review changes on a local branch, and decide what lands.

The next session can see which commitments are still open, read the reasoning behind a change, and return to the manager who made it. Shared pages carry what one room learns into the next. All agents can read them; managers can edit any page, including instructions and skills, while workers have read-only access.

## Get started

Install Board from [GitHub Releases](https://github.com/usamaasfar/board/releases):

```sh
curl -fsSL https://raw.githubusercontent.com/usamaasfar/board/main/install.sh | sh
```

[Set up your first workspace →](docs/getting-started.md)

## Documentation

[How Board works](docs/concepts.md) · [Connect your coding agent](docs/guides/connecting-your-agent.md) · [Configuration](docs/configuration.md) · [All guides and references](docs/README.md)

## Contributing

Board is open source. If you’ve found a rough edge, a confusing instruction, or a better way to do something, [here’s how to contribute](CONTRIBUTING.md).

Built on [Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable) · [MIT License](LICENSE)
