# Board — modular redesign

## The assignment

This is a new engineering assignment on `board-redesign`, starting from `c2cbd76a`. The functional rewrite is finished. Design and implement the internals as you would if you were writing Board today, knowing what the product needs to do. Deliver working code, not another proposal.

**The product is specified. The implementation is yours.** No existing source layout, class, method, import path, internal API or implementation pattern is sacred. Replace, move or delete freely. Change all consumers in the same pass. No compatibility aliases, legacy readers, fallback implementations, migration framework, transitional wrappers or workarounds for code you can replace. Equally, don't rewrite a good module just to leave a mark.

The outcome: someone changing how a room answers a message, how a task is updated or how a page is read can find the owner, understand its dependencies, change the behavior once and see how callers use it. They shouldn't need to understand the whole application first.

- Read `AGENTS.md`, `CLAUDE.md` and `.pi/skills/blunt-code/SKILL.md`. Inspect the actual checkout and Git status before editing. Respect unrelated changes.
- `plan.md` records the previous assignment. Leave it intact. Consult it for product semantics and verification evidence, not architecture or a checklist to rerun. Use this file to track the new work.
- No new features, product redesign, dependency upgrades or release work. No automated tests, fixtures, test infrastructure, CI changes or coverage work in this assignment. We will use Board first and write tests in a later assignment. **Do verify the implementation manually.**
- Freedom to replace code is not permission to discard data. Do not reset a real Board, change installed binaries, touch personal sign-ins, modify unrelated repositories or operate on a developer's running Boards. Use isolated disposable resources. If a change would put real work at risk, stop before the destructive step.

## Design standard

Write small, direct, idiomatic TypeScript. Prefer code a maintainer can follow from the call site to the effect without a tour of the architecture. Use Bun and the existing libraries directly. Let Pi Durable own durability and scheduling, Git own Git semantics, the VM own isolation and the MCP SDK own protocol handling.

1. **One owner for each decision.** Keep related policy, data and operations together. A consumer should not reconstruct a result from display text, storage internals or another consumer's logic. Put a rule at the lowest level that knows enough to decide it. Keep presentation with the audience it serves.
2. **Make dependencies visible.** Pass real values or capabilities. Keep construction at the composition point. A small parser shouldn't need a Board; an ordinary task operation shouldn't need credentials, a VM or a server. Don't replace one giant class with several classes that all take the whole original class or an equally large context object.
3. **Choose the simplest construct that fits.** A plain function for a calculation, transformation or operation with explicit inputs. A factory when creating a configured value, binding a useful closure, building an SDK extension or managing construction is the work. A class when an instance owns meaningful identity, mutable state, invariants or a resource lifecycle. A named async constructor such as `Board.open` is natural for owned resources. Don't use classes as namespaces, factories that just rename constructors, or interfaces that merely copy a class. Don't force uniformity across unrelated capabilities.
4. **Keep types close.** Infer local types; name meaningful concepts at boundaries. Use native Pi identities and SDK types. Narrow at actual input boundaries. Avoid `any`, double assertions, speculative optionality, non-null assertions and type gymnastics. Simplify the shape before fighting the compiler. If a library genuinely requires a cast, isolate it at that boundary and explain why it is sound.
5. **Earn every abstraction.** Prefer a direct call over a forwarding layer. No internal framework, generic repository/service hierarchy, dependency container, event bus, global service locator, barrel re-export maze or extra packages. No file-per-function quota, line limits or symmetry for its own sake. Avoid both duplicated policy and generic abstractions for superficially similar code.
6. **Finish the replacement.** Remove dead paths, unused exports, temporary indirection, obsolete checks, debug hooks, stale comments and redundant helpers. Keep errors actionable; don't catch merely to rethrow or hide failures. Comments explain non-obvious constraints, especially ownership, ordering and recovery. No change narratives, placeholder TODOs or commentary that restates the code.

## Target ownership

Keep one application. `src/main.ts` is the only file directly under `src/`. **Follow the ownership boundaries; the filenames below are recommendations.** This is a complete example of where the current responsibilities could land, not a list of files to generate. Work through one capability and its callers at a time. Don't scaffold the tree first.

