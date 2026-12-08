import { defineCommand } from "citty";
import { stopServer } from "./server-process.ts";

export default defineCommand({
  meta: { name: "stop", description: "Stop the server" },
  run: () => stopServer(process.cwd()),
});
