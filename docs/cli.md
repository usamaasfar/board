# CLI and terminal

The CLI manages local Board processes. Use the [MCP tools](mcp.md) through your coding agent to operate on work.

## Start and find Boards

```sh
board start .
board status
board status acme
```

`board start <path> [--port N]` accepts a directory containing `board.yaml` or a YAML file. The first start registers its name, validates its models and sign-ins, and chooses a free port unless you supply one. Subsequent starts reuse the port. Starting the same running Board shows its address. A name already registered to another configuration file is refused; start that file or choose a distinct name. It also shows who rooms commit as: your Git `user.name` and `user.email` for that repository, or `Board <board@localhost>` with a hint if either is missing.

`board status [name]` lists registered Boards, including stopped ones, or shows a specific Board. Use the name from the YAML, not the directory name. For a running Board, it shows the effective commit author (with a hint if it uses the fallback) and the full `provider/model` ID and thinking level applied for the manager and each worker role. This reflects the running configuration, including successful reloads, not edits on disk. Stopped Boards have no active settings to report.

To change ports, stop the Board, start it with `--port`, then update the URL in your coding agent.

## Watch work

Run `board open`. With one running Board you go straight in; with several you can choose. With none running you’ll see startup guidance. `board open <name>` goes directly to a running Board. Bare `board` prints the same help as `board --help` and does not open the viewer.

The terminal is read-only. Select a room to see its conversation and workers. In the room header, the Sandbox dot is green while its VM runs, blinking yellow while it starts, red if startup failed, and gray while idle. When there’s room on the header line, an opened transcript shows the session’s own model ID (without the provider) and thinking level next to its title, even after the Board’s defaults change. Queued messages waiting for a manager or session show below its transcript as a dim `↳` line, including while the room’s sandbox is starting. The line flattens the first queued message to one line, cuts it with `…` at the pane width, and reserves room for `+N more` when others are queued. Press `e` to expand the queue in place into every queued message, wrapped in stored order, or collapse it again; while a conversation is focused and its queue isn’t empty, the footer offers `e Expand queue` or `e Collapse queue`. Queued messages are listed in stored order, not a promise of which is delivered next: with steer and follow-up mixed, a later steer can be delivered before an earlier follow-up, which stays queued until after the manager’s answer. `e` still expands or collapses unchanged lines when a changed file’s diff is selected. While a run is live, its Activity shows recent tool calls with rolling short thinking previews, and when the run finishes it folds to a one-line summary. Expanding it with `a` shows every step with each thought’s full text — line breaks kept, wrapped, and scrollable during and after the run — while tool calls and interim text stay compact. For a legacy room without pending-input metadata, the terminal reads by snapshot and can miss live updates to messages waiting for the sandbox. Files are read fresh from the room’s VM when opened or refreshed; if the VM is idle, the view shows `Starting sandbox…` while it comes up. Explicitly opening an open room starts or reuses its VM in the background and watches its changes inside the VM while that room stays selected across its conversation, Files and Changes views (including focusing the sidebar on the same room and worker-session detail); sidebar highlighting alone does not start one. Once a successful snapshot is known, the room header shows `● Sandbox · +12 −3 · 2 files` (singular `1 file`, or `· no changes` for an empty diff), and the Changes heading inside the room content panes identifies the room and shows the same totals. Each changed file has its own `+added −removed` in the list and patch header. A first visit shows just `● Sandbox` until a snapshot arrives; returning immediately shows the last count for that room in this TUI session, rendered identically with no “last checked” label or spinner, while a fresh snapshot is taken, and a failed stream keeps the last successful count when there is one. The header never shows a fake zero or `no changes` for unknown state. Selecting a changed file reads only that file’s patch; it never re-runs the summary or clears the list, and an obsolete patch is not shown as current. The watcher runs inside the VM over pi-env and on the real virtiofs `/work` mount polls at about two seconds by default with a 10,000-directory budget, so changes can lag or a watcher can stop on a very large ignored tree. Switching rooms, closing the room, disconnecting or quitting stops observation, releases any scoped VM hold and returns to normal idle policy; a closed room’s conversation never starts a watcher, and its explicit Changes view takes one fresh snapshot and ends (patch reads still inspect its retained sandbox on demand). For a room whose sandbox was removed, the Changes view shows `Sandbox was removed` without starting or waiting for a sandbox. Follow the key hints at the bottom; they depend on the focused panel. Press `?` for every key. To move between sections, press `r`, `t`, `p` or `w`. To go to one thing by name, press `/`, type it and press Enter: `14` (or `#14`) for room #14, `t-6` for a task, `architecture/board` for a page (or just `board` when only one page has that name), or `engineer` for a worker. If nothing matches, the prompt says so. A page shows its path at the bottom right, which is what `/` takes. A mouse wheel or trackpad scrolls the pane under the pointer without changing keyboard focus or selection.

The terminal fits panes by readable column widths. Tasks, Pages, and Changes with an open patch show navigation, list, and detail when all three fit. As the window narrows, navigation drops first; when only one pane fits, the focused list or detail fills the window. Enter or Right opens the selected task, page, or patch; Back returns to the same row. The room conversation and Sandbox Files use two panes (navigation and content) when both fit, and one when they don’t. Focusing navigation keeps it visible, even when it must be the only pane. Widening brings the other panes back without changing the selection or moving the reader. On large screens, navigation, lists, and Pages and Tasks prose stop growing at readable widths; room and worker-session conversations, file contents and patches use the extra space. Task ages give way to titles in tight lists.

