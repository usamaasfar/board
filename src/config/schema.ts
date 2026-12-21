import * as z from "zod";
import { PAGE_PATH } from "../shared/pages.ts";
import type { Status } from "../shared/tasks.ts";

export const THINKING = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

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
  /** Omitted: read all; otherwise additive path grants. */
  pages?: Record<string, "read" | "write">;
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

const Resources = z.strictObject({
  cpus: z.int().positive().optional(),
  memory: Size.optional(),
  disk: Size.optional(),
});

// Accept the old flat form at the file boundary; the runtime always gets the same template.
const Sandbox = Resources.extend({
  image: z.string().min(1),
  setup: z.string().optional(),
  resources: Resources.optional(),
})
  .refine(
    ({ resources, cpus, memory, disk }) => !resources || [cpus, memory, disk].every((size) => size === undefined),
    {
      path: ["resources"],
      message: "Use either resources or flat cpus, memory and disk, not both",
    },
  )
  .transform(({ image, setup, resources, ...flat }): Template => {
    const { cpus = 2, memory = 2048, disk = 8192 } = resources ?? flat;
    return { image, setup, cpus, memory, disk };
  })
  .prefault({ image: "node:24" });

const Hire = z.strictObject({
  model: z.string().regex(/^[^/]+\/.+$/, "Use provider/model, like anthropic/claude-opus-5-5"),
  thinking: z.enum(THINKING),
  role: z.string(),
  instructions: z.union([z.string(), z.array(z.string().regex(PAGE_PATH, PAGE_PATH_HINT))]).default(""),
  mcp: z.array(Name).default([]),
  skills: z.array(Name).default([]),
  pages: z.record(z.string().regex(PAGE_PATH, PAGE_PATH_HINT), z.enum(["read", "write"])).optional(),
});

export const File = z.strictObject({
  // Names the Board: its registration, its data under `~/.board/workspaces/<name>`, and its MCP server.
  name: Name,
  cwd: z.string().default("."),
  manager: Hire.extend({ role: z.string().default("") }),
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
  sandbox: Sandbox,
  mcp: z.record(Name, z.strictObject({ url: z.url({ protocol: /^https?$/ }) })).default({}),
});

export const DEFAULT_STATUSES: Status[] = [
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
