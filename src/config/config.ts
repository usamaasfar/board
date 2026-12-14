import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import * as z from "zod";
import { PAGE_PATH, PAGE_SCOPE } from "../shared/pages.ts";
import type { Status } from "../shared/tasks.ts";

const THINKING = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** The manager, or a worker from `board.yaml`. */
export type Worker = {
  name: string;
  role: string;
  /** `provider/model`: `anthropic/claude-opus-5-5`. */
  model: string;
  thinking: (typeof THINKING)[number];
  /** Written inline, or the paths of pages, put in its prompt in order and read again on every request. */
  instructions: string | string[];
  /** Skills it can load, by name: the pages under `skills/` (`react` is `skills/react`). */
  skills: string[];
  /** MCP servers it gets the tools of, by name. */
  mcp: string[];
  /** Where it may write pages (`design`, `*`): only the manager writes. Everyone reads every page. */
  pages: string[];
};

/** The sandbox every room gets, from `board.yaml`. Sizes in MiB. */
export type Template = {
  /** An OCI image: `node:24`. */
  image: string;
  /** Runs once in a new clone, before anyone works in it. */
  setup?: string;
  cpus: number;
  memory: number;
  disk: number;
};

const Name = z.string().regex(/^[a-z][a-z0-9-]*$/, "Use lowercase letters, digits and dashes");
const PAGE_PATH_HINT = "Use a page path: lowercase letters, digits and dashes, joined by /";

/** `512MiB` or `2GiB`, in MiB. */
const Size = z
  .string()
  .regex(/^\d+(MiB|GiB)$/, "Use MiB or GiB, like 2GiB")
  .transform((size) => Number.parseInt(size, 10) * (size.endsWith("GiB") ? 1024 : 1));

const Hire = z.strictObject({
  model: z.string().regex(/^[^/]+\/.+$/, "Use provider/model, like anthropic/claude-opus-5-5"),
  thinking: z.enum(THINKING),
  role: z.string(),
  instructions: z.union([z.string(), z.array(z.string().regex(PAGE_PATH, PAGE_PATH_HINT))]).default(""),
  mcp: z.array(Name).default([]),
  skills: z.array(Name).default([]),
});

const File = z.strictObject({
  // Names the Board: its registration, its data under `~/.board/workspaces/<name>`, and its MCP server.
  name: Name,
  cwd: z.string().default("."),
  manager: Hire.extend({
    role: z.string().default(""),
    pages: z.array(z.string().regex(PAGE_SCOPE, `${PAGE_PATH_HINT}, or *`)).default(["*"]),
  }),
  workers: z.record(Name, Hire),
  statuses: z
    .record(
      Name,
      z.strictObject({
        description: z.string().default(""),
        kind: z.enum(["backlog", "todo", "working", "completed", "canceled"]).default("todo"),
      }),
    )
    .optional(),
  sandbox: z
    .strictObject({
      image: z.string().min(1),
      setup: z.string().optional(),
      cpus: z.int().positive().default(2),
      memory: Size.prefault("2GiB"),
      disk: Size.prefault("8GiB"),
    })
    .prefault({ image: "node:24" }),
  mcp: z.record(Name, z.strictObject({ url: z.url({ protocol: /^https?$/ }) })).default({}),
});

const DEFAULT_STATUSES: Status[] = [
  { name: "todo", description: "Not started.", kind: "todo" },
  { name: "working", description: "A room is on it.", kind: "working" },
  { name: "done", description: "Finished.", kind: "completed" },
  { name: "canceled", description: "Won't be done.", kind: "canceled" },
];

/** An MCP server workers can use, by name. */
export type McpServer = { name: string; url: string };

export type Config = {
  name: string;
  /** Absolute: the `board.yaml` file. */
  file: string;
  /** Absolute: the directory of `board.yaml`. */
  root: string;
  /** Absolute: the repository workers work on. */
  cwd: string;
  /** Every room's manager. */
  manager: Worker;
  /** The workers managers start sessions of. */
  workers: Worker[];
  /** In order; new tasks start in the first. */
  statuses: Status[];
  sandbox: Template;
  mcp: McpServer[];
};

/** A `board.yaml` that can't be used: every problem, each with where it is. */
export class ConfigError extends Error {
  constructor(
    readonly file: string,
    readonly problems: string[],
  ) {
    super(`${file}:\n${problems.join("\n")}`);
  }
}

/** Loads the `.env` next to `board.yaml` into the environment, where workers' API keys can live. Set variables win. */
export function loadEnv({ root }: Config): void {
  const file = join(root, ".env");
  if (existsSync(file)) process.loadEnvFile(file);
}

/** The `board.yaml` of `path`: the file, or the one in the directory. */
function configFile(path: string): string {
  return path.endsWith(".yaml") || path.endsWith(".yml") ? resolve(path) : resolve(path, "board.yaml");
}

/** Reads and checks the `board.yaml` of `path`. */
export async function loadConfig(path: string): Promise<Config> {
  const file = configFile(path);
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

  const { name, cwd, manager, workers, statuses, sandbox, mcp } = parsed.data;
  const hires = [{ name: "manager", ...manager }, ...named(workers)];
  const problems = hires.flatMap((hire) =>
    hire.mcp.filter((server) => !(server in mcp)).map((server) => `${hire.name}.mcp: no server "${server}" in mcp`),
  );
  if ("manager" in workers) problems.push("workers.manager: the manager has its own entry, manager:");
  if (problems.length) throw new ConfigError(file, problems);

  const root = dirname(file);
  return {
    name,
    file,
    root,
    cwd: resolve(root, cwd),
    manager: { name: "manager", ...manager },
    workers: named(workers).map((worker) => ({ ...worker, pages: [] })),
    statuses: statuses ? named(statuses) : DEFAULT_STATUSES,
    sandbox,
    mcp: named(mcp),
  };
}

const named = <T>(record: Record<string, T>) => Object.entries(record).map(([name, value]) => ({ name, ...value }));