```text
src/
  main.ts                     CLI entry point only
  board/
    board.ts                  assemble, open, reload and close one Board
    state.ts                  persisted Board document and identities
    tasks.ts                  commitments and status rules
    pages.ts                  durable versions, writes, deletion and search
    overview.ts               derive activity, usage, room and session summaries
    observation.ts            watch lifetimes, invalidation and snapshots
    format.ts                 text shared by internal and external agent tools
    rooms/
      rooms.ts                lifecycle, input admission and recovery
      sessions.ts             create, address and brief room agents
      reporter.ts             background ownership and answer delivery
      history.ts              visible exchange, latest answer and pagination
      images.ts               fit, resolve and share authorized images
    agents/
      manager.ts              manager instructions and delegation tools
      tools.ts                workspace tools available to room participants
      skills.ts               page-backed skills and instructions
      mcp.ts                  expose approved outgoing connections to agents
    sandbox/
      sandboxes.ts            clone and VM ownership, idle shutdown and reclaim
      environment.ts          execution environment inside the VM
      operations.ts           durable transfers and close cleanup
      files.ts                read-only clone inspection and file watches
      git.ts                  Git operations
  config/
    config.ts                 board.yaml schema, validation and loading
    paths.ts                  installation paths and endpoint locations
  integrations/
    auth.ts                   credentials and sign-in
    models.ts                 model discovery and resolution
    mcp.ts                    outgoing MCP clients
  mcp/
    server.ts                 incoming SDK handler, registration and errors
    view.ts                   coding agent's workspace summary
    tasks.ts                  task tools
    pages.ts                  page tools
    sandbox.ts                transfer tools
    rooms/
      create.ts               initial delegation
      send.ts                 steering and follow-up
      read.ts                 room response and attachments
      sessions.ts             list and inspect sessions
      lifecycle.ts            rename, stop, continue, close and reopen
  server/
    serve.ts                  process lifetime, readiness and HTTP routing
    streams.ts                private read-only observation transport
  cli/
    index.ts                  Citty command assembly
    boards.ts                 local registrations and process management
    setup.ts                  setup workflow, not terminal rendering
    images.ts                 sandbox image preparation
    version.ts                installed version information
    commands/
      login.ts                login and logout
      open.ts                 open a Board or choose one
      serve.ts                lazy server launch
      start.ts
      status.ts
      stop.ts                 stop, restart and reload
      update.ts
      version.ts
  tui/
    index.ts                  attach and detach the terminal
    app.ts                    navigation, selection and active detail
    connection.ts             stream client and reconnect
    frame.ts
    screen.ts
    style.ts
    text.ts
    theme.ts
    views/
      list.ts
      pages.ts
      rooms.ts
      sandbox.ts
      sidebar.ts
      tasks.ts
  shared/
    overview.ts               read-only overview, room and session shapes
    pages.ts                  page paths, metadata and hierarchy
    sandbox.ts                file and diff representations
    tasks.ts                  task and status representations
    transcript.ts             shared message interpretation
```

Prefer fewer modules if the split would just pass arguments through. For example, keep create and send together if they share a small input boundary. Split reading from sending when a change to how answers are presented would otherwise touch admission logic. Never create an empty module, duplicate a definition or introduce a new service just to match this tree.

### Dependency rules

- No circular runtime imports. Compose dependencies at the point that owns their lifetime. A lower-level module must not reach back into the composition root to find its dependencies. A deferred callback required by an SDK is not a reason to expose the entire mutable runtime.
- The runtime does not import the CLI, TUI, server or incoming MCP tools. The server composes a Board and its interfaces. MCP calls Board directly. The CLI lazily loads the server for `serve` and opens the TUI. The TUI uses private streams, not runtime instances or storage. Keep runtime-only imports out of the lightweight CLI/TUI paths.
- Keep external MCP connections, agent extensions exposing connected tools, and Board's own incoming MCP endpoint distinct. Name them according to their role.
- Delete the global `src/types.ts`. Move definitions to their owners. Config definitions belong with config, persisted state with the runtime, view shapes with the shared observations they describe. Don't copy types just to separate directories. Shared code must not depend on application implementations or open resources. No new global `types`, `utils`, `common` or `helpers` drawer.
- Distinguish shared page paths, metadata and hierarchy from durable page operations; shared transcript interpretation from input construction, persistence and history queries. Don't drag the Harness or server into a view for a display helper. Keep a single file when a capability is small; create a directory when several cohesive files belong together.

## Work through the actual ownership problems

The following observations refer to the starting commit. Resolve the underlying problems, not just the filenames. Work in coherent passes, update callers as you go and keep the application usable. Check off a pass only after reviewing the result.

