import { defineCommand } from "citty";
import assign from "./assign.ts";
import counts from "./counts.ts";
import create from "./create.ts";
import list from "./list.ts";
import move from "./move.ts";
import show from "./show.ts";

export default defineCommand({
  meta: { name: "task", description: "Tasks: on its own, how many are in each status" },
  default: "counts",
  subCommands: { counts, create, list, show, assign, move },
});
