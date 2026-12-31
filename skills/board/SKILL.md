---
name: board
description: Use Board over MCP to resume work across sessions, delegate independent outcomes to room managers, track commitments, share project knowledge, and review changes in isolated branches. Use when the developer mentions Board, a room, or work in a repository with board.yaml.
---

# Board

You work with the developer. Each room's manager works for you. Understand what the developer wants, decide what to delegate, resolve questions, and judge what comes back. The manager chooses an approach, briefs its workers, and checks their work.

A room can keep working after this conversation ends. Leave the next coding agent enough context to make a decision without asking the developer to reconstruct the session.

## Start with the workspace

Call `view`. Look for work already in progress and commitments still open. Read the relevant rooms with `room_read` before starting another.

If Board's tools are missing, use `board status` to find the right URL. If the repository has no Board yet, follow [setup](https://raw.githubusercontent.com/usamaasfar/board/main/docs/setup.md) with the developer. Each endpoint selects one Board.

When asked “Where did we leave off?”, lead with what changed, what still needs a decision, and the next useful action. Distinguish what the manager reported from what you've verified.

## Delegate an outcome

Resolve “the room” from the latest discussion, not an older plan. Before sending a follow-up, use `room_read` (with recent history if needed) to check the intended room's current scope. If two rooms are plausible or the request shifts ownership, confirm the room number and scope with the developer. When moving work, tell both rooms what each owns so they don't duplicate it. Open a separate room for independent work; keep quick, local decisions with you.

### Choose and verify the starting point

Each room works in an isolated clone on its own branch and in its own microVM. `room_create` pins the starting commit at admission, using the repository configured for this Board (`cwd`), not necessarily the worktree you are in.

- **Omit `branch`:** Board uses the local default branch named by `origin/HEAD`, or `main` then `master` if that ref is absent. If the default is checked out in Board's repository, the room also gets its staged, unstaged and non-ignored untracked working files as uncommitted work, not a copy of the index. A different checkout contributes no working files.
- **Name a local branch:** Board uses its committed tip only, even if that branch is checked out and dirty. Neither local path fetches.
- **Name a configured remote branch** (e.g. `origin/feature`): Board fetches and pins it before opening the room; no separate fetch is needed. A missing branch or failed fetch opens no room, even if a tracking ref exists. If the name is ambiguous with a local branch, Board refuses it.

For a normal clean start from the latest shared default, check the configured repository's branch, status and intended upstream before `room_create`. On the clean local default checkout, run `git pull --ff-only` and confirm the local tip equals the refreshed upstream (for example, `main` equals `origin/main`). Fetching alone doesn't update the local commit Board pins. If work would be disturbed, the pull fails, or the tips still differ, stop and ask before opening a room; don't stash or reset. For an intentional dirty snapshot, confirm which edits should come along and omit `branch` with that default checked out; don't clean it up just to open a room.

After admission, use `room_read` to check `start` against the intended commit before relying on the room's work. `compare` is the local default tip pinned at admission even for explicit starts; it is not necessarily the start or the current landing base. Use `sandbox_import` only for an explicit merge into an existing room.

### Brief the manager

The manager can't see this conversation. Give it a recognizable title and a brief it can act on without another exchange:

- State the outcome and why it matters. Include relevant task IDs, page paths, files, revisions and repro evidence. Mark suspicions as such.
- Pass on decisions already made, what must stay unchanged, and any constraints on verification or publication. Leave the plan and staffing to the manager.
- Give concrete acceptance criteria: the cases to demonstrate, the checks to run, and the evidence you need back. Ask for the exact resulting branch and commit (and any pending changes), checks actually run and their results, review findings if needed, and any unverified cases or decisions still open.

For example:

```text
room_create({
  title: "Slow startup",
  message: "Startup went from 2s to 8s after the release. We suspect config loading but haven't measured it. Find where the time goes, show the measurements and recommend a fix. Leave the code unchanged until we agree on the approach."
})
```

An acknowledgement means the room received the assignment, not that the work succeeded. Tell the developer what's underway and continue useful work. Don't hold the conversation open in a polling loop.

Board brings a room's sandbox up before its manager starts work; `room_create` and `room_send` return without waiting for the VM. A `room_send` with `files` is the exception: it waits for the upload and delivery (see [Share files with a room](#share-files-with-a-room)). If sandbox startup fails, no model request runs and nothing retries automatically. `view` and `room_read` show `sandbox failed` with the error. Tell the developer what failed, fix the configuration if asked, reload the Board, then send the room a normal message to retry. Messages sent while the sandbox is starting wait and are delivered once it's ready.

## Read the result before deciding what to do

Use the least detail that answers your question. These examples assume room 3; use the identifiers Board returns, including worker ids from `room_read`.

