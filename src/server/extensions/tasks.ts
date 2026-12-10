import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { taskCard, taskLine } from "../../format.ts";
import type { Board } from "../board.ts";
import { BoardError } from "../errors.ts";
import { text } from "./output.ts";

/** The session's own tasks, the ones assigned to it, and what their notifications mean. */
export function taskTools(board: Board) {
  const own = async (conversation: number) => {
    const session = await board.sessionOf(conversation);
    return (await board.state()).tasks.filter((task) => task.assignees.includes(session.id));
  };

  return defineExtension({
    name: "board-tasks",
    sections: [
      section("tasks", () =>
        [
          "[t-7] notifications are task events: you're assigned a task, it changed (title, description, status), or",
          "you're taken off it. task_show reads a task in full; task_list lists yours.",
        ].join("\n"),
      ),
    ],
    tools: [
      defineTool({
        name: "task_list",
        description: "List your tasks: id, status, title and assignees.",
        parameters: obj({}),
        execute: async (_, api) => text((await own(api.conversationId)).map(taskLine).join("\n") || "No tasks."),
      }),
      defineTool({
        name: "task_show",
        description: "Show one of your tasks in full.",
        parameters: obj({ id: str() }),
        execute: async ({ id }, api) => {
          const task = await board.task(id);
          if (!(await own(api.conversationId)).some((mine) => mine.id === task.id))
            throw new BoardError(`${task.id} isn't yours.`);
          return text(taskCard(task));
        },
      }),
    ],
  });
}
