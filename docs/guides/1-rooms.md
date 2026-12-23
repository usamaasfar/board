# 1. Rooms

A room is where work happens. You ask your coding agent to hand something off, and it opens a room. The room's manager plans the work, brings in workers, and answers when there's something to say.

## Hand off work

Tell your coding agent what you want, the way you'd tell a colleague. It writes the brief:

> Startup went from 2s to 8s after the last release. We suspect config loading but haven't measured it. Find where the time goes and recommend a fix. Don't change code yet.

A good brief has the outcome, what you already know, what's off limits, and how you'll judge the result. The room can't see your chat, so include any decisions and context it needs in the brief.

By default, the room starts from your local default branch, with any staged, unstaged and non-ignored untracked work if that branch is checked out. Ask your coding agent to name a local branch for a clean start at its tip, or a remote branch such as `origin/feature` for a fresh fetch by Board. A failed fetch opens no room. Once admitted, the room brings up its sandbox and runs its manager without making your coding agent wait.

## Check on it

Ask your coding agent where things stand. It reads the room: whether it's working or idle, and the manager's latest answer.

Idle doesn't mean done. The answer may be a result, a question, or a decision for you.

## Steer it

Talk to the room through your coding agent:

- **Change course:** a new message reaches the manager right away.
- **After the current answer:** ask for it as a follow-up.
- **Stop:** the room stops working but stays open. A message starts it again.

## Run many at once

Give unrelated work its own room. Each has its own [sandbox](2-sandboxes.md), so rooms run side by side without getting in each other's way. Take a follow-up to the room that already understands the problem.

## Come back later

Close your terminal whenever you like. The rooms keep going. In a new session, ask your coding agent where you left off: it reads the Board and tells you.

When a room's work is done, or you drop it, ask your coding agent to close it. You can reopen it until cleanup removes its sandbox, once its last close is more than 7 days old.

[Next: Sandboxes](2-sandboxes.md)
