# Security and data

Board is intended for a trusted local machine. Consider three boundaries before giving it a project: who can reach the Board, what code runs in a room, and which external services can receive context.

## Local access

Each Board listens on `127.0.0.1`. The MCP endpoint checks host and origin. The private management and observation endpoints additionally require the Board’s local token. **MCP does not require that token.** Treat local clients that can reach the endpoint as capable of operating the workspace. Don’t forward the port to a shared network.

By default, `~/.board/workspaces/<name>/` contains registration, log files, sign-ins, a private token, the durable database, and sandbox clones. `BOARD_HOME` changes the root. Protect this directory like your source code and credentials. Separate Boards have separate sign-ins but are not a security boundary between users sharing the same OS account.

## Room execution

Coding tools and sandbox setup run in a microVM with the room’s clone mounted. Workers in one room share that clone. Different rooms have separate clones. Uncommitted files from your checkout aren’t copied into a new room. Committed secrets, including those in Git history, may be accessible.

Board runs clone-side Git inside the VM rather than trusting the clone’s configuration on the host. [Transfers](guides/reviewing-and-merging.md) use local branches and Git bundles. Review files, build scripts, and dependencies before running transferred code on your machine.

Isolation is not a guarantee that project code is safe or that a VM is offline. Choose trusted images and review `setup` commands.

## Models, services, and cost

The Board process handles model calls, external MCP connections, and their sign-ins outside the VM. Code, screenshots, tool results, and instructions can be sent to configured providers. External tools can have effects outside the sandbox. Grant only the services a role needs.

Board identifies itself on supported model requests with the fixed attribution name `Board` and URL `https://github.com/usamaasfar/board`, not the workspace name or repository. Pi sends attribution headers to OpenRouter (name and URL), NVIDIA NIM (name), and OpenCode (name); other providers may use their own fixed client identity. Explicit provider, model, or request headers can override these defaults.

Pages are readable across the Board. Every manager can edit any page, including instructions and skills; workers cannot edit pages. A page used as instructions can shape future requests. Trust managers with this access.

Model calls can continue after you quit the viewer or leave a chat. Board does not enforce a spending limit. Use provider-side controls where available. Stop the room to cancel its work, or stop the Board process to suspend progress.

## Retention

A closed room’s sandbox expires after 32 days. Its conversation remains readable. Pages retain only current text, but deletion is not secure erasure: legacy page entries, storage remnants, backups, conversations and provider records may retain information. If a credential is exposed, revoke it at its source.

[Report a security concern](../SECURITY.md)
