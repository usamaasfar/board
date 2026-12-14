import type { ImageContent } from "@earendil-works/pi-ai";
import {
  type AnyTask,
  type ConversationId,
  type DocumentReader,
  defineExtension,
  defineTool,
  GenerationTask,
  hook,
  section,
  ToolTask,
} from "@earendil-works/pi-durable";
import { int, obj, opt, str } from "@earendil-works/pi-schema";
import type { Config } from "../../config/config.ts";
import { pageHistory, pageLevel, pageMatches, pageText, taskCard, taskLines } from "../format.ts";
import type { Pages } from "../pages.ts";
import { findImage, SHARE_IMAGE } from "../rooms/images.ts";
import type { Sandboxes } from "../sandbox/sandboxes.ts";
import { BoardError, readState, roomConversations, type Who, whoIs, workerOf } from "../state.ts";
import type { Tasks } from "../tasks.ts";

/** The extension every manager and session runs with. */
export const WORKSPACE = "board";

/** A tool's result: one text part. */
export const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] });

/** Who a conversation is in its room, or undefined when it isn't in one. */
export async function whoAmI(read: DocumentReader, conversation: ConversationId): Promise<Who | undefined> {
  return whoIs(await readState(read), conversation);
}

/** Files the coding tools change: after them, the room's diff is worked out again. */
const CHANGES_FILES = new Set(["bash", "write", "edit"]);

/** Image types `share_image` reads from the sandbox, by extension. */
const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

/**
 * What every manager and session runs with: who and where it is, its instructions from pages (read again on every
 * request, so an edit reaches everyone at once), reading pages and tasks, and sharing images. Board's durable tasks
 * come with it, so pending ones resume once it's installed.
 */
export function workspaceExtension(deps: {
  config: () => Config;
  pages: Pages;
  tasks: Tasks;
  sandboxes: Sandboxes;
  durable: AnyTask[];
}) {
  const { config, pages, tasks, sandboxes } = deps;
  /** Works the room's sandbox out again, in the background: its work may have changed. */
  const refresh = async (read: DocumentReader, conversation: ConversationId) => {
    const who = await whoAmI(read, conversation);
    if (who) void sandboxes.refresh(who.room);
  };

  return defineExtension({
    name: WORKSPACE,
    tasks: deps.durable,
    sections: [
      section("board", async ({ conversationId, read }) => {
        const who = await whoAmI(read, conversationId);
        if (!who) return undefined;
        const { room, session } = who;
        const where = `You work in room #${room.id} of the Board "${config().name}": ${room.title}`;
        const sandbox = `Its sandbox is a Linux VM with the repo cloned at your working directory, on branch ${room.branch}. Everyone in the room works there.`;
        const images =
          "Images you receive are labelled [image <ref>]. Pass a ref to forward that image, or to share_image to attach it to your answer; share_image also attaches an image file from the sandbox.";
        if (!session) return [where, sandbox, images].join("\n");
        return [
          `You are session #${session.number} of the room, an instance of the worker "${session.worker}". ${where}`,
          sandbox,
          "Work reaches you from the room's manager. Your final answer goes back to it: say what you did, what you ran",
          "and its results, what you didn't check, and what you decided alone. Ask it there when you're blocked.",
          images,
        ].join("\n");
      }),
      section(
        "agent-instructions",
        async ({ conversationId, read }) => {
          const who = await whoAmI(read, conversationId);
          const instructions = who && workerOf(config(), who)?.instructions;
          if (!instructions) return undefined;
          if (!Array.isArray(instructions)) return instructions;
          const texts = await Promise.all(instructions.map((path) => pages.read(path).catch(() => undefined)));
          return (
            texts
              .map((page) => page?.text.trim())
              .filter(Boolean)
              .join("\n\n") || undefined
          );
        },
        { tag: false },
      ),
      section("pages", () =>
        [
          "Pages are the Board's shared knowledge: Markdown by path (design/product), kept across rooms and sessions.",
          "Read the ones your work touches before you start; [[path]] in a page links to another. Tasks (t-3) are the",
          "commitments the coding agent tracks; read one when a message mentions it.",
        ].join("\n"),
      ),
    ],
    tools: [
      defineTool({
        name: "page_list",
        description:
          "List pages one level at a time: the top ones, or those under `path`, with how many are below each.",
        parameters: obj({ path: opt(str({ description: "A path: design" })) }),
        execute: async ({ path }) => text(pageLevel(await pages.list(), path)),
      }),
      defineTool({
        name: "page_read",
        description: "Read a page in full: its latest version, or an earlier one from page_history.",
        parameters: obj({ path: str(), version: opt(int()) }),
        execute: async ({ path, version }) => text(pageText(path, await pages.read(path, version))),
      }),
      defineTool({
        name: "page_search",
        description: "Pages where every word of the query is in the path, title or text.",
        parameters: obj({ query: str() }),
        execute: async ({ query }) => text(pageMatches(await pages.search(query))),
      }),
      defineTool({
        name: "page_history",
        description: "A page's versions, newest first: who wrote each and when.",
        parameters: obj({ path: str() }),
        execute: async ({ path }) => text(pageHistory(path, await pages.history(path))),
      }),
      defineTool({
        name: "task_list",
        description: "The Board's tasks, or those in one status.",
        parameters: obj({ status: opt(str()) }),
        execute: async ({ status }) => text(taskLines(await tasks.list(status))),
      }),
      defineTool({
        name: "task_read",
        description: "A task in full.",
        parameters: obj({ task: str({ description: "t-3" }) }),
        execute: async ({ task }) => text(taskCard(await tasks.read(task))),
      }),
      defineTool({
        name: SHARE_IMAGE,
        description:
          "Attach an image to your next answer: an image file in the sandbox (png, jpg, gif, webp), or one you received, by its ref.",
        parameters: obj({
          path: opt(str({ description: "A file in the sandbox: screenshots/home.png" })),
          image: opt(str({ description: "The ref of an image you received: m-1a2b3c4d#1" })),
        }),
        execute: async ({ path, image }, api, context) => {
          let found: ImageContent;
          if (image !== undefined && path === undefined) {
            const state = await readState(api);
            const who = whoIs(state, api.conversationId);
            if (!who) throw new BoardError("This conversation isn't in a room.");
            const conversations = roomConversations(state, who.room);
            found = await api.commit((tx) => findImage(tx, conversations, image), context);
          } else if (path !== undefined && image === undefined) {
            const mimeType = IMAGE_TYPES[path.split(".").at(-1)?.toLowerCase() ?? ""];
            if (!mimeType) throw new BoardError(`${path} isn't an image file: use png, jpg, gif or webp.`);
            const bytes = await api.env?.readBinaryFile(path, context);
            if (!bytes?.ok) throw new BoardError(`Can't read ${path}: ${bytes?.error.message ?? "no sandbox"}.`);
            found = { type: "image", data: bytes.value.toBase64(), mimeType };
          } else throw new BoardError("Give path or image, one of them.");
          return { output: [{ type: "text", text: "Shared: it goes with the answer that ends this run." }, found] };
        },
      }),
    ],
    hooks: [
      hook(ToolTask, {
        afterTool: async (call, _result, api) => {
          if (CHANGES_FILES.has(call.name)) await refresh(api, api.conversationId);
          return undefined;
        },
      }),
      hook(GenerationTask, {
        afterRun: async (_run, api) => {
          await refresh(api, api.conversationId);
          return undefined;
        },
      }),
    ],
  });
}
