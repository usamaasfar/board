<div align="center">
<img src="docs/assets/board.svg" alt="Board logo" width="80" height="80">
</div>

# Board

**A persistent workspace for coding agents.**

The workspace is permanent. Conversations are temporary.

[Get started](#get-started) · [How it works](#how-it-works) · [Agent skill](skills/board/SKILL.md) · [Development](#development)

Give your coding agent a job that will take a while. Keep working together on something else. Close the terminal. Come back tomorrow with a different coding agent and ask **“Where did we leave off?”**

Board runs on your machine, independently of the chat. Your workers can keep working, and the next session can pick up the code, the decisions, and the questions that still need you.

## One conversation, several rooms

You're working on the dashboard when two bugs come in. Tell your coding agent:

> Put a room on the login redirect bug. Reproduce it, fix it, and add a regression test. In another room, find out why startup got slower. No changes there yet. Let's keep going on the dashboard.

Each room has a manager, a team it can call on, and an isolated copy of your repo. The managers decide how to split the work and check the results. Your checkout stays yours.

Later, a fresh session can give you a summary like this:

```text
#1  Login redirect   Ready for review. The regression test fails before the fix and passes after.
#2  Slow startup     Config loads twice. The second read adds 1.8 seconds. No files changed.
```

> Show me the login diff. Have the startup room fix the duplicate read and measure it again.

The startup room already knows what it measured. You don't have to reconstruct yesterday's conversation or copy a report from one agent to another.

## Get started

You'll need a Git repository with a commit, Git **2.41+** on the host, a model provider, and a coding agent that supports HTTP MCP. For [microVMs](https://github.com/superradcompany/microsandbox), use macOS on Apple silicon, Linux with KVM (x64 or arm64), or WSL2 with nested virtualization.

### 1. Build Board

With [Bun](https://bun.sh) 1.4.5 or later:

```bash
git clone https://github.com/usamaasfar/board.git
cd board
bun install
bun run build
export PATH="$PWD/dist/$(bun -p 'process.platform + "-" + process.arch'):$PATH"
```

That puts `board` on your PATH for this shell. Keep the binary and its adjacent `runtime/` directory together.

Give your coding agent the [Board skill](skills/board/SKILL.md) so it knows how to delegate, review, and resume work. If your coding agent uses the Skills CLI, run this **in your project**:

```bash
npx skills add usamaasfar/board
```

### 2. Give your project a team

In the root of **your project's repo**, create `board.yaml`. This example assumes an npm project with a lockfile. Choose models you can access and a sandbox image with Git and your project's toolchain.

```yaml
name: acme

manager:
  model: openai/gpt-5.5
  thinking: high

workers:
  engineer:
    model: openai/gpt-5.5
    thinking: medium
    role: Reproduce bugs, implement fixes, and run tests.

sandbox:
  image: node:24
  setup: npm ci
```

Start it from that directory:

```bash
board start .
```

Board checks the config, asks for missing sign-ins, pulls the image, and starts in the background. It prints a stable MCP URL such as `http://127.0.0.1:7373/mcp`.

### 3. Try it across two chats

Add **the URL Board printed** to your coding agent as an HTTP MCP server named `board`. The skill explains how to use Board; the MCP connection gives your coding agent access.

In the first chat, try:

> Open a room called “First contribution”. Find the smallest test I can run in this repo. Run it and tell me what it covers. Don't edit any files.

Once the room opens, start a new chat connected to the same Board:

> What did the first contribution room find? Is anything waiting on me?

To watch it live, run `board`. The read-only terminal shows rooms, sessions, changes, costs, tasks, and pages. Press `q` to leave. Work continues.

## How it works

|               |                                                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Rooms**     | Return to the same manager for the next pass. Give independent outcomes separate rooms so they can progress in parallel.             |
| **Tasks**     | Track a commitment across rooms. Your coding agent updates its status as the work moves from investigation to review and completion. |
| **Pages**     | Keep decisions, conventions, and instructions in shared, versioned Markdown. A new room can use what an earlier room learned.        |
| **Sandboxes** | Each room gets a separate clone and microVM. It starts from a commit, not the uncommitted edits in your checkout.                    |

**You decide what lands.** Ask your coding agent to put a room's work on a local review branch. Inspect the diff, request another pass, or merge it. Reading a room never moves code. Board's Git transfers never publish to a remote.

**Local doesn't mean offline.** Each Board runs as its own process with its own MCP URL. Its history, sign-ins, and clones live under `~/.board/workspaces/<name>/`. Model providers and external MCP services can receive code and context. Board keeps their credentials outside the room VM. Model usage can incur charges while you're away; Board doesn't enforce spending limits.

## Reference

<details>
<summary><strong>Manage Boards from the terminal</strong></summary>

```text
board                       Watch a Board (choose one if several are running)
board open <name>           Watch a specific running Board
board start <path>          Start from a directory or YAML file; optionally pass --port N
board status [name]         Find a Board's URL or list all Boards, including stopped ones
board reload <name>         Apply configuration changes without stopping work
board stop <name>           Shut down the process, keeping pending work for the next start
board restart <name>        Restart at the same URL
board login [name]          Sign in to a model provider or MCP service
board logout [name]         Remove a sign-in
board version               Print the installed version
board update                Install the latest published release and restart running Boards
```

`stop`, `restart`, and `reload` accept `--all` for all running Boards. Quitting the terminal view is different from stopping the process. A stopped Board makes no progress until you start it again.

</details>

<details>
<summary><strong>Configure models, tools, and shared knowledge</strong></summary>

Give each Board a unique name. Managers and workers can use different models, thinking levels, instructions, skills, and HTTP MCP servers. Use `board login` for sign-ins. Provider keys can also come from the environment or a local `.env` beside `board.yaml`. Keep secrets out of version control.

Merge these optional fields into the matching sections of the example above. Create referenced pages before using them.

```yaml
manager:
  instructions: [instructions/manager]
  skills: [review] # Reads the skills/review page
  pages: [design, notes] # Where managers may write
  mcp: [context7]

mcp:
  context7: { url: https://mcp.context7.com/mcp/oauth }

statuses: # New tasks start in the first status
  backlog: { description: Not started., kind: backlog }
  in-progress: { description: Work underway., kind: working }
  done: { description: Finished., kind: completed }

sandbox:
  cpus: 2
  memory: 2GiB
  disk: 8GiB
```

Reload applies roles, instructions, skills, MCP access, page permissions, and statuses to existing sessions on their next request. Model and thinking changes apply to new sessions; sandbox settings apply to the next VM. If the configuration is invalid, Board keeps the previous one.

</details>

<details>
<summary><strong>Move code between a room and your repository</strong></summary>

Your coding agent uses two MCP tools:

- `sandbox_push` commits pending room changes and creates or fast-forwards a local branch you name. It won't overwrite your checked-out branch or discard commits.
- `sandbox_pull` merges a local repository branch into the room. Conflicts stay there for its manager to resolve.

Both record the outcome in room history. If a transfer is still underway, check there before relying on the result.

Nothing else writes to your repository. The VM stops after five idle minutes, and when its room closes. A closed room keeps its sandbox for 32 days, so reopening it or sending it a message picks up the same conversation and work. After that, its sandbox is removed and the room can't open again: push what's worth keeping before then, and open a new room to continue.

</details>

<details>
<summary><strong>See all 24 MCP tools</strong></summary>

| Purpose            | Tools                                                                                |
| ------------------ | ------------------------------------------------------------------------------------ |
| Catch up           | `view`                                                                               |
| Delegate and steer | `room_create`, `room_send`, `room_rename`                                            |
| Inspect work       | `room_read`, `room_sessions`, `room_session_read`                                    |
| Manage a room      | `room_stop`, `room_continue`, `room_close`, `room_reopen`                            |
| Track commitments  | `task_list`, `task_read`, `task_create`, `task_update`, `task_delete`                |
| Share knowledge    | `page_list`, `page_read`, `page_write`, `page_history`, `page_search`, `page_delete` |
| Transfer code      | `sandbox_pull`, `sandbox_push`                                                       |

See the [agent skill](skills/board/SKILL.md) for when to use each tool.

</details>

## Development

Board is built on [Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable). Read [AGENTS.md](AGENTS.md) before contributing. From the Board checkout, `bun dev` starts and opens the development Board using `board-dev.yaml` and a separate `.board/` home. Use `bun board status` to inspect it.

[MIT License](LICENSE)