| Question                                             | Call                                                  |
| ---------------------------------------------------- | ----------------------------------------------------- |
| What is happening and what did the manager last say? | `room_read({ room: 3 })`                              |
| Wait for all listed rooms to settle                  | `room_wait({ rooms: [3, 4], timeout: 900 })`          |
| What did we ask for, and what changed since?         | `room_read({ room: 3, limit: 6 })`                    |
| What came before that?                               | `room_read({ room: 3, limit: 6, page: "<cursor>" })`  |
| What did a worker conclude?                          | `room_read({ room: 3, worker: "1-coder", limit: 6 })` |

A default read shows the room's starting commit, its pinned comparison branch for new rooms, its activity, its sandbox state, the manager's current queue, and its latest final answer. A room is working while its manager or any of its workers is; a room whose sandbox is starting or failed is not working yet. If the sandbox failed, report the error and what needs fixing. An earlier answer may predate the latest request. Check the room's activity and whether the answer asks for a decision before calling work complete.

Current reads (`page` absent) can include a separate `Queue:` block for the selected manager or worker, showing each queued message's text, sender, and `[steer]` or `[followUp]` mode. A newest-exchange read with `worker` shows that worker's queue before its exchange; otherwise the manager's queue. Pending items still waiting for the sandbox say what they wait for: `waiting for sandbox startup`, `sandbox running; waiting to be delivered`, or `waiting for sandbox retry`. Queue entries are listed in stored order, not guaranteed delivery order: with steer and follow-up mixed, a later steer can be delivered before an earlier follow-up, which stays listed as queued until it actually runs, so don't infer delivery order from the mixed queue's order. Queued items on an idle or closed/reopened room are not in-flight work: kept items such as worker answers or transfer notices wait for the next message (or reopen plus a message).

Passing `worker`, `page` or `limit` switches to history, newest first. Even `limit: 1` can return your own message instead of the manager's answer. When there's more, the read ends with `Earlier: page <cursor>`; pass that cursor as `page` to go further back. Paged history (`page` supplied) has no current queue. `room_read` never starts a VM.

