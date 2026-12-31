import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { defineCommand } from "citty";
import { loadConfig } from "../../config/load.ts";
import { mcpUrlOf, tilde } from "../../config/paths.ts";
import { authorNote } from "../../shared/author.ts";
import { freePort, health, register, type Registration, registration } from "../boards.ts";
import { launch } from "../process.ts";

/** The same file's real path when it exists, else its resolved path: a directory and its board.yaml agree. */
const canonical = (file: string) => realpath(file).catch(() => resolve(file));

function parsePort(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new Error(`Port must be a number, not "${value}".`);
  const port = Number(value);
  if (port < 1 || port > 65535) throw new Error(`Port must be between 1 and 65535, not ${port}.`);
  return port;
}

export default defineCommand({
  meta: { name: "start", description: "Start a Board: its process, and its MCP endpoint for your coding agent" },
  args: {
    path: { type: "positional", default: ".", description: "A board.yaml, or the directory with one" },
    port: {
      type: "string",
      description: "The port its MCP endpoint keeps (default: its registered port, or a free one)",
    },
  },
  run: async ({ args }) => {
    const config = await loadConfig(args.path);
    const known = await registration(config.name);
    if (known && (await canonical(known.file)) !== (await canonical(config.file))) {
      throw new Error(
        `${config.name} is already registered to ${known.file}. Start that file, or choose a distinct name in ${config.file}.`,
      );
    }
    const requested = parsePort(args.port);
    if (known && requested !== undefined && requested !== known.port && (await health(known))) {
      throw new Error(
        `${config.name} is running on port ${known.port}. Stop it before starting it on port ${requested}.`,
      );
    }
    const reg: Registration = {
      name: config.name,
      file: config.file,
      port: requested ?? known?.port ?? (await freePort()),
    };
    await register(reg);
    if (!(await health(reg))) await launch(reg);
    const running = await health(reg);
    console.log(`${reg.name} is running.\nMCP: ${mcpUrlOf(reg.port)}`);
    if (running?.author) console.log(`Commits: ${authorNote(running.author, tilde(running.cwd))}`);
    for (const warning of running?.warnings ?? []) console.warn(warning);
  },
});
