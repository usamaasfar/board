import { defineCommand } from "citty";
import assign from "./assign.ts";
import counts from "./counts.ts";
import create from "./create.ts";
import remove from "./delete.ts";
import list from "./list.ts";
import show from "./show.ts";
import unassign from "./unassign.ts";
import update from "./update.ts";

export default defineCommand({
  meta: { name: "task", description: "Tasks: on its own, how many are in each status" },
  default: "counts",
  subCommands: { counts, create, list, show, update, delete: remove, assign, unassign },
});
