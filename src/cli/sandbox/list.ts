import { defineCommand } from "citty";
import { client, snapshot } from "../client.ts";
import { json, print } from "../output.ts";

export default defineCommand({
  meta: { name: "ls", alias: "list", description: "List sandboxes: template, running or stopped, sessions" },
  args: json,
  run: async ({ args }) => {
    const { sandboxes, sessions, runningSandboxes } = await snapshot(await client());
    const lines = sandboxes.map((sandbox) => {
      const own = sessions.filter((session) => session.sandbox === sandbox.id).map((session) => session.id);
      const state = runningSandboxes.includes(sandbox.id) ? "running" : "stopped";
      return `${sandbox.id}  ${sandbox.template}  ${state}${own.length ? `  ${own.join(", ")}` : ""}`;
    });
    print(sandboxes, lines.join("\n") || "No sandboxes. Create one with `board sandbox new`.", args.json);
  },
});
