# MCP reference

Each Board serves tools over HTTP at its own loopback URL. [Connect your client](guides/connecting-your-agent.md) to the URL printed by `board start`. There’s no workspace argument.

The signatures below show fields of **one JSON object**. A question mark marks an optional field. For example, call `room_read` with `{"room":3,"limit":5}`. Use the server’s tool schemas for programmatic discovery.

## Catch up

`view()` returns the open rooms with their activity, the tasks, and the pages. Use it to confirm the workspace before writing.

## Rooms

Room IDs are positive numbers, not strings like `"#3"`. Titles are nonempty and at most 80 characters. Messages are nonempty strings.

| Tool                                      | Result                                                                                                                                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `room_create(message, title?)`            | Opens a room and gives its manager the brief. Returns the number; the default title is the first line.                                     |
| `room_rename(room, title)`                | Updates the title without changing identity, history, or branch.                                                                           |
| `room_send(room, message, followUp?)`     | Steers the current run, or starts one if idle. `followUp: true` queues the input after the current answer.                                 |
| `room_read(room, worker?, page?, limit?)` | Shows the room, its base, its workers and the latest manager answer, or an exchange by page. `worker` reads one worker, such as `2-coder`. |
| `room_stop(room)`                         | Cancels the manager and background workers. Leaves the room open.                                                                          |
| `room_close(room)`                        | Stops room work and its VM. Starts the 32-day retention period. Does not write to your repository.                                         |
| `room_reopen(room)`                       | Returns a closed room to the open list without starting a run.                                                                             |

A new room starts from the commit on the local default branch when `room_create` is called, regardless of what is checked out. Board uses the local branch named by `origin/HEAD`, or looks for `main` then `master` if `origin/HEAD` is unavailable. Board doesn’t fetch. If the default branch can’t be resolved locally, creation fails. The local branch must still contain that commit when the room’s sandbox first starts; if the branch was rewritten and no longer contains it, startup fails rather than using a different commit. To bring in another branch, use `sandbox_import`.

Creation and messaging acknowledge acceptance; they don’t wait for a model answer. A message also reopens a closed room. If closing is still underway, reopening and delivery follow cleanup. **After 32 days continuously closed the sandbox is deleted and the room can’t reopen.** History remains readable.

### Reading answers and history

With neither `page` nor `limit`, reads return the latest final answer, if any. Check whether newer work is underway. A previous answer isn’t confirmation of a new request.

Supplying either field selects history, even `limit: 1`. Both default to 1 in this mode. Use positive integers, up to 50 items per page. Page 1 is newest. Items within a page run oldest first. Use the same limit on subsequent pages. Older pages can shift as messages arrive; pagination is for inspection, not a delivery cursor.

Room history shows the coding agent’s exchange with the manager and Board notices. Session history shows the selected participant’s record. Queued inputs show delivery time. A passive notice shows its creation time, which can precede an earlier item in the transcript. It doesn’t invalidate an answer.

## Tasks

Use string IDs like `"t-3"`. Titles, descriptions and status names are strings. Only the coding agent changes tasks; none of these calls starts a room.

| Tool                                               | Result                                                            |
| -------------------------------------------------- | ----------------------------------------------------------------- |
| `task_list(status?)`                               | Lists tasks newest first, optionally filtered by status name.     |
| `task_read(task)`                                  | Reads the full commitment.                                        |
| `task_create(title, description?)`                 | Creates a task in the first configured status.                    |
| `task_update(task, title?, description?, status?)` | Changes supplied fields. Use a configured status name.            |
| `task_delete(task)`                                | Removes the task. Use a completed status to retain finished work. |

## Pages

Paths are slash-separated strings, not filesystem paths. A read returns an opaque edit token for optional stale-write detection. Managers and workers can read every page; only the coding agent writes and deletes them.

| Tool                                | Result                                                                                                                 |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `page_list(path?)`                  | Lists one level under a path, or the root, with descendant counts.                                                     |
| `page_read(path)`                   | Reads the current text, last editor, edit age, and edit token.                                                         |
| `page_write(path, content, token?)` | Creates or replaces a page with the full Markdown string. Supply the edit token you read to reject concurrent changes. |
| `page_delete(path)`                 | Deletes the current page.                                                                                              |
| `page_search(query)`                | Finds pages matching every query word across path, title, or text.                                                     |

## Sandbox changes

`sandbox_diff(room, path?)` reads the last VM report without starting the VM or changing Git. Without `path`, it shows the base, report age, totals, and every changed file with status and line counts. Paths containing control characters or double quotes, or starting or ending with whitespace, are JSON-quoted in the summary; pass their original value as `path`. With `path`, it returns that file’s raw full unified patch; check the summary for the report age. The report includes committed and uncommitted changes, including new files, against the room’s base; it is not refreshed by reading. No report yet, no changes, and a path not in the changes are distinct. Older reports can misidentify paths containing tabs, lack patches for unusually named files, or have a truncated final patch. When a patch is unavailable or known incomplete, the tool says so; a subsequent normal VM report corrects the report.

## Git transfers

Both take a room number and a local repository branch name, such as `"review/startup"`. On export, the branch is optional.

| Tool                            | Result                                                                                                                             |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `sandbox_export(room, branch?)` | Room → local repository. Commits pending room changes and creates or fast-forwards the target branch (the room branch by default). |
| `sandbox_import(room, branch)`  | Local repository → room. Merges the local branch into an open room. Conflicts stay in the sandbox.                                 |

A transfer can finish before the call returns or be acknowledged as pending. Known failures return MCP tool errors, including conflicts. For pending operations, read room history for the outcome before retrying or relying on the result. Stopping a room doesn’t cancel an independent transfer.

[Review and merge safely](guides/reviewing-and-merging.md) · [Coding agent skill](../skills/board/SKILL.md)
