import { describe, expect, mock, test } from "bun:test";
import type { Board } from "../board/board.ts";
import { roomClose, roomCreate, roomRead, roomRename, roomReopen, roomSend, roomStop, roomWait } from "./rooms.ts";

type Rooms = Board["rooms"];

const current: Awaited<ReturnType<Rooms["read"]>> = {
  id: 3,
  title: "Build",
  state: "open",
  activity: "working",
  sandbox: "running",
  workers: [],
  base: { commit: "1234567890", branch: "main" },
  comparison: undefined,
  latestAnswer: "Done.",
};
const queued: Awaited<ReturnType<Rooms["queue"]>> = {
  wait: "startup",
  queued: [
    { mode: "steer", from: "agent", text: "First", waiting: "sandbox" },
    { mode: "followUp", from: "agent", text: "Next" },
  ],
};
const queueText = `Queue:
  [steer] agent: First (waiting for sandbox startup)
  [followUp] agent: Next
Note: queued in listed order; mixed steer/follow-up delivery order can differ.`;

describe("room_wait", () => {
  test("passes all rooms, the timeout in milliseconds, and the request signal to Rooms", async () => {
    const ids = [46, 47];
    const signal = new AbortController().signal;
    const answer = "[decision]\nKeep the API unchanged.\n";
    const wait = mock(async (..._args: Parameters<Rooms["wait"]>): ReturnType<Rooms["wait"]> => [
      { id: 46, title: "Done", status: "settled", outcome: "answer", answer },
      { id: 47, title: "Next", status: "pending", pending: "startup" },
    ]);
    expect(await roomWait({ rooms: { wait } }, { rooms: ids, timeout: 900 }, signal)).toBe(
      `#46  Done  settled: answer\n${answer}\n\n#47  Next  pending: waiting for sandbox startup`,
    );
    expect(wait).toHaveBeenCalledTimes(1);
    const [receivedIds, receivedTimeout, receivedSignal] = wait.mock.calls[0] ?? [];
    expect(receivedIds).toEqual(ids);
    expect(receivedTimeout).toBe(900_000);
    expect(receivedSignal).toBe(signal);
  });

  test("propagates a cancelled wait instead of fabricating a room result", async () => {
    const cancelled = new Error("Wait cancelled.");
    const wait = mock(async () => {
      throw cancelled;
    });
    await expect(
      roomWait({ rooms: { wait } }, { rooms: [47], timeout: 900 }, AbortSignal.abort(cancelled)),
    ).rejects.toBe(cancelled);
    expect(wait).toHaveBeenCalledTimes(1);
  });
});

describe("room_create", () => {
  test("uses an explicit title and sends the whole brief", async () => {
    const create = mock(async (..._args: Parameters<Rooms["create"]>) => ({ id: 3 }));
    expect(
      await roomCreate({ rooms: { create } }, { title: "Title", message: "First\nBrief", branch: "origin/topic" }),
    ).toBe("Opened room #3.");
    expect(create.mock.calls).toEqual([[{ title: "Title", brief: "First\nBrief", branch: "origin/topic" }, undefined]]);
  });

  test("bounds the default first-line title without truncating the brief", async () => {
    const create = mock(async (..._args: Parameters<Rooms["create"]>) => ({ id: 4 }));
    const message = `${"x".repeat(90)}\nRest`;
    expect(await roomCreate({ rooms: { create } }, { message })).toBe("Opened room #4.");
    expect(create.mock.calls).toEqual([[{ title: "x".repeat(80), brief: message, branch: undefined }, undefined]]);
  });

  test("defaults a blank or whitespace message to Untitled and trims the line it uses", async () => {
    const first = mock(async (..._args: Parameters<Rooms["create"]>) => ({ id: 5 }));
    const message = "\n  Second line  \r\nThird";
    await roomCreate({ rooms: { create: first } }, { message });
    expect(first.mock.calls).toEqual([[{ title: "Second line", brief: message, branch: undefined }, undefined]]);
    const blank = mock(async (..._args: Parameters<Rooms["create"]>) => ({ id: 6 }));
    await roomCreate({ rooms: { create: blank } }, { message: " \n\t" });
    expect(blank.mock.calls).toEqual([[{ title: "Untitled", brief: " \n\t", branch: undefined }, undefined]]);
  });
});

