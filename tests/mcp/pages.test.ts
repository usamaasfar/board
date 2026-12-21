import { describe, expect, test } from "bun:test";
import { mcpHandler } from "../../src/mcp/server.ts";
import { client } from "./support/client.ts";
import { storedBoard } from "./support/stored-board.ts";

describe("Pages over MCP", () => {
  test("raw RPC exposes initialization and the tool catalog", async () => {
    await using fixture = await storedBoard();
    const { rpc } = client(mcpHandler(() => fixture.board));
    const initialized = await rpc<{ serverInfo: { name: string } }>("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(initialized.serverInfo.name).toBe("board");
    const catalog = await rpc<{ tools: { name: string }[] }>("tools/list");
    expect(catalog.tools.some((tool) => tool.name === "page_read")).toBe(true);
  });

  test("stale write preserves the newer token and Markdown", async () => {
    await using fixture = await storedBoard();
    const { call } = client(mcpHandler(() => fixture.board));
    expect((await call("page_write", { path: "design/plan", content: "# First\n" })).isError).toBe(false);
    const first = await call("page_read", { path: "design/plan" });
    const oldToken = first.text.match(/^token: ([^\n]+)\n\n# First\n$/)?.[1];
    expect(oldToken).toBeDefined();
    const updated = await call("page_write", {
      path: "design/plan",
      content: "# New\n\nKeep this.\n",
      token: oldToken,
    });
    const newToken = updated.text.match(/^Wrote design\/plan\. Its token: (.+)$/)?.[1];
    expect(updated.isError).toBe(false);
    expect(newToken).toBeDefined();
    expect(newToken).not.toBe(oldToken);
    const stale = await call("page_write", { path: "design/plan", content: "Stale", token: oldToken });
    expect(stale).toMatchObject({
      text: '"design/plan" changed since you read it. Read it again, then write.',
      isError: true,
    });
    expect(await call("page_read", { path: "design/plan" })).toMatchObject({
      text: `token: ${newToken}\n\n# New\n\nKeep this.\n`,
      isError: false,
    });
  });

  test("list, search, delete and missing read reflect stored pages", async () => {
    await using fixture = await storedBoard();
    const { call } = client(mcpHandler(() => fixture.board));
    expect((await call("page_list")).text).toBe("No pages.");
    await call("page_write", { path: "notes/sky", content: "# Sky\nBlue clouds" });
    await call("page_write", { path: "notes/sea", content: "# Sea\nBlue water" });
    expect((await call("page_list")).text).toBe("notes/sea  Sea\nnotes/sky  Sky");
    expect((await call("page_search", { query: "blue clouds" })).text).toBe("notes/sky  Sky");
    expect((await call("page_search", { query: "absent" })).text).toBe("No pages.");
    expect(await call("page_delete", { path: "notes/sky" })).toMatchObject({
      text: "Deleted notes/sky.",
      isError: false,
    });
    expect(await call("page_read", { path: "notes/sky" })).toMatchObject({
      text: 'No page "notes/sky". page_list shows the pages.',
      isError: true,
    });
    expect((await call("page_list")).text).toBe("notes/sea  Sea");
    expect(await call("page_delete", { path: "notes/sky" })).toMatchObject({
      text: 'No page "notes/sky".',
      isError: true,
    });
  });

  test("invalid path leaves no row", async () => {
    await using fixture = await storedBoard();
    const { call } = client(mcpHandler(() => fixture.board));
    expect(await call("page_write", { path: "Invalid Path", content: "# Nope" })).toMatchObject({
      text: '"Invalid Path" isn\'t a page path: lowercase letters, digits and dashes, joined by /.',
      isError: true,
    });
    expect((await call("page_list")).text).toBe("No pages.");
    expect((await call("page_read", { path: "Invalid Path" })).isError).toBe(true);
  });
});
