import { defineCommand } from "citty";
import { client } from "../client.ts";
import { durationOf } from "../output.ts";

export default defineCommand({
  meta: { name: "exec", description: "Run a command in a sandbox's VM, in its clone; exits with the command's code" },
  args: {
    id: { type: "positional", required: true, description: "Sandbox id: sb-4" },
    timeout: { type: "string", description: "Kill it after this long: 30s, 10m" },
  },
  run: async ({ args, rawArgs }) => {
    // Everything after `--` is the command, as typed: `board sandbox exec sb-4 -- bun test --watch`.
    const dash = rawArgs.indexOf("--");
    const command = dash < 0 ? args._.slice(1).join(" ") : rawArgs.slice(dash + 1).join(" ");
    if (!command) {
      console.error("Name a command: board sandbox exec sb-4 -- bun test");
      process.exit(1);
    }
    const signal = args.timeout === undefined ? undefined : AbortSignal.timeout(durationOf(args.timeout));
    for await (const part of await (await client()).sandbox.exec({ id: args.id, command }, { signal })) {
      if ("output" in part) process.stdout.write(part.output);
      else process.exitCode = part.code;
    }
  },
});
