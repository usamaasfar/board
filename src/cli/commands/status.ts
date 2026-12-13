import { homedir } from "node:os";
import { defineCommand } from "citty";
import { boardPaths, mcpUrlOf } from "../../paths.ts";
import { find, health, registrations, reporting } from "../boards.ts";
import { newer } from "../version.ts";

export default defineCommand({
  meta: { name: "status", description: "Every Board, running or stopped, or one Board in detail" },
  args: { name: { type: "positional", required: false, description: "A Board's name" } },
  run: ({ args }) =>
    reporting(async () => {
      if (args.name !== undefined) {
        const reg = await find(args.name);
        const running = await health(reg);
        const paths = boardPaths(reg.name);
        console.log(
          [
            `${reg.name}  ${running ? "running" : "stopped"}`,
            `  config  ${short(reg.file)}`,
            `  port    ${reg.port}`,
            ...(running ? [`  pid     ${running.pid}`, `  MCP     ${mcpUrlOf(reg.port)}`] : []),
            `  data    ${short(paths.dir)}`,
            `  log     ${short(paths.log)}`,
          ].join("\n"),
        );
        return;
      }
      const regs = await registrations();
      if (!regs.length) console.log("No Boards yet. board start <path> starts one.");
      for (const reg of regs) {
        const running = await health(reg);
        console.log(`${running ? "running" : "stopped"}  ${reg.name}  ${short(reg.file)}  ${reg.port}`);
      }
      const available = await newer();
      if (available) console.log(`\nboard ${available} is available: board update`);
    }),
});

const short = (path: string) => path.replace(homedir(), "~");
