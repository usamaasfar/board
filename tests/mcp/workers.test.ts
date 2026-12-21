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

  test("a worker follow-up queues on the worker alone while its first reply is held", async () => {
    // Arrange
    const BRIEF = "Initial worker brief.";
    const FOLLOW_UP = "Worker follow-up";
    const FIRST_ANSWER = "Worker first answer.";
    const FOLLOW_UP_ANSWER = "Worker follow-up answer.";
    const MANAGER_ANSWER = "Manager saw the worker.";
    const workerEntered = Promise.withResolvers<void>();
    const workerRelease = Promise.withResolvers<void>();
    let workerCalls = 0;
    let createdWorker = false;
    let sentFollowUp = false;
    await using fixture = await createFixture({
      config: workerConfig,
      reply: async (context, options) => {
        if (isWorker(context)) {
          workerCalls++;
          if (workerCalls === 1) {
            workerEntered.resolve();
            await new Promise<void>((resolve, reject) => {
              const signal = options?.signal;
              const abort = () => reject(new Error("aborted"));
              if (signal?.aborted) return abort();
              signal?.addEventListener("abort", abort, { once: true });
              workerRelease.promise.then(() => {
                signal?.removeEventListener("abort", abort);
                resolve();
              }, reject);
            });
            return fauxAssistantMessage(FIRST_ANSWER);
          }
          return fauxAssistantMessage(FOLLOW_UP_ANSWER);
        }
        if (!createdWorker) {
          createdWorker = true;
          return fauxAssistantMessage([fauxToolCall("worker_create", { worker: "engineer", brief: BRIEF })], {
            stopReason: "toolUse",
          });
        }
        if (!sentFollowUp) {
          sentFollowUp = true;
          return fauxAssistantMessage([fauxToolCall("worker_send", { id: "1-engineer", message: FOLLOW_UP })], {
            stopReason: "toolUse",
          });
        }
        const users = context.messages.flatMap((message) =>
          message.role === "user" && typeof message.content === "string" ? [message.content] : [],
        );
        if (users.some((text) => text.includes("[#1 engineer]"))) return fauxAssistantMessage(MANAGER_ANSWER);
        return fauxAssistantMessage("Manager waiting for the worker.");
      },
    });
    const board = await fixture.open();

    // Act: create the worker and hold its first model request, then have the manager send a follow-up.
    await board.call("room_create", { message: "Delegate and follow up" });
    await fixture.wait(workerEntered.promise, "the worker's first model request");
    await untilMcp(board.board, "worker follow-up queued in the worker's room_read", async () => {
      const workerRead = await board.call("room_read", { room: 1, worker: "1-engineer", limit: 20 });
      return (
        workerRead.text.includes(`Queue:\n  [steer] manager: ${FOLLOW_UP}`) &&
        workerRead.text.includes(`input: ${BRIEF}`)
      );
    });

    // Assert: only the worker's current read shows its queue; the manager's default read does not.
    const queuedWorker = (await board.call("room_read", { room: 1, worker: "1-engineer", limit: 20 })).text;
    expect(queuedWorker).toContain(`Queue:\n  [steer] manager: ${FOLLOW_UP}`);
    expect(queuedWorker).toContain(`input: ${BRIEF}`);
    expect(queuedWorker).not.toContain("Note:");
    const managerDefault = (await board.call("room_read", { room: 1 })).text;
    expect(managerDefault).not.toContain("Queue:");
    expect(managerDefault).not.toContain(FOLLOW_UP);

    // Act: release the worker and let both worker runs and the manager's reports settle.
    workerRelease.resolve();
    await untilMcp(board.board, "worker follow-up answered and reported once, room idle", async () => {
      const room = await board.call("room_read", { room: 1 });
      const workerRead = await board.call("room_read", { room: 1, worker: "1-engineer", limit: 50 });
      const managerHistory = await board.call("room_read", { room: 1, limit: 50 });
      return (
        room.text.includes("(open, idle)") &&
        workerRead.text.includes(`manager: ${FOLLOW_UP_ANSWER}`) &&
        workerRead.text.includes(`input: ${FOLLOW_UP}`) &&
        managerHistory.text.includes(`input: ${FOLLOW_UP_ANSWER}`)
      );
    });

    // Assert: the follow-up was delivered once, nothing remains queued, and no message duplicated.
    const workerHistory = (await board.call("room_read", { room: 1, worker: "1-engineer", limit: 50 })).text;
    expect(workerHistory).toBe(
      [`manager: ${FOLLOW_UP_ANSWER}`, `input: ${FOLLOW_UP}`, `manager: ${FIRST_ANSWER}`, `input: ${BRIEF}`].join(
        "\n\n",
      ),
    );
    expect(workerHistory).not.toContain("Queue:");
    expect(workerHistory).not.toContain("Note:");
    expect(workerHistory.split(`input: ${FOLLOW_UP}`)).toHaveLength(2);
    expect(workerCalls).toBe(2);
    const settledRoom = (await board.call("room_read", { room: 1 })).text;
    expect(settledRoom).not.toContain("Queue:");
    expect(settledRoom).not.toContain(FOLLOW_UP);
    const managerHistory = (await board.call("room_read", { room: 1, limit: 50 })).text;
    expect(managerHistory.split(`input: ${FOLLOW_UP_ANSWER}`)).toHaveLength(2);
  });
});

