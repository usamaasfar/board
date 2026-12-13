import { type ConversationId, defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import { arr, bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { canWrite } from "../../pages.ts";
import type { Board } from "../board.ts";
import { BoardError, type Room } from "../state.ts";
import { text } from "./board.ts";

export const MANAGER = "board-manager";

const Images = opt(arr(str(), { description: "Refs of images you received, like m-1a2b3c4d#1, to pass on" }));

/**
 * A room's manager: it runs the room's team (starts sessions, briefs them, reviews what they hand back), asks the
 * coding agent for decisions, and keeps the pages where it may write. Sessions reach only their manager, and their
 * final answers come to it as input.
 */
export function managerExtension(board: () => Board) {
  const roomOf = async (conversation: ConversationId): Promise<Room> => {
    const who = await board().whoIs(conversation);
    if (!who || who.session) throw new BoardError("Only a room's manager has this tool.");
    return who.room;
  };

  return defineExtension({
    name: MANAGER,
    sections: [
      section("manager", async ({ conversationId }) => {
        const b = board();
        const room = await roomOf(conversationId).catch(() => undefined);
        if (!room) return undefined;
        const { agents, manager } = b.config;
        const scopes = manager.pages.map((path) => (path === "*" ? "every page" : path)).join(", ");
        return [
          "You are this room's manager. A coding agent working with a developer gives you an outcome; you own it until",
          "it's done. Its messages reach you as [coding agent]; your final answer is what it reads back, so end every",
          "run with what it needs: the result, the branch, what was checked and how, or the one decision only it can make.",
          "When you need that decision, call request_input and ask in your answer.",
          "",
          "You run the room's team. Decide whether the work needs one session or several, what each does and in what",
          "order, and what good enough is. Start a session with session_create, giving it its brief: the goal, what you",
          "know, what done is, what's out of scope. A session sees only your messages and the pages. Its final answer",
          "comes back to you as a new message, [#1 engineer]: after briefing, end your turn instead of waiting or",
          "polling; you're woken when it answers. Review its answer, send it back with session_message, or bring in",
          "another. Sessions never talk to each other: you carry what one needs from another.",
          "",
          `Everyone in the room works in its sandbox, on branch board/room-${room.id}. The coding agent lands it.`,
          `Agents: ${agents.map((agent) => `${agent.name} (${agent.role.trim().split("\n")[0]})`).join("; ") || "none"}.`,
          "",
          "Tasks are the coding agent's: mention their ids, and tell it when the work moves one.",
          `Pages are the Board's memory across rooms. Keep them true as you learn; you may write: ${scopes || "nothing"}.`,
        ].join("\n");
      }),
    ],
    tools: [
      defineTool({
        name: "session_create",
        description:
          "Start a session of one of the agents in this room, with its first message. Its answer comes back to you.",
        parameters: obj({ agent: str(), message: str({ description: "Its brief" }), images: Images }),
        execute: async ({ agent, message, images }, api) => {
          const session = await board().createSession(await roomOf(api.conversationId), agent, message, images ?? []);
          return text(`Started #${session.number} (${agent}). Its answer will come to you.`);
        },
      }),
      defineTool({
        name: "session_message",
        description:
          "Send a message to a session of this room: an answer, a correction, the next step. It steers the session's run, or starts one; follow_up waits for its current answer instead. Its answer comes back to you.",
        parameters: obj({
          session: int({ description: "Its number: 1 for #1" }),
          message: str(),
          images: Images,
          follow_up: opt(bool()),
        }),
        execute: async ({ session, message, images, follow_up }, api) => {
          const b = board();
          const room = await roomOf(api.conversationId);
          const { session: found } = await b.who(room.id, session);
          if (!found) throw new BoardError(`#${room.id} has no session #${session}.`);
          await b.messageSession(found, message, images ?? [], follow_up === true);
          return text(`Sent to #${session}. Its answer will come to you.`);
        },
      }),
      defineTool({
        name: "session_list",
        description: "This room's sessions: each one's agent, whether it's working, and its latest brief.",
        parameters: obj({}),
        execute: async (_, api) => {
          const b = board();
          const views = await b.sessionViews(await roomOf(api.conversationId));
          const lines = views
            .filter((view) => view.key !== "manager")
            .map(
              (view) =>
                `#${view.key} ${view.agent}  ${view.working ? `working: ${view.doing}` : "idle"}${view.brief ? `  · ${view.brief.text}` : ""}`,
            );
          return text(lines.join("\n") || "No sessions yet.");
        },
      }),
      defineTool({
        name: "request_input",
        description:
          "Mark this room as waiting for the coding agent's decision. Ask your question in your final answer; the coding agent's next message clears it.",
        parameters: obj({}),
        execute: async (_, api) => {
          await board().requestInput((await roomOf(api.conversationId)).id);
          return text("The room shows it's waiting for you. Ask your question in your final answer.");
        },
      }),
      defineTool({
        name: "page_write",
        description:
          "Create a page, or replace its whole text. Pass the version you read to write only if nobody changed it since.",
        parameters: obj({
          path: str(),
          content: str({ description: "Markdown; start with a # title" }),
          version: opt(int()),
        }),
        execute: async ({ path, content, version }, api) => {
          const b = board();
          const room = await roomOf(api.conversationId);
          if (!canWrite(b.config.manager.pages, path)) throw new BoardError(`You can't write ${path}.`);
          const page = await b.pages.write(`#${room.id} manager`, path, content, version);
          return text(`Saved ${page.path}, version ${page.version}.`);
        },
      }),
    ],
  });
}
