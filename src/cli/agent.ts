import { defineCommand } from "citty";
import { instructionPages, skillProblem } from "../pages.ts";
import { client, snapshot } from "./client.ts";
import { json, print } from "./output.ts";

export default defineCommand({
  meta: { name: "agent", description: "List the agents: model, thinking, sessions; pages and skills they can't use" },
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
      // What an agent names but can't use is left out of its prompt; say so: pages nobody has written yet, and skills
      // that aren't valid.
      const missing = instructionPages(agent)
        .filter((path) => !pages.some((page) => page.path === path))
        .map((path) => `${path} doesn't exist`);
      const problems = [...missing, ...agent.skills.flatMap((name) => skillProblem(name, pages) ?? [])];
      const model = agent.model.split("/").at(-1);
      return [
        `${agent.name.padEnd(width)}  ${model} · ${agent.thinking}  ${count}`,
        ...problems.map((problem) => `  ${problem}`),
      ].join("\n");
    });
    print(agents, lines.join("\n") || "No agents.", args.json);
  },
});
