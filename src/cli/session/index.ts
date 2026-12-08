import { defineCommand } from "citty";
import list from "./list.ts";
import show from "./show.ts";
import stop from "./stop.ts";

export default defineCommand({
  meta: { name: "session", description: "List, read and stop sessions" },
  subCommands: { ls: list, show, stop },
});
