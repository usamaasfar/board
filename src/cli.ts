import { connect } from "./client.ts";
import type { Board, Task } from "./contract/index.ts";

interface Options {
  description?: string;
  json: boolean;
}

/** Runs one CLI command against the board server. */
export async function commands(root: string, command: string, args: string[], options: Options): Promise<void> {
  const client = connect(root);
  const print = (value: unknown, text: string) => console.log(options.json ? JSON.stringify(value, null, 2) : text);
  const [verb, ...rest] = args;

  switch (`${command} ${verb ?? ""}`.trim()) {
    case "tasks": {
      const { tasks } = await board(client);
      return print(tasks, tasks.map(taskLine).join("\n") || "No tasks.");
    }
    case "task create": {
      const task = await client.task.create({ title: required(rest[0], "title"), description: options.description });
      return print(task, taskCard(task));
    }
    case "task assign": {
      const task = await client.task.assign({
        id: required(rest[0], "task id"),
        to: required(rest[1], "session or worker"),
      });
      return print(task, taskLine(task));
    }
    case "task move": {
      const task = await client.task.move({ id: required(rest[0], "task id"), status: required(rest[1], "status") });
      return print(task, taskLine(task));
    }
    case "workers": {
      const { workers, sessions } = await board(client);
      const lines = workers.map((worker) => {
        const own = sessions.filter((session) => session.worker === worker.name).map((session) => session.id);
        return `${worker.name}  ${worker.model} · ${worker.thinking}${own.length ? `  ${own.join(", ")}` : ""}`;
      });
      return print({ workers, sessions }, lines.join("\n"));
    }
    default:
      throw new Error(`Unknown command "${[command, ...args].join(" ")}". See board --help.`);
  }
}

/** The board as it is now: the first value of its watch. */
async function board(client: ReturnType<typeof connect>): Promise<Board> {
  for await (const value of await client.board()) return value;
  throw new Error("The board server sent no board.");
}

/** A task in full: what `task create` prints. */
function taskCard(task: Task): string {
  const lines = [`${task.id}  ${task.title}`, `status    ${task.status}`, `assignee  ${task.assignee ?? "nobody"}`];
  return [...lines, ...(task.description ? ["", task.description] : [])].join("\n");
}

function taskLine(task: Task): string {
  return `${task.id}  [${task.status}]  ${task.title}${task.assignee ? `  → ${task.assignee}` : ""}`;
}

function required(value: string | undefined, name: string): string {
  if (value === undefined) throw new Error(`Missing ${name}. See board --help.`);
  return value;
}
