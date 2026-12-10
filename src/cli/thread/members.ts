import { defineCommand } from "citty";
import { address } from "../../format.ts";
import { client } from "../client.ts";
import { json, names, print } from "../output.ts";

/** `assign` and `unassign`: sessions into or out of a thread. */
function members(verb: "assign" | "unassign") {
  return defineCommand({
    meta: {
      name: verb,
      description: verb === "assign" ? "Add sessions to a thread; each hears of it" : "Take sessions out of a thread",
    },
    args: {
      thread: { type: "positional", required: true, description: "api/23 or 23" },
      sessions: { type: "positional", required: true, description: "Sessions: frontender-2 reviewer-1" },
      ...json,
    },
    run: async ({ args }) => {
      const input = { id: args.thread, sessions: names([args.sessions, ...args._.slice(2)]) };
      const thread = await (await client()).thread[verb](input);
      print(thread, `${address(thread)}  ${thread.members.join(", ") || "no members"}`, args.json);
    },
  });
}

export const assign = members("assign");
export const unassign = members("unassign");
