# Board redesign — implementation brief

> The workspace is permanent. Conversations are temporary.

Build Board so a developer can delegate an outcome through their coding agent, close the terminal, and return tomorrow with a different agent. The new agent should see what happened, what needs a decision, and how to continue without replaying yesterday's conversation.

**One Board is one workspace.** Give it one independent process, one Pi Durable Harness, one repository and `board.yaml`, one storage and credential scope, and one stable local MCP URL. A developer can run many Boards. There is no central daemon.

## Start here

Read `AGENTS.md`, `CLAUDE.md`, `.pi/skills/blunt-code/SKILL.md`, and the relevant docs. Inspect the checkout and preserve uncommitted work. `docs/rooms-pivot-conversation.md` explains the motivation. This plan describes the target, not the current implementation. In particular, it replaces the shared server, oRPC, and room-assigned tasks described in older docs. Update those docs as part of the change.

**This is a clean rewrite, not a migration or a refactor.** Treat the old source, layouts, tests and Git history as references only. Nothing in the previous implementation has to survive for compatibility. Choose the simplest design that meets this brief. Keep a useful piece of code if it fits; otherwise replace or remove it. Do not maintain two implementations, compatibility shims, aliases, old storage readers, data migrations or legacy configuration support. Keep unrelated working-tree changes and the developer's actual installations, credentials, repositories and data untouched. Durability and recovery are requirements for data created by the new Board.

Use Bun. Follow the phased TODO below through completion, not just the first phase. Document the intended behavior before implementing it. Work independently; don't pause for approval between phases. Ask only for genuine blockers or decisions that risk user data. Respect the repository's approval rule for changes to marked TUI design decisions.

## Ownership and boundaries

```text
Developer ── CLI ── local process management
          └─ TUI ── private read-only streams ─┐
Coding agent ────── /mcp ─────────────────────┤
                                              Board
                                                ├─ Pi Durable Harness
                                                ├─ room managers and sessions
                                                └─ room clones and microVMs
```

- The developer owns direction, credentials, and what lands in the repository. The coding agent delegates, reviews, manages commitments, and explicitly transfers work.
- Each room's manager decides how to accomplish its outcome, who to involve, and when to report back. Agents report to their manager. Inspection never grants the coding agent direct control of subagents.
- The Board process alone opens its durable storage. Clients can disappear without interrupting work. Keep models, credentials, durable state and MCP connections outside the VM. Coding tools operate inside the room sandbox.
- MCP is the **only external interface for operating on work**. The CLI manages local Boards. The TUI observes. No application RPC router, oRPC packages, public REST API, generic job framework, or parallel event/state system.
- Use native Pi Durable conversations, entries, documents, submissions, task graph and watches. Call Board methods directly from MCP. Adapt only at a real boundary: tool arguments and replies, authorization, transport serialization, presentation. Don't wrap every Pi API.

## Pi Durable implementation notes

Reviewed against the published `@earendil-works/pi-durable` and `pi-ai` **1.10.0** types and Durable README. The rewrite targets **1.10.0**. Verify against the installed types and keep the related Pi packages aligned. Test recovery of pending work created by the new runtime, not compatibility with the previous product.

- **Recovery:** install the required extensions before calling `harness.resume()` on startup. Test recovery before any new client connects. Board shutdown preserves recoverable pending work. Room stop and close intentionally cancel execution, including background agents. Never let a late report restart cancelled work or reopen a closed room.
- **Background agents:** follow Durable's documented `22-subagent-background` pattern, not a foreground tool that waits for the child. Prefer native durable reporting tasks and stable `requestId`s over scanning `harness.inspect()` and rebuilding in-memory waiters. `notify` / `SubmissionSettled` can deliver settlement to a durable task. Multiple steers can share one final answer; deduplicate reports by answer identity. Test a crash between settlement and delivery.
- **Commits:** use `conversation.submit()` for ordinary input. For an existing conversation, `conversation.admit(tx, draft)` can commit an input with document changes. Admit once, before any table write; don't call Harness reads from inside a commit. Don't assume you can create a conversation then admit into it in the same transaction. Make first-message delivery recoverable across that boundary and test interruption there. Never put Git, VM or network side effects inside a storage commit.
- **Observation:** watches belong to the live Harness. Stop them on detach. Use `entries()` for older history, not the bounded watch window. Read-only storage access is not a subscription to the running process. Neither the task graph nor the Board document tracks every cost or file change. Use the relevant usage document and filesystem notifications. Keep native usage totals; don't add nested tool costs twice.
- **Reload:** the registry can replace an extension by name. That does not atomically reload all Board configuration or rewrite persisted conversation settings. Keep extension names stable and define which changes apply to existing sessions, new sessions, or only after restart.

