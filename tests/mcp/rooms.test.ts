import { describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { ANSWER, createFixture, type FakeModelReply, untilMcp } from "./support.ts";

const b64 = (value: string | Uint8Array) => Buffer.from(value).toString("base64");
const answer: FakeModelReply = () => fauxAssistantMessage(ANSWER);
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=",
  "base64",
);

describe("rooms over MCP", () => {
  setDefaultTimeout(30_000);

  test("new manager work makes its first model request only after sandbox readiness", async () => {
    // Arrange
    await using fixture = await createFixture();
    const start = fixture.pauseStart();
    const board = await fixture.open();
    const message = "Investigate startup latency";

    // Act
    await board.call("room_create", { message });
    await fixture.wait(start.entered.promise, "sandbox start request");

    // Assert: the brief waits in the queue instead of being admitted to the manager.
    expect((await board.call("room_read", { room: 1, limit: 20 })).text).toBe(
      `Queue:\n  [steer] coding agent: ${message} (waiting for sandbox startup)\n\nNothing yet.`,
    );
    expect(fixture.model.calls).toBe(0);

    start.release.resolve();
    await untilMcp(board.board, "first model answer after sandbox readiness", async () =>
      (await board.call("room_read", { room: 1 })).text.includes(ANSWER),
    );
    expect(fixture.model.calls).toBe(1);
    expect(fixture.model.requests.flat().filter((text) => text.includes(message))).toHaveLength(1);
  });

  test("startup failure is visible through MCP, makes zero model requests, and a retry delivers the original first", async () => {
    // Arrange
    await using fixture = await createFixture();
    const failure = "image pull failed: registry timeout";
    const original = "Trace startup delay";
    const retry = "Try again after the registry is fixed";
    const retryStart = fixture.pauseStart((attempt) => {
      if (attempt === 1) throw new Error(failure);
    });
    const board = await fixture.open();

    // Act: create a room whose sandbox cannot start.
    await board.call("room_create", { message: original });

    // Assert: the failure is visible through MCP, no input was admitted and no model ran.
    await untilMcp(board.board, "sandbox failure visible through room_read", async () =>
      (await board.call("room_read", { room: 1 })).text.includes("sandbox failed"),
    );
    expect((await board.call("room_read", { room: 1 })).text).toContain(`sandbox failed: ${failure}`);
    expect((await board.call("view")).text).toContain(`sandbox failed: ${failure}`);
    expect((await board.call("room_read", { room: 1, limit: 20 })).text).toBe(
      `Queue:\n  [steer] coding agent: ${original} (waiting for sandbox retry)\n\nNothing yet.`,
    );
    expect(fixture.model.calls).toBe(0);

    // Act: fix the cause and explicitly retry with a message, still gated on readiness.
    await board.call("room_send", { room: 1, message: retry });
    await fixture.wait(retryStart.entered.promise, "retry sandbox start");
    expect((await board.call("room_read", { room: 1, limit: 20 })).text).toBe(
      [
        "Queue:",
        `  [steer] coding agent: ${original} (waiting for sandbox startup)`,
        `  [steer] coding agent: ${retry} (waiting for sandbox startup)`,
        "",
        "Nothing yet.",
      ].join("\n"),
    );
    expect(fixture.model.calls).toBe(0);

    retryStart.release.resolve();
    await untilMcp(board.board, "retried manager's answer through room_read", async () =>
      (await board.call("room_read", { room: 1 })).text.includes(ANSWER),
    );

    // Assert: the original message is delivered first, not merely the retry acknowledgement.
    expect(fixture.model.requests[0]?.[0]).toContain(original);
  });

  test("stopping and starting Board with pre-admission work pending delivers the original once after readiness", async () => {
    // Arrange
    await using fixture = await createFixture();
    const original = "Draft the release notes";
    const firstStart = fixture.pauseStart();
    const first = await fixture.open();

    // Act: leave work pending before admission, then close the Board cleanly.
    await first.call("room_create", { message: original });
    await fixture.wait(firstStart.entered.promise, "first Board's sandbox start");
    const pendingQueue = `Queue:\n  [steer] coding agent: ${original} (waiting for sandbox startup)\n\nNothing yet.`;
    expect((await first.call("room_read", { room: 1, limit: 20 })).text).toBe(pendingQueue);
    expect(fixture.model.calls).toBe(0);

    const watch = first.board.watch(new AbortController().signal);
    expect((await watch.next()).done).toBe(false);
    const ending = watch.next();
    const closing = first.close();
    await fixture.wait(ending, "Board watch ending while shutting down");
    expect((await ending).done).toBe(true);
    firstStart.release.reject(new Error("Board stopped."));
    await fixture.wait(closing, "Board close after pending start");
    expect(fixture.model.calls).toBe(0);

    // Act: start a new Board on the same durable storage and repository, gated on readiness.
    const secondStart = fixture.pauseStart();
    const second = await fixture.open();
    await fixture.wait(secondStart.entered.promise, "resumed sandbox start after restart");
    expect((await second.call("room_read", { room: 1, limit: 20 })).text).toBe(pendingQueue);
    expect(fixture.model.calls).toBe(0);
    secondStart.release.resolve();

    // Assert: exactly one original input reaches the provider exactly once after an MCP-visible answer and idle.
    await untilMcp(second.board, "MCP-visible final answer and idle room", async () => {
      const room = await second.call("room_read", { room: 1 });
      return room.text.includes(ANSWER) && room.text.includes("(open, idle)");
    });
    expect(fixture.model.calls).toBe(1);
    expect(fixture.model.requests.flat().filter((text) => text.includes(original))).toHaveLength(1);
  });

  test("a stale explicit sandbox read during close and reopen cannot stop the newly reopened sandbox", async () => {
    // Arrange
    await using fixture = await createFixture();
    const stopSeen = fixture.gate();
    fixture.vm.handlers.onStart = (call) => {
      if (call > 2) throw new Error(`unexpected sandbox start #${call}`);
    };
    fixture.vm.handlers.onStop = () => stopSeen.resolve();
    const board = await fixture.open();
    await board.call("room_create", { message: "Inspect the changes" });
    await untilMcp(board.board, "initial manager answer through room_read", async () =>
      (await board.call("room_read", { room: 1 })).text.includes(ANSWER),
    );
    await writeFile(join(fixture.vm.clone, "marker.txt"), "first marker\n");

    // Act: arm a one-shot gate after the next VM run's result is captured, then start an explicit read.
    const readEntered = fixture.gate();
    const oldRead = fixture.gate();
    fixture.vm.handlers.onRun = async () => {
      fixture.vm.handlers.onRun = undefined;
      readEntered.resolve();
      await oldRead.promise;
    };
    const staleRead = board.call("sandbox_diff", { room: 1 });
    await fixture.wait(readEntered.promise, "first sandbox_diff VM read");

    // Act: close and reopen while that read is in flight, then read again from the reopened sandbox.
    await board.call("room_close", { room: 1 });
    await fixture.wait(stopSeen.promise, "close task's sandbox stop");
    await board.call("room_reopen", { room: 1 });
    const reopenedRead = await board.call("sandbox_diff", { room: 1 });
    expect(reopenedRead.isError).toBe(false);
    expect(reopenedRead.text).toContain("marker.txt");

    oldRead.resolve();
    expect((await fixture.wait(staleRead, "stale sandbox_diff settling")).isError).toBe(true);

    // Assert: a fresh read after the stale read settles sees a marker added later, without a third sandbox.
    await writeFile(join(fixture.vm.clone, "second.txt"), "fresh after stale\n");
    const finalRead = await board.call("sandbox_diff", { room: 1 });
    expect(finalRead.isError).toBe(false);
    expect(finalRead.text).toContain("marker.txt");
    expect(finalRead.text).toContain("second.txt");
  });

  test("a later steer is placed before an earlier follow-up and both appear in history once", async () => {
    // Arrange
    const BRIEF = "Investigate the startup path";
    const FOLLOW_UP = "Follow-up A";
    const STEER = "Steer B";
    const firstCalled = Promise.withResolvers<void>();
    const firstRelease = Promise.withResolvers<void>();
    const secondCalled = Promise.withResolvers<void>();
    const secondRelease = Promise.withResolvers<void>();
    const thirdCalled = Promise.withResolvers<void>();
    const thirdRelease = Promise.withResolvers<void>();
    const hold = (gate: Promise<void>, options: Parameters<FakeModelReply>[1]) =>
      new Promise<void>((resolve, reject) => {
        const signal = options?.signal;
        const abort = () => reject(new Error("aborted"));
        if (signal?.aborted) return abort();
        signal?.addEventListener("abort", abort, { once: true });
        gate.then(() => {
          signal?.removeEventListener("abort", abort);
          resolve();
        }, reject);
      });
    let calls = 0;
    const reply: FakeModelReply = async (_context, options) => {
      calls++;
      if (calls === 1) {
        firstCalled.resolve();
        await hold(firstRelease.promise, options);
        return fauxAssistantMessage([fauxToolCall("worker_list", {})], { stopReason: "toolUse" });
      }
      if (calls === 2) {
        secondCalled.resolve();
        await hold(secondRelease.promise, options);
        return fauxAssistantMessage("Answer after steer.");
      }
      if (calls === 3) {
        thirdCalled.resolve();
        await hold(thirdRelease.promise, options);
        return fauxAssistantMessage("Final answer to A.");
      }
      throw new Error(`Unexpected model request ${calls}.`);
    };
    await using fixture = await createFixture({ reply });
    const board = await fixture.open();
    await board.call("room_create", { message: BRIEF });
    await fixture.wait(firstCalled.promise, "the first model request");

    // Act: queue a follow-up and then a steer while the first request is held.
    await board.call("room_send", { room: 1, message: FOLLOW_UP, followUp: true });
    await board.call("room_send", { room: 1, message: STEER });

    // Assert: both are listed in stored order with the mixed-mode note, neither admitted yet.
    const mixedQueue = [
      "Queue:",
      `  [followUp] coding agent: ${FOLLOW_UP}`,
      `  [steer] coding agent: ${STEER}`,
      "Note: queued in listed order; mixed steer/follow-up delivery order can differ.",
    ].join("\n");
    const defaultRead = (await board.call("room_read", { room: 1 })).text;
    expect(defaultRead).toContain(mixedQueue);
    expect(defaultRead).toContain("No answer yet.");
    expect(defaultRead).not.toContain(`input: ${STEER}`);
    expect(defaultRead).not.toContain(`input: ${FOLLOW_UP}`);
    const currentRead = (await board.call("room_read", { room: 1, limit: 50 })).text;
    expect(currentRead).toBe(`${mixedQueue}\n\ninput: ${BRIEF}`);
    expect(currentRead).not.toContain(`input: ${FOLLOW_UP}`);
    expect(currentRead).not.toContain(`input: ${STEER}`);
    expect(fixture.model.calls).toBe(1);

    // Act: release the first response as a tool call to force the post-tools boundary, then hold the next request.
    firstRelease.resolve();
    await fixture.wait(secondCalled.promise, "the second model request after the tool boundary");
    await untilMcp(board.board, "steer B admitted at the post-tools boundary", async () =>
      (await board.call("room_read", { room: 1, limit: 50 })).text.includes(`input: ${STEER}`),
    );

    // Assert: only the follow-up remains queued; steer B appears once and follow-up A is not admitted yet.
    const afterSteer = (await board.call("room_read", { room: 1, limit: 50 })).text;
    expect(afterSteer).toBe(
      ["Queue:", `  [followUp] coding agent: ${FOLLOW_UP}`, "", `input: ${STEER}`, "", `input: ${BRIEF}`].join("\n"),
    );
    expect(afterSteer).not.toContain("Note:");
    expect(afterSteer.split(`input: ${STEER}`)).toHaveLength(2);
    expect(afterSteer).not.toContain(`input: ${FOLLOW_UP}`);

    // Act: answer the steer run, which places the follow-up and starts the next run held on its request.
    secondRelease.resolve();
    await fixture.wait(thirdCalled.promise, "the third model request for the follow-up");
    await untilMcp(board.board, "follow-up A placed with an empty queue", async () => {
      const room = await board.call("room_read", { room: 1, limit: 50 });
      return room.text.includes(`input: ${FOLLOW_UP}`) && !room.text.includes("Queue:");
    });

    // Assert: follow-up A appears once, nothing is queued, and the latest answer is still the hold's answer.
    const afterFollowUp = (await board.call("room_read", { room: 1, limit: 50 })).text;
    expect(afterFollowUp).not.toContain("Queue:");
    expect(afterFollowUp).not.toContain("Note:");
    expect(afterFollowUp.split(`input: ${FOLLOW_UP}`)).toHaveLength(2);
    expect((await board.call("room_read", { room: 1 })).text).toContain("Answer after steer.");

    // Act: release the final answer and wait for the room to settle.
    thirdRelease.resolve();
    await untilMcp(board.board, "final answer and idle room after follow-up A", async () => {
      const room = await board.call("room_read", { room: 1 });
      return (
        room.text.includes("Final answer to A.") && room.text.includes("(open, idle)") && !room.text.includes("Queue:")
      );
    });

    // Assert: full history order has each message once, and the default read is clean with the latest answer.
    const expectedHistory = [
      "manager: Final answer to A.",
      `input: ${FOLLOW_UP}`,
      "manager: Answer after steer.",
      `input: ${STEER}`,
      `input: ${BRIEF}`,
    ];
    expect((await board.call("room_read", { room: 1, limit: 50 })).text).toBe(expectedHistory.join("\n\n"));
    const finalRoom = (await board.call("room_read", { room: 1 })).text;
    expect(finalRoom).toContain("Final answer to A.");
    expect(finalRoom).not.toContain("Queue:");
    expect(finalRoom).not.toContain("Note:");
    expect(finalRoom).not.toContain("Answer after steer.");

    // Assert: paged reads have no queue/note and reconstruct the same history newest first.
    const paged: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const result = await board.call("room_read", {
        room: 1,
        limit: 1,
        ...(cursor !== undefined && { page: cursor }),
      });
      expect(result.text).not.toContain("Queue:");
      expect(result.text).not.toContain("Note:");
      const earlier = /\n\nEarlier: page (.+)$/.exec(result.text);
      paged.push(earlier ? result.text.slice(0, earlier.index) : result.text);
      cursor = earlier?.[1];
      if (cursor === undefined) break;
    }
    expect(paged).toEqual(expectedHistory);
  });

  test("room_send uploads files to the room file area and lists their sandbox paths in the message", async () => {
    // Arrange
    await using fixture = await createFixture({ reply: answer });
    const board = await fixture.open();
    await board.call("room_create", { message: "Review the files" });
    await untilMcp(board.board, "initial answer", async () =>
      (await board.call("room_read", { room: 1 })).text.includes(ANSWER),
    );

    // Act
    const sent = await board.call("room_send", {
      room: 1,
      message: "See the screenshot and log",
      files: [
        { filename: "screenshot.png", data: b64(png) },
        { filename: "notes.txt", data: b64("first line\nsecond line\n") },
      ],
    });

    // Assert: the result names the final sandbox paths and the message carries their sizes.
    expect(sent.isError).toBe(false);
    expect(sent.text).toBe("Sent to #1. Files: /var/lib/board/screenshot.png, /var/lib/board/notes.txt");
    await untilMcp(board.board, "file message delivered and answered", async () => {
      const room = await board.call("room_read", { room: 1 });
      const exchange = await board.call("room_read", { room: 1, limit: 50 });
      return (
        room.text.includes("(open, idle)") &&
        exchange.text.includes(
          "input: See the screenshot and log\n\nFiles (sandbox paths):\n- /var/lib/board/screenshot.png (68 B)\n- /var/lib/board/notes.txt (23 B)",
        )
      );
    });
    expect(fixture.model.requests.flat().some((text) => text.includes("Files (sandbox paths):"))).toBe(true);
  });

  test("files: [] is a plain send and colliding names take the first free name-2.ext", async () => {
    // Arrange
    await using fixture = await createFixture({ reply: answer });
    const board = await fixture.open();
    await board.call("room_create", { message: "Start" });
    await untilMcp(board.board, "initial answer", async () =>
      (await board.call("room_read", { room: 1 })).text.includes(ANSWER),
    );

    // Act: an empty files array keeps the plain send's result and leaves the message text untouched.
    const plain = await board.call("room_send", { room: 1, message: "Plain with empty files", files: [] });
    expect(plain.isError).toBe(false);
    expect(plain.text).toBe("Sent to #1.");
    await untilMcp(board.board, "plain send delivered", async () =>
      (await board.call("room_read", { room: 1, limit: 50 })).text.includes("input: Plain with empty files"),
    );
    const exchange = await board.call("room_read", { room: 1, limit: 50 });
    expect(exchange.text).toContain("input: Plain with empty files");
    expect(exchange.text).not.toContain("Files (sandbox paths):");

    // Act: two files with the same name in one send collide and rename the second.
    const collided = await board.call("room_send", {
      room: 1,
      message: "Two notes",
      files: [
        { filename: "notes.md", data: b64("one") },
        { filename: "notes.md", data: b64("two") },
      ],
    });

    // Assert: the second is notes-2.md and both paths are reported.
    expect(collided.isError).toBe(false);
    expect(collided.text).toBe("Sent to #1. Files: /var/lib/board/notes.md, /var/lib/board/notes-2.md");
    expect((await board.call("sandbox_read", { room: 1, path: "/var/lib/board/notes.md" })).text).toBe("one");
    expect((await board.call("sandbox_read", { room: 1, path: "/var/lib/board/notes-2.md" })).text).toBe("two");
  });

  test("room_send rejects invalid files without touching the room", async () => {
    // Arrange
    await using fixture = await createFixture({ reply: answer });
    const board = await fixture.open();
    await board.call("room_create", { message: "Start" });
    await untilMcp(board.board, "initial answer", async () =>
      (await board.call("room_read", { room: 1 })).text.includes(ANSWER),
    );
    const calls = fixture.model.calls;
    const historyBefore = (await board.call("room_read", { room: 1, limit: 50 })).text;

    // Act/Assert: every invalid input is a tool error before anything reaches the room or sandbox.
    const reject = async (files: { filename: string; data: string }[], expected: string | RegExp) => {
      const result = await board.call("room_send", { room: 1, message: "Invalid attach", files });
      expect(result.isError).toBe(true);
      if (typeof expected === "string") expect(result.text).toContain(expected);
      else expect(result.text).toMatch(expected);
    };
    await reject(
      Array.from({ length: 9 }, (_, index) => ({ filename: `f${index}.txt`, data: b64("x") })),
      "At most 8 files",
    );
    await reject([{ filename: "dir/file.txt", data: b64("x") }], "bare name");
    await reject([{ filename: "dir\\file.txt", data: b64("x") }], "bare name");
    await reject([{ filename: ".hidden", data: b64("x") }], "must not start with a dot");
    await reject([{ filename: "bad\nname.txt", data: b64("x") }], "control characters");
    await reject([{ filename: `${"a".repeat(129)}.txt`, data: b64("x") }], "longer than 128 bytes");
    await reject([{ filename: "bad.txt", data: "not base64!" }], "strict base64");
    await reject(
      [{ filename: "huge.bin", data: b64(Buffer.alloc(2 * 1024 * 1024 + 1, 1)) }],
      "files are limited to 2097152 bytes",
    );
    await reject(
      [1, 2, 3].map((index) => ({ filename: `part-${index}.bin`, data: b64(Buffer.alloc(717 * 1024, index)) })),
      /one send is limited to 2097152 bytes/,
    );

    // Assert: the room's history, queue, activity and model calls are untouched.
    expect(fixture.model.calls).toBe(calls);
    expect((await board.call("room_read", { room: 1, limit: 50 })).text).toBe(historyBefore);
    expect((await board.call("room_read", { room: 1 })).text).not.toContain("Queue:");
  });

  test("a failed upload admits nothing and leaves no history", async () => {
    // Arrange
    await using fixture = await createFixture({ reply: answer });
    const board = await fixture.open();
    await board.call("room_create", { message: "Start" });
    await untilMcp(board.board, "initial answer", async () =>
      (await board.call("room_read", { room: 1 })).text.includes(ANSWER),
    );
    const calls = fixture.model.calls;
    fixture.vm.handlers.onRun = () => {
      throw new Error("placement failed: disk full");
    };

    // Act
    const result = await board.call("room_send", {
      room: 1,
      message: "Never delivered",
      files: [{ filename: "note.txt", data: b64("body") }],
    });
    fixture.vm.handlers.onRun = undefined;

    // Assert: the tool errors, nothing is queued or recorded, and no work starts.
    expect(result.isError).toBe(true);
    expect(result.text).toContain("placement failed: disk full");
    expect(fixture.model.calls).toBe(calls);
    expect((await board.call("room_read", { room: 1, limit: 50 })).text).not.toContain("Never delivered");
    expect((await board.call("room_read", { room: 1 })).text).not.toContain("Queue:");
    expect((await board.call("room_read", { room: 1 })).text).toContain("(open, idle)");
  });

  test("a room_stop during an upload admits nothing, starts no work, and a fresh send afterwards works", async () => {
    // Arrange
    await using fixture = await createFixture({ reply: answer });
    const board = await fixture.open();
    await board.call("room_create", { message: "Start" });
    await untilMcp(board.board, "initial answer", async () =>
      (await board.call("room_read", { room: 1 })).text.includes(ANSWER),
    );
    const calls = fixture.model.calls;
    const frozen = Date.now();
    const clock = spyOn(Date, "now").mockReturnValue(frozen);
    const entered = fixture.gate();
    const release = fixture.gate();
    fixture.vm.handlers.onRun = async () => {
      fixture.vm.handlers.onRun = undefined;
      entered.resolve();
      await release.promise;
    };
    try {
      // Snapshot the token between stops made in the same millisecond.
      await board.call("room_stop", { room: 1 });
      const pending = board.call("room_send", {
        room: 1,
        message: "Race stop upload",
        files: [{ filename: "stop.txt", data: b64("stop body") }],
      });
      await fixture.wait(entered.promise, "file placement before stop");
      await board.call("room_stop", { room: 1 });
      release.resolve();
      const result = await fixture.wait(pending, "stopped file send result");
      expect(result.isError).toBe(true);
      expect(result.text).toContain("was stopped");
      expect(result.text).toContain("nothing was sent");
    } finally {
      release.resolve();
      clock.mockRestore();
    }
    expect(fixture.model.calls).toBe(calls);
    expect((await board.call("room_read", { room: 1, limit: 50 })).text).not.toContain("Race stop upload");
    expect((await board.call("room_read", { room: 1 })).text).not.toContain("Queue:");

    // Act/Assert: a fresh explicit send after the stop behaves normally.
    const fresh = await board.call("room_send", { room: 1, message: "Fresh after stop" });
    expect(fresh.isError).toBe(false);
    expect(fresh.text).toBe("Sent to #1.");
    await untilMcp(board.board, "fresh send after stop delivered", async () => {
      const room = await board.call("room_read", { room: 1 });
      const exchange = await board.call("room_read", { room: 1, limit: 50 });
      return room.text.includes("(open, idle)") && exchange.text.includes("input: Fresh after stop");
    });
    expect(fixture.model.calls).toBe(calls + 1);
  });

  test("a room_close during an upload admits nothing, does not reopen, and a fresh send afterwards reopens", async () => {
    // Arrange
    await using fixture = await createFixture({ reply: answer });
    const board = await fixture.open();
    await board.call("room_create", { message: "Start" });
    await untilMcp(board.board, "initial answer", async () =>
      (await board.call("room_read", { room: 1 })).text.includes(ANSWER),
    );
    const calls = fixture.model.calls;
    const entered = fixture.gate();
    const release = fixture.gate();
    fixture.vm.handlers.onRun = async () => {
      fixture.vm.handlers.onRun = undefined;
      entered.resolve();
      await release.promise;
    };
    const pending = board.call("room_send", {
      room: 1,
      message: "Race close upload",
      files: [{ filename: "close.txt", data: b64("close body") }],
    });
    await fixture.wait(entered.promise, "file placement before close");

    // Act: close while the upload is paused, wait for the close task, then let the upload finish.
    await board.call("room_close", { room: 1 });
    await untilMcp(board.board, "room close task finished", async () => {
      const state = await board.board.rooms.state(1);
      return state.state === "closed" && !state.closing;
    });
    release.resolve();
    const result = await fixture.wait(pending, "closed file send result");

    // Assert: not admitted, no model run, not reopened, and the error names the close.
    expect(result.isError).toBe(true);
    expect(result.text).toContain("closed");
    expect(result.text).toContain("nothing was sent");
    expect(fixture.model.calls).toBe(calls);
    expect((await board.board.rooms.state(1)).state).toBe("closed");
    expect((await board.call("room_read", { room: 1, limit: 50 })).text).not.toContain("Race close upload");
    expect((await board.call("room_read", { room: 1 })).text).not.toContain("Queue:");

    // Act/Assert: a fresh explicit send after the close reopens and delivers normally.
    const fresh = await board.call("room_send", { room: 1, message: "Fresh after close" });
    expect(fresh.isError).toBe(false);
    expect(fresh.text).toBe("Sent to #1.");
    await untilMcp(board.board, "fresh send after close delivered", async () => {
      const room = await board.call("room_read", { room: 1 });
      const exchange = await board.call("room_read", { room: 1, limit: 50 });
      return (
        room.text.includes("(open, idle)") &&
        (await board.board.rooms.state(1)).state === "open" &&
        exchange.text.includes("input: Fresh after close")
      );
    });
    expect(fixture.model.calls).toBe(calls + 1);
    const reopened = await board.board.rooms.state(1);
    expect(reopened.state).toBe("open");
    expect(reopened.stopCount).toBe(1);

    // Act: a second paused upload spans a stop after reopen; the close→reopen→stop sequence advanced the token again.
    const enteredStop = fixture.gate();
    const releaseStop = fixture.gate();
    fixture.vm.handlers.onRun = async () => {
      fixture.vm.handlers.onRun = undefined;
      enteredStop.resolve();
      await releaseStop.promise;
    };
    const secondPending = board.call("room_send", {
      room: 1,
      message: "Race stop after reopen",
      files: [{ filename: "again.txt", data: b64("again body") }],
    });
    await fixture.wait(enteredStop.promise, "second file placement before stop");
    await board.call("room_stop", { room: 1 });
    expect((await board.board.rooms.state(1)).stopCount).toBe(2);
    releaseStop.resolve();
    const secondResult = await fixture.wait(secondPending, "second stopped file send result");

    // Assert: the second send is rejected too, with nothing admitted or run.
    expect(secondResult.isError).toBe(true);
    expect(secondResult.text).toContain("was stopped");
    expect(secondResult.text).toContain("nothing was sent");
    expect(fixture.model.calls).toBe(calls + 1);
    expect((await board.call("room_read", { room: 1, limit: 50 })).text).not.toContain("Race stop after reopen");
  });
});
