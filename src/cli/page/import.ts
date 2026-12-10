import { readdir, readFile } from "node:fs/promises";
import { posix } from "node:path";
import { defineCommand } from "citty";
import { PAGE_PATH } from "../../pages.ts";
import { client } from "../client.ts";
import { FOLDER_PAGE, rewriteMarkdown } from "./markdown.ts";

export default defineCommand({
  meta: { name: "import", description: "Import a folder of Markdown under a page path" },
  args: {
    folder: { type: "positional", required: true, description: "Local Markdown folder: ./docs" },
    path: { type: "positional", required: true, description: "Destination page path: docs" },
  },
  run: async ({ args }) => {
    const { pages, skipped } = await readFolder(args.folder, args.path).catch((error: Error) => {
      console.error(error.message);
      process.exit(1);
    });
    const { created, updated, unchanged } = await (await client()).page.import({ pages });
    console.log(`Imported ${args.path}: ${created} created, ${updated} updated, ${unchanged} unchanged.`);
    for (const file of skipped) console.log(`Skipped ${file}`);
  },
});

async function readFolder(folder: string, root: string) {
  if (!PAGE_PATH.test(root))
    throw new Error(`"${root}" isn't a page path: lowercase letters, digits and dashes, joined by /.`);
  const paths = new Map<string, string>();
  const files = new Map<string, string>();
  const skipped: string[] = [];
  // Walk only actual directories: Bun's recursive readdir follows directory symlinks.
  const walk = async (dir: string) => {
    const entries = await readdir(posix.join(folder, dir), { withFileTypes: true });
    for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
      const file = posix.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(file);
      } else if (!entry.isFile() || !/\.md$/i.test(entry.name)) {
        skipped.push(file);
      } else {
        const stem = entry.name.slice(0, -3);
        const segments = [root, ...(dir ? [dir] : []), ...(FOLDER_PAGE.test(stem) ? [] : [stem])];
        const path = segments.join("/").toLowerCase().replace(/[ _]/g, "-");
        if (!PAGE_PATH.test(path))
          throw new Error(`"${file}" maps to "${path}", which isn't a page path. Nothing imported.`);
        const previous = files.get(path);
        if (previous) throw new Error(`"${previous}" and "${file}" both map to "${path}". Nothing imported.`);
        paths.set(file, path);
        files.set(path, file);
      }
    }
  };
  await walk("");
  const pages = [];
  for (const [file, path] of paths) {
    const raw = await readFile(posix.join(folder, file), "utf8");
    pages.push({ path, text: rewriteMarkdown(raw, (prose) => toPageLinks(prose, file, paths)) });
  }
  return { pages, skipped };
}

function toPageLinks(text: string, file: string, paths: Map<string, string>): string {
  return text.replace(/(?<![!\\[])\[[^[\]\n]*\]\([ \t]*(?:<([^<>\n]+)>|([^\s()<>]+))[ \t]*\)/g, (link, angle, bare) => {
    const href: string = angle ?? bare;
    if (!/\.md$/i.test(href) || /^(?:\/|[\w+.-]+:)/.test(href) || /[?#]/.test(href)) return link;
    let target: string;
    try {
      target = decodeURIComponent(href);
    } catch {
      return link;
    }
    const path = paths.get(posix.join(posix.dirname(file), target));
    return path ? `[[${path}]]` : link;
  });
}
