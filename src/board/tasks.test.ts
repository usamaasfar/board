import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { openDatabase } from "./database.ts";
import { Tasks } from "./tasks.ts";

describe("Tasks", () => {
  let db: ReturnType<typeof openDatabase>;
  let tasks: Tasks;

  beforeEach(() => {
    db = openDatabase(":memory:");
    tasks = new Tasks(db, () => ["triage", "ready", "ready-for-review", "todo"].map((name) => ({ name })));
  });

  afterEach(() => db.close());

  describe("list", () => {
    test("returns tasks newest first by numeric ID, with or without a status filter", () => {
      const created = Array.from({ length: 14 }, (_, i) => tasks.create(`Task ${i + 1}`, i < 3 ? "triage" : "ready"));

      expect(tasks.list()).toEqual(created.toReversed());
      expect(tasks.list("ready")).toEqual(created.slice(3).toReversed());
    });

    test("filters by the exact status string", () => {
      const task = tasks.create("Run tests", "ready-for-review");
      tasks.create("Prepare release", "ready");

      expect(tasks.list("ready-for-review")).toEqual([task]);
      expect(() => tasks.list("Ready-for-review")).toThrow('No status "Ready-for-review"');
    });
  });

  describe("search", () => {
    test("matches all words across the id, title and description, ignoring case", () => {
      const task = tasks.create("Fix login", "todo", "Users get a BLANK page");
      tasks.create("Fix signup", "todo", "Form rejects emails");
      tasks.create("Write docs", "todo", "Blank sections");

      expect(tasks.search("fix BLANK")).toEqual([task]);
      expect(tasks.search("t-1")).toEqual([task]);
    });

    test("returns no tasks when nothing matches", () => {
      tasks.create("Fix login", "todo");

      expect(tasks.search("budget")).toEqual([]);
    });

    test("lists all tasks when the query is blank", () => {
      const first = tasks.create("Fix login", "todo");
      const second = tasks.create("Write docs", "todo");

      expect(tasks.search("  ")).toEqual([second, first]);
    });
  });

  describe("read", () => {
    test("accepts the full ID or just the number", () => {
      const task = tasks.create("Review changes", "triage");

      expect(tasks.read(task.id)).toEqual(task);
      expect(tasks.read("1")).toEqual(task);
    });

    test("reports a missing task", () => {
      expect(() => tasks.read("t-1")).toThrow('No task "t-1"');
    });
  });

  describe("create", () => {
    test("stores the supplied status and description", () => {
      const task = tasks.create("Review changes", "ready-for-review", "Check the release notes.");

      expect(task).toMatchObject({
        id: "t-1",
        title: "Review changes",
        status: "ready-for-review",
        description: "Check the release notes.",
      });
      expect(task.createdAt).toBe(task.updatedAt);
    });

    test("does not reuse a deleted task's ID", () => {
      const first = tasks.create("Review changes", "triage");
      tasks.delete(first.id);

      expect(tasks.create("Run tests", "triage").id).toBe("t-2");
    });
  });

  describe("update", () => {
    test("changes only the supplied fields and the modification time", () => {
      const clock = spyOn(Date, "now").mockReturnValueOnce(1000).mockReturnValueOnce(2000);
      try {
        const task = tasks.create("Review changes", "triage", "Check the release notes.");
        const updated = tasks.update(task.id, { status: "ready-for-review", description: "" });

        expect(updated).toEqual({ ...task, status: "ready-for-review", description: "", updatedAt: 2000 });
        expect(tasks.read(task.id)).toEqual(updated);
      } finally {
        clock.mockRestore();
      }
    });

    test("reports a missing task", () => {
      expect(() => tasks.update("t-1", { title: "Review changes" })).toThrow('No task "t-1"');
    });
  });

  describe("delete", () => {
    test("returns the deleted task and removes it from reads and listings", () => {
      const task = tasks.create("Review changes", "triage");

      expect(tasks.delete(task.id)).toEqual(task);
      expect(() => tasks.read(task.id)).toThrow('No task "t-1"');
      expect(tasks.list()).toEqual([]);
    });

    test("reports a missing task", () => {
      expect(() => tasks.delete("t-1")).toThrow('No task "t-1"');
    });
  });
});
