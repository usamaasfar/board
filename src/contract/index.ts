/**
 * The interface between the board server and its clients: the `board` CLI and the TUI.
 * The server implements it; clients import nothing else from the server.
 *
 * Live state follows Pi Durable: a watch yields the current value whenever it changes.
 */
import type { ConversationView } from "@earendil-works/pi-durable";
import { asyncIteratorObject, oc, type RouterContractClient, type } from "@orpc/contract";
import * as z from "zod";

export const Thinking = z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

/** A hire, from `board.yaml`. */
export const Agent = z.object({
  name: z.string(),
  role: z.string(),
  /** `provider/model`: `anthropic/claude-opus-5-5`. */
  model: z.string(),
  thinking: Thinking,
  /** Written inline, or the paths of pages, put in its prompt in order and read again on every request. */
  instructions: z.union([z.string(), z.array(z.string())]),
  /** Skills it can load, by name: the pages under `skills/` (`react` is `skills/react`). */
  skills: z.array(z.string()),
  /** Where it may write pages, by path (`design`, `*`): each covers the pages under it. Every agent reads every page. */
  pages: z.record(z.string(), z.literal("write")),
  /** MCP servers its sessions get the tools of, by name. */
  mcp: z.array(z.string()),
});
export type Agent = z.infer<typeof Agent>;

/** A sandbox template, from `board.yaml`: what each sandbox made from it runs. */
export const Template = z.object({
  name: z.string(),
  /** An OCI image: `node:24`. */
  image: z.string(),
  /** Runs once in the repo clone when a sandbox is made, before any session starts. */
  setup: z.string().optional(),
  cpus: z.number(),
  /** MiB. */
  memory: z.number(),
  /** MiB. */
  disk: z.number(),
});
export type Template = z.infer<typeof Template>;

/** What a status means to the board: its glyph and color, and whether its tasks are open or closed. */
export const StatusKind = z.enum(["backlog", "todo", "working", "completed", "canceled"]);
export type StatusKind = z.infer<typeof StatusKind>;

/** A task status, from `board.yaml`. */
export const Status = z.object({ name: z.string(), description: z.string(), kind: StatusKind });
export type Status = z.infer<typeof Status>;

/** A task label, from `board.yaml`. */
export const Label = z.object({ name: z.string(), description: z.string() });
export type Label = z.infer<typeof Label>;

export const Task = z.object({
  /** `t-<n>`, board-wide: `t-1`. Numbers are never reused. */
  id: z.string(),
  title: z.string(),
  description: z.string(),
  status: z.string(),
  /** Names, kept even when a label is removed from `board.yaml`. */
  labels: z.array(z.string()),
  /** The sessions on it, in order (`engineer-3`), as the manager set them. */
  assignees: z.array(z.string()),
  /** Epoch ms. */
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Task = z.infer<typeof Task>;

/** A running instance of an agent, in a sandbox: one Pi Durable conversation. */
export const Session = z.object({
  /**
   * The sandbox, then the agent and its number there: `sb-8/engineer-3`. The manager is `sb-8/manager`. Older
   * sessions have board-wide numbers: `engineer-3`.
   */
  id: z.string(),
  agent: z.string(),
  conversation: z.number(),
  /** The sandbox it works in, for good, with the coding tools. Only sessions from before sandboxes have none. */
  sandbox: z.string().optional(),
  /** Epoch ms. */
  startedAt: z.number(),
});
export type Session = z.infer<typeof Session>;

/** What a session is called in its sandbox: `engineer-3` for `sb-8/engineer-3`. */
export const sessionName = (id: string) => id.slice(id.indexOf("/") + 1);

/**
 * One piece of the developer's work, shown as `#4`: a microVM with its own clone of the repo on its own branch, its
 * manager, and the agents the manager brings in.
 */
export const Sandbox = z.object({
  /** `sb-4`. Numbers are never reused. */
  id: z.string(),
  /** The first line of the developer's first message. */
  title: z.string(),
  /** The template it was made from. */
  template: z.string(),
  /** `board/sb-4`. */
  branch: z.string(),
  /** Absolute: the clone on the host, mounted at the same path in the VM, where its sessions work. */
  path: z.string(),
  /** The commit it started from. */
  base: z.string(),
  /** Epoch ms. */
  createdAt: z.number(),
  /** When the developer last read its manager's answer, in epoch ms. */
  readAt: z.number().optional(),
});
export type Sandbox = z.infer<typeof Sandbox>;

/** A markdown page, like Notion's: a Pi Durable conversation without a model, whose entries are its versions. */
export const Page = z.object({
  /** Lowercase segments joined by `/`: `design/product`. A page holds the pages under its path. */
  path: z.string(),
  /** Its first `# ` heading, else the last segment of its path. */
  title: z.string(),
  /** The `name` in its frontmatter: a skill's, which must match its path. */
  name: z.string().optional(),
  /** The `description` in its frontmatter: when to load a skill. */
  description: z.string().optional(),
  conversation: z.number(),
  /** A session id. */
  createdBy: z.string(),
  editedBy: z.string(),
  /** Epoch ms. */
  createdAt: z.number(),
  editedAt: z.number(),
});
export type Page = z.infer<typeof Page>;

export const Board = z.object({
  name: z.string(),
  /** Absolute: the repository agents work on. */
  cwd: z.string(),
  statuses: z.array(Status),
  labels: z.array(Label),
  agents: z.array(Agent),
  templates: z.array(Template),
  tasks: z.array(Task),
  sessions: z.array(Session),
  sandboxes: z.array(Sandbox),
  pages: z.array(Page),
  /** Ids of the sessions working on a run. */
  busy: z.array(z.string()),
  /** The sandboxes whose manager answered and the developer hasn't read, by id: since when, epoch ms. */
  waiting: z.record(z.string(), z.number()),
  /** Ids of the sandboxes whose VM runs. */
  runningSandboxes: z.array(z.string()),
});
export type Board = z.infer<typeof Board>;

/** Pi Durable's view of a conversation: its newest entries and live documents. Passed through as is. */
const View = type<ConversationView>();

export type { ConversationView };

const id = z.object({ id: z.string() });

export const contract = {
  /** The board now, then again after every change. */
  board: oc.output(asyncIteratorObject(Board)),
  /** Reads `board.yaml` again and uses it from now on; any problem leaves the board as it was. */
  reload: oc.output(z.object({ name: z.string() })),

  session: {
    /** A session's conversation now, then again after every change. */
    watch: oc.input(id).output(asyncIteratorObject(View)),
  },

  page: {
    /** A page's text now, then again after every edit. */
    watch: oc.input(z.object({ path: z.string() })).output(asyncIteratorObject(z.string())),
  },

  sandbox: {
    /** A new sandbox from the first template, its manager working on `text`, the developer's first message. */
    create: oc.input(z.object({ text: z.string().min(1) })).output(Sandbox),
    /** The developer's message to the sandbox's manager: it steers a run under way, or starts one. */
    send: oc.input(z.object({ id: z.string(), text: z.string().min(1) })).output(z.void()),
    /** The developer has read its manager's answer: it leaves the inbox until the next one. */
    read: oc.input(id).output(z.void()),
    /** Settles it: stops its sessions and deletes the VM and the clone. Refuses work its branch doesn't have. */
    delete: oc.input(id).output(z.void()),
  },
};

export type BoardClient = RouterContractClient<typeof contract>;
