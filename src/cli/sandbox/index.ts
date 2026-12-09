import { defineCommand } from "citty";
import diff from "./diff.ts";
import list from "./list.ts";
import merge from "./merge.ts";
import create from "./new.ts";
import pr from "./pr.ts";
import remove from "./rm.ts";
import stop from "./stop.ts";

export default defineCommand({
  meta: { name: "sandbox", description: "Sandboxes: VMs with a clone of the repo, shared by the sessions in them" },
  subCommands: { new: create, ls: list, diff, merge, pr, stop, rm: remove },
});
