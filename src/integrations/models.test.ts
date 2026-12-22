import { describe, expect, mock, test } from "bun:test";
import { fauxProvider, type Models } from "@earendil-works/pi-ai";
import { checkModels, modelCatalog, providersOf, refreshModels, splitModel } from "./models.ts";

type CatalogMethods = Pick<
  Models,
  "getProvider" | "getProviders" | "getModels" | "getAvailable" | "checkAuth" | "refresh"
>;

function catalog(overrides: Partial<CatalogMethods> = {}): CatalogMethods {
  return {
    getProvider: () => undefined,
    getProviders: () => [],
    getModels: () => [],
    getAvailable: async () => [],
    checkAuth: async () => undefined,
    refresh: async () => ({ aborted: false, errors: new Map() }),
    ...overrides,
  };
}

const signedIn = async () => ({ type: "api_key" as const });
const demo = fauxProvider({
  provider: "demo",
  models: [{ id: "fast", name: "Quick Chat", reasoning: false, contextWindow: 4096 }],
});

describe("model references", () => {
  test("keeps slashes in the model ID", () => {
    expect(splitModel("demo/family/fast")).toEqual(["demo", "family/fast"]);
  });

  test("groups provider and worker names in configuration order", () => {
    const workers = [
      { name: "manager", model: "demo/fast" },
      { name: "reviewer", model: "local/chat" },
      { name: "writer", model: "demo/slow" },
    ];

    expect([...providersOf(workers)]).toEqual([
      ["demo", ["manager", "writer"]],
      ["local", ["reviewer"]],
    ]);
  });
});

