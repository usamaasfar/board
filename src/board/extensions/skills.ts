import {
  type ConversationId,
  type DocumentReader,
  defineExtension,
  defineTool,
  section,
} from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import type { Config } from "../../config/config.ts";
import { skillPath, skillProblem } from "../../shared/pages.ts";
import type { Pages } from "../pages.ts";
import { BoardError, workerOf } from "../state.ts";
import { text, whoAmI } from "./tools.ts";

/** The extension of workers with skills: their list in the prompt, and the skill tool. */
export const SKILLS = "board-skills";

/**
 * Skills as Pi has them (agentskills.io): each skill's name and description in the prompt, its instructions loaded
 * when the work matches. A skill is the page `skills/<name>`, with frontmatter; the pages under it are its files.
 * A worker gets the skills `board.yaml` gives it, and only those that are valid (`skillProblem`).
 */
export function skillsExtension(config: () => Config, pages: Pages) {
  /** The worker's skills that are valid now, with their pages. */
  const skillsOf = async (read: DocumentReader, conversation: ConversationId) => {
    const who = await whoAmI(read, conversation);
    const names = (who && workerOf(config(), who)?.skills) ?? [];
    const listed = await pages.list();
    return names.flatMap((name) => {
      const page = skillProblem(name, listed) ? undefined : listed.find((p) => p.path === skillPath(name));
      return page ? [{ name, page, files: listed.filter((p) => p.path.startsWith(`${page.path}/`)) }] : [];
    });
  };

  return defineExtension({
    name: SKILLS,
    sections: [
      section("skills", async ({ conversationId, read }) => {
        const skills = await skillsOf(read, conversationId);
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
          const skill = (await skillsOf(api, api.conversationId)).find((known) => known.name === name);
          if (!skill) throw new BoardError(`No skill "${name}" for you.`);
          const { text: instructions } = await pages.read(skill.page.path);
          // A skill's files are the pages under it, read with page_read.
          const files = skill.files.map((file) => `- ${file.path}: ${file.title}`);
          return text(files.length ? `${instructions}\n\nIts files (page_read):\n${files.join("\n")}` : instructions);
        },
      }),
    ],
  });
}

const xml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
