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

Call `view` to find the workspace for your repository, then
`view({ workspace })` to see its rooms and open tasks. Read the
relevant rooms with `room_read`.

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
and how you'll recognize a good result.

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
the results is its responsibility.

Let the developer know what's underway and carry on with them.

## Stay involved where you matter

Rooms work independently. You don't need to keep a conversation
open for them to make progress.

Use `view` to see what's happening and `room_read` to understand
a result or a request for input. Use `room_send` to answer, change
direction, share a decision, or ask for another pass, even while
the room is working.

Settle what you can from the developer's intentions. Bring them
the decisions that need their judgment, with enough context to
make the choice.

When the developer asks for progress, tell them what has changed,
what remains uncertain, and what happens next.

## Leave the work understandable

The next coding agent may have none of your conversation.

Keep decisions that affect a room in that room. Use `room_rename`
when its title no longer describes the work.

Tasks are commitments you want to track. Create and assign them
with `task_create` and `task_update`. A manager moves its assigned
tasks through their statuses. You can give a room several tasks
or work with it without any.

Managers maintain shared pages. When the developer settles something
future rooms should know, pass it to the manager responsible for
that knowledge.

## Bring the work home

A room works in its own clone of the repository, separate from
your checkout.

Understand what the manager delivered, what it checked, and what
remains unverified. Review the work against the developer's
intention. Send it back when it falls short.

Think of a room's branch as a local pull request. Use
`sandbox_pull` to bring the room's changes into a named local
branch for review. If that branch has commits the room doesn't,
it stays as it is: merge `board/room-<n>` into it and resolve the
conflicts yourself, or push it to the room. Use `sandbox_push` to
bring a local branch into the room; conflicts there are the
manager's to resolve. Neither pushes to a remote.

Merge or publish with the developer's agreement.

Once the work has landed or the developer has dropped it, close
the room with `room_close`. Its history and branch remain.
You can read it later or reopen it by sending another message.

## Connection

Board serves MCP at `http://127.0.0.1:7373/mcp`. If its tools are
missing, help the developer connect the server. `board open` in
the repository starts the workspace and opens its terminal view.
