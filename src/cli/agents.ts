import { defineCommand } from "citty";
import { client, snapshot } from "./client.ts";
import { json, print } from "./output.ts";

export default defineCommand({
  meta: { name: "agents", description: "List agents, from board.yaml, and their sessions" },
  args: json,
  run: async ({ args }) => {
    const { agents, sessions } = await snapshot(await client());
    const lines = agents.map((agent) => {
      const own = sessions.filter((session) => session.agent === agent.name).map((session) => session.id);
      const facts = [agent.model, agent.thinking, agent.workspace ?? "cwd", ...agent.mcp];
      return `${agent.name}  ${facts.join(" · ")}${own.length ? `  ${own.join(", ")}` : ""}`;
    });
    print({ agents, sessions }, lines.join("\n"), args.json);
  },
});
