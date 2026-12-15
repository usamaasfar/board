# Concepts

A **Board** is a local workspace for a repository. It has its own configuration, history, credentials, and MCP address. Connect a different coding agent to that address and it sees the same workspace. Board remembers the work you bring into it, not the private chat you had before connecting.

## Who does what?

You set direction and decide what lands. Your **coding agent** understands the conversation you’re having, delegates outcomes, answers questions, and reviews results.

Each **room** is an ongoing conversation with a **manager**. The manager chooses an approach, can enlist workers, and decides when a result is ready to hand back. A room can start with a question and later implement the answer. Give unrelated work its own room so it can progress independently.

A **worker** is a role defined in `board.yaml`. A **session** is a particular instance of that worker in one room. Two engineers in different rooms can share a role without sharing a conversation. Workers report to their manager. Your coding agent can read a worker’s history but directs the manager. Board gives every manager and worker a built-in instruction on how to brief, delegate, review and report; a role’s `role`, `instructions` and `skills` in `board.yaml` add to it.

## What should the next session know?

| Information                    | Where it belongs | Example                                                   |
| ------------------------------ | ---------------- | --------------------------------------------------------- |
| Context for this piece of work | Room             | What the manager measured and which approach you approved |
| A commitment to track          | Task             | Bring cold startup below two seconds                      |
| Knowledge useful elsewhere     | Page             | How to reproduce the cold-start benchmark                 |

A task doesn’t start work. Your coding agent tracks it, mentioning its ID in the briefs of any rooms involved. Only the coding agent changes tasks. Managers and workers can read them.

Pages are shared Markdown documents containing their current text. Everyone can read them. Only your coding agent writes them, including instructions and skills.

## What happens when you leave?

Closing a chat or quitting the terminal view has no effect on running work. Stopping the Board process pauses progress until the next start. Stopping a **room** cancels its manager and workers but keeps the room open.

Open and closed describe a room’s lifecycle. Working and idle describe its activity: a room is working while its manager or any of its workers is. An idle room may have finished, encountered an error, or asked for a decision. Read the manager’s answer before deciding what to do.

## What happens to the code?

A room’s **sandbox** is a separate clone and a microVM shared by its manager and workers. Board creates it on first use from a committed snapshot. The VM stops after five idle minutes; the clone remains. Reading a room doesn’t start a VM.

| Room state                   | Sandbox and history                                                                                      |
| ---------------------------- | -------------------------------------------------------------------------------------------------------- |
| Open                         | No expiry, even if idle.                                                                                 |
| Closed for less than 32 days | Work and VM stop. The clone stays available. Reopening or sending a message returns to the same room.    |
| Closed for 32 days           | The sandbox is removed. The history remains readable, but the room can’t reopen. Continue in a new room. |

Only time spent **continuously closed** counts. Reopen a room and the next close starts a new 32-day period.

**A room branch is inside the sandbox.** Closing doesn’t copy it into your repository. Use [explicit Git transfers](guides/reviewing-and-merging.md) to keep code beyond the sandbox’s lifetime.
