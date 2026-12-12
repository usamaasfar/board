import { defineCommand } from "citty";
import { open } from "./desk.ts";

export default defineCommand({
  meta: { name: "view", description: "Watch the board: agents, tasks and pages" },
  run: () => open("board"),
});