## Developer commands

| Command                                                         | Behavior                                                                                                                                                                                             |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `board start <path> [--port N]`                                 | Require an explicit directory or YAML path. Resolve the Board name, validate configuration, prepare credentials and sandbox prerequisites, and start the background process. Print name and MCP URL. |
| `board stop <name>`                                             | Gracefully stop this Board, preserving its work and registration.                                                                                                                                    |
| `board restart <name>`                                          | Reinitialize this Board from its registered file, keeping its URL.                                                                                                                                   |
| `board reload <name>`                                           | Validate and apply `board.yaml` without unnecessarily interrupting work. Keep the old configuration on failure.                                                                                      |
| `board status [name]`                                           | Show one Board's details or all registered Boards, including stopped ones. Show name, state, path and port; include PID and MCP URL in details when applicable.                                      |
| `board stop --all`, `board restart --all`, `board reload --all` | Operate on running Boards only. Report results independently. Never infer `--all` from a missing name.                                                                                               |
| `board`                                                         | Open the read-only TUI. Attach directly if exactly one Board is running. If several are running, show a picker with names and repository paths. If none are running, show `board start <path>`.      |
| `board open <name>`                                             | Attach the TUI to that running Board only. Never start a stopped Board or silently choose another.                                                                                                   |
| `board login [name]`, `board logout [name]`                     | Select a registered Board when omitted, then a provider or external MCP service. Work even when the Board is stopped.                                                                                |
| `board update`, `board version`, `board --help`                 | Installation-level commands. Updating must preserve data and account for multiple running processes.                                                                                                 |
| `board serve <path>`                                            | Hidden foreground entry point used by the launcher.                                                                                                                                                  |

No separate workspace commands or CLI CRUD for rooms, tasks, pages or sandboxes.

### Board shutdown and recovery

- `board stop` (including `--all`) stops accepting new work and awaits `harness.close(context)` before process exit. Do not abort rooms or drain autonomous work to completion. Retain registration, storage and recoverable work.
- `board start` and `board restart` reopen storage, install the required capabilities and call `harness.resume()` without waiting for a client. Restart is close followed by start. Honor native replay policies: an interrupted unsafe tool may report interruption rather than run again. Never replay external side effects just to simulate resumption.
- No `board resume`, `--wait` or `--force`. Shutdown is not cancellation.

### Process and storage rules

- Keep machine-local registration under Board home, separate from repository configuration. Choose a clean layout isolated from legacy storage. Record each name's resolved config path and port; keep PID/lock, logs, credentials, Harness storage and clones isolated. Preserve development home and port isolation.
- Bind to loopback only. Allocate an available port on first start unless explicitly selected. Persist it; do not silently change an established URL if the port is occupied. `http://127.0.0.1:<port>/mcp` identifies the Board. No `workspace` or `board` argument in tools.
- Starting an already running Board from the same file returns its existing endpoint. Don't overwrite another registration, signal an unrelated process from a stale PID, or report success before the intended process is ready. A failure in one Board must not stop others.
- Reuse Bun process primitives and a per-Board lock. Use a local signal or similarly small private mechanism for reload. Distinguish a requested reload from successful application. Explain which changes need login or restart. Never partially apply invalid configuration.
- Keep existing host/origin protections. Protect local observation and management access; a port number is not authorization. Never expose credentials, arbitrary host paths or cross-Board storage.
- Start with fresh storage. Use isolated Board homes, credentials and scratch repositories for development and tests. Never reset a user's installation to make the rewrite work.

## External MCP contract

Core surface: **24 tools**. Three additional recommendations are separated below for confirmation. Signatures indicate intent, not a second schema to maintain. Keep MCP descriptions concise and actionable. Update `src` tool definitions, `skills/board/SKILL.md` and `README.md` together.

