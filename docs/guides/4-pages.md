# 4. Pages

Pages are what your agents should know: decisions, how-tos, conventions. They're shared Markdown documents in the Board, addressed by path, such as `benchmarks/cold-start`. They're not a wiki; they're the Board's memory for the agents doing the work.

Managers and workers read pages by default. [Role grants](../configuration.md#page-access) can limit reads and let roles write specific paths. Only your coding agent can delete pages.

## Keep what another room will need

When a room learns something future rooms should know, ask your coding agent to write it down. Keep the knowledge, not the progress: how to run the cold-start benchmark and why, not who's running it today.

Paths use lowercase letters, digits and dashes, joined by `/`. A page holds only its current text.

## Three ways a page is used

- **Reference:** your coding agent mentions the page in a brief, and the room reads it.
- **Instructions:** list the page in a participant's `instructions` in `board.yaml`. It's read on every request.
- **Skill:** a page under `skills/`, listed by name in a participant's `skills`. It's loaded only when relevant.

```yaml
manager:
  instructions: [instructions/manager]
workers:
  engineer:
    skills: [testing]
```

A skill page starts with a short description:

```markdown
---

name: testing
description: Run the test suite and report failures.
---

Run `npm test`. For a single file, `npm test -- <path>`. Report each failure
with its test name and the first error line.
```

These skills are for the Board's team. The [Board skill](../../skills/board/SKILL.md) is for your own coding agent.

A page used as instructions or a skill shapes every room that uses it, so grant write access to those paths only to roles you trust to direct the readers. Never put secrets in pages.

[Configuration](../configuration.md#manager-and-workers) · [Back to docs](../README.md)
