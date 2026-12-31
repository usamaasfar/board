import { describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { ANSWER, createFixture, type FakeModelReply, shell, untilMcp, waitForAnswer } from "../support/room-board.ts";

const b64 = (value: string | Uint8Array) => Buffer.from(value).toString("base64");
const answer: FakeModelReply = () => fauxAssistantMessage(ANSWER);
const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=";
const png = Buffer.from(PNG_BASE64, "base64");

describe("room files over MCP", () => {
  setDefaultTimeout(30_000);

  test("room_send uploads files to the room file area and lists their sandbox paths in the message", async () => {
    // Arrange
    await using fixture = await createFixture({ reply: answer });
    const board = await fixture.open();
    await board.call("room_create", { message: "Review the files" });
    await waitForAnswer(board);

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
    await waitForAnswer(board);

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
    await waitForAnswer(board);
    const calls = fixture.model.calls;
    const historyBefore = (await board.call("room_read", { room: 1, limit: 50 })).text;

    const result = await board.call("room_send", {
      room: 1,
      message: "Invalid attach",
      files: [{ filename: "bad.txt", data: "not base64!" }],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("strict base64");

    expect(fixture.model.calls).toBe(calls);
    expect((await board.call("room_read", { room: 1, limit: 50 })).text).toBe(historyBefore);
    expect((await board.call("room_read", { room: 1 })).text).not.toContain("Queue:");
  });

  test("a failed upload admits nothing and leaves no history", async () => {
    // Arrange
    await using fixture = await createFixture({ reply: answer });
    const board = await fixture.open();
    await board.call("room_create", { message: "Start" });
    await waitForAnswer(board);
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
    await waitForAnswer(board);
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
    await waitForAnswer(board);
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
  test("uploaded room files read back as text and image and stay out of exports", async () => {
    // Arrange
    await using fixture = await createFixture({ reply: () => fauxAssistantMessage(ANSWER) });
    const board = await fixture.open();
    await board.call("room_create", { message: "Share files" });
    await waitForAnswer(board);
    const log = "build log\nall good\n";
    const png = Buffer.from(PNG_BASE64, "base64");
    const jpeg = Buffer.from("\xff\xd8\xff\xd9", "latin1");

    // Act: send a log, a small PNG and a .jpg over the real MCP handler.
    const sent = await board.call("room_send", {
      room: 1,
      message: "Artifacts attached",
      files: [
        { filename: "build.log", data: b64(log) },
        { filename: "shot.png", data: b64(png) },
        { filename: "photo.jpg", data: b64(jpeg) },
      ],
    });

    // Assert: the result names the final sandbox paths, and all files read back exactly.
    expect(sent.isError).toBe(false);
    expect(sent.text).toBe(
      "Sent to #1. Files: /var/lib/board/build.log, /var/lib/board/shot.png, /var/lib/board/photo.jpg",
    );
    const text = await board.call("sandbox_read", { room: 1, path: "/var/lib/board/build.log" });
    expect(text.isError).toBe(false);
    expect(text.text).toBe(log);
    expect(text.content).toEqual([{ type: "text", text: log }]);
    const image = await board.call("sandbox_read", { room: 1, path: "/var/lib/board/shot.png" });
    expect(image.isError).toBe(false);
    expect(image.content).toEqual([{ type: "image", mimeType: "image/png", data: png.toString("base64") }]);
    const photo = await board.call("sandbox_read", { room: 1, path: "/var/lib/board/photo.jpg" });
    expect(photo.isError).toBe(false);
    expect(photo.content).toEqual([{ type: "image", mimeType: "image/jpeg", data: jpeg.toString("base64") }]);

    // Act: export the room after the file message's run settles.
    await untilMcp(board.board, "file message answered", async () => {
      const room = await board.call("room_read", { room: 1 });
      const exchange = await board.call("room_read", { room: 1, limit: 50 });
      return room.text.includes("(open, idle)") && exchange.text.includes("Artifacts attached");
    });
    const queued = await board.call("sandbox_export", { room: 1, branch: "review/files" });
    expect(queued.isError).toBe(false);
    await untilMcp(board.board, "files export report", async () => {
      const exchange = await board.call("room_read", { room: 1, limit: 50 });
      return (
        exchange.text.includes("review/files") &&
        (await board.call("room_read", { room: 1 })).text.includes("(open, idle)")
      );
    });
    const report = await board.call("room_read", { room: 1, limit: 50 });

    // Assert: Git never sees the uploaded files, and the room's clone stays clean.
    expect(report.text).toContain("[sandbox] Room #1's work is on review/files.");
    const tree = shell(fixture.repo, "git ls-tree -r --name-only review/files", fixture.repo);
    expect(tree).toContain("README.md");
    expect(tree).not.toContain("build.log");
    expect(tree).not.toContain("shot.png");
    expect(tree).not.toContain("photo.jpg");
    expect(shell(fixture.vm.clone, "git status --porcelain", fixture.vm.clone)).toBe("");
    expect(existsSync(join(fixture.vm.root, "board", "build.log"))).toBe(true);
  });

  test("a closed room reopens only after upload succeeds and refuses a send without a retained sandbox", async () => {
    // Arrange
    await using fixture = await createFixture({ reply: () => fauxAssistantMessage(ANSWER) });
    const board = await fixture.open();
    await board.call("room_create", { message: "Close and attach" });
    await waitForAnswer(board);
    await board.call("room_close", { room: 1 });
    await untilMcp(board.board, "room closed", async () => {
      const state = await board.board.rooms.state(1);
      return state.state === "closed" && !state.closing;
    });
    const calls = fixture.model.calls;

    // Act: pause the retained sandbox's start during an upload; the room must stay closed and a failure admit nothing.
    const start = fixture.pauseStart();
    const failed = board.call("room_send", {
      room: 1,
      message: "Closed attach fails",
      files: [{ filename: "closed.txt", data: b64("closed body") }],
    });
    await fixture.wait(start.entered.promise, "retained closed sandbox start");
    expect((await board.board.rooms.state(1)).state).toBe("closed");
    start.release.reject(new Error("start failed"));
    const startError = await fixture.wait(failed, "failed closed upload");
    fixture.vm.handlers.onStart = undefined;

    // Assert: the failure left the room closed, its history untouched, and no model run.
    expect(startError.isError).toBe(true);
    expect(startError.text).toContain("start failed");
    expect(fixture.model.calls).toBe(calls);
    expect((await board.board.rooms.state(1)).state).toBe("closed");
    expect((await board.call("room_read", { room: 1, limit: 50 })).text).not.toContain("Closed attach fails");

    // Act: a successful explicit file send to the closed retained room reopens through the normal send path.
    const sent = await board.call("room_send", {
      room: 1,
      message: "Closed attach works",
      files: [{ filename: "closed.txt", data: b64("closed body") }],
    });

    // Assert: the send reports the final path and reopens the room.
    expect(sent.isError).toBe(false);
    expect(sent.text).toBe("Sent to #1. Files: /var/lib/board/closed.txt");
    await untilMcp(board.board, "closed room file send delivered", async () => {
      const room = await board.call("room_read", { room: 1 });
      const exchange = await board.call("room_read", { room: 1, limit: 50 });
      return (
        room.text.includes("(open, idle)") &&
        (await board.board.rooms.state(1)).state === "open" &&
        exchange.text.includes("Closed attach works")
      );
    });

    // Act: a closed room whose sandbox is gone refuses file sends with the next action named.
    await board.call("room_close", { room: 1 });
    await untilMcp(board.board, "room closed again", async () => {
      const state = await board.board.rooms.state(1);
      return state.state === "closed" && !state.closing;
    });
    await board.board.sandboxes.remove(1);
    const refused = await board.call("room_send", {
      room: 1,
      message: "No sandbox attach",
      files: [{ filename: "none.txt", data: b64("none") }],
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("closed and has no sandbox");
    expect(refused.text).toContain("reopen it or send a plain message first");
    expect((await board.call("room_read", { room: 1, limit: 50 })).text).not.toContain("No sandbox attach");
  });

  test("an upload refuses a room file area that resolves into the checkout", async () => {
    // Arrange
    await using fixture = await createFixture();
    const board = await fixture.open();
    await board.call("room_create", { message: "Guard the area" });
    await waitForAnswer(board);
    const clone = fixture.vm.clone;
    await mkdir(join(clone, "linked-area"));
    await symlink(join(clone, "linked-area"), join(fixture.vm.root, "board"));
    const calls = fixture.model.calls;

    // Act
    const result = await board.call("room_send", {
      room: 1,
      message: "Should be refused",
      files: [{ filename: "evil.txt", data: b64("evil") }],
    });

    // Assert: nothing lands in the checkout and the message is not admitted.
    expect(result.isError).toBe(true);
    expect(result.text).toContain("not the room-owned directory");
    expect(existsSync(join(clone, "linked-area", "evil.txt"))).toBe(false);
    expect(fixture.model.calls).toBe(calls);
    expect((await board.call("room_read", { room: 1, limit: 50 })).text).not.toContain("Should be refused");
  });

  test("a .tar.gz collision keeps the whole archive suffix", async () => {
    await using fixture = await createFixture({ reply: answer });
    const board = await fixture.open();
    await board.call("room_create", { message: "Start" });
    await waitForAnswer(board);
    const archive = { filename: "folder.tar.gz", data: b64("first archive") };
    const first = await board.call("room_send", { room: 1, message: "One", files: [archive] });
    const second = await board.call("room_send", {
      room: 1,
      message: "Two",
      files: [{ filename: "folder.tar.gz", data: b64("second archive") }],
    });
    expect(first.text).toBe("Sent to #1. Files: /var/lib/board/folder.tar.gz");
    expect(second.text).toBe("Sent to #1. Files: /var/lib/board/folder-2.tar.gz");
    expect((await board.call("sandbox_read", { room: 1, path: "/var/lib/board/folder-2.tar.gz" })).text).toBe(
      "second archive",
    );
  });
});
