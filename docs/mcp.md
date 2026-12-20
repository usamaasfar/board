# MCP reference

Each Board serves its tools over HTTP at its own loopback URL, printed by `board start`. There's no workspace argument: the URL selects the Board. [Connect your client](setup.md#7-connect).

The signatures below show fields of **one JSON object**. A question mark marks an optional field. For example, call `room_read` with `{"room":3,"limit":5}`.

## Catch up

`view()` shows the rooms with their activity, sandbox state and workers, the tasks, and the pages. Start here.

## Rooms

Room ids are numbers: `3` for `#3`. Titles are at most 80 characters.

| Tool                                      | Result                                                                                                                                         |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `room_create(message, title?)`            | Opens a room and briefs its manager. The title defaults to the message's first line; the sandbox starts first.                                 |
| `room_read(room, worker?, page?, limit?)` | The room now, its sandbox, starting commit, current queue, and the manager's latest final answer. See below for history.                       |
| `room_send(room, message, followUp?)`     | Steers the manager's run, or starts one (waiting for the sandbox first). Reopens a closed room. `followUp: true` waits for the current answer. |
| `room_rename(room, title)`                | Changes the title. Its identity, history and branch stay.                                                                                      |
| `room_stop(room)`                         | Stops the manager's run and all its workers. The room stays open.                                                                              |
| `room_close(room)`                        | Stops the room's work and its VM. Writes nothing to your repository. It stays readable.                                                        |
| `room_reopen(room)`                       | Reopens a closed room without sending anything.                                                                                                |

A new room starts from the current commit of the local default branch, whatever is checked out: the branch `origin/HEAD` names, or else `main`, then `master`. Board doesn't fetch. Use `sandbox_import` to bring in another branch.

Creating and sending return once the room has the message, not when the sandbox is ready or the manager answers. When a room starts work, its sandbox comes up first; the manager starts only once it's ready. If startup fails, no model request runs: the room stays open and readable, `view` and `room_read` show `sandbox failed` with the error, and nothing retries automatically. Fix the cause, reload the Board's configuration, and send a normal message to try again. Messages sent while the sandbox is starting are kept and delivered once it's ready, in order.

A closed room can be reopened for 32 days after its last close. After that its sandbox is removed and it can't open again; its history stays readable.

### History

With `worker`, `page` or `limit`, `room_read` returns an exchange instead: the room's, or with `worker` (such as `2-coder`) that worker's. It runs newest first, `limit` entries at a time (20 by default). When there's more, it ends with `Earlier: page <cursor>`: pass that string as `page` to read further back.

### Queue

Current reads (`page` absent) include a separate `Queue:` block when the selected manager or worker has queued inputs. It lists each queued message's full text, sender, and `[steer]` or `[followUp]` mode in stored order. A default `room_read({ room })` shows the manager's queue after `base`; a newest-exchange read (`worker` or `limit` without `page`) shows the selected session's queue before the exchange, the named worker's when `worker` is given and otherwise the manager's. The block is omitted when the queue is empty.

Entries still waiting for the manager's sandbox are annotated `(waiting for sandbox startup)`, `(sandbox running; waiting to be delivered)` while startup drains them, or `(waiting for sandbox retry)` after a failed startup; an otherwise unclassified pending item says `(waiting for sandbox)`.

Queue entries are in stored order, not a promise of delivery order. With steer and follow-up mixed, a later steer can be delivered before an earlier follow-up, which stays queued until after the manager's answer; don't infer delivery order from the listed order when both modes are present. An idle or closed room can still list kept queued items, such as worker answers or transfer notices: they are not in-flight work and wait for the next message (or, for a closed room, reopen plus a message).

Paged history (`page` supplied) stays historical: it returns only the exchange and its `Earlier: page` cursor, with no live queue. `room_read` never starts a VM or changes queued work.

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

| Tool                            | Result                                                                                                                                  |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `sandbox_diff(room, path?)`     | The room's current changes against its base, read from its VM: a summary, or with `path` that file's full patch. Starts the VM if idle. |
| `sandbox_export(room, branch?)` | Commits the room's pending work and puts it on a local branch, the room's own by default. Only a fast-forward.                          |
| `sandbox_import(room, branch)`  | Merges a local branch into the room.                                                                                                    |

`sandbox_diff` starts the room's VM if it is idle and waits until it's ready, then reads fresh changes from the pinned base through the VM, including committed and uncommitted work and new files. Every call is fresh: nothing is cached or refreshed in the background. A successful empty result says `No changes.`; a path not in the changes says so; startup or read failures return the error. Ordinary `view` and `room_read` calls never start the VM. Inspecting a closed room's retained sandbox wakes its VM without reopening the room; an expired room's sandbox is never recreated.

Export and import run as durable transfers. The tool returns once the transfer is queued; the room's history reports how it went, and the manager is told. Neither fetches nor pushes. Stopping a room doesn't cancel a transfer.

[Sandboxes guide](guides/2-sandboxes.md) · [Board skill](../skills/board/SKILL.md)
