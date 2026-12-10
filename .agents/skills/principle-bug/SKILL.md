---

name: principle-bug
description: Diagnose why behavior differs from expectations and fix the cause instead of patching around it.
---

# Fix why it happens

Start with what was expected and why. Don't assume either the expectation
or the current behavior is right. Trace what produced the behavior and
what led the caller to expect something else. If the system led them to
expect the wrong thing, that may be the bug. If the system made a promise
it shouldn't keep, propose changing it rather than quietly breaking it.

Keep the constraints, not necessarily the code. Would you build this part
the same way today? Before adding a condition, fallback, or instruction,
ask what you could delete or replace so it isn't needed.

## Direct fix or design fix?

**Direct fix.** If the expectation is right and the design can meet it,
fix the part that gets it wrong. For example, an export allows up to 100
rows, but the guard rejects exactly 100. The limit is right; the
comparison is wrong. Fix the comparison and check the boundary.

**Design fix.** If the design can't keep the promise, rethink who owns
the behavior or what the system can promise. For example, an email says
“Canceled” but still goes out. The button updates a local record, but the
delivery service controls whether the email can still be stopped. Base
the result on what delivery can actually do; another check in the button
handler can't make that promise true.

These examples illustrate how to choose a fix; they aren't recipes.
Propose any change in scope before building. Verify the intended behavior
against the case that exposed the mismatch.
