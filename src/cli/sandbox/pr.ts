import { defineCommand } from "citty";
import { client } from "../client.ts";
import { textOf } from "../output.ts";

export default defineCommand({
  meta: {
    name: "pr",
    description: "Commit a sandbox's pending work, push its branch to origin and open a pull request (gh)",
  },
  args: {
    id: { type: "positional", required: true, description: "Sandbox id: sb-4" },
    title: { type: "string", description: "Its title; from the commits when left out" },
    body: { type: "string", description: "Its description; - reads stdin" },
  },
  run: async ({ args }) => {
    const body = args.body === undefined ? undefined : await textOf(args.body);
    console.log(await (await client()).sandbox.pr({ id: args.id, title: args.title, body }));
  },
});
