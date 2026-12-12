import { defineCommand } from "citty";
import { open } from "./desk.ts";

export default defineCommand({
  meta: { name: "dash", description: "The board and your sessions, side by side" },
  run: () => open("both"),
});
