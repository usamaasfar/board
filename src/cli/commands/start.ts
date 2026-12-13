import { homedir } from "node:os";
import { defineCommand } from "citty";
import { Auth } from "../../integrations/auth.ts";
import { boardPaths, mcpUrlOf } from "../../paths.ts";
import { cancelled, Screen } from "../../tui/screen.ts";
import { each, freePort, health, isFree, launch, register, registration, stop } from "../boards.ts";
import { check, prepare } from "../setup.ts";

export default defineCommand({
  meta: { name: "start", description: "Start the Board of a board.yaml, or of a directory with one" },
  args: {
    path: { type: "positional", required: true, description: "A board.yaml, or a directory with one" },
    port: { type: "string", description: "The port of its URL; it keeps the one it has, or takes a free one" },
  },
  run: async ({ args }) => {
    if (!(await start(args.path, args.port === undefined ? undefined : Number(args.port)))) process.exitCode = 1;
  },
});

export const restart = defineCommand({
  meta: { name: "restart", description: "Stop a Board and start it again from its board.yaml, keeping its URL" },
  args: {
    name: { type: "positional", required: false, description: "A Board's name" },
    all: { type: "boolean", description: "Every running Board" },
  },
  run: async ({ args }) => {
    const ok = await each(args.name, args.all === true, async (reg) => {
      await stop(reg);
      if (!(await start(reg.file))) throw new Error("didn't start.");
      return `${reg.name}: restarted.`;
    });
    if (!ok) process.exitCode = 1;
  },
});

/**
 * Starts the Board of `path`: checks its `board.yaml`, registers its name (refusing a name another file has), signs it
 * in and pulls its sandbox image, then starts its process on its port and waits until it's ready. A Board that already
 * runs from this file just says where. True when it runs.
 */
async function start(path: string, port?: number): Promise<boolean> {
  const screen = new Screen();
  try {
    const config = await check(screen, path);
    if (!config) return false;
    const known = await registration(config.name);
    if (known && known.file !== config.file) {
      screen.fail(
        `The Board "${config.name}" is ${shortPath(known.file)}.`,
        `Rename one in its board.yaml; if that Board is gone, delete ${shortPath(boardPaths(config.name).dir)}.`,
      );
      return false;
    }
    if (known && (await health(known))) {
      if (port !== undefined && port !== known.port) {
        screen.fail(`${config.name} runs on port ${known.port}.`, `Stop it first to move it to ${port}.`);
        return false;
      }
      screen.ok(`${config.name} is running`, mcpUrlOf(known.port));
      return true;
    }
    if (!(await prepare(screen, config, new Auth(boardPaths(config.name).auth)))) return false;
    const chosen = port ?? known?.port ?? (await freePort());
    if (!isFree(chosen)) {
      screen.fail(
        `Port ${chosen} is in use by another process.`,
        port === undefined ? `Free it to keep ${config.name}'s URL, or pass --port to move it.` : "Choose another.",
      );
      return false;
    }
    const reg = { name: config.name, file: config.file, port: chosen };
    await register(reg);
    screen.section("Board");
    const started = await launch(reg);
    screen.ok(`${config.name} is running`, `pid ${started.pid}`);
    screen.note(`MCP: ${mcpUrlOf(reg.port)}`);
    return true;
  } catch (error) {
    if (error === cancelled || screen.signal.aborted) screen.note("Cancelled.");
    else screen.fail(error instanceof Error ? error.message : String(error));
    return false;
  } finally {
    await screen.close();
  }
}

const shortPath = (path: string) => path.replace(homedir(), "~");
