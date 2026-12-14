# MCP reference

Each Board serves 24 tools over HTTP at its own loopback URL. [Connect your client](guides/connecting-your-agent.md) to the URL printed by `board start`. There’s no workspace argument.

The signatures below show fields of **one JSON object**. A question mark marks an optional field. For example, call `room_read` with `{"room":3,"limit":5}`. Use the server’s tool schemas for programmatic discovery.

## Catch up

`view()` returns the Board name and repository, open rooms with current activity and recent answers, recent closed rooms, and outstanding tasks. Use it to confirm the workspace before writing.

## Rooms

Room IDs are positive numbers, not strings like `"#3"`. Titles are nonempty and at most 80 characters. Messages are nonempty strings.

| Tool                                              | Result                                                                                                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `room_create(message, title?, images?)`           | Opens a room and gives its manager the brief. Returns the number; the default title comes from the first line.                                    |
| `room_rename(room, title)`                        | Updates the title without changing identity, history, or branch.                                                                                  |
| `room_send(room, message, images?, followUp?)`    | Steers the current run, or starts one if idle. Boolean `followUp: true` queues the input after the current answer.                                |
| `room_read(room, page?, limit?)`                  | Shows activity, decision requests, branch, sandbox, change summary, cost, and latest manager answer, or the exchange by page.                     |
| `room_sessions(room)`                             | Lists the manager and worker sessions with activity, model, thinking, context, and usage where available.                                         |
| `room_session_read(room, session, page?, limit?)` | Shows one session’s activity and answer, or its record including tool calls and results. Use `"manager"` or a room-local positive session number. |
| `room_stop(room)`                                 | Cancels the manager and background workers. Leaves the room open.                                                                                 |
| `room_continue(room)`                             | Resumes an unanswered manager turn without adding input. A busy manager or one with nothing to answer can’t continue.                             |
| `room_close(room)`                                | Stops room work and its VM. Starts the 32-day retention period. Does not write to your repository.                                                |
| `room_reopen(room)`                               | Returns a closed room to the open list without starting a run.                                                                                    |

Creation and messaging acknowledge acceptance; they don’t wait for a model answer. A message also reopens a closed room. If closing is still underway, reopening and delivery follow cleanup. **After 32 days continuously closed the sandbox is deleted and the room can’t reopen.** History remains readable.

### Reading answers and history

With neither `page` nor `limit`, reads return the latest final answer, if any. Check whether newer work is underway. A previous answer isn’t confirmation of a new request.

Supplying either field selects history, even `limit: 1`. Both default to 1 in this mode. Use positive integers, up to 50 items per page. Page 1 is newest. Items within a page run oldest first. Use the same limit on subsequent pages. Older pages can shift as messages arrive; pagination is for inspection, not a delivery cursor.

Room history shows the coding agent’s exchange with the manager and Board notices. Session history shows the selected participant’s record. Queued inputs show delivery time. A passive notice shows its creation time, which can precede an earlier item in the transcript. It doesn’t invalidate an answer.

### Images

`images` is an array of objects with `data` (base64 string) and `mimeType` (such as `image/png`). Check the receipt for attachment notes. Reads return associated images as MCP image content without a separate flag.

## Tasks

Use string IDs like `"t-3"`. Titles, descriptions and status names are strings. Only the coding agent changes tasks; none of these calls starts a room.

| Tool                                               | Result                                                            |
| -------------------------------------------------- | ----------------------------------------------------------------- |
| `task_list(status?)`                               | Lists tasks, optionally filtered by status name.                  |
| `task_read(task)`                                  | Reads the full commitment.                                        |
| `task_create(title, description?)`                 | Creates a task in the first configured status.                    |
| `task_update(task, title?, description?, status?)` | Changes supplied fields. Use a configured status name.            |
| `task_delete(task)`                                | Removes the task. Use a completed status to retain finished work. |

## Pages

Paths are slash-separated strings, not filesystem paths. Versions are positive numbers returned by Board; don’t compute the next one. All agents can read all pages; managers can write any valid path, including instructions and skills. Workers cannot write pages, and only the coding agent can delete them.

| Tool                                  | Result                                                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `page_list(path?)`                    | Lists one level under a path, or the root, with descendant counts.                                                  |
| `page_read(path, version?)`           | Reads the latest or a particular version.                                                                           |
| `page_write(path, content, version?)` | Creates or replaces a page with the full Markdown string. Supply the version you read to reject concurrent changes. |
| `page_delete(path)`                   | Hides the page from listings and search. History remains.                                                           |
| `page_history(path)`                  | Lists versions newest first, with author and time.                                                                  |
| `page_search(query)`                  | Finds pages matching every query word across path, title, or text.                                                  |

## Git transfers

Both take a room number and a local repository branch name, such as `"review/startup"`.

| Tool                         | Result                                                                                             |
| ---------------------------- | -------------------------------------------------------------------------------------------------- |
| `sandbox_push(room, branch)` | Commits pending sandbox changes and creates or fast-forwards the target branch in your repository. |
| `sandbox_pull(room, branch)` | Merges the repository branch into an open room. Conflicts stay in the sandbox.                     |

A transfer can finish before the call returns or be acknowledged as pending. Known failures return MCP tool errors, including conflicts. For pending operations, read room history for the outcome before retrying or relying on the result. Stopping a room doesn’t cancel an independent transfer.

[Review and merge safely](guides/reviewing-and-merging.md) · [Coding agent skill](../skills/board/SKILL.md)
