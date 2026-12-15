# Delegate work

Start with `view`. If a room already understands the problem, send the next request there. Open another room when it could make progress without waiting for the first.

## Give the manager a decision it can make

Suppose startup got slower after a release. A useful first brief sets the question and the boundaries without assuming the answer:

> Startup went from two seconds to eight after the last release. We suspect configuration loading but haven’t measured it. Compare cold starts on the two versions, identify where the extra time goes, and recommend a fix. Leave the code unchanged.

Include the actual revisions and how to reproduce the slowdown. A room can’t see your chat, terminal, or uncommitted edits. Give it any relevant page paths and screenshots. If the reproduction depends on another branch, [bring it into the room](reviewing-and-merging.md).

The manager decides whether to involve workers and how to check their findings. Your coding agent can continue with you while that happens.

## Keep independent work independent

A second room could investigate a login failure at the same time. If both investigations contribute to a release commitment, create one task and mention its ID in both briefs. That gives them shared context without linking their schedules or mixing their changes.

Workers in one room share a sandbox. For a genuinely independent review, use another room and give it the exact revision under review.

## Change direction

| What changed?                                       | What your coding agent should do                                 |
| --------------------------------------------------- | ---------------------------------------------------------------- |
| A new measurement invalidates the approach          | Send the correction now with `room_send`.                        |
| You want a second experiment after the first answer | Send it with `followUp: true`.                                   |
| The work should stop                                | Use `room_stop`. The conversation and sandbox remain.            |
| An interrupted manager still owes an answer         | Use `room_continue` if the original direction stands.            |
| A result is ready                                   | Read the evidence, then request another pass or review the code. |

Room reads return immediately. Check in when there’s a decision to make, not in a loop. If a result looks incomplete, read the room’s workers with `room_read` and its `worker` option before assuming the manager is finished.

## Return in a new conversation

Have the next coding agent call `view`, then `room_read` on the relevant rooms. Open the exchange by page only when the latest answer doesn’t explain enough. If the startup investigation is complete, ask the same manager to implement the agreed fix and repeat the benchmark.

[Review the changes](reviewing-and-merging.md) · [Keep the benchmark procedure](building-project-knowledge.md)
