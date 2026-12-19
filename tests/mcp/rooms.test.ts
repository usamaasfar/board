import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ANSWER, createFixture, untilMcp } from "./support.ts";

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

    // Assert: the brief waits for the sandbox instead of being admitted to the manager.
    expect((await board.call("room_read", { room: 1, limit: 20 })).text).toBe("Nothing yet.");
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
    expect((await board.call("room_read", { room: 1, limit: 20 })).text).toBe("Nothing yet.");
    expect(fixture.model.calls).toBe(0);

    // Act: fix the cause and explicitly retry with a message, still gated on readiness.
    await board.call("room_send", { room: 1, message: retry });
    await fixture.wait(retryStart.entered.promise, "retry sandbox start");
    expect((await board.call("room_read", { room: 1, limit: 20 })).text).toBe("Nothing yet.");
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
    expect((await first.call("room_read", { room: 1, limit: 20 })).text).toBe("Nothing yet.");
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
});
