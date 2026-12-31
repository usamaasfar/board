# Troubleshooting

Start with `board version`, `git --version`, and `board status`. Note the Board name, configuration path, and endpoint. If you set `BOARD_HOME`, check that your shell uses the intended home.

## Board won’t start

- **Command not found or runtime missing:** [check the installation](setup.md#2-install-board) and make sure `~/.board/bin` is on your PATH. Don’t move the binary away from its matching `runtime/` directory.
- **Git rejected:** put Git 2.31 or newer on the host’s PATH. Upgrading Git inside the sandbox won’t fix this.
- **Name already registered:** inspect `board status <name>`. Start the registered file or choose a distinct name for the other Board. Don’t delete the workspace directory to resolve a naming conflict.
- **Older board with newer workspace data:** an installed version older than the one that opened a Board may refuse it with `Document ... has newer version ...`. Its data is not rolled back; reinstall the newer release (`board update <newer>`, or `install.sh` with no version for the newest) instead of deleting `~/.board/workspaces`, then start any Board that was left stopped. Direct `install.sh <older>` refuses while Boards are registered; a direct `install.sh <newer>` installs without restarting running Boards.
- **Port unavailable:** free the registered port or start the stopped Board with `--port N`. Update your client if the URL changes.
- **Provider or service unavailable:** check the precise provider/model ID and sign in with `board login <name>`. A coding agent’s own credentials don’t automatically sign in its Board.

## My coding agent has no Board tools

The skill by itself doesn’t connect a client. Verify that the process is running and compare the configured URL, including `/mcp`, with `board status`. Refresh tool discovery. A client on a different machine or in a container may not share the same loopback address. See [connection setup](setup.md#7-connect).

## A sandbox doesn’t start

Confirm that virtualization is available to this user. Linux needs access to KVM; WSL2 needs nested virtualization. Check the image supports the host platform and includes Git or installs it during setup.

A complete microsandbox runtime in `~/.microsandbox` (or `MSB_HOME`) takes precedence over the one bundled with Board, and a partial installation there fails startup with an incomplete-runtime error instead of falling back to the bundled runtime. Repair or remove a partial `~/.microsandbox`; that directory also holds microsandbox’s images and VM state for every Board on the machine.

If startup fails, the room stays open and calls no model: `view` and `room_read` show `sandbox failed` with the error. For a setup failure, inspect that output. Check that required lockfiles are committed and that setup doesn’t depend on files or credentials available only in your checkout. Correct the [configuration](configuration.md), run `board reload <name>`, then send the room a normal message to retry. Startup isn’t retried automatically, and setup is not rerun for an already initialized clone.

## A room looks stuck

Use `room_read` to read the manager's latest answer: it may ask for a decision. `room_read` also lists the room’s workers and whether each is working. Read recent history for errors. If an interrupted manager still owes an answer, tell it to carry on with `room_send`, with any information it needs.

A stopped Board cannot progress. Restarting resumes pending work; it isn’t a way to cancel a run. Use `room_stop` for that.

## I can’t find the code

A room commit lives in its sandbox. Closing never writes it to your repository. Check the latest transfer outcome in room history, not just the tool’s acceptance message. For divergence, a checked-out target, or merge conflicts, see the [sandboxes guide](guides/2-sandboxes.md).

A closed room can reopen until cleanup removes its sandbox, once its last close is more than 7 days old. After removal, read its history and use a new room with any branch you previously transferred. History alone cannot recover the deleted clone.

## Still blocked?

Inspect `~/.board/workspaces/<name>/board.log` (or the equivalent under `BOARD_HOME`). Share the smallest reproducible case and redact private details. See [reporting issues](../CONTRIBUTING.md#report-a-problem) or [security reporting](../SECURITY.md).
