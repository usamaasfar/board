import type { ImageContent } from "@earendil-works/pi-ai";
import { CompactionEntry, type EntryRecord } from "@earendil-works/pi-durable";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { Board } from "../board/board.ts";
import { ago, pageHistory, pageLevel, taskCard } from "../board/format.ts";
import { BoardError, sessionLabel } from "../board/state.ts";
import { imagesOf, type Message, messageOf, sharedImages } from "../transcript.ts";
import type { RoomView, SessionView } from "../types.ts";

const INSTRUCTIONS = `Board is this repository's persistent workspace for coding agents. Hand work to a room: room_create opens one
with its own manager, who runs a team of agents in the room's sandbox (a clone of the repo on branch board/room-<n>)
and answers you in the room. Talk to it with room_send; read its answers with room_read. Rooms keep their history, so a
new session picks up any room where the last one left it: start with view. Tasks track commitments across rooms; pages
hold shared knowledge. Move Git work explicitly with sandbox_push and sandbox_pull.`;

const RoomId = z.number().int().positive().describe("A room's number: 3 for #3");
const Title = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\r\n]+$/, "Use a single-line title");
const Images = z
  .array(z.object({ data: z.string().describe("Base64"), mimeType: z.string().describe("image/png") }))
  .optional()
  .describe("Screenshots, mockups, diagrams");
