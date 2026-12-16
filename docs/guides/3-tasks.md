# 3. Tasks

Tasks are your Board's own short list of what you've committed to: `t-1`, `t-2`, and so on. They're not an issue tracker. They help you, your coding agent, and the next session see what's still open.

## Rooms and tasks are separate

A room doesn't need a task, and a task doesn't need a room. Start a room for a quick question; write a task for something you'll get to next week.

When a room works toward a task, your coding agent mentions the task's id in the brief. That's the whole link. Two rooms can work toward the same task.

## Who changes them

Only your coding agent creates, edits, moves and deletes tasks. Managers and workers read them.

Ask your coding agent to track something, move it along as work lands, and mark it done. Finished tasks stay on the list as a record; delete only what shouldn't have been there.

## Statuses

By default tasks are `todo`, `working`, `done` or `canceled`. Set your own in `board.yaml`:

```yaml
statuses:
  todo: { kind: todo, description: Not started. }
  working: { kind: working, description: A room is on it. }
  review: { kind: working, description: Waiting for me. }
  done: { kind: completed, description: Landed. }
```

New tasks start in the first status. See [configuration](../configuration.md#task-statuses).

[Next: Pages](4-pages.md)
