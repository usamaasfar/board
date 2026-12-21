import { describe, expect, test } from "bun:test";
import type { RoomView } from "../../shared/overview.ts";
import { sandboxesList } from "./sandbox.ts";

const day = 24 * 60 * 60 * 1000;

describe("sandbox removal countdown", () => {
  test.each([
    { name: "shows seven days when a room has just closed", remaining: 7 * day, text: "in 7 days" },
    { name: "says soon at the cutoff", remaining: 0, text: "soon" },
  ])("$name", ({ remaining, text }) => {
    const now = Date.now();
    const room: RoomView = {
      id: 1,
      title: "Closed room",
      createdAt: now - 7 * day,
      activeAt: now - 7 * day,
      closedAt: now + remaining - 7 * day,
      working: false,
      branch: "board/test/room-1",
      sandbox: "idle",
      removeAt: now + remaining,
      operations: [],
      sessions: [],
      tokens: 0,
    };
    const column = sandboxesList([room], 0, false);
    const lines = "fill" in column ? column.fill(100, 10, () => {}) : column.render(100);
    expect(lines.join("\n")).toContain(text);
  });
});
