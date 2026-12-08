import { defineCommand } from "citty";
import assign from "./assign.ts";
import list from "./list.ts";
import move from "./move.ts";
import create from "./new.ts";
import show from "./show.ts";

export default defineCommand({
  meta: { name: "task", description: "Create, show, assign and move tasks" },
  subCommands: { ls: list, new: create, show, assign, move },
});
