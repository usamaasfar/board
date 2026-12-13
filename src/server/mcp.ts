import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { ago, timeOf } from "../format.ts";
import type { Task } from "../types.ts";
import { BoardError } from "./errors.ts";
import { taskCard, type Workspace } from "./workspace.ts";

const INSTRUCTIONS = `Board is a workspace for coding agents on this machine. Each workspace is a repo with a team of AI agents.
Hand work to a room: room_create opens one with its own manager, who runs a team of agents in the room's sandbox
(a clone of the repo on branch board/room-<n>) and answers you in the room. Talk to it with room_send; read its
answers with room_read. Move Git work explicitly with sandbox_pull and sandbox_push, naming a local branch. Close a room with room_close once its work has landed. Rooms keep their context, so a new session picks up any room where the last one left it:
start with view. Tasks track the work: create them, give them to rooms, and the room's manager moves them along.`;

const Name = z.string().describe("A workspace's name, from view");
const Room = z.number().int().positive().describe("A room's number: 3 for #3");
const Title = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\r\n]+$/, "Use a single-line title");
const Age = z.string().regex(/^\d+[smhdw]$/, "An age: 30s, 5m, 2h, 3d, 2w");

/** The MCP endpoint coding agents use: `/mcp`, stateless, one server per request. */
export function mcpHandler(workspaces: () => Map<string, Workspace>) {
  const find = (name: string) => {
    const workspace = workspaces().get(name);
    if (!workspace)
      throw new BoardError(`No workspace "${name}". Open: ${[...workspaces().keys()].join(", ") || "none"}.`);
    return workspace;
  };

  return createMcpHandler(() => {
    const server = new McpServer({ name: "board", version: "1" }, { instructions: INSTRUCTIONS });
    const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });
    server.registerTool(
      "view",
      {
        description:
          "Without a workspace: the open workspaces. With one: its rooms (what each is on, whether it's working, its last message) and its open tasks.",
        inputSchema: z.object({ workspace: Name.optional() }),
      },
      async ({ workspace }) => reply(workspace === undefined ? viewAll(workspaces()) : await viewOne(find(workspace))),
    );
    server.registerTool(
      "room_create",
      {
        description:
          "Open a room in a workspace, with a manager whose first message is yours: the outcome you want, what you know, how it should be done, what needs you.",
        inputSchema: z.object({
          workspace: Name,
          message: z.string().min(1),
          title: Title.optional().describe("Defaults to the first line of the brief"),
        }),
      },
      async ({ workspace, message, title }) => {
        const room = await find(workspace).createRoom(message, title);
        return reply(`Opened #${room.id}. Its manager is on it; read its answers with room_read.`);
      },
    );
    server.registerTool(
      "room_rename",
      {
        description: "Change a room's display title without changing its number, conversation, or sandbox branch.",
        inputSchema: z.object({ workspace: Name, room: Room, title: Title }),
      },
      async ({ workspace, room, title }) => {
        await find(workspace).renameRoom(room, title);
        return reply(`Renamed #${room} to ${title}.`);
      },
    );
    server.registerTool(
      "room_read",
      {
        description:
          "A room's messages, oldest first: yours, the manager's answers and the agents' final answers to it. Without after or before, the newest. after: newer than that age; before: older than that age (5m, 2h, 3d).",
        inputSchema: z.object({
          workspace: Name,
          room: Room,
          after: Age.optional(),
          before: Age.optional(),
          limit: z.number().int().positive().max(100).default(20),
        }),
      },
      async ({ workspace, room, after, before, limit }) => {
        const ws = find(workspace);
        const found = await ws.room(room);
        const messages = await ws.messages(found, {
          after: after === undefined ? undefined : timeOf(after),
          before: before === undefined ? undefined : timeOf(before),
          limit,
        });
        const state = (await ws.roomStatuses([found])).get(found.id);
        const lines = messages.map((message) => `── ${message.from} · ${ago(message.at)}\n${message.text}`);
        return reply([`#${found.id} ${found.title} · ${state}`, ...lines].join("\n\n"));
      },
    );
    server.registerTool(
      "room_send",
      {
        description:
          "Send a message to a room's manager: an answer, a change of plan, go ahead, stop. It reaches the manager at once, even mid-run.",
        inputSchema: z.object({ workspace: Name, room: Room, message: z.string().min(1) }),
      },
      async ({ workspace, room, message }) => {
        const ws = find(workspace);
        await ws.send(await ws.room(room), "user", message);
        return reply(`Sent to #${room}.`);
      },
    );
    server.registerTool(
      "room_close",
      {
        description:
          "Close a room once its work is done and landed: its manager and sessions stop, its work goes to board/room-<n> in the repo, and its sandbox goes. It leaves view; room_read still reads it, and room_send opens it again.",
        inputSchema: z.object({ workspace: Name, room: Room }),
      },
      async ({ workspace, room }) => {
        const ws = find(workspace);
        const found = await ws.room(room);
        const sandbox = await ws.closeRoom(found).then(
          (saved) => (saved ? ` Its work is on board/room-${room} in the repo.` : ""),
          (error: Error) => ` Couldn't finish cleaning up its sandbox: ${error.message}`,
        );
        return reply(`Closed #${room}.${sandbox}`);
      },
    );
    const syncInput = z.object({
      workspace: Name,
      room: Room,
      branch: z.string().min(1).describe("Local branch name"),
    });
    server.registerTool(
      "sandbox_pull",
      {
        description:
          "Commit pending sandbox work, bring it to board/room-<n> in your repo, and create or fast-forward the named local branch. If that branch has commits the room doesn't, it stays: merge board/room-<n> into it yourself. Prints new commits and files. Never changes your checkout.",
        inputSchema: syncInput,
      },
      async ({ workspace, room, branch }) => {
        const ws = find(workspace);
        return reply(await ws.sandboxes.pull(await ws.room(room), branch));
      },
    );
    server.registerTool(
      "sandbox_push",
      {
        description:
          "Commit pending sandbox work and merge the named local branch into the room's sandbox. Conflicts stay there for the manager to resolve. No remote push.",
        inputSchema: syncInput,
      },
      async ({ workspace, room, branch }) => {
        const ws = find(workspace);
        const found = await ws.room(room);
        if (found.closedAt) throw new BoardError(`#${room} is closed. Reopen it with room_send before pushing.`);
        const { commits, conflicts, summary } = await ws.sandboxes.push(found, branch);
        if (!commits) return reply(`#${room} already has ${branch}.`);
        const message = conflicts.length
          ? `Merging local branch ${branch} into #${room} left conflicts in:\n${conflicts.join("\n")}\nResolve the conflicts in the sandbox.`
          : `Merged ${commits} ${commits === 1 ? "commit" : "commits"} from local branch ${branch} into #${room}.\n${summary}`;
        const notice = await ws.send(found, "board", message).then(
          () => "The manager was notified.",
          (error: Error) => `Couldn't notify the manager: ${error.message}`,
        );
        return reply(`${message}\n${notice}`);
      },
    );
    server.registerTool(
      "task_create",
      {
        description: "Create a task; with a room, its manager takes it on.",
        inputSchema: z.object({
          workspace: Name,
          title: z.string().min(1),
          description: z.string().optional(),
          room: Room.optional(),
        }),
      },
      async ({ workspace, ...input }) => reply(taskCard(await find(workspace).createTask(input))),
    );
    server.registerTool(
      "task_update",
      {
        description:
          "Change a task's title, description or status, give it to a room, or take it off its room (room: 0). The rooms it leaves and joins hear of it.",
        inputSchema: z.object({
          workspace: Name,
          task: z.string().describe("t-3"),
          title: z.string().min(1).optional(),
          description: z.string().optional(),
          status: z.string().optional(),
          // 0, not null: some MCP clients drop nulls.
          room: z.number().int().nonnegative().describe("A room's number: 3 for #3; 0 for none").optional(),
        }),
      },
      async ({ workspace, task, room, ...change }) =>
        reply(taskCard(await find(workspace).updateTask(task, { ...change, room: room === 0 ? null : room }))),
    );
    server.registerTool(
      "task_delete",
      {
        description: "Delete a task for good; its room hears of it.",
        inputSchema: z.object({ workspace: Name, task: z.string().describe("t-3") }),
      },
      async ({ workspace, task }) => reply(`Deleted ${(await find(workspace).deleteTask(task)).id}.`),
    );
    return server;
  });
}

