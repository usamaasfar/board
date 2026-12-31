# MCP reference

Each Board serves its tools over HTTP at its own loopback URL, printed by `board start`. There's no workspace argument: the URL selects the Board. [Connect your client](setup.md#7-connect).

The signatures below show fields of **one JSON object**. A question mark marks an optional field. For example, call `room_read` with `{"room":3,"limit":5}`.

## Catch up

`view()` shows the rooms with their activity, sandbox state and workers, the tasks, and the pages. Start here.

## Rooms

Room ids are numbers: `3` for `#3`. Titles are at most 80 characters.

| Tool                                          | Result                                                                                                                                                                                                                                              |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `room_create(message, title?, branch?)`       | Opens a room and briefs its manager. The title defaults to the message's first non-empty line (at most 80 characters, or `Untitled`); the sandbox starts first.                                                                                     |
| `room_read(room, worker?, page?, limit?)`     | The room now, its sandbox, starting commit, pinned comparison branch, current queue, and the manager's latest final answer. See below for history.                                                                                                  |
| `room_wait(rooms, timeout)`                   | Wait read-only until every listed room settles, or `timeout` seconds pass (at most 900). Returns settled manager answers and failures, and names rooms still pending and why. See [Waiting](#waiting).                                              |
| `room_send(room, message, followUp?, files?)` | Steers the manager's run, or starts one (waiting for the sandbox first). Reopens a closed room. `followUp: true` waits for the current answer. With `files`, places them in `/var/lib/board` and waits for delivery; see [Room files](#room-files). |
| `room_rename(room, title)`                    | Changes the title. Its identity, history and branch stay.                                                                                                                                                                                           |
| `room_stop(room)`                             | Stops the manager's run and all its workers. The room stays open.                                                                                                                                                                                   |
| `room_close(room)`                            | Stops the room's work and its VM. Writes nothing to your repository. It stays readable.                                                                                                                                                             |
| `room_reopen(room)`                           | Reopens a closed room without sending anything.                                                                                                                                                                                                     |

`room_create` selects a starting point at admission:

- Omit `branch` to start from the local default branch: the branch `origin/HEAD` names, or else `main`, then `master`. If it is checked out, the room also gets the working-file state (staged and unstaged work and non-ignored untracked files) as uncommitted work. A different checkout contributes no dirty files.
- Name a local branch, such as `feature`, to start at its committed tip, without working files. Neither local path fetches.
- Name a remote branch, such as `origin/feature`, to have Board fetch that branch from the configured remote before opening the room. Do not fetch separately. The room starts at the exact fetched commit; a missing branch or failed fetch opens no room and cannot use a stale tracking ref. The fetch has a 15-second limit and cannot ask for credentials. It does not change the host checkout, index, local branches, or existing remote-tracking refs. If a name matches both a local branch and a configured remote prefix, Board refuses it rather than guessing.

The room starts its VM asynchronously once admitted. `room_read` distinguishes the starting point from the pinned local default comparison branch. `sandbox_diff` and the terminal Changes view compare the current room to the merge base with that pinned default tip, so feature-branch work is included and unrelated work on the default branch is not. Existing rooms keep their comparison behavior. Use `sandbox_import` for a later, explicit merge into an existing room.

Creating and sending return once the room has the message, not when the sandbox is ready or the manager answers. Sending with `files` is the exception: it waits for the upload and delivery; see [Room files](#room-files). When a room starts work, its sandbox comes up first; the manager starts only once it's ready. If startup fails, no model request runs: the room stays open and readable, `view` and `room_read` show `sandbox failed` with the error, and nothing retries automatically. Fix the cause, reload the Board's configuration, and send a normal message to try again. Messages sent while the sandbox is starting are kept and delivered once it's ready, in order.

A closed room can be reopened until cleanup removes its sandbox, once its last close is more than 7 days old. It can't open again after removal; its history stays readable.

### History

With `worker`, `page` or `limit`, `room_read` returns an exchange instead: the room's, or with `worker` (such as `2-coder`) that worker's. It runs newest first, `limit` entries at a time (20 by default). When there's more, it ends with `Earlier: page <cursor>`: pass that string as `page` to read further back. A cursor works only for the exchange it was read from; passing another room's or a malformed one is refused.

### Queue

Current reads (`page` absent) include a separate `Queue:` block when the selected manager or worker has queued inputs. It lists each queued message's full text, sender, and `[steer]` or `[followUp]` mode in stored order. A default `room_read({ room })` shows the manager's queue after `base`; a newest-exchange read (`worker` or `limit` without `page`) shows the selected session's queue before the exchange, the named worker's when `worker` is given and otherwise the manager's. The block is omitted when the queue is empty.

Entries still waiting for the manager's sandbox are annotated `(waiting for sandbox startup)`, `(sandbox running; waiting to be delivered)` while startup drains them, or `(waiting for sandbox retry)` after a failed startup; an otherwise unclassified pending item says `(waiting for sandbox)`.

Queue entries are in stored order, not a promise of delivery order. With steer and follow-up mixed, a later steer can be delivered before an earlier follow-up, which stays queued until after the manager's answer; don't infer delivery order from the listed order when both modes are present. An idle or closed room can still list kept queued items, such as worker answers or transfer notices: they are not in-flight work and wait for the next message (or, for a closed room, reopen plus a message).

Paged history (`page` supplied) stays historical: it returns only the exchange and its `Earlier: page` cursor, with no live queue. `room_read` never starts a VM or changes queued work.

### Waiting

`room_wait({ rooms, timeout })` waits read-only for all the listed rooms. `rooms` is a non-empty array of existing room numbers; each listed room is reported once. `timeout` is a positive number of seconds, up to `900`. It observes the Board's own room state and conversations only: it never starts a VM, sends anything, changes a queue or room, or writes durable wait state. Disconnecting, cancelling the request, or stopping the Board releases its observations without changing any room.

A room settles when:

- An open room has finished its current work — its sandbox startup is not pending, its manager and workers have no run, and no worker report is waiting to be delivered — and has a latest manager final answer. That answer is returned verbatim. Worker answers are never returned as room answers. An open, idle room with no final answer settles as `no answer yet`, not as success.
- Its sandbox startup failed: it settles showing `sandbox failed: <error>`. A room whose sandbox startup is still pending remains pending (`waiting for sandbox startup`), even before any model request runs.
- Its manager's current run stopped or failed without a final answer: it settles showing `stopped, no answer` or the failure, rather than returning a previous final answer as if it answered the current work. The Board ties the failure to the earlier answer through Pi Durable's `runFailure` and the stopped run's entries. A stop or close that withdraws a message before any run starts can leave no durable record of that message; if no final answer exists it settles as stopped or closed without an answer, and if an earlier final answer remains it may be indistinguishable from the latest answer.
- It is closed or expired: it settles and is shown as closed/expired, never pending. If work was still pending when it closed, no stale earlier answer is presented as its answer. A closed room whose last manager answer still stands shows that answer, labelled as closed.

Settled results are retained for the call. `room_wait` returns as soon as every room has settled; if `timeout` passes first, it returns the settled results and the rooms still pending, with the pending reason (`working`, `waiting for sandbox startup`, or `waiting for worker report`). Each result starts with `#<id>  <title>`; settled answers have `settled: answer` followed by the manager's final answer verbatim on its own lines, and pending rooms say `pending: <reason>`. Other settled outcomes read `settled: stopped, no answer`, `settled: closed` or `settled: expired` (with `, no answer` when there is none), `settled: sandbox failed: <error>`, `settled: failed: <reason>`, or `settled: no answer yet`.

Set the coding-agent client's request timeout above the `room_wait` timeout. The default client timeouts (30 s in pi-mcp, 60 s in Pi's runtime; see Pi's per-server `timeout` in seconds) are shorter than a long wait: for the 900 s maximum, configure 910–930 s on the Board MCP server. If the client timeout fires first, the wait is cancelled without changing any room; call `room_wait` again to keep waiting.

## Tasks

Task ids are strings: `"t-3"`. Only the coding agent changes tasks.

| Tool                                               | Result                                                              |
| -------------------------------------------------- | ------------------------------------------------------------------- |
| `task_list(status?)`                               | Tasks newest first, optionally of one status.                       |
| `task_search(query)`                               | Tasks whose id, title or description contain every word.            |
| `task_read(task)`                                  | A task in full.                                                     |
| `task_create(title, description?, status?)`        | Creates a task, in the first configured status unless you name one. |
| `task_update(task, title?, description?, status?)` | Changes the fields you supply. Use a configured status name.        |
| `task_delete(task)`                                | Deletes the task. Move finished work to a completed status instead. |

## Pages

Paths are lowercase segments joined by `/`: `design/product`. Everyone reads pages; only the coding agent writes and deletes them.

| Tool                                | Result                                                                                                                |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `page_list()`                       | Every page: its path and title.                                                                                       |
| `page_search(query)`                | Pages whose path or text contain every word.                                                                          |
| `page_read(path)`                   | The page's text, and a token for `page_write`.                                                                        |
| `page_write(path, content, token?)` | Creates or replaces the page with the full Markdown. With the token you read, it's refused if the page changed since. |
| `page_delete(path)`                 | Deletes the page.                                                                                                     |

## Sandbox

| Tool                            | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sandbox_diff(room, path?)`     | The room's current changes against its base, read from its VM: a summary, or with `path` that file's full patch. Starts the VM if idle.                                                                                                                                                                                                                                                                                                                                                 |
| `sandbox_read(room, path)`      | One file of the room's sandbox as text or image content; absolute paths under `/work/` or `/var/lib/board/`. Starts the VM if idle. See [Room files](#room-files).                                                                                                                                                                                                                                                                                                                      |
| `sandbox_download(room, path)`  | Downloads one regular file (base64 JSON with size and SHA-256) or one directory tree (recursive JSON file list: at most 512 files, 8 MiB total, 4096 visited entries) under `/work` or `/var/lib/board`; read-only; refuses symlinks/special files and skips `.git` and empty directories. Node.js is checked only when this tool runs. Direct output is small-only; use [the copy helper](#copying-files-and-trees-with-the-helper) for real transfers. See [Room files](#room-files). |
| `sandbox_export(room, branch?)` | Commits the room's pending work and puts it on a local branch, the room's own by default. Only a fast-forward.                                                                                                                                                                                                                                                                                                                                                                          |
| `sandbox_import(room, branch)`  | Merges a local branch into the room.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

`sandbox_diff` starts the room's VM if it is idle and waits until it's ready, then reads fresh changes through the VM against the room’s comparison base, including committed and uncommitted work and new files. Every call is fresh: nothing is cached or refreshed in the background. A successful empty result says `No changes.`; a path not in the changes says so; startup or read failures return the error. Ordinary `view` and `room_read` calls never start the VM. Inspecting a closed room's retained sandbox wakes its VM without reopening the room; an expired room's sandbox is never recreated.

Export and import run as durable transfers. The tool returns once the transfer is queued; the room's history reports how it went, and the manager is told. Neither fetches nor pushes. Stopping a room doesn't cancel a transfer. A room that is closed when a transfer finishes keeps the notice in its queue for the next message; closing starts no run and no VM.

## Room files

A room's sandbox has a room-owned file area at `/var/lib/board/`, outside the checkout at `/work/`. It isn't part of Git: diffs, `sandbox_export`, `sandbox_import` and the changes watcher never see it. It survives the VM stopping and starting idle, and is removed with the sandbox when the room expires.

`room_send({ room, message, followUp?, files? })` carries files with a message. Each file is `{ filename, data }`: `filename` is one bare name of at most 128 bytes, with no `/`, `\`, NUL, control characters or leading dot; `data` is strict base64. A send carries at most 8 files and at most 2 MiB decoded in all (2 MiB per file). `files: []` is the same as a plain send. With files, the call waits for delivery instead of returning at admission:

1. It refuses an expired room, a closing room, or a closed room with no sandbox (reopen it or send a plain message first). A closed room with a retained sandbox wakes its VM without reopening it.
2. It starts the VM if idle, places the files in `/var/lib/board/`, and renames collisions to the first free `name-2.ext`, `name-3.ext`, ... It refuses when the area already holds 256 MiB.
3. It sends the message through the normal room send path, with a block appended:

   ```text
   Files (sandbox paths):
   - /var/lib/board/screenshot.png (123 KB)
   ```

The result is `Sent to #3. Files: /var/lib/board/screenshot.png, /var/lib/board/notes-2.md` with the final paths. Any failure is a tool error and nothing is admitted, queued or recorded; files already placed without a message are inert until the room expires. If the room is stopped or closed while files are uploading, the send is not admitted, nothing starts, a closed room stays closed, and the tool errors saying nothing was sent. An explicit new send afterwards behaves normally.

To send a folder, archive it on the host with `tar` and attach the archive as one file, for example:

```sh
tar -czf folder.tar.gz -C parent folder
bun '/absolute/path/sandbox-copy.ts' [--timeout SECONDS] upload http://127.0.0.1:<port>/mcp ROOM folder.tar.gz
```

or call `room_send` directly with `files`. The archive itself must be at most 2 MiB decoded (`room_send`'s cap; gzip may help text, not images); one send carries at most 8 files and 2 MiB in total. Collisions rename to `folder-2.tar.gz`, so read the actual delivered path from the appended `Files (sandbox paths)` block or the helper output. The server never auto-extracts. The manager or a worker extracts it with `mkdir -p /var/lib/board/<newdir> && tar -xzf /var/lib/board/<actual>.tar.gz -C /var/lib/board/<newdir>` into a fresh target; there is no server-side tree extraction and no no-overwrite enforcement inside the archive.

The MCP HTTP handler caps the whole JSON request body at 4 MiB, and base64 adds about a third. The 2 MiB decoded cap is deliberately conservative under that limit; the tool doesn't change it. Measured with the real client transport: 3,000,000 decoded bytes passed with a matching SHA-256; exactly 3 MiB decoded (3,145,728 bytes) made a 4,194,462-byte request and got HTTP 413 before `room_send` ran. Larger requests still fail at the transport, delivering nothing.

The coding-agent client's default per-request timeout (30 s in pi-mcp) can fire while a cold file send is still uploading and delivering. After a timeout, check `room_read` before resending: a blind retry sends a second message.

`sandbox_read({ room, path })` reads one file from the room's sandbox, as text or an MCP image content block. `path` must be absolute, under `/work/` or `/var/lib/board/`, with no NUL or control characters; relative paths and other absolute paths are refused. It uses the same explicit VM lifecycle as `sandbox_diff`: an idle sandbox starts, a closed room's retained sandbox may wake without reopening the room, and a closing, expired or removed sandbox is refused and never recreated. Reads never touch Git, tasks or conversations.

The VM resolves the path canonically and refuses missing files, directories, symbolic links, and paths resolving outside their root. Text files (any extension other than the image ones) up to 1 MiB return their text; a NUL byte is `binary, not supported`; larger files error with their size. `png`, `jpg`, `jpeg`, `gif` and `webp` (case-insensitive) up to 2 MiB raw return an image content block with `image/<ext>`, base64-encoded (`jpg` maps to `image/jpeg`); larger images error with their size. The reply never carries a host path: the canonical path is in the VM, and an image's bytes come to the host only through a unique 0600 temp file deleted immediately.

`sandbox_download({ room, path })` is read-only and accepts `/work` or `/var/lib/board`, or a path strictly under either, at most 1024 bytes with 255-byte segments and no control characters, backslash, `.`, `..` or `.git` segments. It uses the same VM lifecycle as `sandbox_read` (closed retained sandboxes wake without reopening; closing, expired and removed sandboxes refuse). A regular file returns JSON text `{"kind":"file","path":<requested>,"size":N,"sha256":"<hex>","data":"<strict base64>"}`. A directory walks recursively inside the VM and returns one JSON text `{"kind":"tree","path":<requested>,"files":[{"path":"rel","size":N,"sha256":"<hex>","data":"<strict base64>"}]}`. The walk skips `.git`, never returns empty directories, refuses symlinks or special files anywhere naming the full path, and fails when no files remain. One call is bounded: at most 512 returned files, 8 MiB total raw, 4096 visited non-`.git` entries (files, directories, symlinks and special files counted before return or refusal), relative paths at most 1024 bytes and 256 KiB total, depth 32, and 255-byte segments, with no duplicate or file/directory-conflicting paths. The VM opens files and directories descriptor-relatively with `O_NOFOLLOW` and `O_NONBLOCK`, checks `fstat`, and writes one metadata-plus-raw-bytes container to a VM temp file; the host downloads it once to a non-existent unique host temp, verifies container metadata, every size and SHA-256, base64-encodes the data for the reply, and deletes both temps in `finally`. Direct `sandbox_download` output is small-only: model-facing clients truncate tool results over about 20 KiB, so use the helper for real transfers.

`sandbox_download` is the only copy tool and requires **Node.js in the sandbox image only when it is called** (the shipped image is `node:24`). The in-VM shell wrapper runs `command -v node` at the start of each download call, before any read or mutation, and fails with a clear error when Node is absent. It is not checked at Board start, room or VM creation, or for other tools; an image without Node works normally until `sandbox_download` is called, then fails before any read or mutation.

The in-VM download uses Node because the existing VM runtime cannot do the required walk without a new dependency: shell/coreutils cannot do descriptor-relative no-follow opens, `fstat` checks and container writing; pi-env's filesystem API is path-based with read-only final-component `noFollow` only and no descriptor-relative operations; Bun, Python and Perl are not guaranteed in arbitrary sandbox images; and the shipped `node:24` image already provides Node. No new helper binary or dependency is added.

### Copying files and trees with the helper

`scripts/sandbox-copy.ts` is a self-contained local helper (same pattern as `scripts/room-wait.ts`). It talks MCP JSON-RPC over fetch directly, keeps raw bytes out of model context, validates every manifest before using it, can run with a reviewed local copy when installed, and prints one summary line:

```sh
bun '/absolute/path/sandbox-copy.ts' [--timeout SECONDS] upload [--message TEXT] http://127.0.0.1:<port>/mcp ROOM LOCAL_FILE [NAME]
bun '/absolute/path/sandbox-copy.ts' [--timeout SECONDS] download http://127.0.0.1:<port>/mcp ROOM REMOTE_PATH LOCAL_DEST
```

`--timeout` is per MCP request in seconds (default 120, positive and at most 3600); SIGINT/SIGTERM abort in-flight work. `upload` attaches one regular local file through `room_send`: it lstat-checks local path components and refuses symlinks, reads the file with `O_NOFOLLOW`, rejects a directory (telling you to archive it on the host with `tar` and upload the archive as one file), validates the bare attachment name (at most 128 bytes, no `/`, `\`, control characters or leading dot; default is the local basename or optional `NAME`), requires at most 2 MiB decoded, and accepts `--message TEXT` (default `Attached <name>`). It prints the server's actual result, including the actual delivered path(s), because collisions rename (`name-2.ext`); it never assumes the basename. `download` makes one `sandbox_download` call and accepts a file or tree. A remote file is written to the exact `LOCAL_DEST` path, and an existing destination is refused (checked after the manifest is downloaded). A remote tree's files are written into the `LOCAL_DEST` directory (an existing directory is allowed without overwriting; collisions are preflighted, and only directories needed for those files are created). The helper validates the manifest's shapes, requested path, relative paths, sizes, SHA-256 and strict base64; rejects remote tree symlinks/special entries or invalid paths; lstat-checks source and destination paths for symlink components; refuses existing symlinks and collisions; opens the final local source file with `O_NOFOLLOW`; and publishes each local file complete without overwriting through a hidden 0600 temp in the target directory, fsync, and a no-clobber hard link (temp unlinked). It is client-side and not a sandbox against another local process concurrently replacing destination directories during the operation. Neither helper nor tools ever prints base64 or raw bytes on success or in errors. On failure the helper names the failed path and exits nonzero; trees are not atomic and files already published remain complete, with no rollback or overwrite.

[Sandboxes guide](guides/2-sandboxes.md) · [Board skill](../skills/board/SKILL.md)
