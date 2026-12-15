# Review and merge room work

The room’s branch lives inside its clone. A manager can commit there without changing your repository. Your coding agent uses two MCP tools to move code explicitly:

```text
room sandbox  ── sandbox_export ──▶  local repository branch
room sandbox  ◀── sandbox_import ──  local repository branch
```

Neither tool publishes to a remote. The following example assumes room 3, base `main`, and a new local review branch.

## 1. Review the reported changes

Read the manager’s answer and ask what changed, which checks ran, and what remains uncertain. Call `sandbox_diff` with `{"room":3}` for the complete summary, then with `{"room":3,"path":"src/example.ts"}` for a file’s full patch. This reads the last VM report against the room’s base, including committed and uncommitted changes, without starting the VM or writing a branch. Check the report age and allow for work continuing after the report.

If the result falls short, send concrete feedback to the manager and review again.

## 2. Transfer accepted work

Once the work is accepted and the developer agrees, export it with `sandbox_export` with `{"room":3,"branch":"review/startup"}`. It commits pending changes and creates or fast-forwards the local branch, which must not be checked out. If the transfer is pending, check `room_read` history for the outcome; an existing branch alone doesn’t prove success.

Verify the branch tip and its diff against the intended base, and run relevant checks on that revision in a separate worktree if needed. Make sure it matches what was accepted. For independent review of a specific revision, give the reviewer its commit ID and ensure their room has the code.

## 3. Handle changes on the repository side

If `main` has advanced, ask the coding agent to call `sandbox_import` with `{"room":3,"branch":"main"}`. This import commits pending sandbox work and merges local `main` into the room. It doesn’t fetch from a remote.

If a push is refused because the review branch has commits the room lacks, pull **that branch** into the room or choose a fresh review branch. A conflicting pull returns a tool error and leaves conflicts in the room for the manager. Verify the resolution and rerun checks before pushing again.

## 4. Land or retain the result

Merge the reviewed revision through your normal workflow. Publishing or opening a pull request is a separate decision. Update any task to reflect what actually landed.

**Closing a room is not a backup.** Push work worth keeping before closing. If you forgot, you can still push from a closed room during its 32-day retention period. Reopen it to make changes or pull a branch. After expiry, only the history remains in Board; start a new room from code you preserved elsewhere.
