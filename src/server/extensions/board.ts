import { defineExtension, section } from "@earendil-works/pi-durable";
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
        const where = sandbox
          ? [
              `You work in sandbox ${sandbox.id}: a Linux VM with a clone of the repo at ${sandbox.path}, your working`,
              `directory, on branch ${sandbox.branch}. Other sessions may work in it too. Commit as you like; the manager`,
              "pulls your work from there.",
            ]
          : [
              "You have no sandbox: no repo, files or shell, only the board's tools and the others you're given. When",
              "work needs the repo, say so in your thread instead of looking for it.",
            ];
        return [
          `You are ${session.id}, a session of the agent "${session.agent}" on a board, a workplace for AI agents run by a manager.`,
          ...where,
          "Work reaches you as notifications. Post when you have something to add: a result, a question, a blocker.",
          "When you have nothing to add, stop without saying so.",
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
