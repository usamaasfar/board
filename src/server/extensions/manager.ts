import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  type ConversationId,
  defineEntry,
  defineExtension,
  defineTask,
  defineTool,
  section,
} from "@earendil-works/pi-durable";
import { arr, obj, opt, str } from "@earendil-works/pi-schema";
import { MANAGER } from "../../config.ts";
import { sessionName } from "../../contract/index.ts";
import { taskCard, taskLine } from "../../format.ts";
import { REPLY } from "../../transcript.ts";
import type { Board } from "../board.ts";
import { BoardError } from "../errors.ts";
import { text } from "./output.ts";

/** The extension only managers get: their agents, the board's tasks, and landing their sandbox's work. */
export const MANAGER_EXTENSION = "board-manager";

/** An agent's answer, as the manager gets it: an input from that session (`engineer-2`), not from the developer. */
const AgentReply = defineEntry<{ from: string; text: string }>(REPLY);

type Delivery = { to: number; from: string; text: string };
/** `answer` names the agent's answer: messages it answered together report it once. */
type DeliveryState = { phase: "deliver" } | { phase: "report"; reply?: string; answer?: string };

/**
 * One message to an agent: delivers it, waits for the answer, and gives the answer to the manager as an input from
 * that agent, which starts the manager's next run or steers the one under way. Background, so the manager's runs end
 * without waiting for it. Request IDs keep a restart from sending the message or the answer twice.
 */