const Paging = {
  page: z.number().int().positive().optional().describe("1 is the newest page, 2 the one before it"),
  limit: z.number().int().positive().max(50).optional().describe("Items a page"),
};
const Branch = z.string().min(1).describe("A branch of your repository: main, review/login");
const TaskId = z.string().describe("t-3");

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/** The MCP endpoint coding agents use: `/mcp`, stateless, one server per request, every tool on this Board. */
export function mcpHandler(board: () => Board | undefined) {
  return createMcpHandler(() => {
    const server = new McpServer({ name: "board", version: "1" }, { instructions: INSTRUCTIONS });
    const tool = <S extends z.ZodRawShape>(
      name: string,
      description: string,
      shape: S,
      run: (args: z.infer<z.ZodObject<S>>, b: Board) => Promise<string | Content[]>,
    ) =>
      // The schema is built per tool from its shape; the SDK's overloads can't follow that generically.
      server.registerTool(name, { description, inputSchema: z.object(shape) as never }, (async (args: never) => {
        const b = board();
        if (!b)
          return {
            content: [{ type: "text", text: "The Board is starting or stopping. Try again in a moment." }],
            isError: true,
          };
        try {
          const result = await run(args, b);
          return { content: typeof result === "string" ? [{ type: "text", text: result }] : result };
        } catch (error) {
          if (!(error instanceof BoardError)) console.error(error);
          return {
            content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
            isError: true,
          };
        }
      }) as never);

    tool(
      "view",
      "Start here: the Board's open rooms, what each is doing and what needs you, and the outstanding tasks.",
      {},
      async (_, b) => view(b),
    );

    tool(
      "room_create",
      "Open a room with a manager whose first message is yours: the outcome you want, why, what you know, and how you'll judge the result.",
      {
        message: z.string().min(1),
        title: Title.optional().describe("Defaults to the message's first line"),
        images: Images,
      },
      async ({ message, title, images }, b) => {
        const { room, notes } = await b.createRoom(message, toImages(images), title);
        return lines(
          `Opened #${room.id}. Its manager has your message; read its answer with room_read(${room.id}).`,
          notes,
        );
      },
    );
    tool(
      "room_rename",
      "Change a room's title; its number, history and branch stay.",
      { room: RoomId, title: Title },
      async ({ room, title }, b) => {
        await b.renameRoom(room, title);
        return `Renamed #${room} to ${title}.`;
      },
    );
    tool(
      "room_send",
      "Send the room's manager a message: an answer, a change of plan, the next step. It steers the manager's current run, or starts one; followUp waits for the current run's answer instead. A closed room opens again with it. Doesn't wait for the answer: room_read shows it.",
      { room: RoomId, message: z.string().min(1), images: Images, followUp: z.boolean().optional() },
      async ({ room, message, images, followUp }, b) => {
        const sent = await b.sendRoom(room, message, toImages(images), followUp === true);
        const how = sent.reopened
          ? " It reopened the room."
          : sent.working
            ? followUp
              ? " The manager reads it after its current answer."
              : " It joins the manager's current run."
            : "";
        return lines(`Sent to #${room}.${how}`, sent.notes);
      },
    );
    tool(
      "room_read",
      "A room now: what it's doing, whether it waits for your decision, its branch, changes and cost, and the manager's latest answer. Pass page or limit for the history of your exchange with the manager, newest page first.",
      { room: RoomId, ...Paging },
      async ({ room, page, limit }, b) => {
        const found = await b.room(room);
        const header = roomHeader(await b.roomView(found));
        if (page === undefined && limit === undefined) {
          const latest = await b.latestAnswer({ room: found });
          return [{ type: "text", text: header }, ...answerContent(latest, "manager", "your message")];
        }
        const { items, older } = await b.roomMessages(found, page ?? 1, limit ?? 1);
        const messages = items.map((message) => ({ text: messageText(message), content: message.content }));
        return [{ type: "text", text: header }, ...historyContent({ items: messages, older }, page ?? 1, "messages")];
      },
    );
    tool(
      "room_sessions",
      "A room's manager and agent sessions: whether each is working and on what, its model and thinking, how full its context is, and its cost.",
      { room: RoomId },
      async ({ room }, b) => {
        const found = await b.room(room);
        const sessions = await b.sessionViews(found);
        return [`#${room} ${found.title}`, ...sessions.map(sessionLine)].join("\n");
      },
    );
    tool(
      "room_session_read",
      "One session now: what it's doing and its latest answer. session is manager or a session's number. Pass page or limit for its record, newest page first: the messages it got, its answers, its tool calls and their results.",
      { room: RoomId, session: z.union([z.literal("manager"), z.number().int().positive()]), ...Paging },
      async ({ room, session, page, limit }, b) => {
        const who = await b.who(room, session);
        const name = who.session ? sessionLabel(who.session) : "manager";
        const view = (await b.sessionViews(who.room)).find((known) => known.key === session);
        const header = `#${room} ${view ? sessionLine(view) : name}`;
        if (page === undefined && limit === undefined)
          return [
            { type: "text", text: header },
            ...answerContent(await b.latestAnswer(who), name, "its latest message"),
          ];
        const conversation = who.session?.conversation ?? who.room.conversation;
        const history = await b.history(conversation, page ?? 1, limit ?? 1, (entry) => {
          const text = entryText(name, entry);
          return text === undefined ? undefined : { text, content: imagesOf(entry) };
        });
        return [{ type: "text", text: header }, ...historyContent(history, page ?? 1, "entries")];
      },
    );
    tool(
      "room_stop",
      "Stop a room's work now: its manager's run, its sessions and the answers on their way. The room stays open, with its history and sandbox; your next message starts fresh work.",
      { room: RoomId },
      async ({ room }, b) => {
        const stopped = await b.stopRoom(room);
        if (!stopped) return `Nothing runs in #${room}.`;
        return stopped === "stopped"
          ? `Stopped #${room}.`
          : `#${room} is stopping; room_sessions shows when it's idle.`;
      },
    );
    tool(
      "room_continue",
      "Let the manager carry on from where its last run ended without an answer (an error, a stop, a restart), without a new message. room_read shows what it does.",
      { room: RoomId },
      async ({ room }, b) => {
        return (await b.continueRoom(room)) === "answered"
          ? `#${room}'s manager has nothing to continue: its last run ended with an answer. room_send gives it the next step.`
          : `#${room}'s manager continues. Read its answer with room_read.`;
      },
    );
    tool(
      "room_close",
      "Close a room once its work has landed or been dropped: its manager and sessions stop, its work is saved on board/room-<n> in your repo, and its sandbox goes. Its history stays; room_reopen or room_send opens it again.",
      { room: RoomId },
      async ({ room }, b) =>
        (await b.closeRoom(room))
          ? `Closing #${room}: its work is being saved on board/room-${room} and its sandbox removed. room_read shows when that's done.`
          : `#${room} is already closed.`,
    );
    tool(
      "room_reopen",
      "Return a closed room to the open rooms, with its history, without sending anything.",
      { room: RoomId },
      async ({ room }, b) => ((await b.reopenRoom(room)) ? `Reopened #${room}.` : `#${room} is open.`),
    );

    tool(
      "task_list",
      "The Board's tasks, or those in one status.",
      { status: z.string().optional() },
      async ({ status }, b) => {
        const tasks = await b.tasks(status);
        const statuses = b.config.statuses.map((s) => s.name).join(", ");
        return [
          ...tasks.map((task) => taskCard(task).split("\n")[0]),
          tasks.length ? "" : "No tasks.",
          `Statuses: ${statuses}.`,
        ]
          .filter(Boolean)
          .join("\n");
      },
    );
    tool("task_read", "A task in full.", { task: TaskId }, async ({ task }, b) => {
      const found = await b.task(task);
      return `${taskCard(found)}\n\nCreated ${ago(found.createdAt)}, updated ${ago(found.updatedAt)}.`;
    });
    tool(
      "task_create",
      "Track a commitment. It starts in the first status; mention its id to the rooms that work on it.",
      { title: z.string().min(1), description: z.string().optional() },
      async ({ title, description }, b) => taskCard(await b.createTask(title, description)),
    );
    tool(
      "task_update",
      "Change a task's title, description or status.",
      {
        task: TaskId,
        title: z.string().min(1).optional(),
        description: z.string().optional(),
        status: z.string().optional(),
      },
      async ({ task, ...change }, b) => taskCard(await b.updateTask(task, change)),
    );
    tool(
      "task_delete",
      "Delete a task.",
      { task: TaskId },
      async ({ task }, b) => `Deleted ${(await b.deleteTask(task)).id}.`,
    );

    tool(
      "page_list",
      "The pages one level under a path (the top by default), with how many are below each.",
      { path: z.string().optional() },
      async ({ path }, b) => pageLevel(await b.pages.list(), path),
    );
    tool(
      "page_read",
      "A page's latest version, or an earlier one from page_history.",
      { path: z.string(), version: z.number().int().positive().optional() },
      async ({ path, version }, b) => {
        const page = await b.pages.read(path, version);
        const latest = page.version === page.latest ? "latest" : `latest is ${page.latest}`;
        return `${path}  version ${page.version} (${latest}), by ${page.by}, ${ago(page.at)}\n\n${page.text}`;
      },
    );
    tool(
      "page_write",
      "Create a page or replace its text. Pass the version you read to write only if nobody changed it since.",
      { path: z.string(), content: z.string(), version: z.number().int().positive().optional() },
      async ({ path, content, version }, b) => {
        const page = await b.pages.write("coding agent", path, content, version);
        return `Saved ${page.path}, version ${page.version}.`;
      },
    );
    tool(
      "page_delete",
      "Delete a page: it leaves listings and search, its history stays, and writing its path again continues it.",
      { path: z.string() },
      async ({ path }, b) => `Deleted ${(await b.pages.delete("coding agent", path)).path}.`,
    );
    tool(
      "page_history",
      "A page's versions, newest first: who wrote each and when.",
      { path: z.string() },
      async ({ path }, b) => pageHistory(path, await b.pages.history(path)),
    );
    tool(
      "page_search",
      "Pages where every word of the query is in the path, title or text.",
      { query: z.string().min(1) },
      async ({ query }, b) =>
        (await b.pages.search(query)).map((page) => `${page.path}  ${page.title}`).join("\n") || "No page matches.",
    );

    tool(
      "sandbox_pull",
      "Merge a branch of your repository into the room's sandbox, its pending work committed first. Conflicts stay there for its manager to resolve. Reports in the room.",
      { room: RoomId, branch: Branch },
      async ({ room, branch }, b) =>
        (await b.transfer(room, "pull", branch)) ??
        `Pulling ${branch} into #${room}: still under way. room_read shows the result.`,
    );
    tool(
      "sandbox_push",
      "Put the room's work on a branch of your repository, its pending work committed first: creates the branch or fast-forwards it. Never changes your checkout. Reports in the room.",
      { room: RoomId, branch: Branch },
      async ({ room, branch }, b) =>
        (await b.transfer(room, "push", branch)) ??
        `Pushing #${room} to ${branch}: still under way. room_read shows the result.`,
    );
    return server;
  });
}