```text
view()

room_create(message, title?, images?)
room_rename(room, title)
room_send(room, message, images?, followUp?)
room_read(room, page?, limit?)
room_sessions(room)
room_session_read(room, session, page?, limit?)
room_stop(room)
room_continue(room)
room_close(room)
room_reopen(room)

task_list(status?)
task_read(task)
task_create(title, description?)
task_update(task, title?, description?, status?)
task_delete(task)

page_list(path?)
page_read(path, version?)
page_write(path, content, version?)
page_delete(path)
page_history(path)
page_search(query)

sandbox_pull(room, branch)
sandbox_push(room, branch)
```

**Recommended additions, not yet confirmed:** `room_list(state?: "open" | "closed" | "all")` for closed-room discovery, `sandbox_read(room, path?)` for read-only file or directory inspection, and `page_edit(path, oldText, newText, version?)` for targeted edits. Leave these out unless separately approved; do not block the rewrite on them. Include room activity, branch, diff and cost in `room_read` rather than adding `room_status`.

### Responsiveness and continuation

- `view()` is the entry point for a fresh agent. Show Board identity, open rooms, current activity, decisions or results needing attention, and outstanding tasks. Prefer manager reports and actual state over inferred workflow phases. Keep it short.
- Reads return current information immediately. Keep Pi Durable entry IDs and cursors internal to message reads; never require a caller to track message IDs. No MCP waits, subscriptions, required polling loops, or waiting for model responses.
- Acknowledge writes after persistence and delegation after durable admission. `room_create` must not leave an apparently successful room without its initial message. Use native submission semantics; don't await the run's final answer in the MCP request.
- For slow Git transfers or close cleanup, do not hold the agent waiting for execution. Persist responsibility before acknowledging deferred work; expose completion, conflicts or failure through existing room state/history. Never describe acceptance as completion. Avoid untracked promises and blindly replaying Git mutations after a crash.

## Board resources

### Rooms and sessions

A room is a durable conversation with exactly one manager. A required initial message delegates the outcome. The title is optional. Keep stable room numbers. A manager is addressed as `"manager"`; agent sessions have permanent, non-reused numbers within the room. Multiple sessions can use the same agent definition. No public `manager-3`, `engineer-1` or raw Pi conversation IDs.

- `room_send` uses Pi Durable's `whenBusy: "steer"` by default and `whenBusy: "followUp"` when `followUp: true`, matching `session_message`. Either starts a run if idle. Sending to a closed room reopens it and delivers the message in one call. No custom queue or stop-and-send mode.
- `room_stop(room)` cancels the open room's current manager run, background agents and outstanding execution reporters. Leave the room open and its history, tasks, branch and sandbox intact. An idle room is a no-op only if its agents and reporters are also idle. Do not close the Harness or affect another room. Acknowledge durable acceptance promptly; if cancellation is still running, do not claim it has finished.
- `room_continue(room)` attempts to continue the open manager conversation without inventing a user message. Use `manager.submit({ type: "continue" }, context)` and return on admission, not settlement. Honor `ConversationBusy` (no queued retry). Surface `nothing_to_answer` or subsequent failure through the room's read path. This is not scheduler recovery and does not resurrect cancelled subagents. Use `room_send` for fresh direction; use `room_reopen` before continuing a closed room.
- `room_reopen(room)` explicitly returns a closed room to the open list without sending a message, restarting stopped sessions or provisioning a sandbox. Preserve identity, history and work. Reopening an already open room is a no-op. Use the same reopen behavior for `room_send`.
- `room_sessions` shows the manager and agent sessions, activity, current work, model, thinking setting, context usage and cost when available.
- Keep lifecycle (`open`/`closed`) distinct from activity (`working`/`idle`). Idle is not completion. A manager can explicitly request a decision. Don't impose planning, review or approval phases.
- Stop and close share cancellation, not cleanup. In Pi Durable, `manager.abort(context, { background: true })` reaches only the manager's ownership tree, **including any background maintenance tasks it owns**. Use that cascade only if scoped safely. Otherwise explicitly cancel the relevant room conversations and reporters. Keep the cancellation driver, close cleanup and accepted Git transfers outside the abort target. Never let a stop cancel itself or an old cancellation kill newly admitted work. Respect native queued-input semantics; do not reissue cancelled requests. No persistent paused/stopping lifecycle, drain scheduler, `room_resume` or synthetic "continue" prompt.
- Closing stops sessions, preserves history and Git work, and releases resources when safe. It never completes tasks or merges work. Leave the clone intact and report the problem if preservation fails.
- Retain manager capabilities for session creation, messaging, listing, and requesting input. Deliver agent answers to the manager once, including after restart. Use Pi Durable recovery and identity mechanisms rather than duplicating execution state.

