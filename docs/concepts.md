# Concepts

A **Board** is one workspace for one repository: its `board.yaml`, one background process, its own sign-ins, and one MCP address. Any coding agent connected to that address sees the same workspace.

## Who does what

    you ↔ your coding agent ↔ room manager ↔ workers

- **You** set direction and decide what lands.
- **Your coding agent** understands what you want, hands off work, answers the manager's questions, reviews results, and lands them. It alone writes tasks and pages.
- **A room's manager** decides how to do the work, who to involve, and when the result is good enough to hand back.
- **Workers** do assignments in the room's sandbox and report to their manager. A worker is a role in `board.yaml`; a session is one instance of it in one room.

## Where things belong

| What                                   | Where | Example                                   |
| -------------------------------------- | ----- | ----------------------------------------- |
| The conversation about a piece of work | Room  | What the manager measured, what you chose |
| A commitment to keep track of          | Task  | Bring cold startup below two seconds      |
| Knowledge another room will need       | Page  | How to run the cold-start benchmark       |

Rooms and tasks are independent. A brief mentions a task's id when the room works toward it.

## What lasts how long

| Thing                     | Lifetime                                                                                                                                                                               |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Your chat                 | Yours. Board doesn't see it.                                                                                                                                                           |
| Room history              | Always readable.                                                                                                                                                                       |
| Open room and its sandbox | Until you close it.                                                                                                                                                                    |
| Closed room's sandbox     | Removed by cleanup once its last close is more than 7 days old.                                                                                                                        |
| A room's VM               | Stops after five idle minutes, and when the room closes. An open room explicitly viewed in the terminal holds its VM while selected, then normal idle policy resumes. The clone stays. |
| Tasks and pages           | Until your coding agent deletes them. Pages keep only their current text.                                                                                                              |

Closing your terminal or chat doesn't affect running work. Stopping the Board pauses it until the next start.

A room brings its sandbox up before its manager starts work. If startup fails, the room stays open and reports the error in `view` and `room_read`; a later normal message retries after you fix the cause and reload.

Reviewing a room’s files or changes happens in its VM, starting it first if it was idle. MCP `sandbox_diff` and explicit Files reads stay fresh on-demand, with nothing cached on the server or persisted. When you explicitly open an open room in the terminal, it watches that room’s changes inside the VM while the room stays selected across its conversation, Files and Changes views; the header and Changes list share one live state and revision, and selecting a file reads only its patch. Only the last summary count per room is kept in the TUI process for that session, never file lists or patches across room switches; leaving the room or quitting releases any VM hold back to the five-minute idle policy. Closed or unselected rooms have no watcher; a closed room’s explicit Changes view takes one fresh snapshot and ends, and its retained sandbox can still be inspected or patched, which wakes its VM without reopening the room. An expired room’s sandbox is removed and never recreated. Passive room reads, the overview and sidebar highlighting never start a VM.

A room is **open** or **closed**, and **working** or **idle**: working while its manager or any worker is. Idle isn't done: read the manager's latest answer.
