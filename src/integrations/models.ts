import type { Models } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { Agent } from "../config/config.ts";
import type { Auth } from "./auth.ts";

/** Every built-in provider, signed in with the Board's logins, or API keys from the environment. */
export const loadModels = (auth: Auth): Models => builtinModels({ credentials: auth.models });

/** `anthropic/claude-opus-5-5`: `["anthropic", "claude-opus-5-5"]`. */
export function splitModel(model: string): [provider: string, id: string] {
  const slash = model.indexOf("/");
  return [model.slice(0, slash), model.slice(slash + 1)];
}

/** The providers `agents` use, each with its agents' names. */
export function providersOf(agents: Agent[]): Map<string, string[]> {
  const providers = new Map<string, string[]>();
  for (const agent of agents) {
    const [provider] = splitModel(agent.model);
    providers.set(provider, [...(providers.get(provider) ?? []), agent.name]);
  }
  return providers;
}

/** What keeps `agents` from running: a model pi-ai doesn't know, or a provider with no key or login. */
export async function modelProblems(models: Models, agents: Agent[]): Promise<string[]> {
  const unknown = agents
    .filter((agent) => !models.getModel(...splitModel(agent.model)))
    .map((agent) => `${agent.name}: unknown model "${agent.model}".`);
  const unsigned = [];
  for (const [provider, names] of providersOf(agents))
    if (!(await models.checkAuth(provider)))
      unsigned.push(`${names.join(", ")}: ${provider} isn't signed in. Run board login.`);
  return [...unknown, ...unsigned];
}
