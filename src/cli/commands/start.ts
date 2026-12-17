import { closeSync, openSync } from "node:fs";
import { defineCommand } from "citty";
import { loadConfig } from "../../config/load.ts";
import { boardPaths, mcpUrlOf, tilde } from "../../config/paths.ts";
import { authorNote } from "../../shared/author.ts";
import { freePort, health, type Registration, register, registration } from "../boards.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** This program run again, as `board serve`: from source it is bun and the script, compiled it is the binary. */
const self = () => (process.argv[1]?.endsWith(".ts") ? [process.execPath, process.argv[1]] : [process.execPath]);

/** Runs the Board's process in the background, and waits until it serves. */
export async function launch(reg: Registration): Promise<void> {
  const path = boardPaths(reg.name).log;
  const log = openSync(path, "a");
  const offset = Bun.file(path).size;
  const child = Bun.spawn([...self(), "serve", reg.file, "--port", String(reg.port)], {
    stdin: "ignore",
    stdout: log,
    stderr: log,
    detached: true,
  });
  closeSync(log);
  child.unref();
  for (let waited = 0; !(await health(reg))?.ready; waited += 200) {
    if (child.exitCode !== null) {
      // Show this launch's error at the CLI as well as keeping it in the Board log.
      const file = Bun.file(path);
      const detail = (
        await file
          .slice(Math.max(offset, file.size - 8192))
          .text()
          .catch(() => "")
      ).trim();
      throw new Error(`didn't start.${detail ? `\n${detail}\n` : " "}See ${path}.`);
    }
    if (waited > 60_000) throw new Error(`didn't start. See ${path}.`);
    await sleep(200);
  }
}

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