### Room and session reads

- **Neither `page` nor `limit` supplied:** `room_read({ room })` returns current room activity (including working agents and outstanding requests for input) and the latest final manager reply. `room_session_read({ room, session })` returns that session's activity and latest final answer. Never substitute the caller's last message, an internal report or partial output for an answer. Label an older reply as previous if newer work is underway. If there is no answer yet, say so and return immediately. A final reply ends a turn, not necessarily the work.
- **Either `page` or `limit` supplied:** return history, even for explicit `limit: 1`. Check argument presence before applying defaults. Page and limit are positive integers; omitted page defaults to 1, omitted limit to 1. Page 1 contains the newest items; page 2 the next older items. Display each page in chronological order and indicate whether older items remain. An out-of-range page returns an empty history immediately. New entries can shift page boundaries.
- `room_read` paginates the visible coding agent–manager exchange, not raw entries. `room_session_read` paginates the selected execution transcript including recorded messages, tool calls, results and reports. Filter before counting items. Never expose hidden reasoning or secrets.
- Use native `entries()` and internal cursors, stopping once the requested results and older-history indicator are known. No public message IDs, `before`, `after`, `images` read flag, additional message counters or duplicate history store. Images belong to the selected messages and are included automatically.

### Tasks

Tasks represent commitments, not Pi Durable execution tasks. Persist them in the Board state document.

```ts
interface Task {
  id: string;
  title: string;
  description: string;
  status: string;
  createdAt: number;
  updatedAt: number;
}
```

Keep stable IDs such as `t-12` and epoch timestamps. Use configured statuses with sensible defaults. No labels, priority, assignments, room links, dependencies, subtasks or transition engine. Multiple rooms can contribute by referring to the same task ID in ordinary messages. Only the coding agent creates, edits, changes status or deletes tasks. Managers and agents can read them. Remove obsolete assignment notifications, manager task mutations and UI assumptions.

### Pages

Pages are Board-wide Markdown knowledge addressed by path. Folders are implicit. Preserve page-based instructions and skills. Keep **one Pi Durable conversation per page, one entry per version**. Store content, author and timestamp once; use native entry identity for version references. No parallel version store.

- List paths, read latest or historical content, create/replace, search by text and list history. Check an optional expected version in the same commit as the write. On conflict, let the caller reread instead of silently overwriting.
- Everyone can read and search. Managers may write only within `manager.pages` scopes. Agents are read-only. The coding agent can write and delete. Enforce scopes in the implementation, not just in prompts.
- Use a non-destructive default: hide deleted pages from discovery, retain history, and treat a new write to that path as a new version. Document and test this behavior.

### Images in both directions

Support text and images between the coding agent and manager, and between the manager and room agents. No separate media service.

- Extend `room_create`, `room_send`, manager `session_create` and `session_message` with optional attachments. Submit native Pi `TextContent` and `ImageContent` blocks. Use Pi Durable's `fitImage`/image limits and tool-result fitting support. Report invalid, omitted or unsupported images honestly.
- Let participants forward recorded images by scoped entry/block references without reproducing base64 in model-generated arguments. Validate the reference belongs to an authorized conversation in this room. Never accept arbitrary host file reads.
- Native assistant text answers do not themselves carry image blocks. Provide a small explicit sharing capability for sandbox images or recorded tool images in agent reports and manager replies. Preserve ordinary text answers and durable delivery. Do not duplicate image bytes into overview state.
- `room_read` and `room_session_read` automatically return images belonging to each included message as native MCP image content alongside its text, in both default and history modes. Keep images with the right answer across internal entry-page boundaries. Show a useful placeholder in the TUI; inline rendering is not required.

### Sandbox and Git

Give each room an isolated clone on `board/room-<n>`, bind-mounted into its microVM. Start on demand, stop the VM after five idle minutes, and preserve work on the room branch before reclaiming a clone on close or after fourteen unused days. No separate sandbox IDs, administrative MCP tools or new Git abstraction.

- `sandbox_pull` brings a named repository branch into the sandbox. `sandbox_push` transfers room work to an explicitly named repository branch. Let Git enforce its constraints and report conflicts clearly. Never silently discard work or change the developer's checkout.
- Watch the host clone directly and distinguish files from directories. Include tracked and non-ignored untracked working files. Keep size, binary and symlink handling. Confine reads to the clone, including through parent directories. Never expose the VM root or unrelated host files.
- Reading or watching must not start a VM, create a clone, fetch, checkout or otherwise mutate Git. Report an unavailable clone clearly. Show branch and diff counts in room details, including uncommitted work when available.

