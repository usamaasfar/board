import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import { arr, bool, obj, str } from "@earendil-works/pi-schema";
import { canWrite } from "../../pages.ts";
import { BoardError } from "../errors.ts";
import { taskCard, type Workspace } from "../workspace.ts";
import { text } from "./text.ts";

export const MANAGER = "board-manager";

/**
 * A room's manager: it runs the room's team (starts sessions, briefs them, reviews what they hand back), moves its
 * tasks, and keeps the pages. Sessions reach only their manager, and their final answers come to it as input.
 */
export function managerExtension(workspace: () => Workspace) {
  const roomOf = async (conversation: number) => {
    const found = await workspace().whoIs(conversation);
    if (!found || found.session) throw new BoardError("Only a room's manager has this tool.");
    return found.room;
  };
  const sessionOf = async (conversation: number, id: string) => {
    const room = await roomOf(conversation);
    const session = (await workspace().state()).sessions.find(
      (session) => session.id === id && session.room === room.id,
    );
    if (!session) throw new BoardError(`No session "${id}" in #${room.id}.`);
    return session;
  };
  const writer = async (conversation: number, path: string) => {
    const room = await roomOf(conversation);
    if (!canWrite(workspace().config.manager.pages, path)) throw new BoardError(`You can't write ${path}.`);
    return `#${room.id}`;
  };

  return defineExtension({
    name: MANAGER,
    sections: [
      section("manager", async ({ conversationId }) => {
        const ws = workspace();
        const room = await roomOf(conversationId).catch(() => undefined);
        if (!room) return undefined;
        const { agents, statuses, manager } = ws.config;
        const scopes = manager.pages.map((path) => (path === "*" ? "every page" : path)).join(", ");
        return [
          "You are this room's manager. A coding agent working with a developer gives you an outcome; you own it until",
          "it's done. Its messages reach you as [user]; your final answer is what it reads back, so end every run with",
          "what it needs: the result, the branch, what was checked and how, or the one decision only it can make.",
          "",
          "You run the room's team. Decide whether the work needs one session or several, what each does and in what",
          "order, and what good enough is. Start sessions with session_create and brief them with session_message: the",
          "goal, what you know, what done is, what's out of scope. A session sees only your messages and the pages. Its",
          "final answer comes back to you as a new message, [engineer-1]: after briefing, end your turn instead of waiting",
          "or polling; you're woken when it answers. Review its answer, send it back, or bring in a reviewer. Sessions",
          "never talk to each other: you carry what one needs from another.",
          "",
          `Everyone in the room works in its sandbox, on branch board/room-${room.id}. The coding agent lands it.`,
          `Hires: ${agents.map((agent) => `${agent.name} (${agent.role.trim().split("\n")[0]})`).join("; ") || "none"}.`,
          "",
          "The coding agent creates tasks and gives them to rooms; you move the status of your room's tasks as the work",
          `goes (task_update), through: ${statuses.map((status) => status.name).join(", ")}.`,
          `Pages are the workspace's memory across rooms. Keep them true as you learn; you may write: ${scopes || "nothing"}.`,
        ].join("\n");
      }),
    ],
    tools: [
      defineTool({
        name: "session_create",
        description: "Start a session of one of the hires in this room. It's idle until you message it.",
        parameters: obj({ agent: str() }),
        execute: async ({ agent }, api) => {
          const session = await workspace().createSession(await roomOf(api.conversationId), agent);
          return text(`Started ${session.id}.`);
        },
      }),
      defineTool({
        name: "session_message",
        description:
          "Send a message to a session of this room: a brief, an answer, a correction. It steers the session's run, or starts one; its final answer comes back to you.",
        parameters: obj({ session: str({ description: "engineer-1" }), message: str() }),
        execute: async ({ session, message }, api) => {
          const found = await sessionOf(api.conversationId, session);
          await workspace().message(found, message);
          return text(`Sent to ${found.id}. Its answer will come to you.`);
        },
      }),
      defineTool({
        name: "session_list",
        description: "This room's sessions, and whether each is working.",
        parameters: obj({}),
        execute: async (_, api) => {
          const room = await roomOf(api.conversationId);
          const ws = workspace();
          const sessions = (await ws.state()).sessions.filter((session) => session.room === room.id);
          const busy = await ws.busyConversations();
          const lines = sessions.map((s) => `${s.id}  ${busy.has(s.conversation) ? "working" : "idle"}`);
          return text(lines.join("\n") || "No sessions yet.");
        },
      }),
      defineTool({
        name: "room_need_input",
        description:
          "Set whether this room needs the coding agent's input. If true, say what you need in your final answer. Set false if a tool event or session answer resolves the request without a user reply.",
        parameters: obj({ needed: bool() }),
        execute: async ({ needed }, api) => {
          await workspace().setRoomNeedsInput((await roomOf(api.conversationId)).id, needed);
          return text(
            needed ? "Marked as needing input. Ask your question in your final answer." : "Cleared the input request.",
          );
        },
      }),
      defineTool({
        name: "task_list",
        description: "This room's tasks.",
        parameters: obj({}),
        execute: async (_, api) => {
          const room = await roomOf(api.conversationId);
          const tasks = (await workspace().state()).tasks.filter((task) => task.room === room.id);
          return text(tasks.map(taskCard).join("\n\n") || "No tasks.");
        },
      }),
      defineTool({
        name: "task_update",
        description: "Move one of this room's tasks to another status.",
        parameters: obj({ task: str({ description: "t-3" }), status: str() }),
        execute: async ({ task, status }, api) => {
          const of = await roomOf(api.conversationId);
          return text(taskCard(await workspace().updateTask(task, { status }, { of })));
        },
      }),
      defineTool({
        name: "page_write",
        description: "Create a page, or replace its whole text. Use page_edit to change part of one.",
        parameters: obj({ path: str(), text: str({ description: "Markdown; start with a # title" }) }),
        execute: async ({ path, text: body }, api) => {
          const page = await workspace().writePage(await writer(api.conversationId, path), path, body);
          return text(`Saved ${page.path}.`);
        },
      }),
      defineTool({
        name: "page_edit",
        description:
          "Replace text in a page: each `old` must appear exactly once, edits mustn't overlap, and all of them are one version.",
        parameters: obj({ path: str(), edits: arr(obj({ old: str(), new: str() })) }),
        execute: async ({ path, edits }, api) => {
          await workspace().editPage(await writer(api.conversationId, path), path, edits);
          return text(`Edited ${path}.`);
        },
      }),
    ],
  });
}
