import { describe, expect, test } from "bun:test";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import type { RoomView } from "../../shared/overview.ts";
import { ListViewport } from "../list-viewport.ts";
import { sandboxesList, sandboxList } from "./sandbox.ts";

const day = 24 * 60 * 60 * 1000;

const roomWith = (overrides: Partial<RoomView> = {}): RoomView => {
  const now = Date.now();
  return {
    id: 1,
    title: "Room",
    createdAt: now,
    activeAt: now,
    working: false,
    branch: "board/test/room-1",
    sandbox: "running",
    operations: [],
    sessions: [],
    tokens: 0,
    ...overrides,
  };
};

const linesOf = (column: ReturnType<typeof sandboxesList>, width = 100): string[] => {
  const lines = "fill" in column ? column.fill(width, 10, () => {}) : column.render(width);
  return lines.map((line) => stripTerminalSequences(line));
};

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

describe("sandbox status in the sandbox views", () => {
  test.each([
    { name: "a failed sandbox", sandbox: "failed" as const, text: "failed" },
    { name: "a starting sandbox", sandbox: "starting" as const, text: "starting" },
  ])("$name is not shown as idle", ({ sandbox, text }) => {
    const room = roomWith({ sandbox });
    const listed = linesOf(sandboxesList([room], 0, false)).join("\n");
    expect(listed).toContain(text);
    expect(listed).not.toContain("idle");

    const folder = sandboxList(
      room,
      "",
      { kind: "folder", entries: [] },
      undefined,
      false,
      0,
      false,
      new ListViewport(),
    );
    const header = linesOf(folder)[0] ?? "";
    expect(header).toContain(text);
    expect(header).not.toContain("idle");
  });
});
