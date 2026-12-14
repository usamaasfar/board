import { defineCommand } from "citty";
import { type Config, loadConfig, loadEnv } from "../../config/config.ts";
import { boardPaths } from "../../config/paths.ts";
import { Auth } from "../../integrations/auth.ts";
import { connectMcp, McpSignInRequired } from "../../integrations/mcp.ts";
import { loadModels, providersOf } from "../../integrations/models.ts";
import { cancelled, Screen } from "../../tui/screen.ts";
import { find, health, type Registration, registrations } from "../boards.ts";
import { browserSignIn, login as signIn } from "../setup.ts";

const args = { name: { type: "positional", required: false, description: "A Board's name" } } as const;

export default defineCommand({
  meta: {
    name: "login",
    description: "Sign a Board in to a model provider or MCP server its workers use: a new key, another method",
  },
  args,
  run: async ({ args }) =>
    withScreen(async (screen) => {
      const { reg, config, auth } = await choose(screen, args.name);
      const choices = await signIns(config, auth);
      if (!choices.length) throw new Error(`${reg.name}'s workers use nothing to sign in to.`);
      const name = await screen.select(`Sign ${reg.name} in to`, choices);
      const server = config.mcp.find((server) => server.name === name);
      if (server) {
        await browserSignIn(screen, new McpSignInRequired(server), auth);
        await (await connectMcp(server, auth)).close();
      } else if (!(await signIn(screen, loadModels(auth), name)))
        throw new Error(`${name} can't be signed in to here.`);
      const running = await health(reg);
      screen.ok(name, running && server ? "signed in · board reload connects it" : "signed in");
    }),
});

export const logout = defineCommand({
  meta: { name: "logout", description: "Remove one of a Board's sign-ins" },
  args,
  run: async ({ args }) =>
    withScreen(async (screen) => {
      const { reg, config, auth } = await choose(screen, args.name);
      const saved = await auth.read();
      const choices = [
        ...Object.keys(saved.models).map((provider) => ({
          value: `model:${provider}`,
          label: provider,
          description: "model provider",
        })),
        ...Object.keys(saved.mcp).map((url) => ({
          value: `mcp:${url}`,
          label: config.mcp.find((server) => server.url === url)?.name ?? url,
          description: "MCP server",
        })),
      ];
      if (!choices.length) throw new Error(`${reg.name} has no sign-ins.`);
      const choice = await screen.select(`Sign ${reg.name} out of`, choices);
      await auth.update((data) => {
        if (choice.startsWith("model:")) delete data.models[choice.slice(6)];
        else delete data.mcp[choice.slice(4)];
      });
      screen.ok(choices.find((c) => c.value === choice)?.label ?? choice, `signed out of ${reg.name}`);
    }),
});

/** The Board `name` names, or the one registered, or the one the developer picks; with its config and sign-ins. */
async function choose(screen: Screen, name: string | undefined) {
  let reg: Registration;
  if (name !== undefined) reg = await find(name);
  else {
    const regs = await registrations();
    if (!regs.length) throw new Error("No Boards yet. board start <path> starts one.");
    const picked =
      regs.length === 1
        ? regs[0]?.name
        : await screen.select(
            "Board",
            regs.map((r) => ({ value: r.name, label: r.name, description: r.file })),
          );
    reg = await find(picked ?? "");
  }
  const config = await loadConfig(reg.file);
  loadEnv(config);
  return { reg, config, auth: new Auth(boardPaths(reg.name).auth) };
}

/** The providers and MCP servers `config`'s workers use, with how each is signed in now and who uses it. */
async function signIns(config: Config, auth: Auth) {
  const models = loadModels(auth);
  const workers = [config.manager, ...config.workers];
  const providers = await Promise.all(
    [...providersOf(workers)].map(async ([provider, users]) => {
      const found = await models.checkAuth(provider);
      const how = found ? (found.source ?? found.type) : "not signed in";
      return { value: provider, label: provider, description: `${how} · ${users.join(", ")}` };
    }),
  );
  const servers = config.mcp.map((server) => {
    const users = workers.filter((worker) => worker.mcp.includes(server.name)).map((worker) => worker.name);
    return { value: server.name, label: server.name, description: `MCP · ${users.join(", ") || "no worker uses it"}` };
  });
  return [...providers, ...servers];
}

async function withScreen(work: (screen: Screen) => Promise<void>): Promise<void> {
  const screen = new Screen();
  try {
    if (!screen.interactive) throw new Error("Run this in a terminal: signing in asks questions.");
    await work(screen);
  } catch (error) {
    if (error === cancelled || screen.signal.aborted) screen.note("Cancelled.");
    else screen.fail(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    await screen.close();
  }
}
