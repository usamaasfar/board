import { defineCommand } from "citty";
import { loadConfig } from "../../config/load.ts";
import { mcpUrlOf, tilde } from "../../config/paths.ts";
import { authorNote } from "../../shared/author.ts";
import { freePort, health, register, type Registration, registration } from "../boards.ts";
import { launch } from "../process.ts";

export default defineCommand({
  meta: { name: "start", description: "Start a Board: its process, and its MCP endpoint for your coding agent" },
  args: { path: { type: "positional", default: ".", description: "A board.yaml, or the directory with one" } },
  run: async ({ args }) => {
    const config = await loadConfig(args.path);
    const known = await registration(config.name);
    const reg: Registration = { name: config.name, file: config.file, port: known?.port ?? (await freePort()) };
    await register(reg);
    if (!(await health(reg))) await launch(reg);
    const running = await health(reg);
    console.log(`${reg.name} is running.\nMCP: ${mcpUrlOf(reg.port)}`);
    if (running?.author) console.log(`Commits: ${authorNote(running.author, tilde(running.cwd))}`);
    for (const warning of running?.warnings ?? []) console.warn(warning);
  },
});
