import { defineCommand } from "citty";
import create from "./create.ts";
import remove from "./delete.ts";
import diff from "./diff.ts";
import exec from "./exec.ts";
import list from "./list.ts";
import pull from "./pull.ts";
import push from "./push.ts";
import stop from "./stop.ts";

export default defineCommand({
  meta: { name: "sandbox", description: "Sandboxes: VMs with a clone of the repo, shared by the sessions in them" },
  subCommands: { list, create, diff, exec, pull, push, stop, delete: remove },
});