/** The Board at a glance, for an agent that's new to it. */
async function view(b: Board): Promise<string> {
  const { name, cwd, statuses } = b.config;
  const overview = await b.overview();
  const open = overview.rooms.filter((room) => room.closedAt === undefined).toReversed();
  const closed = overview.rooms.filter((room) => room.closedAt !== undefined).toReversed();
  const roomLines = await Promise.all(
    open.map(async (room) => {
      const { answer, newer, failed } = await b.latestAnswer({ room: await b.room(room.id) });
      const said = failed
        ? `\n   its last run ended without an answer: ${failed}`
        : answer
          ? `\n   ${newer ? "previous answer" : "answer"}, ${ago(answer.at)}: ${answer.text.split("\n")[0]?.slice(0, 160)}`
          : "";
      return `${roomHeader(room).split("\n")[0]}${said}`;
    }),
  );
  const done = new Set(statuses.filter((s) => s.kind === "completed" || s.kind === "canceled").map((s) => s.name));
  const outstanding = overview.tasks.filter((task) => !done.has(task.status));
  return [
    `${name}  ${cwd}`,
    "",
    "Open rooms:",
    ...(roomLines.length ? roomLines : ["(none) room_create opens one."]),
    ...(closed.length
      ? [
          "",
          `Closed: ${closed
            .slice(0, 10)
            .map((room) => `#${room.id} ${room.title}`)
            .join(", ")}${closed.length > 10 ? `, and ${closed.length - 10} more` : ""}`,
        ]
      : []),
    "",
    "Outstanding tasks:",
    ...(outstanding.length ? outstanding.map((task) => taskCard(task).split("\n")[0]) : ["(none)"]),
  ].join("\n");
}

/** `#3 Title · open · working · waiting for you`, then its branch, sandbox, changes, cost and what's under way. */
function roomHeader(room: RoomView): string {
  const state = [
    `#${room.id} ${room.title}`,
    room.closedAt === undefined ? "open" : `closed ${ago(room.closedAt)}`,
    room.working
      ? `working (${room.sessions
          .filter((s) => s.working)
          .map(label)
          .join(", ")})`
      : "idle",
    ...(room.waiting ? ["waiting for your decision"] : []),
  ].join(" · ");
  const diff = room.diff
    ? room.diff.files.length
      ? `+${room.diff.added} −${room.diff.removed} in ${room.diff.files.length} files`
      : "no changes"
    : "no work yet";
  const work = [room.branch, `sandbox ${room.sandbox}`, diff, cost(room.cost)].join(" · ");
  const under = room.operations.length ? `\nUnder way: ${room.operations.join(", ")}` : "";
  return `${state}\n${work}${under}`;
}

/** The latest answer, said as what it is: current, previous to newer work, or missing. */
function answerContent(latest: Awaited<ReturnType<Board["latestAnswer"]>>, from: string, input: string): Content[] {
  const { answer, newer, failed } = latest;
  const notes = [
    ...(failed ? [`Its last run ended without an answer: ${failed}`] : []),
    ...(newer && answer ? [`It hasn't answered ${input} yet; this answers an earlier one.`] : []),
  ];
  if (!answer) return [{ type: "text", text: [...notes, `No answer from ${from} yet.`].join("\n") }];
  const head = `${newer ? "Previous answer" : "Latest answer"} from ${from}, ${ago(answer.at)}:`;
  return [{ type: "text", text: [...notes, head, answer.text].join("\n\n") }, ...answer.content];
}

/** One page of history, oldest first, each item followed by its images, then whether there's more before it. */
function historyContent(
  history: { items: { text: string; content: ImageContent[] }[]; older: boolean },
  page: number,
  what: string,
) {
  if (!history.items.length) return [{ type: "text" as const, text: `No ${what} on page ${page}.` }];
  const items = history.items.flatMap((item): Content[] => [{ type: "text", text: item.text }, ...item.content]);
  const end = history.older ? `Older ${what}: page ${page + 1}.` : `No older ${what}.`;
  return [...items, { type: "text" as const, text: end }];
}

function messageText(message: Message): string {
  const images = message.images ? `  [${message.images} image${message.images === 1 ? "" : "s"}]` : "";
  return `── ${message.from} · ${new Date(message.at).toLocaleString()}${images}\n${message.text}`;
}

const label = (session: SessionView) => (session.key === "manager" ? "manager" : `#${session.key} ${session.agent}`);

function sessionLine(session: SessionView): string {
  const facts = [
    session.working ? `working: ${session.doing}` : "idle",
    session.model && `${session.model} (${session.thinking ?? "default"})`,
    `context ${session.context === undefined ? "unknown" : `${Math.round(session.context * 100)}%`}`,
    cost(session.cost),
  ].filter(Boolean);
  const brief = session.brief ? `\n   brief, ${ago(session.brief.at)}: ${session.brief.text}` : "";
  return `${label(session)}  ${facts.join(" · ")}${brief}`;
}

const cost = (dollars: number | undefined) => (dollars === undefined ? "cost unknown" : `$${dollars.toFixed(2)}`);

/** An entry of a session's record as text, or nothing to show: never thinking; tool output cut short. */
function entryText(answerer: string, entry: EntryRecord): string | undefined {
  if (CompactionEntry.is(entry)) return "── its context was compacted";
  const message = entry.model?.[0];
  if (message?.role === "assistant") {
    const said = message.content.flatMap((part) =>
      part.type === "text" && part.text.trim() ? [part.text.trim()] : [],
    );
    const calls = message.content.flatMap((part) =>
      part.type === "toolCall" ? [`→ ${part.name} ${clip(JSON.stringify(part.arguments), 500)}`] : [],
    );
    if (message.stopReason === "error" || message.stopReason === "aborted")
      said.push(`(${message.errorMessage ?? message.stopReason})`);
    if (!said.length && !calls.length) return undefined;
    return `── ${answerer}\n${[...said, ...calls].join("\n")}`;
  }
  if (message?.role === "toolResult") {
    const out = message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    const shared = sharedImages(entry).length ? ", shared" : "";
    return `── ${message.toolName} result${message.isError ? ", failed" : ""}${shared}\n${clip(out, 2000)}`;
  }
  const input = messageOf(entry, answerer);
  return input && messageText(input);
}

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}… (${text.length} chars)` : text;

const toImages = (images: { data: string; mimeType: string }[] | undefined): ImageContent[] =>
  (images ?? []).map(({ data, mimeType }) => ({ type: "image", data, mimeType }));

const lines = (first: string, notes: string[]) => [first, ...notes].join("\n");
