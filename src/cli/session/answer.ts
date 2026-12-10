import { defineCommand } from "citty";
import { lastText } from "../../transcript.ts";
import { client } from "../client.ts";

export default defineCommand({
  meta: { name: "answer", description: "Print a session's last answer, if it has one" },
  args: { id: { type: "positional", required: true, description: "Session id" } },
  run: async ({ args }) => {
    const answer = lastText(await (await client()).session.show({ id: args.id }));
    if (answer === undefined) {
      console.error(`${args.id} has no answer yet.`);
      process.exit(1);
    }
    console.log(answer);
  },
});
