import { describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxProvider, InMemoryModelsStore, type Provider } from "@earendil-works/pi-ai";
import { createRegistry } from "@earendil-works/pi-durable";
import { McpServers } from "../../src/board/extensions/mcp.ts";
import { loadConfig } from "../../src/config/load.ts";
import { Auth } from "../../src/integrations/auth.ts";
import * as mcpModule from "../../src/integrations/mcp.ts";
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

describe("board.yaml validation", () => {
  async function load(text: string) {
    const dir = await mkdtemp(join(tmpdir(), "board-config-test-"));
    try {
      const file = join(dir, "board.yaml");
      await writeFile(file, text);
      return await loadConfig(file);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  const base = `name: acme
manager:
  model: demo/fast
  thinking: off
workers: {}
`;

  test("rejects zero memory and disk sizes", async () => {
    await expect(load(`${base}sandbox:\n  image: node:24\n  memory: 0MiB\n`)).rejects.toThrow(
      "sandbox.memory: Use a size above zero, like 2GiB",
    );
    await expect(load(`${base}sandbox:\n  image: node:24\n  disk: 0GiB\n`)).rejects.toThrow(
      "sandbox.disk: Use a size above zero, like 2GiB",
    );
  });

  test("rejects an empty status map and keeps the documented defaults when omitted", async () => {
    await expect(load(`${base}statuses: {}\n`)).rejects.toThrow("statuses: List at least one status");
    expect((await load(base)).statuses.map(({ name }) => name)).toEqual(["todo", "working", "done", "canceled"]);
    expect((await load(`${base}sandbox:\n  image: node:24\n  cpus: 1\n  memory: 1GiB\n`)).sandbox).toEqual({
      image: "node:24",
      cpus: 1,
      memory: 1024,
      disk: 8192,
    });
  });

  test("refuses an MCP grant whose name is only on the object prototype", async () => {
    const config = `name: acme
manager:
  model: demo/fast
  thinking: off
  mcp: [constructor]
workers: {}
`;
    await expect(load(config)).rejects.toThrow('manager.mcp: no server "constructor" in mcp');
  });
});

describe("outgoing MCP servers", () => {
  test("colliding sanitized tool names get distinct names and closing waits for the connection", async () => {
    // Arrange: a server with two tools whose sanitized names would be one.
    const registry = createRegistry();
    const calls: string[] = [];
    const closed: string[] = [];
    const connect = spyOn(mcpModule, "connectMcp").mockImplementation(async (server) => ({
      client: {
        listTools: async () => [
          { name: "a-b", description: "Dash tool", inputSchema: { type: "object" } },
          { name: "a_b", description: "Underscore tool", inputSchema: { type: "object" } },
        ],
        callTool: async (name: string) => {
          calls.push(name);
          return { content: [{ type: "text", text: `called ${name}` }] };
        },
        close: async () => {},
      } as never,
      provider: { settled: async () => {} } as never,
      close: async () => {
        closed.push(server.name);
      },
    }));
    try {
      // Act
      const servers = await McpServers.connect(
        [{ name: "docs", url: "https://mcp.example.test/mcp" }],
        new Auth(join(tmpdir(), "board-unused-auth.json")),
        registry,
      );
      const tools = registry
        .snapshot()
        .tools()
        .map(({ tool }) => tool);

      // Assert: both tools are installed under distinct names and each calls its own server tool.
      expect(tools.map(({ name }) => name)).toHaveLength(2);
      expect(tools[0]?.name).toBe("mcp__docs__a_b");
      expect(tools[1]?.name.startsWith("mcp__docs__a_b_")).toBe(true);
      const served = ["a-b", "a_b"];
      for (const [index, tool] of tools.entries()) {
        if (!tool) throw new Error("A tool is missing.");
        expect(
          await tool.execute({}, undefined as never, { abortSignal: new AbortController().signal } as never),
        ).toEqual({
          output: [{ type: "text", text: `called ${served[index]}` }],
          isError: false,
        });
      }
      expect(calls).toEqual(["a-b", "a_b"]);

      // Act + Assert: closing the Board closes each connection, waiting for its token refresh.
      await servers.close();
      expect(closed).toEqual(["docs"]);
    } finally {
      connect.mockRestore();
    }
  });
});
