# Review and merge room work

The room’s branch lives inside its clone. A manager can commit there without changing your repository. Your coding agent uses two MCP tools to move code explicitly:

```text
room sandbox  ── sandbox_push ──▶  local repository branch
room sandbox  ◀── sandbox_pull ──  local repository branch
```

Neither tool publishes to a remote. The following example assumes room 3, base `main`, and a new local review branch.

## 1. Agree on a review point

Read the manager’s answer. Ask what changed, which checks ran, and what remains uncertain. Let edits finish first: a push commits pending sandbox changes and can include files the manager hasn’t reviewed yet.

Ask your coding agent to call `sandbox_push` with:

```json
{ "room": 3, "branch": "review/startup" }
```

The target must not be checked out. Board creates it or fast-forwards it. If the tool reports a pending transfer, check `room_read` with a history limit for the final outcome. An existing branch alone doesn’t prove the latest transfer succeeded.

## 2. Review a specific commit

From your project repository:

```sh
git rev-parse review/startup
git log --oneline main..review/startup
git diff --stat main...review/startup
git diff main...review/startup
```

Use the actual base branch for your project. Run the relevant checks on the reviewed commit, using a separate worktree if your checkout is busy. For independent review, give another room the commit ID and have it pull the review branch. Check that it’s reviewing the intended revision.

If the result falls short, send concrete feedback to the original manager. Push again and review the new tip before merging.

## 3. Handle changes on the repository side

If `main` has advanced, ask the coding agent to call `sandbox_pull` with `{"room":3,"branch":"main"}`. This commits pending sandbox work and merges local `main` into the room. It doesn’t fetch from a remote.

If a push is refused because the review branch has commits the room lacks, pull **that branch** into the room or choose a fresh review branch. A conflicting pull returns a tool error and leaves conflicts in the room for the manager. Verify the resolution and rerun checks before pushing again.

## 4. Land or retain the result

Merge the reviewed revision through your normal workflow. Publishing or opening a pull request is a separate decision. Update any task to reflect what actually landed.

**Closing a room is not a backup.** Push work worth keeping before closing. If you forgot, you can still push from a closed room during its 32-day retention period. Reopen it to make changes or pull a branch. After expiry, only the history remains in Board; start a new room from code you preserved elsewhere.