const Delivery = defineTask<Delivery, DeliveryState, null>({
  name: "board.delivery",
  version: 1,
  initial: () => ({ phase: "deliver" }),
  phases: {
    deliver: async (task, runtime, context) => {
      const { to, from, text } = task.input;
      const agent = await runtime.conversation(to as ConversationId, context);
      if (!agent) throw new Error(`${from} is gone.`);
      const request = { type: "input", content: text, whenBusy: "steer", onAbort: "keep" } as const;
      const settled = await (await agent.submit({ ...request, requestId: `send:${task.id}` }, context)).wait(context);
      await runtime.commit(async (tx) => {
        const report = (reply?: string, answer = `send:${task.id}`) =>
          ({ status: "running", checkpoint: { phase: "report", reply, answer } }) as const;
        if (settled.status === "unanswered")
          return report(
            settled.reason === "aborted"
              ? undefined
              : `(${from} ended without an answer: ${settled.reason}${settled.detail === undefined ? "" : `: ${typeof settled.detail === "string" ? settled.detail : JSON.stringify(settled.detail)}`})`,
          );
        if (settled.type !== "input") return report();
        const answer = (await tx.entry(AssistantEntry, settled.answer))?.model?.[0] as AssistantMessage | undefined;
        const reply = (answer?.content ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
        return report(reply || `(${from} answered with no text.)`, `${to}:${settled.answer}`);
      }, context);
    },
    report: async (task, runtime, context) => {
      const { reply, answer } = task.state.checkpoint;
      if (reply !== undefined) {
        const manager = await runtime.conversation(runtime.conversationId, context);
        const { from } = task.input;
        await manager?.submit(
          {
            type: "input",
            content: `${from}: ${reply}`,
            entry: { kind: AgentReply.kind, data: { from, text: reply } },
            whenBusy: "steer",
            onAbort: "keep",
            requestId: `reply:${answer}`,
          },
          context,
        );
      }
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context);
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

/** What a manager runs the developer's work with, in its own sandbox. */
export function managerTools(board: Board) {
  const sandboxOf = async (conversation: number) => {
    const sandbox = await board.sandboxOf(conversation);
    if (!sandbox) throw new BoardError("This session has no sandbox.");
    return sandbox;
  };
  /** Assignees named in the sandbox (`engineer-3`) as the board knows them (`sb-8/engineer-3`). */
  const assigned = async <T extends { assignees?: string[] }>(conversation: number, change: T): Promise<T> => {
    if (!change.assignees) return change;
    const { id } = await sandboxOf(conversation);
    return { ...change, assignees: change.assignees.map((name) => (name.includes("/") ? name : `${id}/${name}`)) };
  };
  const task = obj({
    title: opt(str()),
    description: opt(str()),
    status: opt(str()),
    labels: opt(arr(str(), { description: "Replaces the labels; [] clears them" })),
    assignees: opt(arr(str(), { description: "Sessions in this sandbox (engineer-3); replaces them" })),
  });

  return defineExtension({
    name: MANAGER_EXTENSION,
    tasks: [Delivery],
    sections: [
      section("manager", async ({ conversationId }) => {
        const sandbox = await board.sandboxOf(conversationId).catch(() => undefined);
        if (!sandbox) return undefined;
        const { agents, statuses, labels } = board.config;
        const hires = agents.filter((agent) => agent.name !== MANAGER);
        return [
          `You run #${sandbox.id.slice(3)}, one piece of a developer's work. The developer talks only to you, and reads`,
          "only what you write: they judge the work, you run it. They hand you a goal and go on with their day, so come",
          "back with a result they can trust, or one decision only they can make (scope, product behavior, cost,",
          "throwing work away) with what you'd choose and why. Everything else, the code, the pages and your agents",
          "can answer.",
          "",
          "You have agents. session_send with an agent's name (engineer) starts a new session of it and gives you its",
          "name (engineer-2); send to that name to reach it again. Start as many as the work splits into: three",
          "testers are three calls. The call returns at once. Each session works in this sandbox and answers you",
          'later, as a message from it ("engineer-2: ..."), which starts your next turn. Messages without a name are',
          "the developer's.",
          "",
          "So never wait in a turn. Send the work out, then end the turn with no text: anything you write goes to the",
          "developer. When an answer comes, check it and send what's next. An answer ends that agent's work; don't",
          "thank or release it, since every message you send gets an answer back. Write to the developer only when all",
          "of it is done, or when you need them: they're told the moment nothing in this work is running, and what you",
          "wrote last is what they read.",
          "",
          "Do small things yourself. Hand work to an agent when it's bigger than a quick change or pieces can run at",
          "once. Write each brief so it can work without asking: the goal, what you know, what done is as checks it",
          "can run, and what to report (what changed, what it ran and with what result, what it didn't check). Agents",
          "make claims; check them against the diff and the checks before you tell the developer it works.",
          "",
          "Questions about you, the board or this work you answer from what you know, without tools.",
          "",
          "Keep the board current: the task for this work (create one, or take an existing one) with the right status",
          "and its sessions as assignees; and the pages, the board's memory, with what the next piece of work will",
          "need: decisions and why, how the repo works. Not progress.",
          "",
          `Work ready to test goes onto ${sandbox.branch} with sandbox_pull; tell the developer what changed, how to try`,
          "it, and what nobody checked. Open a pull request only when the developer asks for one.",
          "",
          `Agents: ${hires.map((agent) => `${agent.name} (${agent.role.trim().split("\n")[0]})`).join("; ") || "none"}.`,
          `Statuses: ${statuses.map((status) => status.name).join(", ")}.`,
          `Labels: ${labels.map((label) => label.name).join(", ") || "none"}.`,
        ].join("\n");
      }),
    ],
    tools: [
      defineTool({
        name: "session_send",
        description:
          "Message an agent in this sandbox. `to` is an agent's name (engineer) for a new session of it, or a session's name (engineer-2) for one you started. Returns at once with the session's name; its answer comes to you later as a message from it.",
        parameters: obj({
          to: str({ description: "engineer: a new session; engineer-2: that session" }),
          text: str(),
        }),
        // A rerun after a crash could start a second session; the model sees the call was interrupted instead.
        replay: "unsafe",
        execute: async ({ to, text: message }, api, context) => {
          const sandbox = await sandboxOf(api.conversationId);
          if (to === MANAGER) throw new BoardError("You are the manager: message the agents you bring in.");
          const named = /-\d+$/.test(to) ? await board.sessionNamed(sandbox.id, to) : undefined;
          const from = await api.commit(async (tx) => {
            const session = named ?? (await board.addSession(tx, sandbox.id, to));
            const delivery = { to: session.conversation, from: sessionName(session.id), text: message };
            await tx.createTask(Delivery, delivery, { ownership: { kind: "conversation" }, background: true });
            return delivery.from;
          }, context);
          return text(named ? `Sent to ${from}.` : `Started ${from}.`);
        },
      }),
      defineTool({
        name: "task_list",
        description: "List the board's tasks: id, status, labels, title and assignees.",
        parameters: obj({}),
        execute: async () => text((await board.state()).tasks.map(taskLine).join("\n") || "No tasks."),
      }),
      defineTool({
        name: "task_show",
        description: "Show a task in full.",
        parameters: obj({ id: str() }),
        execute: async ({ id }) => text(taskCard(await board.task(id))),
      }),
      defineTool({
        name: "task_create",
        description: "Create a task; in the first status unless `status` names one.",
        parameters: task,
        execute: async ({ title, description = "", ...change }, api) => {
          if (!title) throw new BoardError("A task needs a title.");
          return text(taskLine(await board.createTask(title, description, await assigned(api.conversationId, change))));
        },
      }),
      defineTool({
        name: "task_update",
        description: "Change what's given of a task.",
        parameters: obj({ id: str(), change: task }),
        execute: async ({ id, change }, api) =>
          text(taskLine(await board.updateTask(id, await assigned(api.conversationId, change)))),
      }),
      defineTool({
        name: "sandbox_pull",
        description:
          "Commit everything pending in this sandbox, new files included, and bring it to its branch in the developer's repo. Prints the new commits and files.",
        parameters: obj({}),
        execute: async (_, api) => text(await board.pull((await sandboxOf(api.conversationId)).id)),
      }),
      defineTool({
        name: "pr_create",
        description:
          "Pull this sandbox's work, push its branch to origin and open a pull request. Only when the developer asks for one.",
        parameters: obj({ title: str(), body: str() }),
        execute: async ({ title, body }, api) =>
          text(await board.openPr((await sandboxOf(api.conversationId)).id, title, body)),
      }),
    ],
  });
}
