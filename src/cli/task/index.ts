import { defineCommand } from "citty";
import assign from "./assign.ts";
import create from "./create.ts";
import list from "./list.ts";
import move from "./move.ts";

export default defineCommand({
  meta: { name: "task", description: "List, create, assign and move tasks" },
  subCommands: { list, create, assign, move },
});
