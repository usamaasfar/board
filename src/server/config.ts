import { dirname, resolve } from "node:path";
import * as z from "zod";
import { type Agent, type Channel, Status, Thinking } from "../contract/index.ts";

const Described = z.object({ description: z.string().default("") });

const File = z.object({
  name: z.string(),
  cwd: z.string().default("."),
  tasks: z.object({ statuses: z.record(z.string(), Status.omit({ name: true })).optional() }).default({}),
  channels: z
    .record(
      z.string(),
      Described.nullish().transform((channel) => channel ?? { description: "" }),
    )
    .default({}),
  agents: z.record(
    z.string(),
    z.object({
      model: z.string(),
      thinking: Thinking,
      role: z.string(),
      instructions: z.string().default(""),
      workspace: z.enum(["worktree", "shared"]).default("worktree"),
    }),
  ),
});

const DEFAULT_STATUSES: Status[] = [
  { name: "backlog", description: "Not started." },
  { name: "working", description: "Someone is on it." },
  { name: "done", description: "Finished." },
];

const GENERAL: Channel = { name: "general", description: "Everything else; threads that assigning opens go here." };

export interface Config {
  name: string;
  /** Absolute: the directory of `board.yaml`. */
  root: string;
  /** Absolute: the repository agents work on. */
  cwd: string;
  statuses: Status[];
  /** Always has `general`. */
  channels: Channel[];
  agents: Agent[];
}

export async function loadConfig(path: string): Promise<Config> {
  const file = File.parse(Bun.YAML.parse(await Bun.file(path).text()));
  const root = dirname(path);
  const statuses = file.tasks.statuses;
  const channels = Object.entries(file.channels).map(([name, channel]) => ({ name, ...channel }));
  return {
    name: file.name,
    root,
    cwd: resolve(root, file.cwd),
    statuses: statuses ? Object.entries(statuses).map(([name, status]) => ({ name, ...status })) : DEFAULT_STATUSES,
    channels: channels.some((channel) => channel.name === GENERAL.name) ? channels : [GENERAL, ...channels],
    agents: Object.entries(file.agents).map(([name, agent]) => ({ name, ...agent })),
  };
}
