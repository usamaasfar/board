---

name: board
description: Hand work to rooms on a board, a local workspace where AI managers run teams of agents in sandboxes, through board's MCP tools, and keep working with the developer meanwhile. Use whenever the developer asks to build, fix or change something in a repo with a board.yaml, to hand work off or run it in the background, or asks what the board, a room or its agents are doing. Triggers include "put a room on it", "hand this off", "what's the board doing", "continue the work".
---

# board

A board gives you rooms. Each room has its own manager, who runs a team of agents in the room's sandbox (a clone of
the repo on `board/room-<n>`) until the outcome you gave it is done. You keep working with the developer meanwhile.
The rooms remember everything, so any session, yours or the next one, picks up where the last left off.

```
developer <-> you <-> room manager <-> agents
```

You talk to managers, never to agents. The developer only watches, in `board open`.

## Connect

Board serves MCP on `http://127.0.0.1:7373/mcp`. If its tools are missing, ask the developer to add it to your MCP
config and run `board open` in the repo (it signs in to the models and starts the server).

## Start from the board

A new session is a continuation. Call `view` to see the workspaces, then `view({ workspace })` for its rooms (what
each is on, working or waiting, its last word) and open tasks. `room_read` a room to catch up on it.

## Hand work to a room

`room_create({ workspace, message, title? })` opens `#n` with a manager. Give it a short title or let the first line
of the brief be its title. Use `room_rename({ workspace, room, title })` if the outcome changes; the room number,
history and sandbox branch stay the same. The manager gets the message as its brief:

- the outcome and why it matters;
- what you already know: files, the approach if you have one, dead ends;
- what done is, as checks it can run;
- what it may decide alone, and what to bring back to you;
- what's out of scope.

How the work gets done is the manager's call: one agent or several, reviews, splitting. Tell the developer in one
line ("#4 is on the login redirect") and go on with them.

Several independent outcomes are several rooms; they run at once. Related work goes to the room that has the context.

## Follow and answer

- `room_read({ workspace, room })` shows the newest messages: yours, the agents' final answers to the manager, and
  the manager's answers to you. `after: "10m"` shows only what's new; `before: "1d"` pages back. It says whether the
  manager or an agent is working, the room is idle, or the manager explicitly needs your input.
- `room_send` answers a question, changes the plan, says go ahead or stop. It reaches the manager at once, even
  mid-run.
- Check your rooms between turns with `view({ workspace })`. When the developer is away and you're waiting on a room,
  poll `room_read` with `after`.

## Tasks

Tasks track the work across rooms. `task_create` (with `room` to hand it over), `task_update` (title, description,
status, another room, or `room: 0` to take it off its room), `task_delete`. A room's manager moves its tasks' status as the work goes; it hears when
you give it a task, change it or take it away. You can queue several tasks on a busy room: its manager takes them on.

## Landing

Reading a room does not move Git work. Use `sandbox_pull({ workspace, room, branch })` to commit pending sandbox work
(including new files) and create or fast-forward the local branch you name. Review that branch before merging or opening
a PR with the developer's agreement. Use `sandbox_push({ workspace, room, branch })` to merge a named local branch
into the sandbox. A successful merge reports the sandbox branch, resulting commit, and changed-file summary to you and the manager. Conflicts stay in the sandbox for the room to resolve. Neither tool pushes to a remote.

Once a room's work has landed, or the developer drops it, `room_close` it: its manager and agents stop, its work goes
to `board/room-<n>`, its sandbox goes, and it leaves `view`. `room_read` still reads it; `room_send` opens it again,
in a fresh sandbox from its branch.
