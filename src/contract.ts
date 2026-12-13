/**
 * The API between the server and its local clients: the `board` CLI and the TUI. Coding agents use MCP instead.
 * Live state follows Pi Durable: a watch yields the current value whenever it changes.
 */
import type { ConversationView } from "@earendil-works/pi-durable";
import { asyncIteratorObject, oc, type RouterContractClient, type } from "@orpc/contract";
import * as z from "zod";
import type { Board, SandboxPath } from "./types.ts";

export type { ConversationView };

/** A workspace this machine knows: its name, its `board.yaml`, and whether the server runs it. */
export interface WorkspaceInfo {
  name: string;
  file: string;
  open: boolean;
}

const workspace = z.object({ workspace: z.string() });
const View = type<ConversationView>();

export const contract = {
  list: oc.output(type<WorkspaceInfo[]>()),
  /** Opens the workspace of a checked `board.yaml`; its sign-ins are done. Returns its name. */
  open: oc.input(z.object({ file: z.string() })).output(z.string()),
  /** Stops a workspace: its runs pause until it opens again. */
  stop: oc.input(workspace).output(z.void()),
  /** A workspace now, then after every change. */
  board: oc.input(workspace).output(asyncIteratorObject(type<Board>())),
  /** A room's manager (`manager-3`) or a session (`engineer-1`), now and after every change. */
  session: oc.input(workspace.extend({ id: z.string() })).output(asyncIteratorObject(View)),
  /** A page's text now, then after every edit. */
  page: oc.input(workspace.extend({ path: z.string() })).output(asyncIteratorObject(z.string())),
  /** A folder or file in a room's sandbox (`src/auth`; the top by default) now, then after every change. */
  sandbox: oc
    .input(workspace.extend({ room: z.number(), path: z.string().default("") }))
    .output(asyncIteratorObject(type<SandboxPath>())),
  /** One file's changes in a room's work against the branch it opened from, as `git diff` shows them, now and after every change. */
  patch: oc.input(workspace.extend({ room: z.number(), path: z.string() })).output(asyncIteratorObject(z.string())),
};

export type Client = RouterContractClient<typeof contract>;
