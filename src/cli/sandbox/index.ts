import { defineCommand } from "citty";
import create from "./create.ts";
import remove from "./delete.ts";
import diff from "./diff.ts";
import list from "./list.ts";
import merge from "./merge.ts";
import pr from "./pr.ts";
import stop from "./stop.ts";

export default defineCommand({
  meta: { name: "sandbox", description: "Sandboxes: VMs with a clone of the repo, shared by the sessions in them" },
  subCommands: { list, create, diff, merge, pr, stop, delete: remove },
});
