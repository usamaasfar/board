# Build project knowledge

Use a page when knowing something today should change how another room works tomorrow. Keep progress in tasks and room history, where it’s already recorded.

## Turn a finding into a reusable procedure

After a startup investigation, have your coding agent ask the manager for the procedure and save it as `benchmarks/cold-start`. A useful page names the environment, the exact measurement command, what counts as a cold run, and why the team chose that method. Include the baseline revision so a future reader can reproduce it.

Use lowercase letters, digits, and hyphens in each path segment. Start each segment with a letter or digit and separate segments with `/`. Folders are implicit. A page is stored in Board, not as a Markdown file in Git. Markdown links stay ordinary Markdown.

## Update without overwriting newer edits

Your coding agent updates an existing page in three steps:

1. Find it with `page_search` or `page_list`.
2. Read it with `page_read` and keep the returned edit token.
3. Send the complete revised Markdown to `page_write` with that token. If the page has changed since the read, reread it and reconcile the changes.

Pages retain only their current text; deleting a page removes it. Writing the same path again creates a new page. Never put secrets in pages.

## Decide when a page should be read

- **Reference:** mention `benchmarks/cold-start` in a brief when it matters.
- **Instruction:** configure `instructions: [instructions/manager]` for guidance that belongs on every request.
- **Skill:** configure `skills: [benchmark]` for a procedure a participant should load only when relevant.

For the skill, create `skills/benchmark` with Markdown like this:

```markdown
---

name: benchmark
description: Measure cold startup and compare two revisions.
---

Read benchmarks/cold-start first. Report both revisions, the environment,
and the individual timings alongside the median.
```

The frontmatter needs a description. If present, the name must match the skill. Pages below the skill path can hold supporting material. These workspace skills are separate from the [Board skill for your coding agent](../../skills/board/SKILL.md).

Only your coding agent writes pages. Managers and workers read them. A page used as instructions or a skill can shape future requests, so review what you write there.

[Manager and worker configuration](../configuration.md#manager-and-workers) · [Page tools](../mcp.md#pages)
