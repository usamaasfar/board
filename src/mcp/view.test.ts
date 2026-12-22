import { describe, expect, mock, test } from "bun:test";
import { view } from "./view.ts";

describe("view", () => {
  test("renders an empty overview", async () => {
    const overview = mock(async () => ({ rooms: [], tasks: [], pages: [] }));
    expect(await view({ overview })).toBe("Rooms\nNo rooms.\n\nTasks\nNo tasks.\n\nPages\nNo pages.");
    expect(overview.mock.calls).toEqual([[]]);
  });

  test("renders rooms, workers, tasks and pages", async () => {
    const overview = mock(async () => ({
      rooms: [
        {
          id: 3,
          title: "Pilot",
          state: "open" as const,
          activity: "working" as const,
          sandbox: "running" as const,
          workers: [{ id: "3-coder", activity: "working" as const }],
        },
        {
          id: 4,
          title: "Failure",
          state: "closed" as const,
          activity: "idle" as const,
          sandbox: "failed" as const,
          sandboxError: "disk\n full",
          workers: [],
        },
      ],
      tasks: [{ id: "t-3", status: "open", title: "Ship pilot" }],
      pages: [{ path: "design/plan", title: "Plan" }],
    }));

    const result = await view({ overview });

    expect(result).toBe(`Rooms
#3  Pilot  (open, working)  sandbox running
    3-coder  working
#4  Failure  (closed)  sandbox failed: disk full

Tasks
t-3  open  Ship pilot

Pages
design/plan  Plan`);
    expect(overview.mock.calls).toEqual([[]]);
  });
});
