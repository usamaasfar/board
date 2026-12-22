import { describe, expect, mock, test } from "bun:test";
import type { Task, TaskChange } from "../board/tasks.ts";
import { taskCreate, taskDelete, taskList, taskRead, taskSearch, taskUpdate } from "./tasks.ts";

const task = (change: Partial<Task> = {}): Task => ({
  id: "t-3",
  title: "Ship pilot",
  status: "open",
  description: "Keep it small.",
  createdAt: Date.now(),
  updatedAt: Date.now(),
  ...change,
});
const card = "t-3  open  Ship pilot\n\nKeep it small.\n\nCreated just now, updated just now.";

describe("task_list", () => {
  test("lists tasks without a filter", () => {
    const list = mock((_status?: string) => [task(), task({ id: "t-2", title: "Review", status: "done" })]);
    expect(taskList({ tasks: { list } }, {})).toBe("t-3  open  Ship pilot\nt-2  done  Review");
    expect(list.mock.calls).toEqual([[undefined]]);
  });

  test("passes the status filter", () => {
    const list = mock((_status?: string) => [task()]);
    expect(taskList({ tasks: { list } }, { status: "open" })).toBe("t-3  open  Ship pilot");
    expect(list.mock.calls).toEqual([["open"]]);
  });

  test("reports an empty list", () => {
    expect(taskList({ tasks: { list: () => [] } }, {})).toBe("No tasks.");
  });

  test("propagates an unknown status refusal", () => {
    const error = new Error('No status "unknown".');
    const list = mock((_status?: string): Task[] => {
      throw error;
    });
    expect(() => taskList({ tasks: { list } }, { status: "unknown" })).toThrow(error);
    expect(list.mock.calls).toEqual([["unknown"]]);
  });
});

describe("task_search", () => {
  test("passes the query and formats matches", () => {
    const search = mock((_query: string) => [task()]);
    expect(taskSearch({ tasks: { search } }, { query: "ship pilot" })).toBe("t-3  open  Ship pilot");
    expect(search.mock.calls).toEqual([["ship pilot"]]);
  });

  test("reports no matches", () => {
    expect(taskSearch({ tasks: { search: () => [] } }, { query: "missing" })).toBe("No tasks.");
  });
});

describe("task_read", () => {
  test("renders the task card", () => {
    const read = mock((_id: string) => task());
    expect(taskRead({ tasks: { read } }, { task: "t-3" })).toBe(card);
    expect(read.mock.calls).toEqual([["t-3"]]);
  });

  test("renders the missing description and elapsed times", () => {
    const now = Date.now();
    expect(
      taskRead(
        {
          tasks: { read: () => task({ description: "", createdAt: now - 2 * 3600_000, updatedAt: now - 3 * 60_000 }) },
        },
        { task: "t-3" },
      ),
    ).toBe("t-3  open  Ship pilot\n\n(no description)\n\nCreated 2h ago, updated 3m ago.");
  });

  test("propagates a missing task refusal", () => {
    const error = new Error('No task "t-9".');
    expect(() =>
      taskRead(
        {
          tasks: {
            read: () => {
              throw error;
            },
          },
        },
        { task: "t-9" },
      ),
    ).toThrow(error);
  });
});

describe("task_create", () => {
  test("uses the first status when none is supplied", () => {
    const firstStatus = mock(() => "open");
    const create = mock((_title: string, _status: string, _description?: string) => task());
    expect(taskCreate({ tasks: { firstStatus, create } }, { title: "Ship pilot" })).toBe(card);
    expect(firstStatus.mock.calls).toEqual([[]]);
    expect(create.mock.calls).toEqual([["Ship pilot", "open", undefined]]);
  });

  test("uses supplied status and description without asking for the first", () => {
    const firstStatus = mock(() => "open");
    const create = mock((_title: string, _status: string, _description?: string) => task());
    expect(
      taskCreate({ tasks: { firstStatus, create } }, { title: "Ship pilot", status: "done", description: "Details" }),
    ).toBe(card);
    expect(firstStatus).not.toHaveBeenCalled();
    expect(create.mock.calls).toEqual([["Ship pilot", "done", "Details"]]);
  });

  test("propagates a create refusal without retry", () => {
    const error = new Error("invalid status");
    const create = mock((_title: string, _status: string, _description?: string): Task => {
      throw error;
    });
    expect(() =>
      taskCreate({ tasks: { firstStatus: () => "open", create } }, { title: "Ship pilot", status: "bad" }),
    ).toThrow(error);
    expect(create.mock.calls).toEqual([["Ship pilot", "bad", undefined]]);
  });
});

describe("task_update", () => {
  test("passes only the supplied changes", () => {
    const update = mock((_id: string, _change: TaskChange) => task());
    expect(taskUpdate({ tasks: { update } }, { task: "t-3", title: "Revised", status: "done" })).toBe(card);
    expect(update.mock.calls).toEqual([["t-3", { title: "Revised", status: "done" }]]);
  });

  test("passes an empty change unchanged", () => {
    const update = mock((_id: string, _change: TaskChange) => task());
    expect(taskUpdate({ tasks: { update } }, { task: "t-3" })).toBe(card);
    expect(update.mock.calls).toEqual([["t-3", {}]]);
  });

  test("propagates an update refusal", () => {
    const error = new Error("update refused");
    const update = mock((_id: string, _change: TaskChange): Task => {
      throw error;
    });
    expect(() => taskUpdate({ tasks: { update } }, { task: "t-9", status: "bad" })).toThrow(error);
    expect(update.mock.calls).toEqual([["t-9", { status: "bad" }]]);
  });
});

describe("task_delete", () => {
  test("returns the deleted task's id", () => {
    const remove = mock((_id: string) => task());
    expect(taskDelete({ tasks: { delete: remove } }, { task: "3" })).toBe("Deleted t-3.");
    expect(remove.mock.calls).toEqual([["3"]]);
  });

  test("propagates a deletion refusal", () => {
    const error = new Error("delete refused");
    const remove = mock((_id: string): Task => {
      throw error;
    });
    expect(() => taskDelete({ tasks: { delete: remove } }, { task: "t-9" })).toThrow(error);
    expect(remove.mock.calls).toEqual([["t-9"]]);
  });
});
