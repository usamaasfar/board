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

Once the work is accepted and the developer agrees, call `sandbox_export` with `{"room":3,"branch":"review/startup"}`. It commits pending changes and creates or fast-forwards the local branch, which must not be checked out. The call queues the transfer; check `room_read` history for its report. An existing branch alone doesn’t prove success.

Verify the branch tip and its diff against the intended base, and run relevant checks on that revision in a separate worktree if needed. Make sure it matches what was accepted. For independent review of a specific revision, give the reviewer its commit ID and ensure their room has the code.

## 3. Handle changes on the repository side

If `main` has advanced, ask the coding agent to call `sandbox_import` with `{"room":3,"branch":"main"}`. This merges local `main` into the room without committing pending room changes or fetching from a remote.

If an export is refused because the review branch has commits the room lacks, import **that branch** or choose a fresh review branch. On a merge conflict, import attempts to abort the merge rather than leaving it in progress. Check the report and the room’s Git state; reconcile the branches and rerun checks before retrying.

## 4. Land or retain the result

Merge the reviewed revision through your normal workflow. Publishing or opening a pull request is a separate decision. Update any task to reflect what actually landed.

**Closing a room is not a backup.** Export work worth keeping before closing. If you forgot, you can still export from a closed room during its 32-day retention period. Reopen it to continue working. After expiry, only the history remains in Board; start a new room from code you preserved elsewhere.
