import { defineCommand } from "citty";
import type { Config } from "../config.ts";
import { connectMcp, McpSignInRequired } from "../mcp.ts";
import { loadModels, providersOf } from "../models.ts";
import { cancelled, Screen } from "./screen.ts";
import { browserSignIn, check, login } from "./setup.ts";

export default defineCommand({
  meta: {
    name: "login",
    description:
      "Sign in again to a model provider or MCP server the agents use: a new key, another method, a new token",
  },
  args: {
    name: { type: "positional", required: false, description: "A provider (openai-codex) or MCP server (exa)" },
    path: { type: "string", description: "board.yaml, or a directory with one; the one here by default" },
  },
  run: async ({ args }) => {
    const screen = new Screen();
    try {
      const config = await check(screen, args.path ?? process.env.BOARD_FILE ?? ".");
      if (!config) {
        process.exitCode = 1;
        return;
      }
      const choices = await signIns(config);
      if (args.name !== undefined && !choices.some((choice) => choice.value === args.name)) {
        const names = choices.map((choice) => choice.value).join(", ");
        throw new Error(`The agents don't use "${args.name}". They use: ${names || "nothing to sign in to"}.`);
      }
      if (!screen.interactive) throw new Error("Run board login in a terminal: signing in asks questions.");
      const name = args.name ?? (await screen.select("Sign in again to", choices));
      const models = loadModels();
      const server = config.mcp.find((server) => server.name === name);
      if (server) {
        await browserSignIn(screen, new McpSignInRequired(server));
        await (await connectMcp(server)).close();
      } else if (!(await login(screen, models, name))) throw new Error(`${name} can't be signed in to here.`);
      screen.ok(name, "signed in · the workspace uses it from its next request");
    } catch (error) {
      if (error === cancelled || screen.signal.aborted) screen.note("Cancelled.");
      else screen.fail(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    } finally {
      await screen.close();
    }
  },
});

/** The providers and MCP servers `config`'s agents use, with how each is signed in now and who uses it. */
async function signIns(config: Config) {
  const models = loadModels();
  const hires = [config.manager, ...config.agents];
  const providers = await Promise.all(
    [...providersOf(hires)].map(async ([provider, agents]) => {
      const auth = await models.checkAuth(provider);
      const how = auth ? (auth.source ?? auth.type) : "not signed in";
      return { value: provider, label: provider, description: `${how} · ${agents.join(", ")}` };
    }),
  );
  const servers = config.mcp.map((server) => {
    const agents = hires.filter((agent) => agent.mcp.includes(server.name)).map((agent) => agent.name);
    return { value: server.name, label: server.name, description: `MCP · ${agents.join(", ") || "no agent uses it"}` };
  });
  return [...providers, ...servers];
}
