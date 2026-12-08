import { defineCommand } from "citty";
import { client, snapshot } from "../client.ts";
import { json, print } from "../output.ts";

export default defineCommand({
  meta: { name: "ls", alias: "list", description: "List workspaces: branch, path and sessions" },
  args: json,
  run: async ({ args }) => {
    const { workspaces, sessions } = await snapshot(await client());
    const lines = workspaces.map((ws) => {
      const own = sessions.filter((session) => session.workspace === ws.id).map((session) => session.id);
      return `${ws.id}  ${ws.branch}  ${ws.path}${own.length ? `  ${own.join(", ")}` : ""}`;
    });
    print(workspaces, lines.join("\n") || "No workspaces.", args.json);
  },
});
