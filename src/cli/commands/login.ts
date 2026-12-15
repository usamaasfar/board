import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface, type Interface } from "node:readline/promises";
import type { AuthInteraction, AuthType } from "@earendil-works/pi-ai";
import { defineCommand } from "citty";
import { loadConfig, loadEnv } from "../../config/load.ts";
import { boardPaths, deviceIdFile } from "../../config/paths.ts";
import type { Config } from "../../config/schema.ts";
import { Auth } from "../../integrations/auth.ts";
import { connectMcp, McpSignInRequired, signInMcp } from "../../integrations/mcp.ts";
import { loadModels, providersOf } from "../../integrations/models.ts";
import { find } from "../boards.ts";

/** This installation's id, kept across Boards: some sign-ins need it to stay the same. */
function deviceId(): string {
  if (existsSync(deviceIdFile)) return readFileSync(deviceIdFile, "utf8").trim();
  const id = randomUUID();
  writeFileSync(deviceIdFile, id);
  return id;
}

export async function choose(
  ask: Interface,
  message: string,
  options: readonly { id: string; label: string }[],
): Promise<string> {
  for (const [index, { label }] of options.entries()) console.log(`  ${index + 1}. ${label}`);
  const answer = Number(await ask.question(`${message} (1-${options.length}): `));
  const chosen = options[answer - 1];
  if (!chosen) throw new Error("Not one of the choices.");
  return chosen.id;
}

/** pi-ai's sign-in questions and links, on the terminal. */
function interaction(ask: Interface): AuthInteraction {
  return {
    prompt: async (prompt) => {
      if (prompt.type === "select") return choose(ask, prompt.message, prompt.options);
      return ask.question(`${prompt.message}: `, { signal: prompt.signal });
    },
    notify: (event) => {
      if (event.type === "auth_url") console.log(`${event.instructions ?? "Sign in in your browser"}:\n  ${event.url}`);
      else if (event.type === "device_code") console.log(`Enter code ${event.userCode} at ${event.verificationUri}`);
      else if ("message" in event) console.log(event.message);
    },
  };
}

/** What a Board can be signed in to: its model providers and its MCP servers. */
export function signInTargets(config: Config): { id: string; label: string }[] {
  return [
    ...[...providersOf([config.manager, ...config.workers]).keys()].map((id) => ({ id, label: `${id} (models)` })),
    ...config.mcp.map(({ name }) => ({ id: name, label: `${name} (MCP server)` })),
  ];
}

export default defineCommand({
  meta: { name: "login", description: "Sign a Board in to a model provider or MCP server its workers use" },
  args: { name: { type: "positional", required: false, description: "A Board's name" } },
  run: async ({ args }) => {
    const reg = await find(args.name);
    const config = await loadConfig(reg.file);
    loadEnv(config);
    const auth = new Auth(boardPaths(reg.name).auth);
    const models = loadModels(auth);

    const targets = signInTargets(config);
    if (targets.length === 0) throw new Error(`${reg.name}'s workers use nothing to sign in to.`);

    const ask = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const target = await choose(ask, `Sign ${reg.name} in to`, targets);
      const server = config.mcp.find(({ name }) => name === target);
      if (server) {
        const signal = AbortSignal.timeout(5 * 60_000);
        await signInMcp(
          new McpSignInRequired(server),
          auth,
          (url) => console.log(`Sign in in your browser:\n  ${url}`),
          async (abort) =>
            (await ask.question("Or paste the redirect URL here: ", { signal: AbortSignal.any([signal, abort]) })) ||
            undefined,
          signal,
        );
        await (await connectMcp(server, auth)).close();
      } else {
        const provider = models.getProvider(target);
        const methods: { id: AuthType; label: string }[] = [];
        if (provider?.auth?.oauth)
          methods.push({ id: "oauth", label: provider.auth.oauth.loginLabel ?? provider.auth.oauth.name });
        if (provider?.auth?.apiKey?.login) methods.push({ id: "api_key", label: provider.auth.apiKey.name });
        if (!methods[0]) throw new Error(`${target} can't be signed in to here.`);
        const method = methods.length === 1 ? methods[0].id : await choose(ask, "Sign in with", methods);
        await models.login(target, method as AuthType, interaction(ask), { agentName: "board", getDeviceId: deviceId });
      }
      console.log(`Signed in to ${target}.${server ? " Run board reload to connect it." : ""}`);
    } finally {
      ask.close();
    }
  },
});
