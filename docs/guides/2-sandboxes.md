# 2. Sandboxes

Each room works in its own sandbox: a clone of your repository on its own branch, `board/<board>/room-<n>`, and a microVM for its coding tools. The manager and its workers share it.

Your checkout stays as you left it, and rooms can't step on each other. Models, credentials and pages stay outside the VM, in the Board.

The room brings its sandbox up before its manager starts work: when it gets its first message, and when a later message wakes it after the VM stopped. Creating a room and sending a message return before the VM is ready. If startup fails, no model request runs and no tool runs: the room stays open, `view` and `room_read` show `sandbox failed` with the error, and nothing retries automatically. Fix the cause, reload the Board's configuration, and send a normal message to try again.

The VM stops after five idle minutes and when the room closes. The clone stays.

## Review the work

Ask your coding agent what changed. MCP `sandbox_diff` and explicit Files reads ask the room’s VM directly, on demand, and compare the room against its merge base with the default branch tip pinned at creation, including feature-branch commits and fresh uncommitted work. Older rooms keep their original comparison. If the VM is idle, the read starts it first and waits until it is ready; no server-side or persistent diff cache exists. Ordinary room reads, the overview, passive MCP reads and sidebar highlighting don’t start the VM.

In the terminal, explicitly opening an open room starts or reuses its VM in the background and watches the room’s changes inside the VM while that room remains selected across its conversation, Files and Changes views (including sidebar focus on that same room and worker-session detail). The watcher is attached before the first fresh diff. Once a snapshot succeeds, the room header shows `● Sandbox · +12 −3 · 2 files` (or `1 file`, or `· no changes` for an empty diff), and the Changes heading above the list and patch shows the same totals, with each changed file’s `+added −removed` on its row and in its patch header. Both consume one live state and revision; coalesced edits update them together. A first visit shows just `● Sandbox` until a snapshot arrives. Returning to a room immediately shows the last successful count kept for that TUI session, rendered exactly like a fresh count—no “last checked”, spinner or fake zero—while a fresh snapshot is taken; a failed stream keeps the last successful count if there is one, otherwise just `● Sandbox`, never `no changes` for unknown state. Only the last summary count is kept per room in memory, not file lists or patches across room switches.

Selecting a changed file reads only that file’s patch, never re-running the summary or clearing the list. A patch that is stale or obsolete is not shown as current. `Ctrl+R` in Files reads that view fresh; in Changes it forces a fresh snapshot without dropping the active watcher. A closed room’s conversation never starts a watcher; its explicit Changes view takes one fresh snapshot and ends, and lazy patch reads may still inspect the retained sandbox. Switching rooms, closing the room, disconnecting or quitting stops observation and releases any VM hold back to normal idle policy. The watcher runs inside the VM over pi-env; on the real virtiofs mount it polls at the shipped cadence (about two seconds by default) within a 10,000-directory budget, so very large ignored trees can delay or stop updates instead of silently showing stale data. Inspecting a closed room’s retained sandbox also starts its VM if needed, without reopening the room; the VM stops again after the idle timeout. An expired room’s sandbox can’t be read or recreated. Gaps go back to the same room.

## Land it

Nothing reaches your repository until you ask. When you're happy, ask your coding agent to export the room's work to a branch, such as `review/startup`. Board commits what's pending in the room and puts it on that local branch. It doesn't push.

Then merge it your usual way.

The export is refused if that branch is checked out, or has commits the room doesn't. Ask your coding agent to import that branch into the room first, or export to a new branch.

## Bring work in

Choose the starting branch when you open a room. To bring another branch into an existing room, or catch it up with `main`, ask your coding agent to import the branch. Board merges it in the sandbox without changing the room’s pinned comparison branch.

## When a room closes

Closing stops the room and its VM, and writes nothing to your repository. Export first whatever you want to keep.

The sandbox stays for 7 days after the room's last close, so you can reopen the room or export from it. Cleanup removes it once the close is older than 7 days; cleanup runs on Board startup and hourly, including for rooms closed before an upgrade. The room's history stays readable, but it cannot reopen after expiry. Open rooms keep their sandboxes.

[Next: Tasks](3-tasks.md)
