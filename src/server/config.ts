import { dirname, resolve } from "node:path";
import * as z from "zod";
import { Status, Thinking, type Worker } from "../contract/index.ts";

const File = z.object({
  name: z.string(),
  cwd: z.string().default("."),
  tasks: z.object({ statuses: z.record(z.string(), Status.omit({ name: true })).optional() }).default({}),
  workers: z.record(
    z.string(),
    z.object({ model: z.string(), thinking: Thinking, role: z.string(), instructions: z.string().default("") }),
  ),
});

const DEFAULT_STATUSES: Status[] = [
  { name: "backlog", description: "Not started." },
  { name: "working", description: "Someone is on it." },
  { name: "done", description: "Finished." },
];

export interface Config {
  name: string;
  /** Absolute. */
  cwd: string;
  /** Task ids are `<prefix>-<n>`, like Linear: the board name's first three letters, `BOA-1` for `board`. */
  taskPrefix: string;
  statuses: Status[];
  workers: Worker[];
}

export async function loadConfig(path: string): Promise<Config> {
  const file = File.parse(Bun.YAML.parse(await Bun.file(path).text()));
  const statuses = file.tasks.statuses;
  return {
    name: file.name,
    cwd: resolve(dirname(path), file.cwd),
    taskPrefix: taskPrefix(file.name),
    statuses: statuses ? Object.entries(statuses).map(([name, status]) => ({ name, ...status })) : DEFAULT_STATUSES,
    workers: Object.entries(file.workers).map(([name, worker]) => ({ name, ...worker })),
  };
}

/** The first three letters of `name`, uppercase; `T` when it has none. */
function taskPrefix(name: string): string {
  return (
    name
      .replace(/[^a-z]/gi, "")
      .slice(0, 3)
      .toUpperCase() || "T"
  );
}
