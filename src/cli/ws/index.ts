import { defineCommand } from "citty";
import diff from "./diff.ts";
import list from "./list.ts";
import merge from "./merge.ts";
import rm from "./rm.ts";

export default defineCommand({
  meta: { name: "ws", description: "Workspaces: git worktrees shared by the sessions in them" },
  subCommands: { ls: list, diff, merge, rm },
});
