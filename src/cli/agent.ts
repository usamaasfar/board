import { defineCommand } from "citty";
import { instructionPages, skillPath } from "../pages.ts";
import { client, snapshot } from "./client.ts";
import { json, print } from "./output.ts";

export default defineCommand({
  meta: { name: "agent", description: "List the agents: model, thinking, sessions; pages they name that don't exist" },
  args: json,
  run: async ({ args }) => {
    const { agents, sessions, busy, pages } = await snapshot(await client());
    const width = Math.max(0, ...agents.map((agent) => agent.name.length));
    const lines = agents.map((agent) => {
      const own = sessions.filter((session) => session.agent === agent.name);
      const working = own.filter((session) => busy.includes(session.id)).length;
      const count = own.length
        ? `${own.length} session${own.length > 1 ? "s" : ""} · ${working} working`
        : "no sessions";
      // Pages an agent names but nobody has written yet are left out of its prompt; say so.
      const missing = [...instructionPages(agent), ...agent.skills.map(skillPath)].filter(
        (path) => !pages.some((page) => page.path === path),
      );
      const model = agent.model.split("/").at(-1);
      return [
        `${agent.name.padEnd(width)}  ${model} · ${agent.thinking}  ${count}`,
        ...(missing.length ? [`  missing: ${missing.join(", ")}`] : []),
      ].join("\n");
    });
    print(agents, lines.join("\n") || "No agents.", args.json);
  },
});
