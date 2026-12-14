# Get started

You’ll install Board, connect it to a project, and check that a second conversation can find work started in the first.

## Before you start

- A Git repository with at least one commit and **Git 2.41+** on the host. Check with `git --version`.
- `curl`, `tar`, and either `sha256sum` or `shasum` for the installer.
- macOS on Apple silicon, Linux on x64 or arm64 with KVM, or WSL2 with nested virtualization. Rooms run code in [microVMs](https://github.com/superradcompany/microsandbox).
- A coding agent that supports HTTP MCP and a model provider for the room manager and workers. Board uses its own sign-ins. Model calls can cost money even when your chat is closed.

Use a project you trust. Read [what stays local](security.md) before connecting private code or external tools.

## Install Board

```sh
curl -fsSL https://raw.githubusercontent.com/usamaasfar/board/main/install.sh | sh
```

The [installer](../install.sh) downloads the matching binary and microVM runtime from [GitHub Releases](https://github.com/usamaasfar/board/releases), verifies the archive checksum, and links the executable at `~/.board/bin/board`. It uses the latest release, or the newest prerelease if there are no stable releases yet.

Open a new terminal or add the directory to your current shell:

```sh
export PATH="$HOME/.board/bin:$PATH"
board version
```

If you’re working from an unreleased checkout, follow [build from source](../CONTRIBUTING.md#build-from-source) instead.

## Configure your project

Switch to **your project’s repository**. Create `board.yaml` at its root. Give it a unique name and choose a model you can access. This example uses an npm project with a committed lockfile.

```yaml
name: acme

manager:
  model: openai/gpt-5.5
  thinking: high

workers:
  engineer:
    model: openai/gpt-5.5
    thinking: medium
    role: Investigate bugs, implement fixes, and run tests.

sandbox:
  image: node:24
  setup: npm ci
```

For a different stack, choose an image with Git and your toolchain. Change or omit `setup`. The room won’t see uncommitted files in your checkout. See [configuration](configuration.md) for other options.

## Start and connect

```sh
board start .
```

Board checks your configuration, prompts for missing sign-ins, pulls the sandbox image, and starts in the background. Copy the **MCP URL it prints**. Add it as an HTTP MCP server in your coding agent and install the [Board skill](../skills/board/SKILL.md). See [connection instructions](guides/connecting-your-agent.md).

Ask your coding agent to call `view`. Check the Board name and repository path before handing it work.

## Try a first assignment

Ask your coding agent to open a room to find and run one fast test, explain what it covers, and leave the source unchanged. Once the room has a number, you can leave the chat.

Run `board` to watch. The first use of a sandbox can take longer while setup runs. Press `q` to leave the terminal view.

Start a new chat connected to the same endpoint. Ask for the room’s status and what it found. If it’s still working, you should see that rather than having to restart the assignment.

When you’re finished, ask the agent to close the room. **Closing doesn’t save code to your repository.** For assignments that change files, [review and preserve the work](guides/reviewing-and-merging.md) first.

To stop the background process, run `board stop acme`, substituting your Board’s name. Run `board start .` from the project to resume.

[Next: Delegate work](guides/delegating-work.md) · [Troubleshooting](troubleshooting.md)
