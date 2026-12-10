---

name: blunt-code
description: How board's code handles edge cases. Bluntly, with few guards, leaning on the tools underneath. Use when designing or changing a board command, tool or server operation, especially when tempted to add a refusal, a check or a special case.
---

# Blunt code

Board's commands and tools do one obvious thing and let the layer underneath (git, Pi Durable, microsandbox) refuse
what it refuses. The manager checks before it acts; the code doesn't try to protect it from every mistake.

## Why

- **Agents read our behavior from our output.** Every guard is a rule an agent must learn, and an error it must
  explain to itself. One plain action with one plain result is easier to use right than five cases.
- **Guards rot.** Each refusal is code, a doc line, a skill line and a test, kept in step forever. Most guard a
  situation the manager would have checked anyway.
- **The tools underneath already guard.** Git refuses to update a checked-out branch, refuses a merge that conflicts
  in a bare update, and leaves conflict markers in a worktree. Pi Durable aborts runs cleanly. Repeating their checks
  in board adds code and disagrees with them at the edges.
- **The manager is in charge.** It reads, then acts. "Is the session still working?" is its question to ask
  (`board session list`), not every command's to refuse.

## How

- **Do the obvious thing.** `sandbox delete` stops the sessions in it, then deletes it. `task assign` sends the event,
  also when the session is already on the task.
- **Don't refuse for activity.** No "still working", "already assigned", "not idle". Stop or overwrite, and say so in
  the output.
- **Let git, Pi Durable and the VM fail.** Pass their message through. Don't pre-check what they check.
- **Leave conflicts where they can be fixed.** A `sandbox push` conflict stays in the sandbox's files for its
  sessions; board doesn't abort and roll back.
- **Refuse only what can't mean anything:** an unknown id, a malformed path, a status that doesn't exist, a mention
  of a session that isn't in the thread. Those are typos, and the message says what's valid.
- **Keep the data safe, not the workflow.** Lose nothing silently: commit pending work before moving it, never
  replace a branch's commits, never touch the user's worktree. That's the line; everything above it is the manager's.
- **Say what happened.** One line: what changed, and what it affected (`Stopped frontender-1. Deleted sb-4.`).

## Before adding a check, ask

1. Would the manager have looked first? Then don't.
2. Does git, Pi Durable or microsandbox already refuse it? Then let it.
3. Can anything be lost for good without it? Only then add it, and keep it to one line of output.