### 1. Establish boundaries

- [x] Trace a command from CLI to process, a coding agent's `room_send` and `room_read`, a subagent's answer back to the manager, and a TUI detail subscription through detach. Identify who owns each resource, write, decision and cleanup. Inspect imports and the installed package declarations where behavior is uncertain. Don't spend the assignment writing an analysis document.
- [x] Move root-level files to their owners, eliminate the global type collection and resolve ambiguous duplicate names. Update real callers, not re-exports. Check for runtime import cycles, particularly extensions or sandbox tasks importing the Board that constructs them.

### 2. Make the runtime composable

- [x] Replace the many unrelated responsibilities of `src/board/board.ts` with focused capabilities. Leave Board responsible for assembling one runtime, readiness, configuration replacement and orderly shutdown. Separate opening external resources from operations that merely use them. Avoid a mirror method on Board for every extracted operation. Avoid moving the same oversized implementation to `runtime.ts`.
- [x] Give tasks one owner for identity, status rules, reads and mutations. Keep tasks independent of rooms. Keep durable page access, history and expected-version writes together. Share task and page semantics between MCP and agent tools without routing one interface through the other.
- [x] Put room lifecycle and first-input recovery together. Keep session creation, background anchors, reporters, answer delivery and image resolution easy to trace. Make each durable operation's transaction boundary visible at its owner. Don't decompose one commit into a series of independently committed calls.
- [x] Put visible history, final-answer selection, filtering, pagination and attachment association under clear ownership. Today `history`, `roomMessages`, `latestAnswer`, `said`, `src/transcript.ts` and MCP session entry formatting divide this work. The runtime decides what belongs to an answer or transcript item; MCP decides how to present it. Don't invent another persisted transcript or generic query engine.
- [x] Give live room/session summaries, activity, usage and overview derivation a clear owner. Share those decisions between an individual room read and the overview without building the entire overview for one room. Separate snapshot calculation from subscription lifetime where useful. Keep watches cancellable, bounded and tied to their actual consumers.
- [x] Inspect the late-bound Board lookup in `Board.open`, the runtime imports from durable task definitions and the `crashPoint` calls. Remove obsolete fault-injection code and avoid initialization cycles. If Pi requires deferred access during registration, make readiness and invocation order explicit rather than hiding an uninitialized instance behind a cast. Don't remove actual recovery logic. Verify that reloads do not leave closures using stale config, models or clients.

### 3. Make interfaces thin and coherent

- [x] Replace the single `src/mcp/tools.ts` registration block with focused capability modules and a small assembly point. Give complex tools such as room reading their own module when useful. Group closely related simple actions. Keep each schema, description, handler and response close together. Preserve a single place for shared protocol behavior, readiness and error mapping; use the SDK directly. Revisit the generic registration wrapper and `as never` casts before carrying them forward.
- [x] Remove cases such as `taskCard(task).split("\n")[0]` and room headers parsed back into summaries. Define the short representation once and build the longer form from it where appropriate. Keep agent-facing text distinct from terminal styling. Don't add a general rendering framework.
- [x] Inspect CLI, server, integrations, agent extensions, sandbox and TUI for the same ownership problems. Keep the working boundaries that already make sense. In `src/tui/app.ts` distinguish selection/navigation, subscription lifetime and rendering; extract only genuinely separate behavior. Keep `// Design:` decisions and comments beside the relevant code. No visual or interaction redesign.
- [x] Update `AGENTS.md` with the actual source map and concise engineering conventions. Keep README and `skills/board/SKILL.md` accurate where affected. Do not turn these into a history of the refactor. Leave the original `plan.md` alone.

## Constraints that determine correctness

These are Board's product requirements, **not** a request for compatibility code. Consult the original plan for details. If an existing implementation contradicts the intended behavior, fix the owner rather than reproducing its accident or adding a special case to a caller. Flag genuine product decisions instead of silently making them.

