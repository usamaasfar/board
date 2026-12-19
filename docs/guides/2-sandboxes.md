# 2. Sandboxes

Each room works in its own sandbox: a clone of your repository on its own branch, `board/<board>/room-<n>`, and a microVM for its coding tools. The manager and its workers share it.

Your checkout stays as you left it, and rooms can't step on each other. Models, credentials and pages stay outside the VM, in the Board.

The room brings its sandbox up before its manager starts work: when it gets its first message, and when a later message wakes it after the VM stopped. Creating a room and sending a message return before the VM is ready. If startup fails, no model request runs and no tool runs: the room stays open, `view` and `room_read` show `sandbox failed` with the error, and nothing retries automatically. Fix the cause, reload the Board's configuration, and send a normal message to try again.

The VM stops after five idle minutes and when the room closes. The clone stays.

## Review the work

Ask your coding agent what changed. `sandbox_diff` and the terminal’s sandbox views ask the room’s VM directly, on demand, and work out its changes against the starting commit, including committed and fresh uncommitted work. If the VM is idle, the read starts it first and waits until it’s ready; nothing is cached, so a read can’t be stale. Ordinary room reads don’t start the VM.

The terminal shows `Starting sandbox…` while an idle VM boots for a file or changes view, then the content or the error. `Ctrl+R` reads the open view again. Inspecting a closed room’s retained sandbox also starts its VM if needed, without reopening the room; the VM stops again after five idle minutes. An expired room’s sandbox can’t be read or recreated. Gaps go back to the same room.

## Land it

Nothing reaches your repository until you ask. When you're happy, ask your coding agent to export the room's work to a branch, such as `review/startup`. Board commits what's pending in the room and puts it on that local branch. It doesn't push.

Then merge it your usual way.

The export is refused if that branch is checked out, or has commits the room doesn't. Ask your coding agent to import that branch into the room first, or export to a new branch.

## Bring work in

A room starts from your local default branch. To give it another branch, or catch it up with `main`, ask your coding agent to import the branch into the room. Board merges it in the sandbox.

## When a room closes

Closing stops the room and its VM, and writes nothing to your repository. Export first whatever you want to keep.

The sandbox stays for 32 days after the room closes, so you can reopen the room or export from it. After that it's removed. The room's history stays readable.

[Next: Tasks](3-tasks.md)
