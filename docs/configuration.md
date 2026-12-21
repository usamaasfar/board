# Configuration

`board start .` reads `board.yaml` from the current directory. You can pass a different YAML file directly. Relative paths resolve from that file’s directory. Board rejects unknown configuration fields.

Here’s a complete example for a Node project with a committed npm lockfile:

```yaml
name: acme
cwd: .

manager:
  model: openai/gpt-5.5
  thinking: high
  instructions: Ask before changing public APIs.

workers:
  engineer:
    model: openai/gpt-5.5
    thinking: medium
    role: Implement changes and verify them against the reported failure.
  reviewer:
    model: openai/gpt-5.5
    thinking: high
    role: Review changes for correctness and missing tests.

sandbox:
  image: node:24
  setup: npm ci
  resources:
    cpus: 2
    memory: 2GiB
    disk: 8GiB

statuses:
  todo: { kind: todo, description: Not started. }
  working: { kind: working, description: Underway. }
  review: { kind: working, description: Waiting for review. }
  done: { kind: completed, description: Landed. }
  canceled: { kind: canceled, description: Dropped. }
```

## Identity

`name` is required. It identifies local storage and the Board you manage with the CLI. Choose a distinct name for each Board, even when two use the same repository. `cwd` selects the repository and defaults to `.`.

Board, worker, status, skill, and MCP server names start with a lowercase letter and use lowercase letters, digits, and hyphens.

## Manager and workers

Supply a `manager` and a `workers` mapping. Worker keys are role names the manager can select. A role describes what a worker is good at; it does not restrict tool permissions.

| Field          | Meaning                                                                                                         |
| -------------- | --------------------------------------------------------------------------------------------------------------- |
| `model`        | Required `provider/model` identifier. Find exact IDs with [`board models`](cli.md#find-models).                 |
| `thinking`     | Required. Find supported levels (`off` through `max`) for your model with [`board models`](cli.md#find-models). |
| `role`         | Required for workers. Optional for the manager, empty by default.                                               |
| `instructions` | Inline string, or an ordered list of page paths read on each request. Defaults to an empty string.              |
| `skills`       | Names of pages under `skills/` that the participant can load. Defaults to `[]`.                                 |
| `mcp`          | Names of outgoing MCP servers available to this participant. Defaults to `[]`.                                  |
| `pages`        | Optional mapping from page paths to `read` or `write`. Omit to read all pages and write none.                   |

### Page access

Merge this example into your role definitions:

```yaml
manager:
  pages:
    skills: read
    instructions: read
    reports: write
workers:
  engineer:
    pages:
      skills: read
      reports/engineering: write
  isolated:
    pages: {}
```

When `pages` is supplied, only matching paths are accessible. `{}` grants no access. Each grant matches its exact path and descendants separated by `/`: `reports` matches `reports/weekly`, not `reports-private`. Use canonical page paths (lowercase letters, digits, and dashes joined by `/`); aliases such as `./reports` and `reports/` are not accepted.

Grants are additive and order doesn't matter: any matching `write` grants read, create, and update, using the same optional edit token as the coding agent. A more specific `read` grant cannot narrow a broader `write` grant. A more specific `write` grant can add write access under a broader `read` grant. There is no deny rule. Roles cannot delete pages. The coding agent retains full access, including delete. Pages are shared across rooms; the grants are per role, not per room.

Page tools and prompt loading use the same read grants. Configuring an instruction or skill does not grant access to its page. Unreadable paths are omitted from listings, search, and prompt announcements. A string like `instructions: instructions/review` is literal text; use `instructions: [instructions/review]` to read a page instead. If a configured, readable instruction or skill page is absent, Board warns on start and reload and names it in the participant's next request. Missing pages don't block start or reload; writing the page applies to the next request without a reload. Malformed skill frontmatter is also a warning, not a reload blocker: editing a skill cannot prevent a configuration reload from revoking access.

A writer can change what other roles receive as instructions or load as skills. Grant write access to those paths only to roles you trust to direct those readers. Prefer separate trees for reports and instructions. Grants restrict direct access to Board pages, not what participants can share with one another.

## External tools

The top-level `mcp` mapping defines **outgoing** HTTP services. It defaults to `{}`. Defining a service and granting it to a participant are separate steps. Merge this fragment into the matching sections above:

```yaml
mcp:
  docs:
    url: https://mcp.context7.com/mcp/oauth

manager:
  mcp: [docs]
  instructions: [instructions/manager]
  skills: [review]
```

Only configured names are valid. The server URL must use HTTP or HTTPS. This is separate from the [incoming MCP connection](setup.md#7-connect) used by your coding agent.

Use `board login acme` for sign-ins. Model API keys can also come from the environment or a local `.env` beside the configuration file. Keep credentials out of YAML and Git.

## Sandbox

Omit `sandbox` to use `node:24` with 2 CPUs, 2GiB of memory, 8GiB of disk, and no setup command. If you supply the section, include `image`. Put `cpus`, `memory`, and `disk` under `sandbox.resources`; `image` and `setup` stay directly under `sandbox`. Specify `cpus` as a positive integer and sizes in whole `MiB` or `GiB`. Omitted resource fields use the defaults above.

Existing configurations with `cpus`, `memory`, or `disk` directly under `sandbox` still work. Use either that form or `resources`, not both in the same configuration. The current VM backend applies `cpus` and `memory` but does not use the configured `disk` size.

Board runs `setup` in the clone on first use, not every time the VM wakes. Use it to install project dependencies. The image needs a shell and Git, or a setup command that installs Git. The host’s Git 2.41 minimum does not apply inside the VM.

Commands that coding tools run in a sandbox stop after 10 minutes by default and keep their output when they time out. A `bash` call can pass its own `timeout` in seconds, such as `timeout: 1800`, when a command legitimately needs longer. There is no board setting for the default: per-call timeouts cover the exceptions.

## Task statuses

Without `statuses` the choices are `todo`, `working`, `done`, and `canceled`. A custom mapping replaces them. New tasks start in the first status, so put the starting state first.

Each status can have a `description` (default empty) and a `kind`: `backlog`, `todo` (default), `working`, `completed`, or `canceled`. Multiple names can share a kind. Use the **name**, such as `review`, in `task_update`. The kind determines whether a task counts as outstanding.

## Apply changes

Run `board reload acme`. Sign in to new providers or services first. A failed reload leaves the running configuration in place.

| Change                                               | Takes effect                                     |
| ---------------------------------------------------- | ------------------------------------------------ |
| Task statuses and outgoing service connections       | On successful reload                             |
| Roles, instructions, skills, page and service access | Next request, including existing sessions        |
| Model and thinking level                             | New rooms for managers, new sessions for workers |
| Removed worker definition                            | No new sessions; existing ones lose page access  |
| Sandbox settings                                     | Next VM; an existing clone does not rerun setup  |

If a room's sandbox failed to start, fix the configuration, reload, then send the room a normal message to retry; Board does not retry automatically.

Page access changes do not erase content already seen or recorded in conversation history.

Reload does not change the model IDs of existing sessions. If a provider removes a model from your account, sessions that still use it may no longer be able to run.

`name` and `cwd` cannot change through reload. Neither can who rooms commit as: Board reads your Git `user.name` and `user.email` when it starts, so run `board restart` after changing them. Treat a new name as a different Board, not a way to migrate history. Avoid pointing an existing Board at an unrelated repository.

[CLI reference](cli.md) · [Board’s own configuration](../board.yaml)
