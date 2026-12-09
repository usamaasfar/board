import { defineCommand } from "citty";
import list from "./list.ts";
import remove from "./rm.ts";
import show from "./show.ts";
import write from "./write.ts";

export default defineCommand({
  meta: { name: "page", description: "List, read and write pages: the board's markdown docs, instructions and skills" },
  subCommands: { ls: list, show, write, rm: remove },
});