- One independently running process, Harness, store, credential scope and stable loopback endpoint per Board. Only the server opens storage. No central daemon, exported RPC layer, extra operational API or new scheduler. CLI manages processes, MCP operates the workspace, TUI observes.
- Keep the current 24 MCP tools and developer commands. No new tools or modes. Acknowledge durable acceptance without waiting for delegated work. `room_send` steers by default or uses native `followUp`. Sending reopens a closed room; explicit reopening alone does not start work.
- Default room/session reads show current activity and the latest final answer, not an arbitrary last entry. Supplying either `page` or `limit` explicitly selects history, even `limit: 1`. Page 1 is newest, chronological within each page. Count visible items, indicate older history, include the right images automatically. No public message IDs, opt-in image flag or cursor plumbing. Never expose hidden reasoning, credentials or cross-room image references.
- Keep durable admission and state changes atomic where required. Respect Pi Durable's read-before-write constraints, including `conversation.admit` before table writes. No nested Harness reads or external effects in storage commits. First-input recovery and reporter delivery must not lose or duplicate work. Preserve scoped image sharing and fitting. No parallel message queue.
- Closing the Board is not cancelling room work. Install extensions before recovery. Keep manager idleness separate from background activity. Stop only the intended execution tree; sandbox transfers, cancellation drivers and close cleanup must survive. Continue uses native continuation without fabricated input. Room close preserves work before clone removal. No blind replay of non-idempotent effects.
- Keep sandbox isolation, explicit Git transfers, safe conflict behavior and read-only file observation. Reading never starts a VM or mutates Git. Present correct sandbox status at readiness. One overview plus at most one selected detail stream; release old watches and reconnect after restart. Disconnecting an observer never stops delegated work.

## Finish and verify

- [x] Check ownership with three concrete changes, without implementing new features: where would you change which messages count toward a history page, a task's allowed status, or when a detail watch is released? Each decision should have one obvious owner. If a rule is repeated across consumers, fix the ownership rather than documenting the duplication.
- [x] Review the whole diff including new files. Follow the paths from phase 1 again. Can you identify the owner of a change without searching five forwarding layers? Is an extracted module actually independent, or does it still depend on the entire application? Delete any complexity the redesign itself introduced. Check imports, cleanup on partial failure, cancellation and resource lifetimes.
- [x] Use Bun. Run `bun format:check`, `bun typecheck`, `bun knip` and `bun run build`. Apply `bun format` as needed without formatting unrelated work. Check `git diff --check`. Keep the package version unchanged.
- [x] Manually exercise the changed paths with an isolated development Board and scratch repository. Confirm CLI startup/status and MCP discovery, task and page operations, room delegation, default and paginated reads, subagent reporting, stop/continue, close/reopen, restart and TUI observation. Check image, sandbox or Git behavior when touched. Use the actual interface, not just source inspection. Do not run `board update`, replace an installation or disturb real work. Don't write automated tests or a verification harness. If a boundary cannot be exercised safely, report it as unverified.
  - Exercised on a scratch Board and repository. Unverified: a manager delegating to a session, a session's answer reaching its manager, and stopping a running manager. The only provider key available had no balance, so no run produced an answer.
- [x] Summarize the resulting ownership, important simplifications, checks actually run and remaining risks. Do not inherit prior verification claims as your own. Leave changes in the working tree for review. Do not commit, push, merge, install or release unless asked.

The measure of success is not a larger tree or a smaller line count. It is how little unrelated code someone needs to understand or touch to make the next correct change.

## Correctness pass after review

- [x] Sandboxes: the host never runs Git in a clone. Saving, pulls and pushes run Git in the VM, and work moves between the clone and the repository as bundles. The VM reports changes and files after work, and the report is kept beside the clone, out of the VM's reach, with reports from before a restart shown as of their time. The host reads only the files a report lists, inside the clone and through no link. Host Git runs with a minimal environment.
- [x] Room branches are `board/<board>/room-<n>`, recorded on each room. Existing rooms keep `board/room-<n>` through a state migration.
- [x] Close and reopen: a message or reopen during a close waits in the room's state. The close task reopens the room and delivers the messages, one admission a commit. A close that faulted no longer holds the room.
- [x] Reload: one at a time. Grants and instructions are reapplied to existing conversations at open and at every reload, so a grant removed is enforced. Model and thinking stay. MCP extensions are installed before old ones go, with a rollback.
- [x] Storage: an exclusive SQLite lock on `lock`, held for the process's lifetime and taken before any file is written.
- [x] Read paths: answer images by run boundary; deleted pages stream `null`; the reporter reads answers with its own context; failed and aborted waits are no longer reported as timeouts; watches are released after a partial acquisition; the sweep re-checks each room and `close` waits for it.
  - Unverified, needing model access: share images across a steer, a session report's images, the sweep after 14 days, and MCP reload rollback (no MCP server available).
