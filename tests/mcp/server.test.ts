import { describe, expect, test } from "bun:test";
import { mcpHandler } from "../../src/mcp/server.ts";
import { createFixture } from "../support/room-board.ts";
import { client } from "./support/client.ts";
import { storedBoard } from "./support/stored-board.ts";

describe("MCP server", () => {
  test("initializes and exposes the ordered tool catalog", async () => {
    await using fixture = await storedBoard();
    const { rpc } = client(mcpHandler(() => fixture.board));
    const initialized = await rpc<{ serverInfo: { name: string } }>("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(initialized.serverInfo.name).toBe("board");
    const catalog = await rpc<{ tools: { name: string }[] }>("tools/list");
    expect(catalog.tools.map((tool) => tool.name)).toEqual([
      "view",
      "room_create",
      "room_read",
      "room_wait",
      "room_send",
      "room_rename",
      "room_stop",
      "room_close",
      "room_reopen",
      "sandbox_diff",
      "sandbox_read",
      "sandbox_download",
      "sandbox_import",
      "sandbox_export",
      "task_list",
      "task_search",
      "task_read",
      "task_create",
      "task_update",
      "task_delete",
      "page_list",
      "page_search",
      "page_read",
      "page_write",
      "page_delete",
    ]);
  });

  test("validates arguments before accessing the Board", async () => {
    let accesses = 0;
    const { call } = client(
      mcpHandler(() => {
        accesses++;
        return undefined;
      }),
    );
    const result = await call("task_create", { title: 42 });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("title");
    expect(accesses).toBe(0);
  });

  test("reports not ready then serves the ready Board", async () => {
    await using fixture = await storedBoard();
    let ready = false;
    const { call } = client(mcpHandler(() => (ready ? fixture.board : undefined)));
    expect(await call("task_list")).toMatchObject({
      isError: true,
      text: "The Board is starting or stopping. Try again in a moment.",
    });
    ready = true;
    expect(await call("task_list")).toMatchObject({ isError: false, text: "No tasks." });
  });

  test("view aggregates a real Board's room, task and page created through MCP", async () => {
    await using fixture = await createFixture();
    const opened = await fixture.open();
    const { call } = client(mcpHandler(() => opened.board));
    expect((await call("room_create", { message: "Investigate integration", title: "Integration room" })).text).toBe(
      "Opened room #1.",
    );
    expect((await call("task_create", { title: "Integration task" })).isError).toBe(false);
    expect((await call("page_write", { path: "notes/integration", content: "# Integration page\n" })).isError).toBe(
      false,
    );
    const view = await call("view");
    expect(view.isError).toBe(false);
    expect(view.text).toContain("#1  Integration room  (open,");
    expect(view.text).toContain("t-1  todo  Integration task");
    expect(view.text).toContain("notes/integration  Integration page");
  }, 30_000);
});
