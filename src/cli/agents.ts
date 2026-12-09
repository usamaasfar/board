import { defineCommand } from "citty";
import { instructionPages, skillPath } from "../pages.ts";
import { client, snapshot } from "./client.ts";
import { json, print } from "./output.ts";

export default defineCommand({
  meta: { name: "agents", description: "List agents, from board.yaml, and their sessions" },
  args: json,
  run: async ({ args }) => {
    const { agents, sessions, pages } = await snapshot(await client());
    const exists = (path: string) => pages.some((page) => page.path === path);
    const lines = agents.flatMap((agent) => {
      const own = sessions.filter((session) => session.agent === agent.name).map((session) => session.id);
      const facts = [agent.model, agent.thinking, agent.workspace ?? "cwd", ...agent.mcp];
      // Pages an agent names but nobody has written yet are left out of its prompt; say so.
      const missing = [...instructionPages(agent), ...agent.skills.map(skillPath)].filter((path) => !exists(path));
      const scopes = Object.entries(agent.pages).map(([path, level]) => `${path} ${level}`);
      return [
        `${agent.name}  ${facts.join(" · ")}${own.length ? `  ${own.join(", ")}` : ""}`,
        ...(scopes.length ? [`  pages: ${scopes.join(", ")}`] : []),
        ...(agent.skills.length ? [`  skills: ${agent.skills.join(", ")}`] : []),
        ...(missing.length ? [`  no page yet: ${missing.join(", ")}`] : []),
      ];
    });
    print({ agents, sessions }, lines.join("\n"), args.json);
  },
});
