# Architecture

A Board is one background process for one workspace. There’s no central daemon. Each process owns a [Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable) Harness, its storage, model connections, and room sandboxes.

```text
Coding agent ── HTTP MCP ─────────────┐
Terminal ────── read-only streams ─────┤ Board process
CLI ─────────── process management ────┘   ├─ Harness (durable.sqlite)
                                          ├─ tasks and pages (board.sqlite)
                                          ├─ model and MCP connections
                                          └─ room clones and microVMs
```

## Source map

Dependencies point down: the runtime never imports the server, MCP, CLI or terminal.

| Folder                                          | Owns                                                                                                     |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [`config/`](../src/config/)                     | The `board.yaml` schema and loading; the Board home and each Board’s paths.                              |
| [`integrations/`](../src/integrations/)         | Sign-ins, model providers, and outgoing MCP clients.                                                     |
| [`board/`](../src/board/)                       | The runtime: `openBoard` composes everything below it.                                                   |
| `board/tasks.ts`, `board/pages.ts`              | Commitments and shared pages, in Board’s own SQLite. Only the coding agent writes them.                  |
| [`board/rooms/`](../src/board/rooms/)           | Rooms, worker sessions, reporters, closing, and what counts as an answer or a page of history.           |
| [`board/extensions/`](../src/board/extensions/) | What the manager and each worker role can do: read-only task and page tools, worker tools, role prompts. |
| [`board/sandbox/`](../src/board/sandbox/)       | Clones and VMs, the execution environment inside them, and Git transfers.                                |
| [`mcp/`](../src/mcp/)                           | The tools coding agents call, one module per capability.                                                 |
| [`server/`](../src/server/)                     | The process: lock, HTTP, token and origin checks, private streams.                                       |
| [`cli/`](../src/cli/)                           | Registration and process control.                                                                        |
| [`tui/`](../src/tui/)                           | The read-only terminal. It reads [`shared/`](../src/shared/) and the streams, never the runtime.         |

## From a brief to an answer

1. [MCP](../src/mcp/) validates a call and presents its result. It calls the runtime’s capabilities rather than implementing a second set.
2. [Rooms](../src/board/rooms/rooms.ts) records the room and starts its manager’s durable conversation. The call acknowledges the brief without holding the connection for sandbox startup or the model’s answer. The room brings its sandbox up before its manager starts work; a startup failure is recorded on the room for `view` and `room_read`, and a later message retries it.
3. The manager briefs a worker through its [tools](../src/board/extensions/manager.ts). A worker is its own conversation and shares the room’s sandbox. A background [reporter](../src/board/rooms/reporter.ts) delivers the worker’s final answer to the manager once, even across a restart. Workers don’t call the public MCP endpoint.
4. [History](../src/board/rooms/history.ts) separates final answers from partial output and tool activity, and pages newest first. A new client can read the latest answer without replaying the conversation.

Tasks and pages are plain SQLite tables with a single writer, so they don’t need to commit atomically with Pi Durable. A user-facing task is not a runtime task.

## Process lifetime and recovery

The [server](../src/server/serve.ts) holds an exclusive SQLite lock for the Board’s lifetime, independent of its port. Only that process opens its storage; the CLI and terminal use local connections.

At startup Board installs its extensions, opens the Harness, and resumes what was pending. Graceful shutdown closes the Harness without aborting recoverable work. A process killed mid-run resumes the interrupted run on the next start, and a worker’s answer still reaches its manager once.

Stopping a room aborts the manager’s ownership tree: its run, reporters and worker sessions. Closing and Git transfers are owned by the Board’s root conversation, so stopping a room can’t cancel its cleanup. A message that arrives during a close waits for it, then reopens the room.

## Code and the sandbox

[Sandboxes](../src/board/sandbox/sandboxes.ts) owns clone creation, VM lifetime, transfers and expiry. A room’s clone belongs to its VM, so the host never runs Git inside it or reads its files. Git that reads or changes a [clone](../src/board/sandbox/clones.ts) runs in the VM, and work moves between clone and repository as bundles; the host side, [`repository.ts`](../src/board/sandbox/repository.ts), runs Git with a minimal environment and none of the Board’s credentials. Tools run in the VM through pi-env, over microsandbox. Inspecting a room’s files or changes runs commands in its VM on demand, starting it first if it was idle; nothing is reported, cached or watched in the background. Reading a room, its transcript or the overview never starts its VM. Inspecting a closed room’s retained sandbox may start its VM without reopening the room, and an expired room’s sandbox is never recreated.

## The terminal

The [terminal](../src/tui/) follows an overview stream and at most one selected detail stream: a conversation, a page, or a folder, file or changes in a room’s sandbox. The server sends them as newline-delimited JSON: conversations and pages send the current value and then a new one after each change; a sandbox file, folder or changes view sends one fresh value per open or refresh, read directly from the room’s VM. The overview is derived on demand from the rooms, the task graph, Pi’s agent and usage documents, and whether sandbox VMs run; nothing in it is stored or includes reported changes. A reconnecting terminal starts from the current value, so it never depends on changes it missed. Closing the viewer ends observation, not execution.

[Run a development Board](../CONTRIBUTING.md)
