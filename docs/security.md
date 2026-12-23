# Security and data

Board is intended for a trusted local machine. Consider three boundaries before giving it a project: who can reach the Board, what code runs in a room, and which external services can receive context.

## Local access

Each Board listens on `127.0.0.1`. The MCP endpoint checks host and origin. The private management and observation endpoints additionally require the Board’s local token. **MCP does not require that token.** Treat local clients that can reach the endpoint as capable of operating the workspace. Don’t forward the port to a shared network.

By default, `~/.board/workspaces/<name>/` contains registration, log files, sign-ins, a private token, the durable database, and sandbox clones. `BOARD_HOME` changes the root. Protect this directory like your source code and credentials. Separate Boards have separate sign-ins but are not a security boundary between users sharing the same OS account.

## Room execution

Coding tools and sandbox setup run in a microVM with the room’s clone mounted. Workers in one room share that clone. Different rooms have separate clones. With no branch supplied, a room copies staged and unstaged working files and non-ignored untracked files when the local default branch is checked out. Check what you are about to share; Git ignore rules do not protect files already tracked or staged. An explicit branch starts from a commit only. Committed secrets, including those in Git history, may be accessible.

Board runs clone-side Git and sandbox inspection inside the VM rather than trusting the clone’s configuration or reading its files on the host. The one bounded exception is `sandbox_read` of an image: the VM downloads its canonical file to a unique 0600 host temp file, deleted in `finally` (a crash can leave it for OS temp cleanup, same owner), and the host base64-encodes it for the reply. Files sent with `room_send` are staged to unique 0600 host files under `clones/`, uploaded to the VM's `/var/lib/board` area outside `/work`, and the staging files are deleted in `finally` (a crash can leave them; same owner). [Transfers](guides/2-sandboxes.md) use local branches and Git bundles. Reading a room’s files or changes starts its VM if it was idle; an open room explicitly viewed in the terminal holds its VM while selected, and a closed room’s retained sandbox can be woken without reopening the room and stops after five idle minutes; an expired room’s sandbox is never recreated. Review files, build scripts, and dependencies before running transferred code on your machine.

When it starts, Board reads your Git `user.name` and `user.email` for the repository, and writes them into each room's clone, so room commits are authored as you. A remote branch is fetched by host Git against a configured remote, noninteractively, using host Git configuration and noninteractive credentials (including a developer SSH agent, if available), not Board’s model or MCP sign-ins. SSH uses batch mode. Board doesn't copy Git authentication or any other Git settings into the VM, and room commits are unsigned by default. Without a Git identity, rooms commit as `Board <board@localhost>`.

Isolation is not a guarantee that project code is safe or that a VM is offline. Choose trusted images and review `setup` commands.

## Models, services, and cost

The Board process handles model calls, external MCP connections, and their sign-ins outside the VM. Code, screenshots, tool results, and instructions can be sent to configured providers. External tools can have effects outside the sandbox. Grant only the services a role needs.

Pages are readable across the Board. Only your coding agent writes them. A page used as instructions or a skill can shape future requests, so review what you write there.

Model calls can continue after you quit the viewer or leave a chat. Board does not enforce a spending limit. Use provider-side controls where available. Stop the room to cancel its work, or stop the Board process to suspend progress.

## Retention

Cleanup removes a closed room’s sandbox once its last close is more than 7 days old. Its conversation remains readable. Pages retain only current text, but deletion is not secure erasure: legacy page entries, storage remnants, backups, conversations and provider records may retain information. If a credential is exposed, revoke it at its source.

[Report a security concern](../SECURITY.md)
