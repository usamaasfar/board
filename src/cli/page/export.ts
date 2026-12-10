import { constants } from "node:fs";
import { lstat, mkdir, stat, writeFile } from "node:fs/promises";
import { posix } from "node:path";
import { defineCommand } from "citty";
import { isSkillPage } from "../../pages.ts";
import { client } from "../client.ts";
import { FOLDER_PAGE, rewriteMarkdown } from "./markdown.ts";

export default defineCommand({
  meta: { name: "export", description: "Export a page and its descendants to a Markdown folder" },
  args: {
    path: { type: "positional", required: true, description: "Source page path: notes" },
    folder: { type: "positional", required: true, description: "Local destination folder: ./out" },
    force: { type: "boolean", description: "Overwrite existing files" },
  },
  run: async ({ args }) => {
    const pages = await (await client()).page.export({ path: args.path });
    await writeFolder(args.path, args.folder, pages, args.force ?? false).catch((error: Error) => {
      console.error(error.message);
      process.exit(1);
    });
    console.log(
      `Exported ${pages.length} ${pages.length === 1 ? "page" : "pages"} from ${args.path} to ${args.folder}.`,
    );
  },
});

async function writeFolder(root: string, folder: string, pages: { path: string; text: string }[], force: boolean) {
  const dirs = new Set([root]);
  for (const { path } of pages) {
    for (let parent = posix.dirname(path); parent.startsWith(`${root}/`); parent = posix.dirname(parent))
      dirs.add(parent);
  }
  const files = new Map(
    pages.map(({ path }) => {
      const relative = path.slice(root.length + 1);
      // A leaf with a reserved stem needs a folder too, so re-import doesn't fold it into its parent.
      const file = isSkillPage(path)
        ? posix.join(relative, "SKILL.md")
        : dirs.has(path) || FOLDER_PAGE.test(posix.basename(path))
          ? posix.join(relative, "index.md")
          : `${relative}.md`;
      return [path, file];
    }),
  );

  // Check destinations before writing. In particular a symlink inside the folder isn't a file or directory to use.
  const destination = posix.resolve(folder);
  const parents = new Set([destination]);
  for (const file of files.values()) {
    for (let dir = posix.dirname(posix.join(destination, file)); dir !== destination; dir = posix.dirname(dir))
      parents.add(dir);
  }
  for (const dir of [...parents].sort()) {
    const info = await existing(dir, dir === destination);
    if (info && !info.isDirectory()) throw new Error(`"${dir}" isn't a directory. Nothing exported.`);
  }
  for (const file of files.values()) {
    const info = await existing(posix.join(destination, file));
    if (info && !info.isFile()) throw new Error(`"${file}" isn't a regular file. Nothing exported.`);
    if (info && !force) throw new Error(`"${file}" already exists. Use --force to overwrite. Nothing exported.`);
  }

  for (const { path, text } of pages) {
    const file = files.get(path) as string;
    const target = posix.join(destination, file);
    const markdown = rewriteMarkdown(text, (prose) =>
      prose.replace(/(?<!\\)\[\[([^\]\s]+)\]\]/g, (link, to: string) => {
        const found = files.get(to);
        return found ? `[${posix.basename(to)}](${posix.relative(posix.dirname(file), found)})` : link;
      }),
    );
    await mkdir(posix.dirname(target), { recursive: true });
    const flag = force ? constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW : "wx";
    await writeFile(target, markdown, { flag });
  }
}

async function existing(path: string, follow = false) {
  try {
    return await (follow ? stat : lstat)(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}