The Changes heading sits inside the room content panes, right of navigation: above both the list and patch when they sit side by side, above whichever one is visible on a narrow screen, and hidden when only navigation is visible. The room number and title come before totals when space is tight; each patch pane always shows its filename and per-file totals on its own header line. In a conversation header, the room or session id stays visible and the title ellipsizes after space is reserved for the sandbox status, context and cost; model and thinking settings appear only when the full title and reserved facts fit with them, and the sandbox status moves to a second line only when it cannot fit with the room id on the first.

The Rooms list shows each room’s cost, including its manager and workers; a working room shows how long its current continuous stretch of work has lasted instead of when it was last active, while idle and closed rooms keep the last-active age. Under a divider that meets the borders, the footer shows open and closed counts on the left and totals for model tokens (including cached tokens) and cost on the right. If a room’s cost is unknown, both its row and the total show `$–`. In the sidebar, a working room shows how long its current continuous stretch of work has lasted and how many sessions are working; idle rooms show neither. As the sidebar narrows, the duration drops before the title is cut too short, while the count stays. Restarting the Board may restart the count for a mid-run room.

| Keys               | Action                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------- |
| ↑ / ↓ or `k` / `j` | Select or scroll                                                                        |
| →, Enter or `l`    | Open the selection                                                                      |
| ←, Esc or `h`      | Go back or up a level                                                                   |
| Tab / Shift+Tab    | Move to the next or previous pane                                                       |
| PageUp / PageDown  | Scroll the help key list                                                                |
| `[` / `]`          | Previous or next sibling detail                                                         |
| `-`                | Toggle the previous place                                                               |
| `r`                | Rooms; repeat to cycle open rooms                                                       |
| `t`                | Tasks; starts at the first populated status, then cycles statuses                       |
| `p`                | Pages; repeat to cycle top-level pages                                                  |
| `w`                | Workers; repeat to cycle workers                                                        |
| `s`                | Open the current room’s sandbox, or the Sandboxes list if none                          |
| `d`                | Open the current room’s changes                                                         |
| `a`                | Expand activity to show each thought in full, wrapped and scrollable, or collapse       |
| `e`                | Expand or collapse changes or queued messages                                           |
| `Ctrl+R`           | Refresh the open sandbox files or force a fresh Changes snapshot                        |
| `/`                | Jump to a room (`14`), task (`t-6`), page (`architecture/board`) or worker (`engineer`) |
| `?`                | Show every key                                                                          |
| `q` or Ctrl+C      | Quit the viewer, leaving the Board running                                              |

## Manage the process

| Command                | Effect                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------ |
| `board reload <name>`  | Apply [configuration changes](configuration.md#apply-changes) without stopping work. |
| `board stop <name>`    | Shut down the process. Pending work can resume on the next start.                    |
| `board restart <name>` | Stop and start from the registered configuration, keeping the URL.                   |

Stop ends open observation streams and waits for the Board to release its workspace lock; ordinary HTTP requests drain, and pending durable work is not aborted. Restart waits for that release before starting the replacement, up to a bounded timeout. If shutdown cannot complete, the command reports an error instead of starting a second process.

Replace the name with `--all` to target every registered Board; stopped ones are reported by `board stop` and `board reload`, while `board restart --all` targets only running Boards. To cancel a particular room’s work instead, use `room_stop` through MCP.

## Find models

```sh
board models
board models anthropic
board models sonnet --board acme
```

`board models [provider or filter] [--board <name>]` lists providers and their model counts, signed-in providers first. An exact provider ID lists that provider’s models; otherwise the filter matches provider IDs, `provider/model` IDs, and model names without regard to case. Copy the exact `provider/model` ID and pick a supported thinking level for [your configuration](configuration.md#manager-and-workers). Each model row shows the context window and base input/output prices in USD per million tokens.

Without `--board`, only environment credentials count. With it, the command also reads that registered Board’s `auth.json` and the `.env` beside its `board.yaml`; the Board need not be running. Signed-in providers with account-specific catalogs are refreshed. If a refresh fails, the provider’s row says so and shows the last known catalog, if any.

Start and reload reject unknown model IDs and unsupported thinking levels and tell you what to use instead.

## Sign-ins and versions

- `board login [name]` signs a Board in to a provider or external MCP service. `board logout [name]` removes a sign-in. Omit the name to choose a Board. It need not be running.
- `board version` prints the version. `board --help` lists commands.
- `board update [version]` installs a published release and restarts running Boards (not stopped ones). For a source checkout, update the checkout and [rebuild](../CONTRIBUTING.md#build-from-source) instead.
- Rolling back with `board update <version>` or `install.sh <version>` is limited. One installed version serves every Board in that Board home, and a newer release may upgrade the durable storage of the Boards it opens. An older binary does not roll newer data back and may refuse the workspace (`Document ... has newer version ...`). While any Board is registered, `board update` and `install.sh` refuse a target older than the installed version (or one whose ordering can’t be determined), changing nothing and leaving running Boards as they are. If an older version was installed over newer workspace data, the data is intact: reinstall the newer release (`board update <newer>`, or `install.sh` with no version for the newest) and don’t delete `~/.board/workspaces`. Installing the newest release with no version remains an upgrade; a direct `install.sh <version>` with a newer version installs it without restarting running Boards (`board update` restarts them). While Board workspaces exist, an install also keeps the version it replaces on disk until the next install, so Boards still running it keep their runtime until they restart.

Board uses `~/.board` by default. Set `BOARD_HOME` to use a separate home. Use the same absolute path across invocations or you’ll see a different set of Boards.
