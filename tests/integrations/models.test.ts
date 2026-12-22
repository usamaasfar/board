import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createModels, fauxProvider, InMemoryModelsStore, type Provider } from "@earendil-works/pi-ai";
import { loadConfig } from "../../src/config/load.ts";
import { checkModels, modelCatalog, refreshModels } from "../../src/integrations/models.ts";
import { createFixture } from "../support/room-board.ts";

describe("modelCatalog with pi-ai", () => {
  test("lists the available IDs and thinking levels from a real collection", async () => {
    const faux = fauxProvider({
      provider: "demo",
      models: [
        { id: "fast", reasoning: false },
        { id: "think", reasoning: true },
      ],
    });
    const models = createModels();
    models.setProvider({ ...faux.provider, filterModels: (entries) => entries.filter(({ id }) => id !== "fast") });

    const rows = await modelCatalog(models, "demo");

    expect(rows[0]).toMatchObject({
      provider: "demo",
      signedIn: true,
      models: [{ id: "demo/think", thinking: ["off", "minimal", "low", "medium", "high"] }],
    });
    expect(rows[0]?.models).toHaveLength(1);
  });
});

describe("Board model configuration", () => {
  test("refuses to open with an unknown model", async () => {
    await using fixture = await createFixture({
      config: (repo) => `name: room-test
cwd: ${JSON.stringify(repo)}
manager:
  model: test-model/missing
  thinking: off
workers: {}
`,
    });

    await expect(fixture.open()).rejects.toThrow('manager: unknown model "test-model/missing".');
  });

  test("keeps applied settings after a refused reload and applies the next valid reload", async () => {
    await using fixture = await createFixture();
    const { board } = await fixture.open();
    const nextFile = join(fixture.repo, "reload.yaml");
    await Bun.write(
      nextFile,
      `name: room-test
cwd: ${JSON.stringify(fixture.repo)}
manager:
  model: test-model/fake-1
  thinking: high
workers:
  reviewer:
    model: test-model/fake-1
    thinking: off
    role: Review changes.
`,
    );
    const next = await loadConfig(nextFile);

    await expect(board.reload(next)).rejects.toThrow(
      'manager: thinking "high" isn\'t supported by "test-model/fake-1".',
    );
    expect(board.modelSettings()).toEqual({
      manager: { name: "manager", model: "test-model/fake-1", thinking: "off" },
      workers: [],
    });

    await board.reload({ ...next, manager: { ...next.manager, thinking: "off" } });

    expect(board.modelSettings().workers).toEqual([{ name: "reviewer", model: "test-model/fake-1", thinking: "off" }]);
  });
});

describe("shared catalog cache", () => {
  test("validation populates the cache and the live collection loads it offline", async () => {
    const faux = fauxProvider({ provider: "demo", models: [{ id: "new" }] });
    const modelsStore = new InMemoryModelsStore();
    let networkPhases = 0;
    function collection() {
      let available: ReturnType<Provider["getModels"]> = [];
      const models = createModels({ modelsStore });
      models.setProvider({
        ...faux.provider,
        refreshModelsAuth: "configured",
        getModels: () => available,
        refreshModels: async ({ allowNetwork, stored, publish }) => {
          if (allowNetwork) {
            networkPhases++;
            await publish({
              persist: { models: faux.models },
              update: () => {
                available = faux.models;
              },
            });
          } else {
            available = faux.models.filter((model) => stored?.models.some(({ id }) => id === model.id));
          }
        },
      });
      return models;
    }
    const validation = collection();
    const live = collection();
    const workers = [{ name: "manager", model: "demo/new", thinking: "off" }] as const;

    expect(await checkModels(validation, workers)).toEqual([]);
    expect(live.getModel("demo", "new")).toBeUndefined();
    await refreshModels(live, workers);

    expect(live.getModel("demo", "new")?.id).toBe("new");
    expect(networkPhases).toBe(1);
  });
});
