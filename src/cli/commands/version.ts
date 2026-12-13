import { defineCommand } from "citty";
import { VERSION } from "../version.ts";

export default defineCommand({
  meta: { name: "version", description: "Print board's version" },
  run: () => console.log(VERSION),
});
