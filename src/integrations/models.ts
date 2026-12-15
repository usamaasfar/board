import type { Models } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { Worker } from "../config/schema.ts";
import type { Auth } from "./auth.ts";

/** Every built-in provider, signed in with the Board's logins, or API keys from the environment. */
export const loadModels = (auth: Auth): Models => builtinModels({ credentials: auth.models });

/** `anthropic/claude-opus-5-5`: `["anthropic", "claude-opus-5-5"]`. */
export function splitModel(model: string): [provider: string, id: string] {
  const slash = model.indexOf("/");
  return [model.slice(0, slash), model.slice(slash + 1)];
}

/** The providers `workers` use, each with its workers' names. */
export function providersOf(workers: Worker[]): Map<string, string[]> {
  const providers = new Map<string, string[]>();
  for (const worker of workers) {
    const [provider] = splitModel(worker.model);
    providers.set(provider, [...(providers.get(provider) ?? []), worker.name]);
  }
  return providers;
}

/** What keeps `workers` from running: a model pi-ai doesn't know, or a provider with no key or login. */
export async function modelProblems(models: Models, workers: Worker[]): Promise<string[]> {
  const unknown = workers
    .filter((worker) => !models.getModel(...splitModel(worker.model)))
    .map((worker) => `${worker.name}: unknown model "${worker.model}".`);
  const unsigned = [];
  for (const [provider, names] of providersOf(workers))
    if (!(await models.checkAuth(provider)))
      unsigned.push(`${names.join(", ")}: ${provider} isn't signed in. Run board login.`);
  return [...unknown, ...unsigned];
}
