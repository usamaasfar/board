import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Board } from "../../../src/board/board.ts";
import { openDatabase } from "../../../src/board/database.ts";
import { Pages } from "../../../src/board/pages.ts";
import { Tasks } from "../../../src/board/tasks.ts";

export async function storedBoard(statuses = [{ name: "open" }]) {
  const dir = await mkdtemp(join(tmpdir(), "board-mcp-pages-"));
  try {
    const db = openDatabase(join(dir, "board.sqlite"));
    const board = {
      pages: new Pages(db),
      tasks: new Tasks(db, () => statuses),
      get rooms(): Board["rooms"] {
        throw new Error("Rooms not available in stored-board fixture.");
      },
      get overview(): Board["overview"] {
        throw new Error("Overview not available in stored-board fixture.");
      },
    };
    return {
      board,
      async [Symbol.asyncDispose]() {
        db.close();
        await rm(dir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}
