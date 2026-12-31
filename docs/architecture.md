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
2. [Rooms](../src/board/rooms/rooms.ts) prepares the pinned starting point, default comparison tip, and any applicable checkout snapshot before recording the room and its manager’s durable conversation. A remote-branch request fetches only the requested branch before admission. A private seed bundle carries the pins and any checkout snapshot across a restart or sandbox startup retry. Startup removes it after checkout and setup succeed; expiry removes a retained seed, and opening the Board reaps interrupted preparations that never admitted a room. The call does not wait for sandbox startup or the model’s answer. The room brings its sandbox up before its manager starts work; a startup failure is recorded on the room for `view` and `room_read`, and a later message retries it.
3. The manager briefs a worker through its [tools](../src/board/extensions/manager.ts). A worker is its own conversation and shares the room’s sandbox. A background [reporter](../src/board/rooms/reporter.ts) delivers the worker’s final answer to the manager once, even across a restart. Workers don’t call the public MCP endpoint.
4. [History](../src/board/rooms/history.ts) separates final answers from partial output and tool activity, and pages newest first. A new client can read the latest answer without replaying the conversation.

Tasks and pages are plain SQLite tables with a single writer, so they don’t need to commit atomically with Pi Durable. A user-facing task is not a runtime task.

## Process lifetime and recovery

The [server](../src/server/serve.ts) holds an exclusive SQLite lock for the Board’s lifetime, independent of its port. Only that process opens its storage; the CLI and terminal use local connections.

At startup Board installs its extensions, opens the Harness, and resumes what was pending. Graceful shutdown closes the Harness without aborting recoverable work. A process killed mid-run resumes the interrupted run on the next start, and a worker’s answer still reaches its manager once.

Stopping a room aborts the manager’s ownership tree: its run, reporters and worker sessions. Closing and Git transfers are owned by the Board’s root conversation, so stopping a room can’t cancel its cleanup. A message that arrives during a close waits for it, then reopens the room.

## Code and the sandbox

[Sandboxes](../src/board/sandbox/sandboxes.ts) owns clone creation, VM lifetime, transfers, file copies and expiry. A room’s clone belongs to its VM, so the host never runs Git inside it or reads its files. The bounded exceptions are file copies: `sandbox_read` of an image copies the canonical file to a unique 0600 host temp file, deleted in `finally`; a crash can leave that temp (same owner) until OS temp cleanup. `room_send` attachments are staged as 0600 host files under `clones/` (deleted in `finally`; a crash can leave them) and uploaded by the VM into its `/var/lib/board` area, outside `/work` and Git, unchanged. `sandbox_download` is read-only: an in-VM Node script, validated from the host and receiving paths only as quoted argv, recursively walks one regular file or directory tree descriptor-relatively with `O_NOFOLLOW`/`O_NONBLOCK`, skips `.git` and empty directories, refuses symlinks/special files anywhere, counts at most 4096 visited non-`.git` entries, and bounds files to 512 and 8 MiB; it writes one metadata-plus-bytes container for the host to download once and verify size/SHA-256. Node.js is checked on each download call only, inside the in-VM shell wrapper (`command -v node`) before any read or mutation, not at Board start, room/VM creation, or for other tools; an image without Node works normally until `sandbox_download` is called. Host temp files and VM temp copies are removed in `finally`; tree downloads are not atomic and never overwrite local files. Git that reads or changes a [clone](../src/board/sandbox/clones.ts) runs in the VM, and work moves between clone and repository as bundles; the host side, [`repository.ts`](../src/board/sandbox/repository.ts), runs Git with a minimal environment and none of the Board’s credentials. Tools run in the VM through pi-env, over microsandbox. Inspecting a room’s files or changes runs commands in its VM, starting it first if needed; explicit Files reads and MCP `sandbox_diff` stay fresh on-demand. Reading a room, its transcript, the overview or passive MCP reads never starts its VM.

While an open room is explicitly selected in the terminal, one shared observation per room attaches pi-env’s `RemoteWatcher` inside the VM before taking the first fresh diff using the room’s recorded comparison, watches `/work` recursively (excluding `.git` and `node_modules`) plus `/work/.git` and `/work/.git/refs` for Git changes, coalesces bursts and recomputes through the same diff logic as on-demand reads. Every invalidation publishes a new revision carrying the base and diff, even when the totals match; no summary outlives the live observation, is served to a new viewer, or is persisted. Scoped VM holds keep the VM up while a room is observed and release back to the five-minute idle policy when the last subscriber leaves; explicit stop/close/remove still win. Because `/work` is a virtiofs/FUSE mount in the real microVM, the guest watcher is expected to poll at the shipped cadence (about two seconds by default) and has a 10,000-directory budget; ignored trees outside the excludes count toward that budget and a watcher failure ends observation instead of hiding stale state. Selecting a changed file reads only that file’s patch through a single-file VM script (`--literal-pathspecs`) and validates its `FileChange` entry against the live summary; the patch never updates the summary. A closed room’s retained sandbox gets one fresh snapshot for explicit Changes and lazy watcherless patches, with no watcher; an expired room’s sandbox is never recreated.

## The terminal

The [terminal](../src/tui/) follows an overview stream, a selected detail stream (a conversation, page or sandbox folder/file), and the selected room’s scoped `changes` and one-file `patch` streams. The server sends them as newline-delimited JSON: conversations, pages and an open room’s changes stream keep sending current values (changes carries a revision per published state); a closed room’s `changes` stream, a `files` read and a `patch` read send one fresh value and end. The room header and Changes list consume the same live state while that room is selected; switching to its conversation, Files or Changes views keeps the observation, and switching rooms, closing/disconnecting or quitting ends it. A room’s change summary is kept only in the terminal process for the current TUI session (no file list or patches across room switches, and never persisted or served by Board), and the UI never labels a cached count as stale: it renders the last successful count identically (`● Sandbox · +12 −3 · 2 files` or `· no changes`) and shows just `● Sandbox` when unknown. A reconnect starts again from current values, so it never depends on values it missed. Closing the viewer ends observation, not execution.

[Run a development Board](../CONTRIBUTING.md)
