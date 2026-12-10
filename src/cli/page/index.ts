import { defineCommand } from "citty";
import remove from "./delete.ts";
import edit from "./edit.ts";
import list from "./list.ts";
import show from "./show.ts";
import write from "./write.ts";

export default defineCommand({
  meta: { name: "page", description: "Pages: the board's markdown docs, instructions and skills" },
  subCommands: { list, show, write, edit, delete: remove },
});
