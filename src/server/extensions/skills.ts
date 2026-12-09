import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { SKILLS_EXTENSION, skillPath } from "../../pages.ts";
import type { Board } from "../board.ts";
import { BoardError } from "../errors.ts";
import { text } from "./output.ts";

/** The skill tool, for agents with `skills`: their names and descriptions go in the prompt, the text on demand. */
export function skillTools(board: Board) {
  const skillsOf = async (conversation: number) => {
    const session = await board.sessionOf(conversation);
    return board.agentOf(session)?.skills ?? [];
  };

  return defineExtension({
    name: SKILLS_EXTENSION,
    sections: [
      section("skills", async ({ conversationId }) => {
        const names = await skillsOf(conversationId).catch(() => []);
        const pages = new Map((await board.state()).pages.map((page) => [page.path, page]));
        const lines = names.flatMap((name) => {
          const page = pages.get(skillPath(name));
          return page ? [`- ${name}: ${page.description ?? page.title}`] : [];
        });
        if (!lines.length) return undefined;
        return ["Skills you can load with the skill tool when your work calls for one:", ...lines].join("\n");
      }),
    ],
    tools: [
      defineTool({
        name: "skill",
        description: "Load a skill: its full instructions. Load one when your work matches its description.",
        parameters: obj({ name: str() }),
        execute: async ({ name }, api) => {
          if (!(await skillsOf(api.conversationId)).includes(name)) throw new BoardError(`No skill "${name}" for you.`);
          const found = await board.page(skillPath(name)).catch(() => undefined);
          if (!found) throw new BoardError(`The skill "${name}" has no page yet.`);
          return text(found.text);
        },
      }),
    ],
  });
}