test("role page grants apply to real manager tools and reload in the same room", async () => {
  const { loadConfig } = await import("../../src/config/load.ts");
  const { join } = await import("node:path");
  const plans = [
    [
      ["page_list", {}],
      ["page_search", { query: "secret" }],
      ["page_read", { path: "private/secret" }],
      ["page_read", { path: "private/missing" }],
      ["page_write", { path: "reports/new", content: "NEW REPORT" }],
      ["page_write", { path: "reports/old", content: "NO", token: "stale" }],
      ["page_write", { path: "private/secret", content: "NO" }],
    ],
    [
      ["page_read", { path: "reports/new" }],
      ["page_write", { path: "reports/new", content: "NO" }],
    ],
    [
      ["page_list", {}],
      ["page_read", { path: "reports/new" }],
      ["page_write", { path: "reports/new", content: "NO" }],
    ],
    [
      ["page_read", { path: "private/secret" }],
      ["page_write", { path: "reports/new", content: "NO" }],
    ],
  ] as const;
  let phase = 0;
  let step = 0;
  const results: ReturnType<typeof toolResults>[] = [[], [], [], []];
  const prompts: string[] = [];
  await using fixture = await createFixture({
    config: (repo) =>
      `name: room-test\ncwd: ${JSON.stringify(repo)}\nmanager:\n  model: test-model/fake-1\n  thinking: off\n  instructions: [private/secret, reports/instructions, public/missing]\n  skills: [hidden, review]\n  pages: {reports: write, public: read, skills/review: read}\nworkers: {}\n`,
    reply: async (context) => {
      const system = context.messages.findLast(
        (message) => message.role === "system" && message.sections?.manager !== undefined,
      );
      prompts[phase] = system?.role === "system" ? (system.sections?.manager ?? "") : "";
      const actions = plans[phase] ?? [];
      if (step++ === 0)
        return fauxAssistantMessage(
          actions.map(([name, args]) => fauxToolCall(name, args)),
          { stopReason: "toolUse" },
        );
      results[phase] = toolResults(context).slice(-actions.length);
      return fauxAssistantMessage(`phase-${phase}-done`);
    },
  });
  const board = await fixture.open();
  board.board.pages.write("reports/old", "old");
  board.board.pages.write("reports/instructions", "REPORT INSTRUCTIONS");
  board.board.pages.write("skills/review", "---\ndescription: Review reports\n---\nREVIEW SKILL");
  board.board.pages.write("private/secret", "# Secret title\nSECRET CONTENT");
  board.board.pages.write("skills/hidden", "invalid skill without frontmatter");
  await board.call("room_create", { message: "exercise grants" });
  await untilMcp(
    board.board,
    "first page tool sequence",
    async () =>
      (await board.call("room_read", { room: 1 })).text.includes("phase-0-done") &&
      (await board.call("room_read", { room: 1 })).text.includes("(open, idle)"),
  );
  expect(results[0]?.[0]?.text).not.toContain("private");
  expect(results[0]?.[0]?.text).not.toContain("Secret title");
  expect(results[0]?.[1]?.text).not.toContain("private");
  expect(results[0]?.[2]?.isError).toBe(true);
  expect(results[0]?.[2]?.text.replace("private/secret", "PATH")).toBe(
    results[0]?.[3]?.text.replace("private/missing", "PATH"),
  );
  expect(results[0]?.[4]?.isError).toBe(false);
  expect(results[0]?.[5]?.isError).toBe(true);
  expect(results[0]?.[6]?.isError).toBe(true);
  expect(prompts[0]).not.toContain("SECRET CONTENT");
  expect(prompts[0]).not.toContain("skills/hidden");
  expect(prompts[0]).toContain("public/missing");
  expect(prompts[0]).toContain("REPORT INSTRUCTIONS");
  expect(prompts[0]).toContain("skills/review");
  expect(board.board.pages.read("reports/new").content).toBe("NEW REPORT");

  for (phase = 1; phase <= 3; phase++) {
    const config = await loadConfig(join(fixture.repo, "..", "board.yaml"));
    step = 0;
    config.manager.pages = phase === 1 ? { reports: "read" } : phase === 2 ? {} : undefined;
    await board.board.reload(config);
    await board.call("room_send", { room: 1, message: `continue phase ${phase}` });
    await untilMcp(
      board.board,
      `page tool sequence ${phase}`,
      async () =>
        (await board.call("room_read", { room: 1 })).text.includes(`phase-${phase}-done`) &&
        (await board.call("room_read", { room: 1 })).text.includes("(open, idle)"),
    );
  }
  expect(results[1]?.[0]?.text).toContain("NEW REPORT");
  expect(results[1]?.[1]?.isError).toBe(true);
  expect(prompts[1]).toContain("REPORT INSTRUCTIONS");
  expect(prompts[1]).not.toContain("skills/review");
  expect(prompts[2]).not.toContain("REPORT INSTRUCTIONS");
  expect(prompts[2]).not.toContain("skills/review");
  expect(results[2]?.[0]?.text).toBe("No pages.");
  expect(results[2]?.[1]?.isError).toBe(true);
  expect(results[2]?.[2]?.isError).toBe(true);
  expect(results[3]?.[0]?.text).toContain("SECRET CONTENT");
  expect(board.board.warnings()).toContain("manager: skills/hidden has no description in its frontmatter.");
  expect(results[3]?.[1]?.isError).toBe(true);
}, 30_000);