describe("refreshModels", () => {
  test("restores each used dynamic provider once without networking", async () => {
    const dynamic = { ...demo.provider, refreshModels: async () => {} };
    const refresh = mock<Models["refresh"]>(async () => ({ aborted: false, errors: new Map() }));
    const models = catalog({ getProvider: (id) => (id === "demo" ? dynamic : undefined), refresh });
    const workers = [
      { name: "manager", model: "demo/fast" },
      { name: "reviewer", model: "local/chat" },
      { name: "writer", model: "demo/slow" },
    ];

    await refreshModels(models, workers);

    expect(refresh.mock.calls).toEqual([[{ providers: ["demo"], allowNetwork: false }]]);
  });

  test("skips refresh when no used provider has a dynamic catalog", async () => {
    const refresh = mock<Models["refresh"]>(async () => ({ aborted: false, errors: new Map() }));
    const models = catalog({ getProvider: () => demo.provider, refresh });

    await refreshModels(models, [{ name: "manager", model: "demo/fast" }]);

    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("modelCatalog", () => {
  test("an exact provider ID wins over search and keeps an empty provider row", async () => {
    const getProviders = mock(() => [demo.provider]);
    const models = catalog({ getProvider: (id) => (id === "demo" ? demo.provider : undefined), getProviders });

    const rows = await modelCatalog(models, "DEMO");

    expect(rows).toEqual([{ provider: "demo", signedIn: false, models: [] }]);
    expect(getProviders).not.toHaveBeenCalled();
  });

  test.each(["EmO", "Mo/Fa", "QUICK CHAT"])(
    "matches %s case-insensitively and projects the model fields",
    async (query) => {
      const models = catalog({
        getProviders: () => [demo.provider],
        getModels: () => demo.models,
        checkAuth: signedIn,
      });

      const rows = await modelCatalog(models, query);

      expect(rows).toEqual([
        {
          provider: "demo",
          signedIn: true,
          models: [
            {
              id: "demo/fast",
              contextWindow: 4096,
              thinking: ["off"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            },
          ],
        },
      ]);
    },
  );

  test("sorts signed-in providers first and distinguishes signed out from a failed check", async () => {
    const models = catalog({
      getProviders: () => ["z", "m", "a", "b"].map((id) => ({ ...demo.provider, id })),
      getModels: () => demo.models,
      checkAuth: async (id) => {
        if (id === "m") throw new Error("auth unavailable");
        return id === "a" ? undefined : signedIn();
      },
    });

    const rows = await modelCatalog(models);

    expect(rows.map(({ provider }) => provider)).toEqual(["b", "z", "a", "m"]);
    expect(rows[2]).toMatchObject({ signedIn: false, models: [{ id: "a/fast" }] });
    expect(rows[3]).toMatchObject({
      signedIn: undefined,
      problem: "couldn't check sign-in",
      models: [{ id: "m/fast" }],
    });
  });

  test.each(["error", "abort"])(
    "still filters account models after a refresh %s, using the same deadline",
    async (failure) => {
      const provider = { ...demo.provider, refreshModels: async () => {}, filterModels: () => [] };
      const checkAuth = mock<Models["checkAuth"]>(signedIn);
      const refresh = mock<Models["refresh"]>(async () => ({
        aborted: failure === "abort",
        errors: failure === "error" ? new Map([["demo", new Error("refresh failed")]]) : new Map(),
      }));
      const getAvailable = mock<Models["getAvailable"]>(async () => demo.models);
      const models = catalog({ getProvider: () => provider, checkAuth, refresh, getAvailable });

      const rows = await modelCatalog(models, "demo");

      const signal = checkAuth.mock.calls[0]?.[1]?.signal;
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(refresh.mock.calls).toEqual([[{ providers: ["demo"], signal }]]);
      expect(getAvailable.mock.calls).toEqual([["demo", { signal }]]);
      expect(rows[0]).toMatchObject({
        signedIn: true,
        problem: "couldn't refresh models",
        models: [{ id: "demo/fast" }],
      });
    },
  );
});

describe("checkModels", () => {
  test("rejects unsupported thinking and accepts the supported level", async () => {
    const models = catalog({ getProvider: () => demo.provider, getModels: () => demo.models, checkAuth: signedIn });
    const manager = { name: "manager", model: "demo/fast", thinking: "off" } as const;

    const accepted = await checkModels(models, [manager]);
    const rejected = await checkModels(models, [{ ...manager, thinking: "high" }]);

    expect(accepted).toEqual([]);
    expect(rejected).toEqual(['manager: thinking "high" isn\'t supported by "demo/fast". Supported levels: off.']);
  });

  test("checks a shared provider once and groups sign-in errors after worker errors", async () => {
    const checkAuth = mock<Models["checkAuth"]>(async () => undefined);
    const models = catalog({ getProvider: () => demo.provider, getModels: () => demo.models, checkAuth });
    const workers = [
      { name: "manager", model: "demo/fas", thinking: "off" },
      { name: "reviewer", model: "demo/fast", thinking: "high" },
    ] as const;

    const problems = await checkModels(models, workers);

    expect(problems).toEqual([
      'manager: unknown model "demo/fas". Did you mean "demo/fast"? Run board models demo.',
      'reviewer: thinking "high" isn\'t supported by "demo/fast". Supported levels: off.',
      "manager, reviewer: demo isn't signed in. Run board login.",
    ]);
    expect(checkAuth).toHaveBeenCalledTimes(1);
  });

  test("suggests across providers for an unknown provider and keeps the first equally close model", async () => {
    const other = fauxProvider({ provider: "semo", models: [{ id: "fast" }] });
    const models = catalog({ getModels: (id) => (id === undefined ? [...other.models, ...demo.models] : []) });

    const problems = await checkModels(models, [{ name: "manager", model: "xemo/fast", thinking: "off" }]);

    expect(problems).toEqual(['manager: unknown model "xemo/fast". Did you mean "semo/fast"? Run board models semo.']);
  });

  test("reports failed account lookup without suggesting an advertised model", async () => {
    const provider = { ...demo.provider, refreshModels: async () => {}, filterModels: () => [] };
    const models = catalog({
      getProvider: () => provider,
      getModels: () => demo.models,
      checkAuth: signedIn,
      refresh: async () => ({ aborted: true, errors: new Map() }),
      getAvailable: async () => {
        throw new Error("account unavailable");
      },
    });

    const problems = await checkModels(models, [{ name: "manager", model: "demo/fast", thinking: "off" }]);

    expect(problems).toEqual([
      'manager: unknown model "demo/fast". Run board models demo. (demo couldn\'t check account models.)',
    ]);
  });
});
