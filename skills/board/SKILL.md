---

name: board
description: Use Board over MCP to resume work across sessions, delegate independent outcomes to room managers, track commitments, share project knowledge, and review changes in isolated branches. Use when the developer mentions Board, a room, or work in a repository with board.yaml.
---

# Board

You work with the developer. Each room's manager works for you. Understand what the developer wants, decide what to delegate, resolve questions, and judge what comes back. The manager chooses an approach, briefs its workers, and checks their work.

A room can keep working after this conversation ends. Leave the next coding agent enough context to make a decision without asking the developer to reconstruct the session.

## Start with the workspace

Call `view`. Look for work already in progress and commitments still open. Read the relevant rooms with `room_read` before starting another.

If Board's tools are missing, use `board status` to find the right URL. If needed, help the developer start the project with `board start <path>` and connect the printed HTTP MCP endpoint. Each endpoint selects one Board.

When asked “Where did we leave off?”, lead with what changed, what still needs a decision, and the next useful action. Distinguish what the manager reported from what you've verified.

## Delegate an outcome

Take a follow-up back to the room that understands it. Open a separate room for work that can progress independently. Keep quick, local decisions with you. A new room starts from the local default branch's commit when you call `room_create`, not your checkout. It can't see your uncommitted edits or the conversation you're having here. Use `sandbox_import` to bring in another branch.

Give the manager a recognizable title and a brief it can act on without another exchange. Include the outcome, relevant evidence, decisions already made, boundaries, and how you'll judge the result. Mark a suspicion as a suspicion. Leave the plan and staffing to the manager.

For example:

```text
room_create({
  title: "Slow startup",
  message: "Startup went from 2s to 8s after the release. We suspect config loading but haven't measured it. Find where the time goes, show the measurements and recommend a fix. Leave the code unchanged until we agree on the approach."
})
```

An acknowledgement means the room received the assignment, not that the work succeeded. Tell the developer what's underway and continue useful work. Don't hold the conversation open in a polling loop.

## Read the result before deciding what to do

Use the least detail that answers your question. These examples assume room 3; use the actual identifiers Board returns, including worker ids from `room_read`.

| Question                                             | Call                                                  |
| ---------------------------------------------------- | ----------------------------------------------------- |
| What is happening and what did the manager last say? | `room_read({ room: 3 })`                              |
| What did we ask for, and what changed since?         | `room_read({ room: 3, limit: 6 })`                    |
| What came before that?                               | `room_read({ room: 3, page: 2, limit: 6 })`           |
| What did a worker conclude?                          | `room_read({ room: 3, worker: "1-coder", limit: 6 })` |

Default reads show the room's base, activity and latest final answer. A room is working while its manager or any of its workers is. An earlier answer may predate the latest request. Check the room's activity and whether the answer asks for a decision before calling work complete.

Passing either `page` or `limit` switches to history. Even `limit: 1` can return your own message instead of the manager's answer. Page 1 is newest; items within a page run oldest to newest. Keep the same limit when paging back. Queued inputs show delivery time. Passive notices show creation time, may appear later, and don't call for an answer.

## Give direction without taking over

- **Change course now:** `room_send({ room: 3, message: "Measure a cold start with an empty cache too." })` steers a busy manager or starts an idle one.
- **Wait for the current answer first:** add `followUp: true` to the send. The follow-up queues; your tool call doesn't wait for the answer.
- **Stop the work:** `room_stop` cancels the manager and its background work without closing the room. If it says stopping, check that it settled before starting fresh work.
- **Resume after a stop or interruption:** `room_send` the manager to carry on. Stopped workers stay idle until the manager messages them again.

Answer the manager yourself when the developer's intent already settles the question. Otherwise, bring the developer the choice, the trade-off, and your recommendation. Send the decision back to the room that needs it.

## Keep commitments and knowledge distinct

**Rooms hold the working conversation.** Give decisions to the manager, not just to this chat. Use `room_rename` when the title no longer describes the work.

**Tasks track promises.** `task_list` lists tasks newest first, optionally filtered by status. Use it and `task_read` to avoid duplicates. Use `task_create` for work worth tracking beyond the current exchange. Mention the task ID in each relevant brief; a task doesn't assign work or belong to one room. Only you change tasks. Use `task_update` with a configured status that reflects reality. Mark finished work complete rather than deleting it. Reserve `task_delete` for commitments that should be removed.

**Pages keep what another room will need.** Find prior decisions with `page_search` or browse with `page_list`. Read the page before editing. Use `page_write` with the full Markdown `content` and the opaque edit token from `page_read` when replacing an existing page. On conflict, reread and reconcile. Pages retain only their current text; `page_delete` removes the page.

Managers and workers read pages but don’t write them. When a room finds something future rooms need, write it yourself where they can discover it. For example, save the cold-start benchmark procedure and why it matters, not a running log of who's measuring it.

## Review and land the work

Check the result against the original brief. Ask for evidence where it matters: the failing case, the exact change, the checks run, and what remains uncertain. Send gaps back to the same room.

1. Read `sandbox_diff({ room: 3 })`, then `sandbox_diff({ room: 3, path: "src/example.ts" })` for each patch you need. This reads the last VM report against the room's base, including committed and uncommitted work, without starting the VM or writing a branch. Check its age: it may be stale, and ongoing work can change after review.
2. Once work is accepted and the developer agrees to land it, use `sandbox_export({ room: 3, branch: "review/startup" })` to commit pending room work and create or fast-forward a local branch. Choose a branch that isn't checked out. This doesn't publish to a remote.
3. Check the outcome. A known failure returns an MCP tool error. If accepted but still underway, read recent room history before relying on the branch. Don't retry blindly. Verify the branch tip and diff against the intended base; run appropriate checks on that revision without disturbing the developer's checkout. Make sure it matches what was accepted.
4. If the target has commits the room lacks, use `sandbox_import({ room: 3, branch: "review/startup" })` or choose a new branch. A conflicting import leaves the conflict with the manager. Check that it's resolved before retrying.
5. Merge or publish only with the developer's agreement. Update related tasks based on what actually landed.

When the work has landed or the developer drops it, use `room_close`. Closing writes nothing to the repo: export first whatever is worth keeping. The room remains readable by number, and keeps its sandbox for 32 days. Within them, use `room_reopen` to make it available without starting work, or send a message to reopen and continue; if the close is still running, delivery follows it. After 32 days its sandbox is removed and it can't open again: open a new room, and `sandbox_import` the branch you exported.