test("worker pages follow reload and removed roles retain tasks without page grants", async () => {
  const { loadConfig } = await import("../../src/config/load.ts");
  const { join } = await import("node:path");
  let phase = 0;
  let managerStarted = false;
  let managerCaptured = false;
  let workerStep = 0;
  const managerResults: ReturnType<typeof toolResults>[] = [[], [], []];
  const workerResults: ReturnType<typeof toolResults>[] = [[], [], []];
  const prompts: string[] = [];
  await using fixture = await createFixture({
    responses: 30,
    config: (repo) =>
      `name: room-test\ncwd: ${JSON.stringify(repo)}\nmanager:\n  model: test-model/fake-1\n  thinking: off\n  pages: {}\nworkers:\n  engineer:\n    model: test-model/fake-1\n    thinking: off\n    role: Engineer\n    instructions: [private/secret, reports/instruction]\n    pages: {reports: write}\n`,
    reply: async (context) => {
      const worker =
        isWorker(context) ||
        context.messages.some(
          (message) => message.role === "user" && JSON.stringify(message.content).includes("worker-brief-marker"),
        );
      if (worker) {
        prompts[phase] = JSON.stringify(context.messages.find((message) => message.role === "system"));
        if (workerStep++ === 0) {
          return fauxAssistantMessage(
            [
              fauxToolCall("page_read", { path: "reports/input" }),
              fauxToolCall("page_write", { path: "reports/doc", content: `worker phase ${phase}` }),
              fauxToolCall("page_read", { path: "private/secret" }),
              fauxToolCall("task_list", {}),
            ],
            { stopReason: "toolUse" },
          );
        }
        workerResults[phase] = toolResults(context).slice(-4);
        return fauxAssistantMessage(`worker-result-${phase}`);
      }
      if (!managerStarted) {
        managerStarted = true;
        const workerCall = fauxToolCall(
          phase === 0 ? "worker_create" : "worker_send",
          phase === 0
            ? { worker: "engineer", brief: "worker-brief-marker" }
            : { id: "1-engineer", message: `worker followup ${phase}` },
        );
        return fauxAssistantMessage(
          phase === 0
            ? [fauxToolCall("page_list", {}), fauxToolCall("page_read", { path: "reports/doc" }), workerCall]
            : [fauxToolCall("page_read", { path: "reports/doc" }), workerCall],
          { stopReason: "toolUse" },
        );
      }
      if (!managerCaptured) {
        managerCaptured = true;
        managerResults[phase] = toolResults(context).slice(phase === 0 ? -3 : -2);
      }
      return fauxAssistantMessage(`manager-result-${phase}`);
    },
  });
  const board = await fixture.open();
  board.board.pages.write("private/secret", "PRIVATE WORKER SECRET");
  board.board.pages.write("reports/doc", "initial");
  board.board.pages.write("reports/input", "input text");
  board.board.pages.write("reports/instruction", "WORKER INSTRUCTION");
  await board.call("room_create", { message: "Start worker" });
  await untilMcp(
    board.board,
    "worker initial result",
    async () =>
      (await board.call("room_read", { room: 1, limit: 30 })).text.includes("worker-result-0") &&
      (await board.call("room_read", { room: 1 })).text.includes("(open, idle)"),
  );
  expect(workerResults[0]?.[0]?.text).toContain("input text");
  expect(managerResults[0]?.[0]?.text).toBe("No pages.");
  expect(managerResults[0]?.[1]?.isError).toBe(true);
  expect(workerResults[0]?.[1]?.isError).toBe(false);
  expect(workerResults[0]?.[2]?.isError).toBe(true);
  expect(workerResults[0]?.[3]?.isError).toBe(false);
  expect(prompts[0]).toContain("WORKER INSTRUCTION");
  expect(prompts[0]).not.toContain("PRIVATE WORKER SECRET");
  for (phase = 1; phase <= 2; phase++) {
    const config = await loadConfig(join(fixture.repo, "..", "board.yaml"));
    managerStarted = false;
    managerCaptured = false;
    workerStep = 0;
    if (phase === 1) {
      const worker = config.workers[0];
      if (!worker) throw new Error("Missing fixture worker");
      worker.pages = { reports: "read" };
      config.manager.pages = { reports: "read" };
    } else config.workers = [];
    await board.board.reload(config);
    await board.call("room_send", { room: 1, message: `Resume worker ${phase}` });
    await untilMcp(
      board.board,
      `worker result ${phase}`,
      async () =>
        (await board.call("room_read", { room: 1, limit: 30 })).text.includes(`worker-result-${phase}`) &&
        (await board.call("room_read", { room: 1 })).text.includes("(open, idle)"),
    );
  }
  expect(managerResults[1]?.[0]?.text).toContain("worker phase 0");
  expect(workerResults[1]?.[0]?.text).toContain("input text");
  expect(workerResults[1]?.[1]?.isError).toBe(true);
  expect(workerResults[2]?.[0]?.isError).toBe(true);
  expect(workerResults[2]?.[1]?.isError).toBe(true);
  expect(workerResults[2]?.[3]?.isError).toBe(false);
  expect(board.board.pages.read("reports/doc").content).toBe("worker phase 0");
}, 30_000);
