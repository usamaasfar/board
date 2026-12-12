import { defineExtension, section } from "@earendil-works/pi-durable";
import { MANAGER } from "../../config.ts";
import { sessionName } from "../../contract/index.ts";
import { instructionPages } from "../../pages.ts";
import type { Board } from "../board.ts";

/** Who the session is and where it works, and its instructions from pages: what every session reads first. */
export function boardExtension(board: Board) {
  return defineExtension({
    name: "board",
    sections: [
      section("board", async ({ conversationId }) => {
        const session = await board.sessionOf(conversationId).catch(() => undefined);
        if (!session) return undefined;
        const sandbox = await board.sandboxOf(conversationId);
        if (!sandbox) return undefined;
        const where = [
          `You work in sandbox ${sandbox.id}: a Linux VM with a clone of the repo at ${sandbox.path}, your working`,
          `directory, on branch ${sandbox.branch}. Other sessions of this work share it. Commit as you like.`,
        ];
        if (session.agent === MANAGER)
          return [`You are the manager of this work on a board, a workplace for AI agents.`, ...where].join("\n");
        return [
          `You are ${sessionName(session.id)}, a session of the agent "${session.agent}" on a board, a workplace for AI agents.`,
          ...where,
          "Your messages come from the manager of this work, who reads your final answer. End each turn with what it",
          "needs to judge the work: what changed, what you ran and with what result, what you didn't check, and any",
          "question or blocker.",
        ].join("\n");
      }),
      // Instructions from pages, read on every request so an edit reaches every session that uses them.
      section(
        "page-instructions",
        async ({ conversationId }) => {
          const session = await board.sessionOf(conversationId).catch(() => undefined);
          const agent = session && board.agentOf(session);
          if (!agent) return undefined;
          const texts = await Promise.all(
            instructionPages(agent).map((path) => board.page(path).catch(() => undefined)),
          );
          return (
            texts
              .map((found) => found?.text.trim())
              .filter(Boolean)
              .join("\n\n") || undefined
          );
        },
        { tag: false },
      ),
    ],
  });
}
