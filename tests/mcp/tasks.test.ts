import { describe, expect, test } from "bun:test";
import { mcpHandler } from "../../src/mcp/server.ts";
import { client } from "./support/client.ts";
import { storedBoard } from "./support/stored-board.ts";

describe("Tasks over MCP", () => {
  test("create, list, filter and search stored tasks", async () => {
    await using fixture = await storedBoard([{ name: "open" }, { name: "done" }]);
    const { call } = client(mcpHandler(() => fixture.board));
    expect((await call("task_list")).text).toBe("No tasks.");
    expect((await call("task_create", { title: "Blue sky", description: "Trace clouds" })).text).toContain(
      "t-1  open  Blue sky\n\nTrace clouds",
    );
    expect(
      (await call("task_create", { title: "Blue sea", description: "Deep water", status: "done" })).text,
    ).toContain("t-2  done  Blue sea");
    expect((await call("task_list")).text).toBe("t-2  done  Blue sea\nt-1  open  Blue sky");
    expect((await call("task_list", { status: "open" })).text).toBe("t-1  open  Blue sky");
    expect((await call("task_search", { query: "BLUE clouds" })).text).toBe("t-1  open  Blue sky");
    expect((await call("task_search", { query: "t-2" })).text).toBe("t-2  done  Blue sea");
    expect((await call("task_search", { query: "absent" })).text).toBe("No tasks.");
  });

  test("partial update and rejected status preserve stored fields; delete removes task", async () => {
    await using fixture = await storedBoard([{ name: "open" }, { name: "done" }]);
    const { call } = client(mcpHandler(() => fixture.board));
    await call("task_create", { title: "Original", description: "Keep me" });
    expect((await call("task_update", { task: "t-1", title: "Changed" })).text).toContain(
      "t-1  open  Changed\n\nKeep me",
    );
    expect(await call("task_update", { task: "t-1", title: "Lost", status: "invalid" })).toMatchObject({
      isError: true,
      text: 'No status "invalid". Statuses: open, done.',
    });
    expect((await call("task_read", { task: "t-1" })).text).toContain("t-1  open  Changed\n\nKeep me");
    expect((await call("task_update", { task: "t-1", status: "done" })).text).toContain(
      "t-1  done  Changed\n\nKeep me",
    );
    expect(await call("task_create", { title: "Rejected", status: "invalid" })).toMatchObject({ isError: true });
    expect((await call("task_list")).text).toBe("t-1  done  Changed");
    expect(await call("task_delete", { task: "t-1" })).toMatchObject({ isError: false, text: "Deleted t-1." });
    expect(await call("task_read", { task: "t-1" })).toMatchObject({ isError: true, text: 'No task "t-1".' });
    expect((await call("task_list")).text).toBe("No tasks.");
  });
});
