import { defineCommand } from "citty";
import { client } from "../client.ts";
import { json, print } from "../output.ts";

export default defineCommand({
  meta: { name: "create", description: "Start a session of an agent, idle until you give it work" },
  args: {
    agent: { type: "positional", required: true, description: "Agent: frontender" },
    sandbox: { type: "string", description: "Work in this sandbox (sb-4), with the coding tools; none without it" },
    ...json,
  },
  run: async ({ args }) => {
    const session = await (await client()).session.create({ agent: args.agent, sandbox: args.sandbox });
    print(session, `${session.id}  ${session.sandbox ?? "no sandbox"}`, args.json);
  },
});