## Live TUI without oRPC

Use two streams: **one overview stream and at most one selected detail stream**. Do not subscribe to every conversation. Pi Durable owns live state; a separate terminal process still needs a transport.

1. Combine native `watchDoc`, `watchTaskGraph`, configuration and sandbox changes. Emit lightweight overview snapshots for rooms, activity, tasks, pages, sandbox state, branch/diff and costs. Do not include full transcripts or file contents. Verify changes trigger refreshes, including usage and Git changes, rather than assuming unrelated state changes will wake the stream.
2. Follow only the selected manager, agent session, page, or sandbox path. Use native `conversation.watch()` for transcripts and pages and native filesystem watches for files and directories. Reuse bounded conversation views. Render the initial value immediately and update as it changes.
3. Use a small private read-only Bun streaming transport, for example newline-delimited JSON over loopback HTTP. Keep the client in `src/tui/` and the transport in `src/server/`. Preserve native values where serializable; verify real conversation views, partial frames, disconnects, backpressure, errors and cancellation. No custom event taxonomy or new general-purpose protocol.
4. Cancel the previous detail watch on selection change. Disconnecting stops observation only. Reconnect after a Board restart, restore valid selection, and keep the overview usable when one detail is unavailable.
5. Derive context percentage from latest reported usage and model limit; after compaction show unknown until fresh usage arrives. Read cumulative USD usage from native usage documents. Distinguish unknown cost from zero. Include manager and finished sessions in room totals without watching every transcript. Show effective model and thinking setting. Don't present usage as a per-token measurement.

## Source organization

Keep one Bun/TypeScript application. Organize by responsibility, not a fixed number of files.

```text
src/
  main.ts          executable entry
  board/           single Board runtime, state, pages, transcripts and watches
    agents/        manager and agent extensions, skills, external MCP tools
    sandbox/       clones, VMs, environment, Git and file observation
  server/          single-Board host, lifecycle lock and read-only streams
  mcp/             incoming MCP tools, schemas and agent-facing replies
  cli/             local registrations, process control, setup and images
    commands/      developer commands
  tui/             all terminal UI, including setup screens, theme and connection
    views/         rooms, sessions, sandbox, tasks, pages and navigation
  integrations/    credentials, models and outgoing MCP connections
  config.ts        board.yaml loading and validation
  paths.ts         local paths
  types.ts         genuinely shared Board types
```

Use one runtime class, not `Board` wrapping `Workspace`. The runtime must not import the TUI, CLI or incoming MCP handlers. Keep incoming MCP, outgoing MCP connections and the agent tool extension distinct. Avoid speculative abstractions, barrel files and unnecessary mapping layers. Remove `src/contract.ts`, the shared server registry implementation and all `@orpc/*` dependencies once their callers are replaced. Keep installation metadata separate from persistent Board state.

## Phased TODO — implementation checklist

Use this section as the handoff between sessions. Check off a task only after verifying it. At the end of each phase, record the check run and result next to **Verify**, plus any remaining blocker. Resume at the first unfinished item. Keep working through later independent tasks if a check needs credentials or a VM you don't have. Never mark an unrun test as passed.

### Phase 1 — Define the new application

- [x] Read the repository instructions, this plan and the installed Pi API definitions. Identify unrelated changes before editing.
- [x] Document the new process model, ownership rules, command surface and storage layout. Align `AGENTS.md`, `README.md`, the Board skill and relevant docs with the rewrite.
- [x] Establish the source boundaries below the single Bun entry point. Set up disposable Board homes, scratch repositories and a repeatable test harness. Remove obsolete architecture as each responsibility moves.
- [x] **Verify:** run a clean install and smoke-test the CLI entry point in an isolated development environment.
      Verified: `bun install`, `board start` on scratch repos in an isolated `BOARD_HOME`, and the compiled release binary starting a Board.

### Phase 2 — One independently running Board