describe("room_read", () => {
  test("shows current metadata, base, queue and latest answer", async () => {
    const read = mock(async (_id: number) => current);
    const queue = mock(async (_id: number, _options?: { worker?: string }) => queued);
    const history: Rooms["history"] = async () => ({ messages: [] });
    expect(await roomRead({ rooms: { read, queue, history } }, { room: 3 })).toBe(
      `#3  Build  (open, working)  sandbox running\nbase 1234567 (main)\n${queueText}\n\nDone.`,
    );
    expect(read.mock.calls).toEqual([[3]]);
    expect(queue.mock.calls).toEqual([[3]]);
  });

  test("shows missing base and answer and normalized sandbox failure", async () => {
    const read: Rooms["read"] = async () => ({
      ...current,
      sandbox: "failed",
      sandboxError: " boot\n failed  ",
      base: null,
      latestAnswer: null,
    });
    const queue: Rooms["queue"] = async () => ({ queued: [], wait: "retry" });
    const history: Rooms["history"] = async () => ({ messages: [] });
    expect(await roomRead({ rooms: { read, queue, history } }, { room: 3 })).toBe(
      "#3  Build  (open, working)  sandbox failed: boot failed\nbase unknown (created before bases were recorded)\n\nNo answer yet.",
    );
  });

  test("shows a worker's current exchange and queue", async () => {
    const read: Rooms["read"] = async () => current;
    const history = mock(
      async (
        _id: number,
        _options?: { worker?: string; limit?: number; page?: string },
      ): ReturnType<Rooms["history"]> => ({
        messages: [
          { from: "manager", text: "Answer" },
          { from: "input", text: "Question" },
        ],
        next: "cursor",
      }),
    );
    const queue = mock(async (_id: number, _options?: { worker?: string }) => queued);
    expect(await roomRead({ rooms: { read, history, queue } }, { room: 3, worker: "2-coder", limit: 2 })).toBe(
      `${queueText}\n\nmanager: Answer\n\ninput: Question\n\nEarlier: page cursor`,
    );
    expect(history.mock.calls).toEqual([[3, { worker: "2-coder", limit: 2, page: undefined }]]);
    expect(queue.mock.calls).toEqual([[3, { worker: "2-coder" }]]);
  });

  test("historical cursor never reads the current queue, even for an empty exchange", async () => {
    const read: Rooms["read"] = async () => current;
    const history = mock(
      async (
        _id: number,
        _options?: { worker?: string; limit?: number; page?: string },
      ): ReturnType<Rooms["history"]> => ({ messages: [] }),
    );
    const queue = mock(async (_id: number, _options?: { worker?: string }) => queued);
    expect(await roomRead({ rooms: { read, history, queue } }, { room: 3, page: "older" })).toBe("Nothing yet.");
    expect(history.mock.calls).toEqual([[3, { worker: undefined, limit: undefined, page: "older" }]]);
    expect(queue).not.toHaveBeenCalled();
  });

  test("propagates read failures", async () => {
    const error = new Error("missing room");
    const read: Rooms["read"] = async () => {
      throw error;
    };
    const queue = mock(async (_id: number) => queued);
    const history: Rooms["history"] = async () => ({ messages: [] });
    await expect(roomRead({ rooms: { read, queue, history } }, { room: 3 })).rejects.toBe(error);
    expect(queue).not.toHaveBeenCalled();
  });
});

