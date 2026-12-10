import { defineCommand } from "citty";
import remove from "./delete.ts";
import list from "./list.ts";
import show from "./show.ts";
import write from "./write.ts";

export default defineCommand({
  meta: { name: "page", description: "List, read and write pages: the board's markdown docs, instructions and skills" },
  subCommands: { list, show, write, delete: remove },
});
