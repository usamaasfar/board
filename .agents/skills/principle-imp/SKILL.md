---

name: principle-imp
description: Design a feature or improvement by understanding how the system fits together before deciding what to add, replace, or remove.
---

# Make the change fit

Start with what someone needs to do, not the feature as requested.
Break down how the system works today: which parts do the work, what
each part assumes, and where the new behavior would belong.

If the change fits, use what's already there. If it needs a parallel
path or makes every caller work around the same limitation, ask what's
missing or in the wrong place. How would you design this part if the
new need had existed from the start?

Keep the constraints that still matter. Don't keep a design just because
it's already written, and don't rewrite one just because you'd write
it differently. Propose the smallest change that fits the system.
If that means replacing a part, say why and what can go away.

## Direct change or design change?

**Direct change.** If the part that owns the behavior can support the
new need with what it already has, change that part. For example, if the
TUI needs to show when a session started and already receives that time,
render it there. Don't add another way to get it.

**Design change.** If a new consumer needs a capability that only the
first consumer can access, ask where it belongs. For example, if live
session state only reaches the TUI and integrations need to react to it,
have the session runtime emit state changes. The TUI renders them;
integrations turn relevant changes into events. Replace the TUI-only
path instead of adding a second tracker or making integrations read the TUI.

These examples illustrate how to choose the size of a change. They aren't
requirements to copy. Agree on the design before building, then verify
that a caller can do the work the change was meant to make possible.
