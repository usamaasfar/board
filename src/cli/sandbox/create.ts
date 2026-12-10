import { defineCommand } from "citty";
import { client } from "../client.ts";
import { json, print } from "../output.ts";

export default defineCommand({
  meta: { name: "create", description: "Create a sandbox: clone the repo, start its VM, run its template's setup" },
  args: {
    template: { type: "positional", required: false, description: "Template from board.yaml; the first by default" },
    ...json,
  },
  run: async ({ args }) => {
    const result = await (await client()).sandbox.create({ template: args.template });
    const { id, template, branch } = result.sandbox;
    print(result, [`${id}  ${template}  ${branch}`, result.setup.trimEnd()].filter(Boolean).join("\n"), args.json);
  },
});
