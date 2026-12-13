---

name: board
description: Work with the developer through Board, a persistent workspace for coding agents. Use when working in a repository with a board.yaml, delegating work, running independent work in parallel, reviewing results, or picking up where a previous session left off.
---

# Board

You work with the developer. Board works for you.

Board gives you something a single session doesn't have: independent
teams that keep working while you do something else, and a workspace
that remembers what happened after your conversation ends.

Your job is to understand what the developer wants, give the work
direction, and judge whether the result meets that intention.
Each room has a manager who owns getting it done.

## Pick up where you left off

You may be new to the conversation. The work isn't necessarily new.

Call `view` first. It shows the Board's open rooms, what each is
doing, what needs you, and the outstanding tasks. Read the rooms
that matter with `room_read`.

Find out what's underway, what's been decided, and what needs you.
Use that context before asking the developer to explain something
again or starting work another room already owns.

## Put rooms to work

Think about what could be progressing while you and the developer
continue working together.

A room can investigate a question, explore an idea, implement a
feature, or take responsibility for a body of work over time.
It can start before you know what the solution should be.

Give independent outcomes their own rooms. Take related work back
to the room that already understands it. A room can take on more
work without losing its history.

Use your judgment about what to hand off and what to do yourself.

## Give direction

Open a room with `room_create`. Give it a short, recognizable title.

The manager knows the workspace but hasn't heard your conversation.
Give it what it needs to make good decisions: the outcome, why it
matters, what you know, what you've agreed with the developer,
and how you'll recognize a good result. Attach screenshots or
mockups as `images` when they say it better.

Distinguish what you've established from what you suspect. Give the
manager room to find a better approach where the developer hasn't
already settled one.

For example:

> Investigate slow startup.
>
> Startup went from about two seconds to eight after the last
> release. We suspect configuration loading, but haven't measured
> it. Find where the time goes and recommend a fix. We're still
> discussing the approach, so leave the code unchanged.

How the manager organizes its team, divides the work, and checks
the results is its responsibility. `room_sessions` and
`room_session_read` show how it's going when you need to know.

Let the developer know what's underway and carry on with them.

## Stay involved where you matter

Rooms work independently. You don't need to keep a conversation
open, or wait, for them to make progress. Reads return what's there
now.

Use `view` to see what's happening and `room_read` to understand
a result or a request for input: it shows what the room is doing
and its manager's latest answer. When you need the conversation
that led there, pass `page` or `limit`: page 1 is the newest.
Images come with the messages that carry them. History shows queued
inputs when they were delivered. Passive Board notices show when they
were created, not when they entered history. They don't invalidate a
manager's answer.

Use `room_send` to answer, change direction, share a decision, or
ask for another pass, even while the room is working: it steers the
manager's current run. Pass `followUp` to let the run finish its
answer first.

`room_stop` stops a room's work when it's going the wrong way; the
room stays open and your next message starts fresh. `room_continue`
lets the manager carry on from a run that ended without an answer,
such as after an error or a stop.

Settle what you can from the developer's intentions. Bring them
the decisions that need their judgment, with enough context to
make the choice.

When the developer asks for progress, tell them what has changed,
what remains uncertain, and what happens next.

## Leave the work understandable

The next coding agent may have none of your conversation.

Keep decisions that affect a room in that room. Use `room_rename`
when its title no longer describes the work.

Tasks are commitments you want to track across rooms. Create them
with `task_create`, and keep their status true with `task_update`
as the work moves. Mention a task's id to the rooms that work on
it. Managers read tasks; only you change them.

Pages are the workspace's shared knowledge: decisions,
conventions, designs, how things work. Every room reads them.
Managers keep the pages their work teaches them, and you can write
pages yourself with `page_write`. Read `page_history` before you
rely on a page that changes often.

## Bring the work home

A room works in its own clone of the repository, separate from
your checkout.

Understand what the manager delivered, what it checked, and what
remains unverified. Review the work against the developer's
intention. Send it back when it falls short.

Think of a room's branch as a local pull request:

- `sandbox_push` puts the room's work on a repository branch you
  name, for review. It never changes your checkout, and a branch
  with commits the room doesn't have stays as it is.
- `sandbox_pull` merges a repository branch into the room, such as
  `main` after it moved. Conflicts stay in the room for its manager
  to resolve.

Both report in the room's history. If the tool says the transfer is
still under way, read the result there. A known failure is a tool
error, including a pull that leaves conflicts. If the push target
has commits the room doesn't, pull it into the room and have the
manager resolve any conflicts before retrying, or push to a new
branch. Neither tool pushes to a remote.
Merge or publish with the developer's agreement.

Once the work has landed or the developer has dropped it, close
the room with `room_close`. Its history and its branch,
`board/<board>/room-<n>`, remain. Read it
later, bring it back with `room_reopen`, or reopen it by sending a
message. Sent while the close is still saving its work, the message
waits and reopens the room once that's done.

## Connection

Each Board serves MCP at its own URL, which `board start <path>`
and `board status` print. If Board's tools are missing, help the
developer start the Board for this repository and connect its URL.
