import { defineCommand } from "citty";
import { mcpUrlOf, tilde } from "../../config/paths.ts";
import { authorNote } from "../../shared/author.ts";
import { health, registrations } from "../boards.ts";

export default defineCommand({
  meta: { name: "status", description: "The Boards on this machine, and whether each runs" },
  run: async () => {
    const all = await registrations();
    if (all.length === 0) return console.log("No Board is registered. Run board start <path>.");
    for (const reg of all) {
      const running = await health(reg);
      console.log(`${reg.name}  ${running ? `running  ${mcpUrlOf(reg.port)}` : "stopped"}  ${tilde(reg.file)}`);
      // Only when it isn't the developer: that's the case they need to act on.
      if (running?.author && !running.author.fromGit)
        console.log(`  Commits: ${authorNote(running.author, tilde(running.cwd))}`);
    }
  },
});