function viewAll(workspaces: Map<string, Workspace>): string {
  const lines = [...workspaces.values()].map((ws) => `${ws.config.name}  ${ws.config.cwd}`);
  return lines.join("\n") || "No workspace is open. The developer opens one with `board open` in the repo.";
}

async function viewOne(ws: Workspace): Promise<string> {
  const { rooms, tasks } = await ws.state();
  const closed = new Set(
    ws.config.statuses.filter((s) => s.kind === "completed" || s.kind === "canceled").map((s) => s.name),
  );
  const statuses = await ws.roomStatuses(rooms);
  const roomLines = await Promise.all(
    rooms
      .filter((room) => !room.closedAt)
      .toReversed()
      .map(async (room) => {
        const last = (await ws.messages(room, { limit: 1 }))[0];
        const state = statuses.get(room.id);
        const said = last ? `\n   ${last.from} · ${ago(last.at)}: ${last.text.split("\n")[0]?.slice(0, 160)}` : "";
        return `#${room.id} ${room.title} · ${state}${said}`;
      }),
  );
  const open = tasks.filter((task: Task) => !closed.has(task.status));
  return [
    `${ws.config.name}  ${ws.config.cwd}`,
    "",
    "Rooms:",
    ...(roomLines.length ? roomLines : ["(none)"]),
    "",
    "Open tasks:",
    ...(open.length ? open.map((task) => taskCard(task).split("\n")[0]) : ["(none)"]),
  ].join("\n");
}
