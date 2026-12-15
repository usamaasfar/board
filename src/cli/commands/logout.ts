import { createInterface } from "node:readline/promises";
import { defineCommand } from "citty";
import { loadConfig } from "../../config/load.ts";
import { boardPaths } from "../../config/paths.ts";
import { Auth } from "../../integrations/auth.ts";
import { find } from "../boards.ts";
import { choose, signInTargets } from "./login.ts";

export default defineCommand({
  meta: { name: "logout", description: "Remove a Board's sign-in to a model provider or MCP server" },
  args: { name: { type: "positional", required: false, description: "A Board's name" } },
  run: async ({ args }) => {
    const reg = await find(args.name);
    const config = await loadConfig(reg.file);
    const targets = signInTargets(config);
    if (targets.length === 0) throw new Error(`${reg.name}'s workers use nothing to sign out of.`);
    const ask = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const target = await choose(ask, `Sign ${reg.name} out of`, targets);
      const server = config.mcp.find(({ name }) => name === target);
      await new Auth(boardPaths(reg.name).auth).forget(server ? { url: server.url } : { provider: target });
      console.log(`Signed out of ${target}.${server ? " Run board reload to apply it." : ""}`);
    } finally {
      ask.close();
    }
  },
});
