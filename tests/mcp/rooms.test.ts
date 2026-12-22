import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { ANSWER, createFixture, type FakeModelReply, untilMcp, waitForAnswer } from "../support/room-board.ts";

const fixtureGate = () => {
  const gate = Promise.withResolvers<void>();
  void gate.promise.catch(() => {});
  return gate;
};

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
    expect((await board.call("room_wait", { rooms: [1], timeout: 0.05 })).text).toBe(
      `#1  ${message}  pending: waiting for sandbox startup`,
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
    expect((await board.call("room_wait", { rooms: [1], timeout: 1 })).text).toBe(
      `#1  ${original}  settled: sandbox failed: ${failure}`,
    );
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

  test("renaming a room preserves its identity, base and history", async () => {
    await using fixture = await createFixture();
    const board = await fixture.open();
    expect((await board.call("room_create", { message: "Investigate rename", title: "Original title" })).text).toBe(
      "Opened room #1.",
    );
    await waitForAnswer(board);
    const before = await board.call("room_read", { room: 1 });
    const history = await board.call("room_read", { room: 1, limit: 50 });
    const base = before.text.match(/^base .+$/m)?.[0];
    expect(base).toBeDefined();
    expect(before.text).toContain("#1  Original title");
    expect(history.text).toContain("input: Investigate rename");
    expect(history.text).toContain(`manager: ${ANSWER}`);

    expect(await board.call("room_rename", { room: 1, title: "New title" })).toMatchObject({
      isError: false,
      text: "Renamed #1.",
    });
    const after = await board.call("room_read", { room: 1 });
    expect(after.text).toContain("#1  New title");
    expect(after.text).toContain(base ?? "missing base");
    expect((await board.call("view")).text).toContain("#1  New title");
    expect((await board.call("room_read", { room: 1, limit: 50 })).text).toBe(history.text);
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

  test("room_wait returns manager answers verbatim, retains settled results, and returns once all settle", async () => {
    const SECOND_ANSWER = "Second answer.";
    const firstAnswer = "[decision]\nKeep the public API unchanged.";
    const secondEntered = fixtureGate();
    const secondRelease = fixtureGate();
    await using fixture = await createFixture({
      reply: async (context, options) => {
        const users = context.messages.flatMap((message) =>
          message.role === "user" && typeof message.content === "string" ? [message.content] : [],
        );
        if (users.some((text) => text.includes("Second brief"))) {
          secondEntered.resolve();
          await new Promise<void>((resolve, reject) => {
            const signal = options?.signal;
            const abort = () => reject(new Error("aborted"));
            if (signal?.aborted) return abort();
            signal?.addEventListener("abort", abort, { once: true });
            secondRelease.promise.then(() => {
              signal?.removeEventListener("abort", abort);
              resolve();
            }, reject);
          });
          return fauxAssistantMessage(SECOND_ANSWER);
        }
        return fauxAssistantMessage(firstAnswer);
      },
    });
    const board = await fixture.open();
    await board.call("room_create", { message: "First brief" });
    await untilMcp(board.board, "first room's answer", async () =>
      (await board.call("room_read", { room: 1 })).text.includes(firstAnswer),
    );
    await board.call("room_create", { message: "Second brief" });
    await fixture.wait(secondEntered.promise, "second room's held model request");

    const partial = await board.call("room_wait", { rooms: [1, 2], timeout: 0.05 });
    expect(partial.isError).toBe(false);
    expect(partial.text).toBe(
      [`#1  First brief  settled: answer`, firstAnswer, ``, `#2  Second brief  pending: working`].join("\n"),
    );

    const started = Date.now();
    let allDone = false;
    const waiting = board.call("room_wait", { rooms: [1, 2], timeout: 4 }).then((result) => {
      allDone = true;
      return result;
    });
    await Bun.sleep(30);
    expect(allDone).toBe(false);
    secondRelease.resolve();
    const all = await fixture.wait(waiting, "room_wait settling both rooms");
    expect(Date.now() - started).toBeLessThan(1000);
    expect(all.text).toBe(
      [`#1  First brief  settled: answer`, firstAnswer, ``, `#2  Second brief  settled: answer`, SECOND_ANSWER].join(
        "\n",
      ),
    );

    const immediateStarted = Date.now();
    const immediate = await board.call("room_wait", { rooms: [1, 2], timeout: 1 });
    expect(Date.now() - immediateStarted).toBeLessThan(500);
    expect(immediate.text).toBe(all.text);

    await board.call("room_close", { room: 1 });
    const closed = await board.call("room_wait", { rooms: [1], timeout: 1 });
    expect(closed.text).toBe([`#1  First brief  settled: closed`, firstAnswer].join("\n"));
  });

  test("room_wait settles a stopped run without passing off the previous answer as new", async () => {
    const OLD = "Old answer.";
    const entered = fixtureGate();
    await using fixture = await createFixture({
      reply: async (context, options) => {
        const users = context.messages.flatMap((message) =>
          message.role === "user" && typeof message.content === "string" ? [message.content] : [],
        );
        if (!users.some((text) => text.includes("Second task"))) return fauxAssistantMessage(OLD);
        entered.resolve();
        return await new Promise((_resolve, reject) => {
          const signal = options?.signal;
          const abort = () => reject(new Error("aborted"));
          if (signal?.aborted) return abort();
          signal?.addEventListener("abort", abort, { once: true });
        });
      },
    });
    const board = await fixture.open();
    await board.call("room_create", { message: "First task" });
    await untilMcp(board.board, "first answer", async () =>
      (await board.call("room_read", { room: 1 })).text.includes(OLD),
    );
    await board.call("room_send", { room: 1, message: "Second task" });
    await fixture.wait(entered.promise, "second run's held model request");

    let stoppedDone = false;
    const waiting = board.call("room_wait", { rooms: [1], timeout: 4 }).then((result) => {
      stoppedDone = true;
      return result;
    });
    await Bun.sleep(25);
    expect(stoppedDone).toBe(false);
    await board.call("room_stop", { room: 1 });
    const result = await fixture.wait(waiting, "room_wait settling on stop");
    expect(result.text).toBe("#1  First task  settled: stopped, no answer");
    expect(result.text).not.toContain(OLD);
    expect((await board.call("room_read", { room: 1 })).text).toContain(OLD);
  });

  test("room_wait settles a closed room without presenting a stale answer from work in progress", async () => {
    const OLD = "Old closed answer.";
    const entered = fixtureGate();
    await using fixture = await createFixture({
      reply: async (context, options) => {
        const users = context.messages.flatMap((message) =>
          message.role === "user" && typeof message.content === "string" ? [message.content] : [],
        );
        if (!users.some((text) => text.includes("Second work"))) return fauxAssistantMessage(OLD);
        entered.resolve();
        return await new Promise((_resolve, reject) => {
          const signal = options?.signal;
          const abort = () => reject(new Error("aborted"));
          if (signal?.aborted) return abort();
          signal?.addEventListener("abort", abort, { once: true });
        });
      },
    });
    const board = await fixture.open();
    await board.call("room_create", { message: "First work" });
    await untilMcp(board.board, "first answer", async () =>
      (await board.call("room_read", { room: 1 })).text.includes(OLD),
    );
    await board.call("room_send", { room: 1, message: "Second work" });
    await fixture.wait(entered.promise, "held model request before close");

    let closedDone = false;
    const waiting = board.call("room_wait", { rooms: [1], timeout: 4 }).then((result) => {
      closedDone = true;
      return result;
    });
    await Bun.sleep(25);
    expect(closedDone).toBe(false);
    await board.call("room_close", { room: 1 });
    const result = await fixture.wait(waiting, "room_wait settling on close");
    expect(result.text).toBe("#1  First work  settled: closed, no answer");
    expect(result.text).not.toContain(OLD);
  });

  test("room_wait does not fall back to an older answer after an empty final answer", async () => {
    const OLD = "Old final.";
    await using fixture = await createFixture({
      reply: (context) => {
        const users = context.messages.flatMap((message) =>
          message.role === "user" && typeof message.content === "string" ? [message.content] : [],
        );
        return fauxAssistantMessage(users.some((text) => text.includes("Second run")) ? "" : OLD);
      },
    });
    const board = await fixture.open();
    await board.call("room_create", { message: "First run" });
    await untilMcp(board.board, "first room's answer", async () =>
      (await board.call("room_read", { room: 1 })).text.includes(OLD),
    );
    await board.call("room_send", { room: 1, message: "Second run" });
    await untilMcp(board.board, "empty final answer settled idle", async () => {
      const room = await board.call("room_read", { room: 1 });
      return (
        fixture.model.calls >= 2 &&
        room.text.includes("(open, idle)") &&
        room.text.includes("No answer yet.") &&
        !room.text.includes(OLD)
      );
    });

    const result = await board.call("room_wait", { rooms: [1], timeout: 1 });
    expect(result.text).toBe("#1  First run  settled: no answer yet");
    expect(result.text).not.toContain(OLD);
    expect((await board.call("room_read", { room: 1, limit: 20 })).text).toContain(`manager: ${OLD}`);
  });
});
