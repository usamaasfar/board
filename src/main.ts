import { parseArgs } from "node:util";
import { commands } from "./cli.ts";
import { ensureServer, isRunning } from "./client.ts";
import { paths } from "./paths.ts";

const USAGE = `board: a workplace for AI agents.

  board                              open the TUI (starts the server if needed)
  board serve                        run the server in the foreground
  board stop                         stop the server

  board tasks                        list tasks
  board task create <title> [-d <description>]
  board task assign <id> <session|worker>
  board task move <id> <status>

  board workers                      list workers and their sessions

Add --json for machine-readable output.`;

const { values, positionals } = parseArgs({
  options: {
    description: { type: "string", short: "d" },
    json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
  allowPositionals: true,
});
const [command, ...args] = positionals;
const root = process.cwd();

if (values.help) {
  console.log(USAGE);
} else if (command === undefined) {
  await ensureServer(root);
  const { openTui } = await import("./tui/index.ts");
  await openTui(root);
} else if (command === "serve") {
  const { serve } = await import("./server/index.ts");
  await serve(root);
} else if (command === "stop") {
  if (await isRunning(root)) process.kill(Number(await Bun.file(paths(root).pid).text()), "SIGTERM");
} else {
  await ensureServer(root);
  try {
    await commands(root, command, args, { description: values.description, json: values.json ?? false });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
