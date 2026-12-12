/**
 * The API between the server and its local clients: the `board` CLI and the TUI. Coding agents use MCP instead.
 * Live state follows Pi Durable: a watch yields the current value whenever it changes.
 */
import type { ConversationView } from "@earendil-works/pi-durable";
import { asyncIteratorObject, oc, type RouterContractClient, type } from "@orpc/contract";
import * as z from "zod";
import type { Snapshot } from "./types.ts";

export type { ConversationView, Snapshot };

/** A workspace this machine knows: its name, its `board.yaml`, and whether the server runs it. */
export interface WorkspaceInfo {
  name: string;
  file: string;
  open: boolean;
}

const name = z.object({ name: z.string() });

export const contract = {
  list: oc.output(type<WorkspaceInfo[]>()),
  /** Opens the workspace of a checked `board.yaml`; its sign-ins are done. Returns its name. */
  open: oc.input(z.object({ file: z.string() })).output(z.string()),
  /** Stops a workspace: its runs pause until it opens again. */
  stop: oc.input(name).output(z.void()),
  /** A workspace now, then after every change. */
  watch: oc.input(name).output(asyncIteratorObject(type<Snapshot>())),
  /** A conversation of a workspace now, then after every change: a room's, a session's or a page's. */
  conversation: oc
    .input(z.object({ name: z.string(), id: z.number() }))
    .output(asyncIteratorObject(type<ConversationView>())),
};

export type Client = RouterContractClient<typeof contract>;
