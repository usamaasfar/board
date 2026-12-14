import type { ImageContent } from "@earendil-works/pi-ai";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { ago } from "../../board/format.ts";
import type { HistoryPage, Latest, RecordItem } from "../../board/rooms/history.ts";
import { sessionLabel } from "../../board/state.ts";
import type { RoomView, SessionView } from "../../shared/overview.ts";
import type { Message } from "../../shared/transcript.ts";
import type { Answer, Content } from "../server.ts";

export const RoomId = z.number().int().positive().describe("A room's number: 3 for #3");

const Paging = {
  page: z.number().int().positive().optional().describe("1 is the newest page, 2 the one before it"),
  limit: z.number().int().positive().max(50).optional().describe("Items a page"),
};

/** Reading rooms: one now with its manager's latest answer or its exchange, and its manager's and sessions' work. */
export function roomReadTools(server: McpServer, answer: Answer) {
  server.registerTool(
    "room_read",
    {
      description:
        "A room now: what it's doing, whether it waits for your decision, its branch, changes and cost, and the manager's latest answer. Pass page or limit for the history of your exchange with the manager, newest page first. Input times show delivery; notices show creation time.",
      inputSchema: z.object({ room: RoomId, ...Paging }),
    },
    ({ room, page, limit }) =>
      answer(async ({ rooms, overview, history }) => {
        const found = await rooms.get(room);
        const header = roomHeader(await overview.room(found));
        if (page === undefined && limit === undefined)
          return [text(header), ...answerContent(await history.latest({ room: found }), "manager")];
        const exchange = await history.exchange(found, page ?? 1, limit ?? 1);
        const items = exchange.items.map((message) => ({
          text: messageText(message, message.images),
          images: message.images,
        }));
        return [text(header), ...pageContent({ items, older: exchange.older }, page ?? 1, "messages")];
      }),
  );
  server.registerTool(
    "room_sessions",
    {
      description:
        "A room's manager and worker sessions: whether each is working and on what, its model and thinking, how full its context is, and its cost.",
      inputSchema: z.object({ room: RoomId }),
    },
    ({ room }) =>
      answer(async ({ rooms, overview }) => {
        const found = await rooms.get(room);
        return [`#${room} ${found.title}`, ...(await overview.sessions(found)).map(sessionLine)].join("\n");
      }),
  );
  server.registerTool(
    "room_session_read",
    {
      description:
        "One session now: what it's doing and its latest answer. session is manager or a session's number. Pass page or limit for its record, newest page first: the messages it got, its answers, its tool calls and their results.",
      inputSchema: z.object({
        room: RoomId,
        session: z.union([z.literal("manager"), z.number().int().positive()]),
        ...Paging,
      }),
    },
    ({ room, session, page, limit }) =>
      answer(async ({ rooms, overview, history }) => {
        const who = await rooms.who(room, session);
        const name = who.session ? sessionLabel(who.session) : "manager";
        const view = (await overview.sessions(who.room)).find((known) => known.key === session);
        const header = `#${room} ${view ? sessionLine(view) : name}`;
        if (page === undefined && limit === undefined)
          return [text(header), ...answerContent(await history.latest(who), name)];
        const record = await history.record(who, page ?? 1, limit ?? 1);
        const items = record.items.map((item) => ({ text: recordText(item, name), images: imagesOf(item) }));
        return [text(header), ...pageContent({ items, older: record.older }, page ?? 1, "entries")];
      }),
  );
}

/** A room on one line: `#3 Title · open · working (manager, #1 engineer) · waiting for your decision`. */
export function roomLine(room: RoomView): string {
  const working = room.sessions.filter((session) => session.working).map(label);
  return [
    `#${room.id} ${room.title}`,
    room.closedAt === undefined ? "open" : `closed ${ago(room.closedAt)}`,
    working.length ? `working (${working.join(", ")})` : "idle",
    ...(room.waiting ? ["waiting for your decision"] : []),
  ].join(" · ");
}

/** The latest answer in one line: when it came, and its first line; or why there's none. */
export function answerLine({ answer, newer, failed }: Latest): string | undefined {
  if (failed) return `its last run ended without an answer: ${failed}`;
  if (!answer) return undefined;
  return `${newer ? "previous answer" : "answer"}, ${ago(answer.at)}: ${answer.text.split("\n")[0]?.slice(0, 160)}`;
}

/** The room's line, then its branch, sandbox, changes and cost, and the Git work under way. */
function roomHeader(room: RoomView): string {
  const diff = room.diff
    ? room.diff.files.length
      ? `+${room.diff.added} −${room.diff.removed} in ${room.diff.files.length} files`
      : "no changes"
    : "no work yet";
  const work = [room.branch, `sandbox ${room.sandbox}`, diff, cost(room.cost)].join(" · ");
  const under = room.operations.length ? `\nUnder way: ${room.operations.join(", ")}` : "";
  return `${roomLine(room)}\n${work}${under}`;
}

/** The latest answer, said as what it is: current, previous to newer work, or missing. */
function answerContent({ answer, newer, failed }: Latest, from: string): Content[] {
  const notes = [
    ...(failed ? [`Its last run ended without an answer: ${failed}`] : []),
    ...(newer && answer ? ["This answers an earlier input; a newer one has not been answered yet."] : []),
  ];
  if (!answer) return [text([...notes, `No answer from ${from} yet.`].join("\n"))];
  const head = `${newer ? "Previous answer" : "Latest answer"} from ${from}, ${ago(answer.at)}:`;
  return [text([...notes, head, answer.text].join("\n\n")), ...answer.images];
}

/** One page of history, oldest first, each item followed by its images, then whether there's more before it. */
function pageContent(
  page: HistoryPage<{ text: string; images: ImageContent[] }>,
  number: number,
  what: string,
): Content[] {
  if (!page.items.length) return [text(`No ${what} on page ${number}.`)];
  const items = page.items.flatMap((item) => [text(item.text), ...item.images]);
  return [...items, text(page.older ? `Older ${what}: page ${number + 1}.` : `No older ${what}.`)];
}

function messageText(message: Message, images: readonly ImageContent[]): string {
  const count = images.length ? `  [${images.length} image${images.length === 1 ? "" : "s"}]` : "";
  const time = new Date(message.at).toLocaleString();
  return `── ${message.from} · ${message.notice ? `created ${time}` : time}${count}\n${message.text}`;
}

/** An item of a session's record as text: tool arguments and output cut short. */
function recordText(item: RecordItem, answerer: string): string {
  switch (item.kind) {
    case "message":
      return messageText(item.message, item.images);
    case "turn": {
      const failure = item.failure === undefined ? [] : [`(${item.failure})`];
      const calls = item.calls.map((call) => `→ ${call.name} ${clip(JSON.stringify(call.arguments), 500)}`);
      return `── ${answerer}\n${[...item.text, ...failure, ...calls].join("\n")}`;
    }
    case "result":
      return `── ${item.tool} result${item.failed ? ", failed" : ""}${item.shared ? ", shared" : ""}\n${clip(item.output, 2000)}`;
    case "compaction":
      return "── its context was compacted";
  }
}

const imagesOf = (item: RecordItem) => (item.kind === "message" || item.kind === "result" ? item.images : []);

const label = (session: SessionView) => (session.key === "manager" ? "manager" : `#${session.key} ${session.worker}`);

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

const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max)}… (${value.length} chars)` : value;

const text = (value: string) => ({ type: "text" as const, text: value });