describe("room_send", () => {
  test("forwards a plain send", async () => {
    const send = mock(async (..._args: Parameters<Rooms["send"]>) => []);
    expect(await roomSend({ rooms: { send } }, { room: 3, message: "plain" })).toBe("Sent to #3.");
    expect(send.mock.calls).toEqual([[3, "plain", { followUp: undefined }]]);
  });

  test("forwards a follow-up", async () => {
    const send = mock(async (..._args: Parameters<Rooms["send"]>) => []);
    expect(await roomSend({ rooms: { send } }, { room: 3, message: "later", followUp: true })).toBe("Sent to #3.");
    expect(send.mock.calls).toEqual([[3, "later", { followUp: true }]]);
  });

  test("treats an empty file list as a plain send", async () => {
    const send = mock(async (..._args: Parameters<Rooms["send"]>) => []);
    expect(await roomSend({ rooms: { send } }, { room: 3, message: "empty", files: [] })).toBe("Sent to #3.");
    expect(send.mock.calls).toEqual([[3, "empty", { followUp: undefined }]]);
  });

  test("decodes files and reports placed paths", async () => {
    const send = mock(async (..._args: Parameters<Rooms["send"]>) => ["/var/lib/board/a", "/var/lib/board/b"]);
    expect(
      await roomSend(
        { rooms: { send } },
        {
          room: 3,
          message: "files",
          followUp: true,
          files: [
            { filename: "a", data: "AP8=" },
            { filename: "b", data: "aGk=" },
          ],
        },
      ),
    ).toBe("Sent to #3. Files: /var/lib/board/a, /var/lib/board/b");
    expect(send.mock.calls).toEqual([
      [
        3,
        "files",
        {
          followUp: true,
          files: [
            { filename: "a", data: new Uint8Array([0, 255]) },
            { filename: "b", data: new Uint8Array([104, 105]) },
          ],
        },
      ],
    ]);
  });

  test("propagates upload refusal", async () => {
    const error = new Error("upload refused");
    const send = mock(async (..._args: Parameters<Rooms["send"]>): Promise<string[]> => {
      throw error;
    });
    await expect(
      roomSend({ rooms: { send } }, { room: 3, message: "file", files: [{ filename: "a", data: "YQ==" }] }),
    ).rejects.toBe(error);
    expect(send).toHaveBeenCalledTimes(1);
  });
  const file = (filename: string, data = "") => ({ filename, data });
  test("accepts eight files totaling 2,097,152 bytes", async () => {
    const send = mock(async (..._args: Parameters<Rooms["send"]>) => ["/var/lib/board/a"]);
    const bytes = Buffer.alloc(2_097_152);
    const files = [file("a", bytes.toString("base64")), ...Array.from({ length: 7 }, () => file("b"))];
    expect(await roomSend({ rooms: { send } }, { room: 3, message: "files", files })).toBe(
      "Sent to #3. Files: /var/lib/board/a",
    );
    expect(send.mock.calls).toEqual([
      [
        3,
        "files",
        {
          followUp: undefined,
          files: [
            { filename: "a", data: new Uint8Array(bytes) },
            ...Array.from({ length: 7 }, () => ({ filename: "b", data: new Uint8Array() })),
          ],
        },
      ],
    ]);
  });
  const big = Buffer.alloc(2_097_153).toString("base64");
  const halfPlus = Buffer.alloc(1_048_577).toString("base64");
  test.each([
    ["blank name", [file("")], "A file needs a name."],
    ["slash", [file("a/b")], "must be a bare name"],
    ["backslash", [file("a\\b")], "must be a bare name"],
    ["NUL", [file("a\u0000b")], "must be a bare name"],
    ["newline", [file("a\nb")], "must be a bare name"],
    ["leading dot", [file(".hidden")], "must not start with a dot"],
    ["UTF-8 byte length", [file("é".repeat(65))], "longer than 128 bytes"],
    ["invalid base64", [file("a", "YQ=")], "not strict base64"],
    ["file count", Array.from({ length: 9 }, () => file("a")), "At most 8 files can be sent at once."],
    ["per-file size", [file("a", big)], 'File "a" is 2097153 bytes; files are limited to 2097152 bytes.'],
    [
      "aggregate size",
      [file("a", halfPlus), file("b", halfPlus)],
      "The files total 2097154 bytes; one send is limited to 2097152 bytes.",
    ],
  ])("rejects %s before calling the dependency", async (_name, files, message) => {
    const send = mock(async (..._args: Parameters<Rooms["send"]>) => []);
    await expect(roomSend({ rooms: { send } }, { room: 3, message: "x", files })).rejects.toThrow(message);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("room_rename", () => {
  test("renames the requested room", async () => {
    const rename = mock(async (_id: number, _title: string) => {});
    expect(await roomRename({ rooms: { rename } }, { room: 3, title: "New" })).toBe("Renamed #3.");
    expect(rename.mock.calls).toEqual([[3, "New"]]);
  });

  test("propagates refusal", async () => {
    const error = new Error("refused");
    const rename = mock(async (_id: number, _title: string) => {
      throw error;
    });
    await expect(roomRename({ rooms: { rename } }, { room: 3, title: "New" })).rejects.toBe(error);
    expect(rename).toHaveBeenCalledTimes(1);
  });
});

describe("room_stop", () => {
  test("stops the requested room", async () => {
    const stop = mock(async (_id: number) => {});
    expect(await roomStop({ rooms: { stop } }, { room: 3 })).toBe("Stopped #3.");
    expect(stop.mock.calls).toEqual([[3]]);
  });

  test("propagates refusal", async () => {
    const error = new Error("refused");
    const stop = mock(async (_id: number) => {
      throw error;
    });
    await expect(roomStop({ rooms: { stop } }, { room: 3 })).rejects.toBe(error);
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

describe("room_close", () => {
  test("closes the requested room", async () => {
    const close = mock(async (_id: number) => {});
    expect(await roomClose({ rooms: { close } }, { room: 3 })).toBe("Closed #3.");
    expect(close.mock.calls).toEqual([[3]]);
  });

  test("propagates refusal", async () => {
    const error = new Error("refused");
    const close = mock(async (_id: number) => {
      throw error;
    });
    await expect(roomClose({ rooms: { close } }, { room: 3 })).rejects.toBe(error);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe("room_reopen", () => {
  test("reopens the requested room", async () => {
    const reopen = mock(async (_id: number) => {});
    expect(await roomReopen({ rooms: { reopen } }, { room: 3 })).toBe("Reopened #3.");
    expect(reopen.mock.calls).toEqual([[3]]);
  });

  test("propagates refusal", async () => {
    const error = new Error("refused");
    const reopen = mock(async (_id: number) => {
      throw error;
    });
    await expect(roomReopen({ rooms: { reopen } }, { room: 3 })).rejects.toBe(error);
    expect(reopen).toHaveBeenCalledTimes(1);
  });
});
