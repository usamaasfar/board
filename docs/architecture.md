# Architecture

A Board is one background process for one workspace. There’s no central daemon. Each process owns a [Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable) Harness, storage, model connections, and room environments.

```text
Coding agent ── HTTP MCP ─────────────┐
Terminal ────── read-only streams ─────┤ Board process
CLI ─────────── process management ────┘   ├─ Harness and SQLite
                                          ├─ model and MCP connections
                                          └─ room clones and microVMs
```

## From a brief to an answer

1. [MCP](../src/mcp/) validates a call and presents its result. The [runtime](../src/board/board.ts) composes the capabilities; it doesn’t implement a second set of tool handlers.
2. [Rooms](../src/board/rooms/rooms.ts) records room identity and the manager’s durable conversation. The call acknowledges the brief without holding a client connection for the model’s answer.
3. The manager can brief a worker through [runtime extensions](../src/board/extensions/). A worker session has its own conversation. A background [reporter](../src/board/rooms/reporter.ts) uses settlement notifications and an answer-derived request ID to deliver the worker’s result to the manager. Workers don’t call the public MCP endpoint.
4. [History](../src/board/rooms/history.ts) distinguishes final answers from partial output, tool activity, and passive notices. A new client can ask for the latest result without replaying the entire conversation.

The [state document](../src/board/state.ts) holds workspace identities and commitments. A user-facing task is not a runtime execution task. Current [pages](../src/board/pages.ts) live in a separate document. Each change checkpoints that document, so Pi Durable replaces its previous revision rows rather than retaining them. On upgrade, Board imports only live pages and removes the old index in one commit. The legacy conversation entries remain in storage; Pi Durable has no supported way to purge them. Downgrading an upgraded workspace is unsupported.

## Process lifetime and recovery

The [server](../src/server/serve.ts) holds an exclusive process-lifetime SQLite lock for this Board, independent of its HTTP port. Only that process opens workspace storage. The CLI and terminal use local connections instead of reading the database.

At startup Board installs runtime extensions, recovers pending first inputs, then resumes the Harness. Graceful shutdown closes the Harness without aborting recoverable work. An interrupted draft can remain in session history even when a later attempt supplies the settled answer.

Room cancellation has a different boundary. The manager’s work includes its background reporters and worker sessions. Closing and Git transfers run outside that tree, so canceling a room doesn’t cancel its cleanup. If a new message arrives during close, it waits for cleanup before reopening the room.

## Code and observation

[Sandboxes](../src/board/sandbox/) owns clone creation, VM lifetime, Git transfers, and expiry. A room’s branch is local to its clone until an explicit transfer. Host-side inspection uses the VM’s last report and confines file reads to the clone. Reports can lag behind edits; observing a room never starts its VM.

The [terminal](../src/tui/) subscribes to an overview and at most one selected detail stream. Changing selections releases the previous detail subscription. The terminal consumes [shared representations](../src/shared/) rather than importing runtime capabilities. Closing the viewer ends observation, not execution.

[Source map and engineering conventions](../AGENTS.md) · [Run a development Board](../CONTRIBUTING.md)
