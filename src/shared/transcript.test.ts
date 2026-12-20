import { describe, expect, test } from "bun:test";
import type { InboxState } from "@earendil-works/pi-durable";
import { MessageEntry, queuedInputs } from "./transcript.ts";

describe("queuedInputs", () => {
  test("keeps stored order, skips writes, decodes text and falls back to input", () => {
    const inbox = {
      items: [
        {
          id: "s1",
          mode: "steer",
          content: "[coding agent]\nFirst steer\nsecond line",
          entry: { kind: MessageEntry.kind, data: { from: "coding agent" } },
        },
        { id: "w1", mode: "write", entry: { kind: "board.note", data: {} } },
        {
          id: "f1",
          mode: "followUp",
          content: [
            { type: "text", text: "[manager]\nFollow up" },
            { type: "text", text: "[image data:image/png;base64,abc]" },
          ],
          entry: { kind: MessageEntry.kind, data: { from: "manager" } },
        },
        {
          id: "f2",
          mode: "followUp",
          content: [
            { type: "text", text: "fallback text" },
            { type: "image", data: "abc", mimeType: "image/png" },
            { type: "text", text: "more" },
          ],
        },
      ],
    } as unknown as InboxState;

    expect(
      queuedInputs(inbox, [
        { from: "coding agent", text: "Pending brief", whenBusy: "steer" },
        { from: "board", text: "Pending note", whenBusy: "followUp" },
      ]),
    ).toEqual([
      { from: "coding agent", text: "First steer\nsecond line", mode: "steer" },
      { from: "manager", text: "Follow up", mode: "followUp" },
      { from: "input", text: "fallback text\nmore", mode: "followUp" },
      { from: "coding agent", text: "Pending brief", mode: "steer", waiting: "sandbox" },
      { from: "board", text: "Pending note", mode: "followUp", waiting: "sandbox" },
    ]);
  });

  test("returns an empty queue without an inbox or pending inputs", () => {
    expect(queuedInputs(undefined)).toEqual([]);
    expect(queuedInputs(undefined, [{ from: "coding agent", text: "Brief", whenBusy: "steer" }])).toEqual([
      { from: "coding agent", text: "Brief", mode: "steer", waiting: "sandbox" },
    ]);
  });
});
