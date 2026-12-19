import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  type AssistantMessage,
  fauxAssistantMessage,
  fauxToolCall,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { createFixture, untilMcp } from "./support.ts";

const workerConfig = (repo: string) => `name: room-test
cwd: ${JSON.stringify(repo)}
manager:
  model: test-model/fake-1
  thinking: off
workers:
  engineer:
    model: test-model/fake-1
    thinking: off
    role: Build and report.
sandbox:
  image: node:24
`;

const isWorker = (context: TranscriptContext) => {
  const system = context.messages.find((message) => message.role === "system");
  return system?.role === "system" && system.sections != null && "worker" in system.sections;
};

const toolResults = (context: TranscriptContext) =>
  context.messages.flatMap((message) =>
    message.role === "toolResult"
      ? [
          {
            name: message.toolName,
            isError: message.isError,
            text: message.content.map((part) => (part.type === "text" ? part.text : "")).join(""),
          },
        ]
      : [],
  );

describe("workers over MCP", () => {
  setDefaultTimeout(30_000);

  test("a hung worker command times out briefly and the worker continues", async () => {
    // Arrange
    const WORKER_ANSWER = "Worker: the command timed out after 0.25 seconds, then I continued.";
    const MANAGER_ANSWER = "Manager received the worker's timeout report.";
    let observedToolResults: ReturnType<typeof toolResults> = [];
    let managerReports = 0;
    await using fixture = await createFixture({
      config: workerConfig,
      reply: async (context) => {
        if (isWorker(context)) {
          const results = toolResults(context);
          if (results.length === 0) {
            return fauxAssistantMessage([fauxToolCall("bash", { command: "printf warm" })], { stopReason: "toolUse" });
          }
          if (results.length === 1) {
            return fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 30", timeout: 0.25 })], {
              stopReason: "toolUse",
            });
          }
          if (results.length === 2) {
            return fauxAssistantMessage([fauxToolCall("bash", { command: "printf continued-after-timeout" })], {
              stopReason: "toolUse",
            });
          }
          observedToolResults = results;
          return fauxAssistantMessage(WORKER_ANSWER);
        }
        const users = context.messages.flatMap((message) =>
          message.role === "user" && typeof message.content === "string" ? [message.content] : [],
        );
        const reports = users.filter((text) => text.includes("[#1 engineer]"));
        if (reports.length > 0) {
          managerReports += reports.length;
          return fauxAssistantMessage(MANAGER_ANSWER);
        }
        if (
          !context.messages.some((message) => message.role === "toolResult" && message.toolName === "worker_create")
        ) {
          return fauxAssistantMessage(
            [fauxToolCall("worker_create", { worker: "engineer", brief: "Run a hung command and keep going." })],
            { stopReason: "toolUse" },
          );
        }
        return fauxAssistantMessage("Waiting for the worker.");
      },
    });
    const board = await fixture.open();

    // Act: the worker runs a command that hangs, then another command after the timeout.
    await board.call("room_create", { message: "Exercise a hung worker command" });
    await untilMcp(board.board, "manager's report after the worker continued", async () =>
      (await board.call("room_read", { room: 1 })).text.includes(MANAGER_ANSWER),
    );

    // Assert: the timeout and continuation are visible in the worker's tool results.
    expect(observedToolResults).toHaveLength(3);
    expect(observedToolResults[0]).toMatchObject({ name: "bash", isError: false });
    expect(observedToolResults[0]?.text).toContain("warm");
    expect(observedToolResults[1]).toMatchObject({ name: "bash", isError: true });
    expect(observedToolResults[1]?.text).toContain("Command timed out after 0.25 seconds");
    expect(observedToolResults[2]).toMatchObject({ name: "bash", isError: false });
    expect(observedToolResults[2]?.text).toContain("continued-after-timeout");

    // Assert: the worker answered, its manager received the report once, and the room is idle with the worker visible.
    const room = await board.call("room_read", { room: 1 });
    expect(room.text).toContain(MANAGER_ANSWER);
    expect(room.text).toContain("(open, idle)");
    expect(managerReports).toBe(1);
    const workerHistory = await board.call("room_read", { room: 1, worker: "1-engineer", limit: 20 });
    expect(workerHistory.text).toContain(`manager: ${WORKER_ANSWER}`);
    expect(workerHistory.text).toContain("input: Run a hung command and keep going.");
    expect((await board.call("room_read", { room: 1, limit: 50 })).text).toContain(`input: ${WORKER_ANSWER}`);
    expect((await board.call("view")).text).toContain("1-engineer  idle");
  });

  test("restart while a worker reply is pending delivers its answer once", async () => {
    // Arrange
    const WORKER_ANSWER = "Worker report after restart.";
    const MANAGER_ANSWER = "Manager received the worker report after restart.";
    const WAITING_ANSWER = "Waiting for the engineer.";
    const entered = Promise.withResolvers<void>();
    let workerAttempts = 0;
    let firstAttemptAborted = false;
    const managerReportsSeen: number[] = [];
    let createdWorker = false;
    await using fixture = await createFixture({
      config: workerConfig,
      reply: async (context, options) => {
        if (isWorker(context)) {
          workerAttempts++;
          if (workerAttempts === 1) {
            entered.resolve();
            return await new Promise<AssistantMessage>((_resolve, reject) => {
              const signal = options?.signal;
              const abort = () => {
                firstAttemptAborted = true;
                reject(new Error("aborted"));
              };
              if (signal?.aborted) {
                abort();
                return;
              }
              signal?.addEventListener("abort", abort, { once: true });
            });
          }
          return fauxAssistantMessage(WORKER_ANSWER);
        }
        const users = context.messages.flatMap((message) =>
          message.role === "user" && typeof message.content === "string" ? [message.content] : [],
        );
        const reports = users.filter((text) => text.includes(WORKER_ANSWER)).length;
        managerReportsSeen.push(reports);
        if (reports > 0) return fauxAssistantMessage(MANAGER_ANSWER);
        if (!createdWorker) {
          createdWorker = true;
          return fauxAssistantMessage(
            [fauxToolCall("worker_create", { worker: "engineer", brief: "Produce the report." })],
            { stopReason: "toolUse" },
          );
        }
        return fauxAssistantMessage(WAITING_ANSWER);
      },
    });
    const first = await fixture.open();

    // Act: start the worker and close the Board while its reply is still pending.
    await first.call("room_create", { message: "Delegate across a restart" });
    await untilMcp(first.board, "manager waiting while the worker reply is pending", async () =>
      (await first.call("room_read", { room: 1 })).text.includes(WAITING_ANSWER),
    );
    await fixture.wait(entered.promise, "worker model request pending");
    const pendingRoom = await first.call("room_read", { room: 1 });
    expect(pendingRoom.text).toContain("(open, working)");
    const pendingView = await first.call("view");
    expect(pendingView.text).toContain("1-engineer  working");
    const pendingWorker = await first.call("room_read", { room: 1, worker: "1-engineer", limit: 20 });
    expect(pendingWorker.text).toContain("input: Produce the report.");
    expect(pendingWorker.text).not.toContain(WORKER_ANSWER);

    await fixture.wait(first.close(), "Board close while the worker reply is pending");
    expect(firstAttemptAborted).toBe(true);

    // Act: reopen the same Board storage; the pending worker reply completes and reports to the manager.
    const second = await fixture.open();
    await untilMcp(second.board, "manager answer after the worker reply is delivered once", async () => {
      const room = await second.call("room_read", { room: 1 });
      return room.text.includes(MANAGER_ANSWER) && room.text.includes("(open, idle)");
    });

    // Assert: the worker's answer was retried after restart and reached the manager exactly once.
    expect(workerAttempts).toBe(2);
    expect(managerReportsSeen).toEqual([0, 0, 1]);
    const room = await second.call("room_read", { room: 1 });
    expect(room.text).toContain(MANAGER_ANSWER);
    expect(room.text).toContain("(open, idle)");
    const history = await second.call("room_read", { room: 1, limit: 50 });
    expect(history.text.split(WORKER_ANSWER)).toHaveLength(2);
    const workerHistory = await second.call("room_read", { room: 1, worker: "1-engineer", limit: 20 });
    expect(workerHistory.text.split(WORKER_ANSWER)).toHaveLength(2);
    expect(workerHistory.text).toContain(`manager: ${WORKER_ANSWER}`);
    expect((await second.call("view")).text).toContain("1-engineer  idle");
  });
});
