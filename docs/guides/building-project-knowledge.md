# Build project knowledge

Use a page when knowing something today should change how another room works tomorrow. Keep progress in tasks and room history, where it’s already recorded.

## Turn a finding into a reusable procedure

After a startup investigation, ask the manager to write `benchmarks/cold-start`. A useful page names the environment, the exact measurement command, what counts as a cold run, and why the team chose that method. Include the baseline revision so a future reader can reproduce it.

Use lowercase letters, digits, and hyphens in each path segment. Start each segment with a letter or digit and separate segments with `/`. Folders are implicit. A page is stored in Board, not as a Markdown file in Git. Normal Markdown links remain Markdown. The old `[[path]]` syntax is no longer a Board reference; stored text is unchanged.

## Update without overwriting another room

1. Use `page_search` or `page_list` to find an existing page.
2. Read it with `page_read`. Keep the returned version.
3. Send the complete revised Markdown to `page_write` with that version. If another writer got there first, reread and reconcile the changes.
4. To recover an earlier decision, inspect `page_history` and read the relevant version. Restore by writing the desired text as a new version.

Deleting a page hides it from discovery, not from history. Writing the same path again continues its history. Never put secrets in pages.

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

Managers can write any page, including instructions and skills. Workers read pages but don’t write them. Review instruction and skill changes through page history.

[Manager and worker configuration](../configuration.md#manager-and-workers) · [Page tools](../mcp.md#pages)