`room_wait({ rooms, timeout })` waits for all listed rooms to settle (timeout in seconds, up to 900). It is read-only: it never starts a VM, sends messages, or changes room state. A room settles with its manager's latest final answer verbatim when no work, pending startup, or worker report is left; it also settles when its startup or run fails, it is stopped without an answer, or it is closed or expired. Pending startup stays pending at timeout. Stopped or closed work without an answer is reported as such when the Board records the stopped run, never as success just because the room is idle; a stop or close that withdraws a message before any run starts can leave no record of that message, so an earlier answer may be indistinguishable from the latest one — check `room_read` when that matters. Workers' answers are never returned as room answers. Settled results are retained; at timeout the result lists what settled and which rooms remain pending and why. Set your MCP client timeout above the wait timeout (for the 900 s maximum, 910–930 s in Pi's per-server `timeout` setting, which is in seconds); a client timeout cancels the wait without changing any room.

### Watch a room without blocking

Use foreground `room_wait` when the developer asks you to wait. Otherwise, prefer client-native background MCP if it returns control without waiting. In Pi, use `bg_run` without `wake_on` to run `bun '/absolute/path/room-wait.ts' http://127.0.0.1:<port>/mcp 900 3`. Use this Board’s configured URL and a developer-approved local copy of `scripts/room-wait.ts`. Installing the skill does not install the helper; ask if a reviewed copy is not available.

Keep working without polling. When the job completes, read that job’s private result file and report what Board returned. Pending is not done, a settled outcome can be a failure, and an observation error is not a room failure. Cancelling the watch does not stop the room. Pi does not resume watches after exit; check Board and start a fresh watch if needed.

## Give direction without taking over

- **Change course now:** `room_send({ room: 3, message: "Measure a cold start with an empty cache too." })` steers a busy manager or starts an idle one.
- **Wait for the current answer first:** add `followUp: true` to the send. The follow-up stays in the room's current queue until delivered; your tool call doesn't wait for the answer.
- **Stop the work:** `room_stop` cancels the manager and its background work without closing the room. If it says stopping, check that it settled before starting fresh work.
- **Resume after a stop or interruption:** `room_send` the manager to carry on. Stopped workers stay idle until the manager messages them again.

Answer the manager yourself when the developer's intent already settles the question. Otherwise, bring the developer the choice, the trade-off, and your recommendation. Send the decision back to the room that needs it.

## Share files with a room

- **Send files with a message:** `room_send({ room: 3, message: "Here is the failing screenshot.", files: [{ filename: "shot.png", data: "<strict base64>" }] })`. Up to 8 files and 2 MiB decoded in all (2 MiB per file); filenames are bare, at most 128 bytes, with no `/`, `\`, control characters or leading dot; `data` is strict base64. Files land in the room's sandbox at `/var/lib/board/` (outside Git, never exported or imported; kept until the room expires), collisions rename to `name-2.ext`, and the message lists their sandbox paths. `files: []` is a plain text send.
- **File sends wait:** the call returns only after upload and delivery. Any failure (validation, startup, placement) is a tool error and nothing is admitted, queued or recorded. If the room is stopped or closed while files are uploading, the send is not admitted (a closed room stays closed) and the error says nothing was sent. A cold file send can outlast the client's 30 s request timeout while still delivering: call `room_read` before resending.
- **Read files back:** `sandbox_read({ room: 3, path: "/var/lib/board/shot.png" })` reads one file as text up to 1 MiB (NUL bytes refuse as binary) or an image content block for png/jpg/jpeg/gif/webp up to 2 MiB. Only absolute paths under `/work/` or `/var/lib/board/` are accepted. Missing files, directories, symlinks, paths resolving outside their root, and oversize files are clear errors. It uses the same VM lifecycle as `sandbox_diff`: idle sandboxes start, a closed room's retained sandbox wakes without reopening the room, closing or expired rooms refuse, and an expired sandbox is never recreated. Managers and workers can open the same `/var/lib/board/...` paths with their own file tools; the reply never gives you a host path.
- **Send a folder as an attachment:** `room_send` files are the only ingress path. There is no server-side tree upload or extraction. Archive on the host first, e.g. `tar -czf folder.tar.gz -C parent folder`, then attach the archive with `room_send` or `bun '/absolute/path/sandbox-copy.ts' [--timeout SECONDS] upload [--message TEXT] http://127.0.0.1:<port>/mcp ROOM folder.tar.gz`. The archive itself must be ≤2 MiB decoded (`room_send` limit; gzip may help text, not images), with at most 8 files and 2 MiB per send; filenames are bare, ≤128 bytes, no `/`, `\`, control characters or leading dot. `room_send` wakes/reopens the room and waits for upload, renaming collisions (`folder-2.tar.gz`), so read the actual delivered path from the appended `Files (sandbox paths)` block or helper output. The server never auto-extracts; ask the manager/worker to extract into a fresh target with `mkdir -p /var/lib/board/<newdir> && tar -xzf /var/lib/board/<actual>.tar.gz -C /var/lib/board/<newdir>` (no server no-overwrite enforcement inside the archive).
- **Download a file or tree:** `sandbox_download({ room: 3, path: "/var/lib/board/notes.txt" })` returns one JSON text: for a regular file `{"kind":"file","path","size","sha256","data"}` (up to 8 MiB), and for a directory `{"kind":"tree","path","files":[{"path":"rel","size","sha256","data"}]}` made by walking recursively inside the VM. A tree skips `.git` and never returns empty directories, refuses symlinks/special files anywhere naming the path, and is bounded to at most 512 returned files, 8 MiB total raw, 4096 visited non-`.git` entries, relative paths ≤1024 bytes and 256 KiB total, depth 32, and 255-byte segments with no conflicts. It is read-only and uses `sandbox_read`'s VM lifecycle (closed retained sandboxes may wake without reopening; closing/expired/removed refuse). **Direct download output is small-only:** model-facing clients truncate tool results over about 20 KiB, so use the helper for real transfers.
- **Copy files with the helper:** ask for a developer-approved local copy of `scripts/sandbox-copy.ts` and run `bun '/absolute/path/sandbox-copy.ts' [--timeout SECONDS] upload [--message TEXT] http://127.0.0.1:<port>/mcp ROOM LOCAL_FILE [NAME]` or `... download http://127.0.0.1:<port>/mcp ROOM REMOTE_PATH LOCAL_DEST`. Upload accepts one regular local file only (≤2 MiB decoded, bare attachment name ≤128 bytes no `/`, `\`, control characters or leading dot; default basename or optional NAME; default message `Attached <name>`) and sends it through `room_send`, printing the server's actual result and delivered path(s) after any collision rename. Directories are refused; use the host tar workflow above. Download makes one `sandbox_download` call and writes a remote file to the exact `LOCAL_DEST` path or a remote tree's files into the `LOCAL_DEST` directory (an existing destination for a remote file is refused, currently after downloading its manifest; existing tree destination directories are allowed without overwriting, collisions are preflighted, and only directories needed for files are created). It validates manifests/hashes/paths/base64, bounds each request timeout (default 120 s, at most 3600 s; SIGINT/SIGTERM abort), lstat-checks local path components, refuses existing symlinks and collisions, publishes each local file complete via hidden 0600 temp + fsync + no-clobber hard link, and is client-side, not a sandbox against another local process concurrently replacing destination directories. Trees are non-atomic: on failure, files already published remain complete, with no rollback or overwrite.
- **Node.js requirement:** only `sandbox_download` needs Node.js in the sandbox image, checked on each download call inside the VM shell wrapper (`command -v node`) before any read or mutation; it is not checked at Board start, room/VM creation, or for other tools. An image without Node works normally until `sandbox_download` is called, then fails clearly before any read or mutation; the shipped `node:24` image provides it and installing the skill does not install the helper.

## Keep commitments and knowledge distinct

**Rooms hold the working conversation.** Give decisions to the manager, not just to this chat. Use `room_rename` when the title no longer describes the work.

**Tasks track promises.** They're the Board's own short list, not an issue tracker. `task_list` lists tasks newest first, optionally filtered by status; `task_search` finds them by words. Check both before creating one. Use `task_create` for work worth tracking beyond the current exchange. A room doesn't need a task, and a task doesn't need a room: mention the task id in each relevant brief, and that's the link. Only you change tasks. Use `task_update` with a configured status that reflects reality. Mark finished work complete rather than deleting it. Reserve `task_delete` for commitments that should be removed.

**Pages keep what another room will need.** They're the Board's memory for its agents, not a wiki. Find prior decisions with `page_search` or list them all with `page_list`. Read the page before editing. Use `page_write` with the full Markdown `content` and the opaque edit token from `page_read` when replacing an existing page. On conflict, reread and reconcile. Pages keep only their current text; `page_delete` removes the page.

Managers and workers read pages but don’t write them. When a room finds something future rooms need, write it yourself where they can discover it. For example, save the cold-start benchmark procedure and why it matters, not a running log of who's measuring it.

## Review and land the work

1. Read the original brief and the manager's latest answer. Skim `sandbox_diff({ room: 3 })` and any patches needed to understand the scope (`sandbox_diff({ room: 3, path: "src/example.ts" })`). New rooms compare against the merge base with the pinned default tip, so the diff can include feature-branch commits and uncommitted files, not just work done for this brief. Each call is fresh and can start the VM, even for a closed room with a retained sandbox; an expired sandbox can't be read.
2. Before export, check that the room has settled and that the handback covers the acceptance criteria and identifies the candidate revision, pending changes, checks and results, and remaining gaps. If it needs detailed review or more verification, ask the same room's manager to arrange it on the exact candidate and report the evidence. Keep the conversation moving and use the [background room watch](#watch-a-room-without-blocking) if useful; don't do that review or rerun checks yourself. Use the report to decide whether to accept the work.
3. Once work is accepted and the developer agrees to land it, use `sandbox_export({ room: 3, branch: "review/startup" })` to commit any pending room work and create or fast-forward a local branch that isn't checked out. This doesn't publish. The acknowledgement only queues the transfer: check its Git outcome in recent room history before acting or retrying.
4. Before landing, verify the exported branch tip and diff against the intended landing base, not just the room's pinned comparison. Confirm the export matches what was reviewed, including any pending changes it committed. If the export branch has commits the room lacks, import that branch with `sandbox_import` or choose a new export branch. On a merge conflict, import attempts to abort; ask the room to check its Git state before retrying. If the candidate changed or the landing base calls for fresh checks, send that back to the manager before landing.
5. Merge or publish only with the developer's agreement. Update related tasks based on what actually landed.

### Watch a published room PR

After publishing, record the PR URL and published head OID alongside the room ID and exact reviewed/exported room commit. Start `bun '/absolute/path/pr-watch.ts' 'https://github.com/OWNER/REPO/pull/17' --timeout 1800` in a client background job, using authenticated `gh` and a developer-approved local copy. The helper only observes the PR; it never closes the room.

On `MERGED`, recheck the PR identity and verify that both the reported and current PR heads match the recorded published head. Confirm the room is idle at the recorded export revision with no pending or unpublished work, including uncommitted and untracked changes. Only then close it with `room_close`. If the PR closed unmerged, the head changed, there is new work, the check is inconclusive, or the watch timed out/failed, leave the room open and report why.

Use `room_close` once the work has landed and any PR-watch checks above pass, or when the developer explicitly drops the work. Closing writes nothing to the repo: export first whatever is worth keeping. The room remains readable by number. Until cleanup removes its sandbox, use `room_reopen` to make it available without starting work, or send a message to reopen and continue; if the close is still running, delivery follows it. Cleanup removes the sandbox once the last close is more than 7 days old. Once removed, the room can't open again: open a new room, and `sandbox_import` the branch you exported.
