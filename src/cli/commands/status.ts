import { defineCommand } from "citty";
import { mcpUrlOf, tilde } from "../../config/paths.ts";
import { authorNote } from "../../shared/author.ts";
import { find, health, registrations } from "../boards.ts";

export default defineCommand({
  meta: { name: "status", description: "The Boards on this machine, and whether each runs" },
  args: { name: { type: "positional", required: false, description: "A Board's name" } },
  run: async ({ args }) => {
    const all = args.name === undefined ? await registrations() : [await find(args.name)];
    if (all.length === 0) return console.log("No Board is registered. Run board start <path>.");
    for (const reg of all) {
      const running = await health(reg);
      console.log(`${reg.name}  ${running ? `running  ${mcpUrlOf(reg.port)}` : "stopped"}  ${tilde(reg.file)}`);
      if (running?.ready && running.author) console.log(`  Commits: ${authorNote(running.author, tilde(running.cwd))}`);
      if (running?.ready && running.settings) {
        const { manager, workers } = running.settings;
        console.log(`  Manager: ${manager.model} (${manager.thinking})`);
        for (const worker of workers) console.log(`  ${worker.name}: ${worker.model} (${worker.thinking})`);
      }
    }
  },
});
