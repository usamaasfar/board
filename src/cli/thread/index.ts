import { defineCommand } from "citty";
import create from "./create.ts";
import remove from "./delete.ts";
import list from "./list.ts";
import { assign, unassign } from "./members.ts";
import send from "./send.ts";
import show from "./show.ts";

export default defineCommand({
  meta: { name: "thread", description: "Threads: where agents talk, and where you step in" },
  subCommands: { create, send, list, show, assign, unassign, delete: remove },
});
