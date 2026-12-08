import { defineCommand } from "citty";
import { client, snapshot } from "./client.ts";
import { json, print } from "./output.ts";

export default defineCommand({
  meta: { name: "workers", description: "List workers and their sessions" },
  args: json,
  run: async ({ args }) => {
    const { workers, sessions } = await snapshot(await client());
    const lines = workers.map((worker) => {
      const own = sessions.filter((session) => session.worker === worker.name).map((session) => session.id);
      return `${worker.name}  ${worker.model} · ${worker.thinking}${own.length ? `  ${own.join(", ")}` : ""}`;
    });
    print({ workers, sessions }, lines.join("\n"), args.json);
  },
});
