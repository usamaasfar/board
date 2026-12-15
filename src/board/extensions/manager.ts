import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import type { Worker } from "../../config/schema.ts";
import type { Pages } from "../pages.ts";
import { requestInput } from "../rooms/rooms.ts";
import { createWorker, listWorkers, resumeWorker, sendWorker, stopWorker } from "../rooms/sessions.ts";
import { briefing } from "./roles.ts";

const BOARD_MANAGER_INSTRUCTION = `You manage this room.
You own the outcome the coding agent asked for.
Do the work yourself or delegate to configured workers. Give each worker a
clear goal, the context it needs, and what a good result looks like.
Worker answers come back to you automatically. Review them before reporting
back. Use worker_send when you have new direction, or worker_resume to
continue an idle worker without a new message.
Ask the coding agent when you need a decision only they can make: call
request_input, then ask in your final answer. Otherwise, keep going. In your final answer, say what you did, what you verified, and
what remains open.`;

export function createManagerExtension(manager: Worker, roles: readonly Worker[], pages: Pages) {
  return defineExtension({
    name: "board-manager",
    sections: [
      // Built on every request, so a page's latest text applies.
      section("manager", () =>
        [
          BOARD_MANAGER_INSTRUCTION,
          `Worker roles: ${roles.map(({ name }) => name).join(", ") || "none"}.`,
          manager.role,
          ...briefing(manager, pages),
        ]
          .filter(Boolean)
          .join("\n\n"),
      ),
    ],
    tools: [
      defineTool({
        name: "worker_create",
        description: "Start a configured worker with its brief. Its answer comes back to you.",
        parameters: obj({ worker: str(), brief: str() }),
        replay: "safe",
        async execute({ worker, brief }, api, context) {
          const role = roles.find(({ name }) => name === worker);
          if (!role) throw new Error(`No worker role "${worker}".`);
          const id = await createWorker(api, role, brief, context);
          return { output: [{ type: "text", text: `Started worker ${id}. Its answer will come to you.` }] };
        },
      }),
      defineTool({
        name: "worker_send",
        description: "Send a message to a worker in this room. Its answer comes back to you.",
        parameters: obj({ id: str(), message: str() }),
        async execute({ id, message }, api, context) {
          await sendWorker(api, id, message, context);
          return { output: [{ type: "text", text: `Sent to ${id}. Its answer will come to you.` }] };
        },
      }),
      defineTool({
        name: "worker_list",
        description: "List the workers in this room and their current status.",
        parameters: obj({}),
        async execute(_args, api, context) {
          const workers = await listWorkers(api, api.conversationId, context);
          const lines = workers.map(({ id, working }) => `${id}  ${working ? "working" : "idle"}`);
          return { output: [{ type: "text", text: lines.join("\n") || "No workers yet." }] };
        },
      }),
      defineTool({
        name: "worker_stop",
        description: "Abort a worker's current work without closing its conversation.",
        parameters: obj({ id: str() }),
        async execute({ id }, api, context) {
          await stopWorker(api, id, context);
          return { output: [{ type: "text", text: `Stopped ${id}.` }] };
        },
      }),
      defineTool({
        name: "request_input",
        description:
          "Mark this room as waiting for the coding agent's decision. Ask your question in your final answer; the coding agent's next message clears it.",
        parameters: obj({}),
        async execute(_args, api, context) {
          await requestInput(api, context);
          return {
            output: [
              { type: "text", text: "The room shows it's waiting for you. Ask your question in your final answer." },
            ],
          };
        },
      }),
      defineTool({
        name: "worker_resume",
        description: "Continue an idle worker from its existing conversation without sending a new message.",
        parameters: obj({ id: str() }),
        async execute({ id }, api, context) {
          await resumeWorker(api, id, context);
          return { output: [{ type: "text", text: `Resumed ${id}. Its answer will come to you.` }] };
        },
      }),
    ],
  });
}
