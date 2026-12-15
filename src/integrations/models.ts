import { getSupportedThinkingLevels, type Models, type ModelsStore } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { Worker } from "../config/schema.ts";
import type { Auth } from "./auth.ts";

/** Every built-in provider, signed in with the Board's logins, or API keys from the environment. */
export const loadModels = (auth?: Auth, modelsStore?: ModelsStore): Models =>
  builtinModels({ credentials: auth?.models, modelsStore });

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

async function providerStatus(models: Models, id: string, signal: AbortSignal) {
  const signedIn = await models.checkAuth(id, { signal }).then(Boolean, () => undefined);
  if (signedIn === undefined) return { signedIn, problem: "couldn't check sign-in" };
  if (signedIn && models.getProvider(id)?.refreshModels) {
    const { aborted, errors } = await models.refresh({ providers: [id], signal });
    if (aborted || errors.has(id)) return { signedIn, problem: "couldn't refresh models" };
  }
  return { signedIn };
}

/** Load the catalogs checked for the accepted configuration, without fetching them a second time. */
export async function refreshModels(models: Models, workers: Worker[]): Promise<void> {
  const providers = [...providersOf(workers).keys()].filter((id) => models.getProvider(id)?.refreshModels);
  if (providers.length) await models.refresh({ providers, allowNetwork: false });
}

async function providerCatalog(models: Models, id: string) {
  const signal = AbortSignal.timeout(3_000);
  const status = await providerStatus(models, id, signal);
  if (!status.signedIn || !models.getProvider(id)?.filterModels) return { ...status, catalog: models.getModels(id) };
  try {
    return { ...status, catalog: await models.getAvailable(id, { signal }) };
  } catch {
    return { ...status, catalog: [], problem: "couldn't check account models" };
  }
}

/** The chat models a Board can configure. An exact provider ID takes precedence over a broader search. */
export async function modelCatalog(models: Models, filter?: string) {
  const query = filter?.toLowerCase() ?? "";
  const exact = models.getProvider(query);
  const providers = exact ? [exact] : models.getProviders();
  const catalog = await Promise.all(
    providers.map(async ({ id: provider }) => {
      const { catalog: all, ...status } = await providerCatalog(models, provider);
      const matches = provider.includes(query)
        ? all
        : all.filter(
            ({ id, name }) => `${provider}/${id.toLowerCase()}`.includes(query) || name.toLowerCase().includes(query),
          );
      return {
        provider,
        ...status,
        models: matches.map((model) => ({
          id: `${provider}/${model.id}`,
          contextWindow: model.contextWindow,
          thinking: getSupportedThinkingLevels(model),
          cost: model.cost,
        })),
      };
    }),
  );
  return catalog
    .filter(({ provider, models }) => provider.includes(query) || models.length)
    .sort((a, b) => Number(!!b.signedIn) - Number(!!a.signedIn) || a.provider.localeCompare(b.provider));
}

/** Model IDs often differ by one character. Count the fewest edits, reusing one row of distances at a time. */
function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 0; i < a.length; i++) {
    let left = i + 1;
    let diagonal = i;
    row = [
      left,
      ...row.slice(1).map((above, j) => {
        left = Math.min(left + 1, above + 1, diagonal + Number(a[i] !== b[j]));
        diagonal = above;
        return left;
      }),
    ];
  }
  return row.at(-1) ?? 0;
}

function unknownModel(modelId: string, catalog: ReturnType<Models["getModels"]>): string {
  let closest: { model: string; provider: string; distance: number } | undefined;
  for (const model of catalog) {
    const id = `${model.provider}/${model.id}`;
    const distance = editDistance(modelId, id);
    if (!closest || distance < closest.distance) closest = { model: id, provider: model.provider, distance };
  }
  const suggestion = closest ? ` Did you mean "${closest.model}"?` : "";
  return `unknown model "${modelId}".${suggestion} Run board models ${closest?.provider ?? splitModel(modelId)[0]}.`;
}

/** Validate against a fresh collection, never the already-running Board's catalog. */
export async function checkModels(models: Models, workers: Worker[]): Promise<string[]> {
  const used = providersOf(workers);
  const catalogs = new Map(
    await Promise.all([...used.keys()].map(async (id) => [id, await providerCatalog(models, id)] as const)),
  );
  const problems = [];
  for (const worker of workers) {
    const [provider, id] = splitModel(worker.model);
    const status = catalogs.get(provider);
    const model = status?.catalog.find((entry) => entry.id === id);
    if (!model) {
      const candidates = models.getProvider(provider) ? (status?.catalog ?? []) : models.getModels();
      const note = status?.signedIn && status.problem ? ` (${provider} ${status.problem}.)` : "";
      problems.push(`${worker.name}: ${unknownModel(worker.model, candidates)}${note}`);
      continue;
    }
    const levels = getSupportedThinkingLevels(model);
    if (!levels.includes(worker.thinking))
      problems.push(
        `${worker.name}: thinking "${worker.thinking}" isn't supported by "${worker.model}". Supported levels: ${levels.join(", ")}.`,
      );
  }
  for (const [provider, names] of used) {
    const status = catalogs.get(provider);
    if (!models.getProvider(provider) || status?.signedIn) continue;
    problems.push(`${names.join(", ")}: ${provider} ${status?.problem ?? "isn't signed in. Run board login"}.`);
  }
  return problems;
}