- [x] Implement configuration, persistent local registration, stable port selection, process locking, startup readiness and graceful shutdown.
- [x] Open one Harness per process. Install extensions before resuming. Connect a Board-scoped MCP endpoint directly to the runtime, starting with `view`.
- [x] Implement start, stop, restart, reload, status, hidden serve and explicit bulk operations. Keep setup, provider login/logout and external MCP credentials scoped to the selected Board.
- [ ] **Verify:** start two Boards and call both endpoints. Test collisions, independent failure, invalid reload, credential isolation and stable URLs after restart.
      Verified: two Boards on 7373 and 7375 with their own storage and room #1 each; name clash refused; a taken port refused; a stale registration on another process's port neither reported running nor signalled it; invalid config, unknown model and renamed Board each kept the old configuration; URLs kept across restarts; beta's crash left alpha working. Not exercised: `board login`/`logout` (interactive), so logout isolation is untested.

### Phase 3 — Durable rooms and delegation

- [x] Implement room creation, admission of the initial message, steering, rename, close, explicit reopen and reopen by message. Keep manager and session identities room-local.
- [x] Implement background agent sessions, manager direction, requests for developer input and restart-safe answer delivery. Connect room lifecycle to sandbox cleanup in phase 5.
- [x] Implement `room_stop` and `room_continue` using the execution semantics above. Check actual Pi ownership for manager, child, reporter, transfer and cleanup tasks before choosing abort scope.
- [x] Implement all ten room tools, latest-answer and paginated history reads, `followUp` delivery, and a concise `view` for a returning agent.
- [x] **Verify:** disconnect immediately after delegation. Interrupt first-message delivery and report forwarding in separate tests. Reconnect and verify no lost or duplicate work.
      Verified with `BOARD_CRASH=room-created` (first message delivered once after restart) and `BOARD_CRASH=report-ready` (session answer delivered once); stateless MCP clients reconnect freely. `room_stop` with an idle manager and a busy session, and with a busy manager; `room_continue` after a stop, on an answered room, and refused on a closed one; steering, `followUp` while busy, and both read modes (no answer yet, newer message, `limit`, page-only, past the end).

### Phase 4 — Independent tasks and shared knowledge

- [x] Implement the five task tools with configured statuses, no room ownership and no manager mutations.
- [x] Implement the six page tools, version checks, history, search, deletion/recreation, instructions, skills and manager write scopes.
- [ ] **Verify:** have two rooms contribute to one task. Confirm a new room can use earlier knowledge. Test stale writes, permissions and history across restarts.
      Verified: stale page writes refused, delete and recreate with history, search, manager scope (`design/` refused, `notes/` saved), a skill page and an instructions page applied after `board reload`, and a new room answering from an earlier room's page, all across restarts. Not exercised: two rooms mentioning one task (tasks carry no room state to test beyond mentions).

### Phase 5 — Sandbox, Git and observation

- [x] Implement isolated room clones, on-demand VM execution, idle shutdown, safe reclamation and reopening. Keep secrets outside the VM.
- [x] Implement both Git tools with explicit branches, durable acceptance for deferred operations and visible outcomes. Finish close cleanup and failure handling.
- [x] Implement read-only host-side file and directory observation, branch and diff reporting. No VM startup or Git mutations from reads.
- [x] **Verify:** use scratch repositories to test transfers, conflicts, interrupted cleanup, uncommitted edits, idle browsing, path confinement and unchanged developer checkout.
      Verified: push creates a branch and refuses the checked-out one; pull merges in the VM; a conflicting pull leaves conflicts for the manager, who resolved them; `BOARD_CRASH=close-stopped` then restart saved uncommitted work on `board/room-1` once; paths outside the clone (`../`, absolute, `.git`) refused; the developer's checkout never changed. Found and fixed: host `git diff` rewrote the clone's index under the VM.

### Phase 6 — Images end to end

- [x] Support native multimodal input, scoped image forwarding and explicit image reports in both directions. Keep ordinary reads lightweight.
- [x] **Verify:** pass a reference from MCP to a manager to an agent, return a sandbox screenshot, and retrieve it via MCP. Test invalid images, unsupported models and unauthorized references.
      Verified: an image to a vision manager, forwarded by reference to a non-vision session (told so) and a vision one; an engineer's `share_image` of a generated PNG returned through the manager into `room_read` history as MCP image content. Invalid base64 reported and left out; another room's reference refused.

### Phase 7 — Read-only terminal

