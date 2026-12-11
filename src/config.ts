import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import * as z from "zod";
import {
  type Agent,
  type Channel,
  type Label,
  type Status,
  StatusKind,
  type Template,
  Thinking,
} from "./contract/index.ts";
import { PAGE_PATH, PAGE_SCOPE } from "./pages.ts";

const Name = z.string().regex(/^[a-z][a-z0-9-]*$/, "Use lowercase letters, digits and dashes");
const PAGE_PATH_HINT = "Use a page path: lowercase letters, digits and dashes, joined by /";

/** `512MiB` or `2GiB`, in MiB. */
const Size = z
  .string()
  .regex(/^\d+(MiB|GiB)$/, "Use MiB or GiB, like 2GiB")
  .transform((size) => Number.parseInt(size, 10) * (size.endsWith("GiB") ? 1024 : 1));

const Resources = z.strictObject({
  cpus: z.int().positive().default(2),
  memory: Size.prefault("2GiB"),
  disk: Size.prefault("8GiB"),
});

const File = z.strictObject({
  // Also the folder of its data: `~/.board/boards/<name>`.
  name: Name,
  cwd: z.string().default("."),
  tasks: z
    .strictObject({
      statuses: z
        .record(Name, z.strictObject({ description: z.string().default(""), kind: StatusKind.default("todo") }))
        .optional(),
      labels: z
        .record(
          Name,
          z.strictObject({
            description: z.string().default(""),
            color: z
              .string()
              .regex(/^#[0-9a-f]{6}$/i, "Use a hex RGB color, like #eda5bc")
              .optional(),
          }),
        )
        .optional(),
    })
    .default({}),
  channels: z
    .record(
      Name,
      z
        .strictObject({ description: z.string().default("") })
        .nullish()
        .transform((channel) => channel ?? { description: "" }),
    )
    .default({}),
  mcp: z.record(Name, z.strictObject({ url: z.url({ protocol: /^https?$/ }) })).default({}),
  sandboxes: z
    .record(
      Name,
      z.strictObject({
        image: z.string().min(1),
        setup: z.string().optional(),
        resources: Resources.prefault({}),
      }),
    )
    .prefault({ default: { image: "node:24" } }),
  agents: z.record(
    Name,
    z.strictObject({
      model: z.string().regex(/^[^/]+\/.+$/, "Use provider/model, like anthropic/claude-opus-5-5"),
      thinking: Thinking,
      role: z.string(),
      instructions: z.union([z.string(), z.array(z.string().regex(PAGE_PATH, PAGE_PATH_HINT))]).default(""),
      mcp: z.array(Name).default([]),
      skills: z.array(Name).default([]),
      pages: z
        .record(
          z.string().regex(PAGE_SCOPE, `${PAGE_PATH_HINT}, or *`),
          z.literal("write", "Use write: every agent reads every page"),
        )
        .default({}),
    }),
  ),
});

const DEFAULT_STATUSES: Status[] = [
  { name: "backlog", description: "Not started.", kind: "backlog" },
  { name: "working", description: "Someone is on it.", kind: "working" },
  { name: "done", description: "Finished.", kind: "completed" },
];

const GENERAL: Channel = { name: "general", description: "Everything else; threads that assigning opens go here." };

/** An MCP server agents can use, by name. */
export interface McpServer {
  name: string;
  url: string;
}

export interface Config {
  name: string;
  /** Absolute: the `board.yaml` file. */
  file: string;
  /** Absolute: the directory of `board.yaml`. */
  root: string;
  /** Absolute: the repository agents work on. */
  cwd: string;
  statuses: Status[];
  labels: Label[];
  /** Always has `general`. */
  channels: Channel[];
  mcp: McpServer[];
  /** Sandbox templates; the first is the default. Always at least one. */
  templates: Template[];
  agents: Agent[];
}

/** A `board.yaml` that can't be used: every problem, each with where it is. */
export class ConfigError extends Error {
  constructor(
    readonly file: string,
    readonly problems: string[],
  ) {
    super(`${file}:\n${problems.join("\n")}`);
  }
}

/** Loads the `.env` next to `board.yaml` into the environment, where agents' API keys can live. Set variables win. */
export function loadEnv({ root }: Config): void {
  const file = join(root, ".env");
  if (existsSync(file)) process.loadEnvFile(file);
}

/** Reads and checks `board.yaml` at `path`, or the `board.yaml` in the directory `path`. */
export async function loadConfig(path: string): Promise<Config> {
  const file = path.endsWith(".yaml") || path.endsWith(".yml") ? resolve(path) : resolve(path, "board.yaml");
  const source = Bun.file(file);
  if (!(await source.exists())) throw new ConfigError(file, ["No such file."]);

  let data: unknown;
  try {
    data = Bun.YAML.parse(await source.text());
  } catch (error) {
    throw new ConfigError(file, [error instanceof Error ? error.message : String(error)]);
  }
  const parsed = File.safeParse(data);
  if (!parsed.success) {
    throw new ConfigError(
      file,
      // A bad record key reports its own reason in `issues`.
      parsed.error.issues.map((issue) => {
        const message = issue.code === "invalid_key" ? (issue.issues[0]?.message ?? issue.message) : issue.message;
        return `${issue.path.join(".") || "board.yaml"}: ${message}`;
      }),
    );
  }

  const { name, cwd, tasks, channels, mcp, sandboxes, agents } = parsed.data;
  const unknown = Object.entries(agents).flatMap(([agent, { mcp: servers }]) =>
    servers.filter((server) => !(server in mcp)).map((server) => `agents.${agent}.mcp: no server "${server}" in mcp`),
  );
  if (unknown.length) throw new ConfigError(file, unknown);

  const root = dirname(file);
  const named = <T>(record: Record<string, T>) => Object.entries(record).map(([name, value]) => ({ name, ...value }));
  const declared = named(channels);
  const templates = named(sandboxes).map(({ resources, ...template }) => ({ ...template, ...resources }));
  if (!templates.length) throw new ConfigError(file, ["sandboxes: name at least one template, or leave it out"]);
  return {
    name,
    file,
    root,
    cwd: resolve(root, cwd),
    statuses: tasks.statuses ? named(tasks.statuses) : DEFAULT_STATUSES,
    labels: named(tasks.labels ?? {}),
    channels: declared.some((channel) => channel.name === GENERAL.name) ? declared : [GENERAL, ...declared],
    mcp: named(mcp),
    templates,
    agents: named(agents),
  };
}
