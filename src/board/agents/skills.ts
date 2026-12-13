import { type ConversationId, defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { skillPath, skillProblem } from "../../pages.ts";
import type { Board } from "../board.ts";
import { BoardError } from "../state.ts";
import { text } from "./board.ts";

/** The extension of agents with skills: their list in the prompt, and the skill tool. */
export const SKILLS = "board-skills";

/**
 * Skills as Pi has them (agentskills.io): each skill's name and description in the prompt, its instructions loaded
 * when the work matches. A skill is the page `skills/<name>`, with frontmatter; the pages under it are its files.
 * An agent gets the skills `board.yaml` gives it, and only those that are valid (`skillProblem`).
 */
export function skillsExtension(board: () => Board) {
  /** The agent's skills that are valid now, with their pages. */
  const skillsOf = async (conversation: ConversationId) => {
    const b = board();
    const found = await b.whoIs(conversation);
    const names = (found && b.agentOf(found.session)?.skills) ?? [];
    const pages = await b.pages.list();
    return names.flatMap((name) => {
      const page = skillProblem(name, pages) ? undefined : pages.find((p) => p.path === skillPath(name));
      return page ? [{ name, page, files: pages.filter((p) => p.path.startsWith(`${page.path}/`)) }] : [];
    });
  };

  return defineExtension({
    name: SKILLS,
    sections: [
      section("skills", async ({ conversationId }) => {
        const skills = await skillsOf(conversationId).catch(() => []);
        if (!skills.length) return undefined;
        return [
          "The following skills provide specialized instructions for specific tasks.",
          "Use the skill tool to load a skill's instructions when the task matches its description.",
          "",
          "<available_skills>",
          ...skills.flatMap(({ name, page }) => [
            "  <skill>",
            `    <name>${xml(name)}</name>`,
            `    <description>${xml(page.description ?? "")}</description>`,
            "  </skill>",
          ]),
          "</available_skills>",
        ].join("\n");
      }),
    ],
    tools: [
      defineTool({
        name: "skill",
        description: "Load a skill's instructions, by name. Load one when your task matches its description.",
        parameters: obj({ name: str() }),
        execute: async ({ name }, api) => {
          const skill = (await skillsOf(api.conversationId)).find((known) => known.name === name);
          if (!skill) throw new BoardError(`No skill "${name}" for you.`);
          const { text: instructions } = await board().pages.read(skill.page.path);
          // A skill's files are the pages under it, read with page_read.
          const files = skill.files.map((file) => `- ${file.path}: ${file.title}`);
          return text(files.length ? `${instructions}\n\nIts files (page_read):\n${files.join("\n")}` : instructions);
        },
      }),
    ],
  });
}

const xml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