- [x] Implement the private overview and selected-detail streams, cancellation, reconnect and error handling. Keep all terminal presentation in `src/tui/`.
- [x] Implement `board`, the running Board picker and `board open <name>`. Render live rooms, sessions, metrics, tasks, pages, file trees and file contents.
- [ ] **Verify:** exercise the actual TUI with zero, one and several Boards. Switch sessions and files during updates, restart the observed Board, then close the terminal while work continues.
      Verified by rendering the real `App` against a live Board: sidebar, room conversation, Agents list, session transcript with model, context and cost, sandbox changes, a file diff, a page with its version, and reconnecting after `board restart`. `board` with no Board running says how to start one. Not exercised interactively: the picker with several Boards, and closing a real terminal during work.

### Phase 8 — Finish the rewrite and prove continuity

- [x] Finish update, version, help, development startup, installation and build scripts. Remove remaining obsolete code, dependencies, oRPC, old commands, dead tests and contradictory documentation. Replace lost behavioral coverage with tests of the new contract.
      Done: oRPC, the old server, CLI and TUI are gone; `bun dev` starts `board-dev.yaml` in the repo's `.board/` and asks for that Board's own sign-ins on its first start (per-Board credentials; without a terminal it stops and says which are missing). Not run: `board update`, which installs over the live binary. No unit tests, at the developer's request.
- [x] Compare CLI help and MCP tool discovery with this brief, `README.md` and `skills/board/SKILL.md`. Verify the 24 core tools on a running Board.
- [ ] Run every acceptance check below, including a fresh coding agent continuing work without the original chat. Record failures and untested behavior explicitly.
      Run, except: `board login`/`logout` and their isolation, the Board picker with several running, closing a real terminal during work, `board update`, MCP servers that need OAuth, and the 14-day sandbox sweep.
- [x] **Verify:** run formatting, type checking, Knip, tests and a production build. Summarize the delivered behavior and remaining limitations. Do not publish or install over the developer's live binary.
      Verified: `bun format:check`, `bun typecheck`, `bun knip` and `bun run build` pass. No unit tests, at the developer's request; behavior was verified through MCP, the CLI and the TUI instead.

## Acceptance checks

Use isolated Board homes, ports and scratch repositories. Never merge or push in the developer's working repository for tests.

- Start two Boards; confirm distinct stable URLs, credentials and storage. Connect an MCP client to each. The same room numbers must resolve independently. Verify a wrong origin, invalid path or stale registration cannot expose another Board or signal an unrelated process.
- Exercise `status`, named and bulk operations, repeated start, port collision, invalid reload, logout isolation and restart. Verify the other Board continues working. Check startup and shutdown failure messages.
- Through MCP, delegate work, disconnect, and reconnect with a fresh client. Verify fast durable acceptance, manager progress, history, session inspection, explicit reopening without a new message, reopening by sending a message, and recovery without duplicate reports. Test steering and follow-up while busy and idle. Verify both read tools with no answer yet, a user message newer than the last answer, `limit: 1`, page-only input, multiple pages, chronological order, older-history indication and immediate empty results past the end.
- Stop and restart a Board during background work. Prove pending work recovers before any client reconnects, without duplicate delivery. Separately call `room_stop` with an idle manager and busy child; verify background cancellation, unchanged room availability, preserved files, and isolation from sibling rooms and maintenance tasks. Check stop followed by fresh input, close cleanup, and restart after cancellation. Test `room_continue` on interrupted, busy, already answered and closed rooms; verify no fabricated prompt or automatic child retry.
- Create one task and have two rooms contribute without assignments. Verify only the coding agent changes its status. Write and revise a page; test history, stale writes, manager scopes, search and knowledge reuse from another room.
- Send a reference image to a manager, forward it to an agent, return a sandbox screenshot through the manager, and verify both default and paginated MCP reads include the right images without opting in. Check a non-vision model and a rejected attachment.
- Verify `board` with zero, one and multiple running Boards and `board open <name>` with a running, stopped or unknown name. Open the TUI during work. Observe partial output, tool activity, session switching, context, costs, page edits, live directory and file edits, and reconnect after restart. Close the TUI and verify execution continues. Inspect an idle clone without starting its VM.
- Check explicit pull/push directions, failure visibility, branch preservation on close, and unchanged developer checkout. Verify interrupted cleanup never loses work.
- Run `bun format:check`, `bun typecheck`, `bun knip` and relevant tests/build. Use `bun format` for formatting. Report what passed, what was observed, what remains untested and any decisions still requiring developer input.

**Done means a new coding agent can continue yesterday's work from Board itself, without the original terminal, conversation or agent.**
