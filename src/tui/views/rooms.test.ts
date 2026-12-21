import { describe, expect, test } from "bun:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { RoomView, SessionView } from "../../shared/overview.ts";
import { MessageEntry, type QueuedInput, type Transcript } from "../../shared/transcript.ts";
import { type Column, scrollBy, scrollEnd } from "../frame.ts";
import { ListViewport } from "../list-viewport.ts";
import { theme } from "../theme.ts";
import { roomDetail, sessionDetail } from "./rooms.ts";

const now = Date.now();

function fakeTranscript(queued: QueuedInput[]): Transcript {
  return {
    view: {
      conversation: { id: "conversation" },
      entries: [
        {
          id: "entry-1",
          conversationId: "conversation",
          kind: MessageEntry.kind,
          data: { from: "coding agent" },
          model: [{ role: "user", content: "[coding agent]\nLive output.", timestamp: now }],
        },
      ],
      docs: {},
    },
    earlier: [],
    queued,
  } as unknown as Transcript;
}

const manager: SessionView = {
  key: "manager",
  worker: "manager",
  working: false,
  model: "faux/faux-1",
  thinking: "off",
  tokens: 0,
  cost: 0,
};

const room: RoomView = {
  id: 1,
  title: "Queue room",
  createdAt: now,
  activeAt: now,
  working: false,
  branch: "board/test/room-1",
  sandbox: "running",
  operations: [],
  sessions: [manager],
  tokens: 0,
  cost: 0,
};

function render(column: Column, width: number, rows: number): { raw: string[]; text: string[] } {
  if (!("fill" in column)) throw new Error("Expected a detail column with fill().");
  const raw = column.fill(width, rows, () => {});
  return { raw, text: raw.map((line) => stripTerminalSequences(line)) };
}

function roomLines(transcript: Transcript, width: number, queueExpanded: boolean) {
  const column = roomDetail({
    room,
    transcript,
    workers: new ListViewport(),
    unavailable: false,
    scroll: scrollEnd(),
    focused: false,
    expanded: false,
    queueExpanded,
  });
  return render(column, width, 40);
}

function sessionLines(transcript: Transcript, width: number, queueExpanded: boolean) {
  const column = sessionDetail(room, manager, transcript, false, scrollEnd(), false, false, queueExpanded);
  return render(column, width, 40);
}

const views = [
  ["roomDetail", roomLines],
  ["sessionDetail", sessionLines],
] as const;

describe("queued messages in the TUI", () => {
  test("shows one dim flattened preview after live output, with an ellipsis and +N more", () => {
    const queued: QueuedInput[] = [
      {
        from: "coding agent",
        text: "First queue line\nwith a second line and enough words to be cut off at the right edge",
        mode: "steer",
      },
      { from: "coding agent", text: "Second queued", mode: "followUp" },
      { from: "manager", text: "Third queued", mode: "steer" },
    ];
    const dimOpen = theme.dim("x").split("x")[0] ?? "";
    for (const [name, renderView] of views) {
      const width = 44;
      const { raw, text } = renderView(fakeTranscript(queued), width, false);
      const liveIndex = text.findIndex((line) => line.includes("Live output."));
      const queueIndex = text.findIndex((line) => line.includes("↳"));
      expect(liveIndex, `${name} shows live output`).toBeGreaterThanOrEqual(0);
      expect(queueIndex, `${name} shows the preview after live output`).toBeGreaterThan(liveIndex);
      const line = text[queueIndex] ?? "";
      expect(line.startsWith("↳ "), `${name} starts with ↳`).toBe(true);
      expect(line).toContain("First queue line with a second");
      expect(line).toContain("…");
      expect(line).toContain("+2 more");
      const rawLine = raw[queueIndex] ?? "";
      expect(rawLine === line || (dimOpen !== "" && rawLine.startsWith(dimOpen)), `${name} dims the preview`).toBe(
        true,
      );
      expect(visibleWidth(rawLine), `${name} fits the width`).toBeLessThanOrEqual(width);
      const joined = text.join("\n");
      expect(joined.match(/↳/g), `${name} shows one preview marker`).toHaveLength(1);
      expect(joined).not.toContain("Second queued");
      expect(joined).not.toContain("Third queued");
    }
  });

  test("expands every queued message in order with full wrapped text and no preview suffix", () => {
    const first = "Première ligne\nDeuxième ligne with emoji 🚀 and enough words to wrap across the narrow column";
    const second = "日本語のメッセージ — ünïcode and more";
    const queued: QueuedInput[] = [
      { from: "coding agent", text: first, mode: "steer" },
      { from: "manager", text: second, mode: "followUp" },
    ];
    for (const [name, renderView] of views) {
      const width = 44;
      const { raw, text } = renderView(fakeTranscript(queued), width, true);
      const markers = text.flatMap((line, index) => (line.includes("↳") ? [index] : []));
      expect(markers, `${name} shows one marker per queued message`).toHaveLength(2);
      const firstLine = text[markers[0] ?? 0] ?? "";
      const secondLine = text[markers[1] ?? 0] ?? "";
      expect(firstLine).toContain("Première ligne");
      expect(secondLine).toContain("日本語のメッセージ");
      expect(markers[1] ?? 0).toBeGreaterThan((markers[0] ?? 0) + 1);

      const queueText = text
        .slice(markers[0] ?? 0)
        .filter((line) => line.trim() !== "")
        .map((line) => line.trim())
        .join(" ")
        .replace(/\s+/g, " ");
      expect(queueText).toContain(first.replace(/\s+/g, " "));
      expect(queueText).toContain(second.replace(/\s+/g, " "));
      expect(queueText.indexOf("Première")).toBeLessThan(queueText.indexOf("日本語"));
      const queueJoined = text.slice(markers[0] ?? 0).join("\n");
      expect(queueJoined).not.toContain("+1 more");
      expect(queueJoined).not.toContain("…");
      for (const line of raw) expect(visibleWidth(line), `${name} wraps within width`).toBeLessThanOrEqual(width);
    }
  });
});

describe("transcript reflow", () => {
  test("keeps scrolled room and session messages through repeated resizes", () => {
    for (const from of ["coding agent", "manager"]) {
      const base = fakeTranscript([]);
      const transcript = { ...base, view: { ...base.view, entries: [] } };
      transcript.earlier = Array.from({ length: 75 }, (_, i) => ({
        from,
        at: now - (i < 40 ? 86_400_000 : 0) + i * 100,
        text: `NOTE-${String(i + 1).padStart(3, "0")} ${"The workspace is permanent. Conversations are temporary. Board keeps lasting knowledge on pages. ".repeat(i % 3 === 1 ? 3 : 2)}`,
      }));
      const scroll = scrollEnd();
      const column =
        from === "manager"
          ? sessionDetail(room, manager, transcript, false, scroll, true, false, false)
          : roomDetail({
              room,
              transcript,
              workers: new ListViewport(),
              unavailable: false,
              scroll,
              focused: true,
              expanded: false,
              queueExpanded: false,
            });
      const draw = (width: number) => render(column, width, 20).text.join("\n");
      const note = (screen: string) => Number(screen.match(/NOTE-(\d+)/)?.[1]);
      draw(86);
      scrollBy(scroll, -22);
      const wide = note(draw(86));
      expect(wide).toBeGreaterThan(0);
      const narrow = note(draw(46));
      expect(narrow).toBe(wide);
      for (let i = 0; i < 5; i++) {
        expect(note(draw(86))).toBe(wide);
        expect(note(draw(46))).toBe(narrow);
      }
    }
  });
});
