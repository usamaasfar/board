import type { Context } from "@earendil-works/chord/context";
import {
  type ConversationId,
  configure,
  defineDoc,
  type Harness,
  LiveDoc,
  type TaskId,
  type ToolExecutionApi,
} from "@earendil-works/pi-durable";
import type { Worker } from "../../config/schema.ts";
import { splitModel } from "../../integrations/models.ts";
import { toolCalls } from "../../shared/transcript.ts";
import {
  defaultExtensionSelection,
  reconcileExtensionSelection,
  roleExtensionSelection,
} from "../extensions/selection.ts";
import { shareSandbox } from "../sandbox/env.ts";
import { Anchor, Reporter, type WorkerRef } from "./reporter.ts";

/** The first line of the manager's latest message to a worker, and when it was sent. */
type Brief = { text: string; at: number };

const briefOf = (text: string): Brief => ({ text: text.trim().split("\n")[0] ?? "", at: Date.now() });

/** A manager's workers in the order it created them, each with the tool call that made it: a rerun finds its worker. */
const Workers = defineDoc<{ workers: (WorkerRef & { call: TaskId; brief?: Brief })[] }>({
  kind: "board.workers",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ workers: [] }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
});

/**
 * Creates a worker and sends it `brief`, in one commit. Its answer comes to the calling manager as input. Its role is
 * resolved from `roles` inside the commit, so a worker started across a reload gets the role's current config.
 * Returns its id, numbered within the room: `1-tester`, `2-coder`.
 */
export async function createWorker(
  api: ToolExecutionApi,
  roleName: string,
  roles: () => readonly Worker[],
  brief: string,
  context: Context,
): Promise<string> {
  return api.commit(async (tx) => {
    const { workers } = await tx.doc(Workers, api.conversationId);
    const existing = workers.find(({ call }) => call === api.taskId);
    if (existing) return existing.id;

    const role = roles().find(({ name }) => name === roleName);
    if (!role) throw new Error(`No worker role "${roleName}".`);

    const id = `${workers.length + 1}-${role.name}`;
    const anchor = await tx.createTask(Anchor, null, background(api.conversationId));
    const conversation = await tx.createConversation({ ownership: { kind: "task", taskId: anchor } });
    const [provider, modelId] = splitModel(role.model);
    await configure(tx, conversation.id, {
      model: { provider, modelId },
      thinkingLevel: role.thinking,
      // Replaces the selection copied from the manager, so a worker has no manager tools.
      extensions: roleExtensionSelection(role),
    });
    const worker = { id, conversationId: conversation.id };
    await shareSandbox(tx, api.conversationId, conversation.id);
    workers.push({ ...worker, call: api.taskId, brief: briefOf(brief) });
    await tx.createTask(Reporter, { worker, text: brief }, background(api.conversationId));
    return id;
  }, context);
}

/** Sends a message to one of the manager's workers. Its answer comes to the manager as input. */
export async function sendWorker(api: ToolExecutionApi, id: string, text: string, context: Context): Promise<void> {
  const worker = await findWorker(api, api.conversationId, id, context);
  await api.commit(async (tx) => {
    const stored = (await tx.doc(Workers, api.conversationId)).workers.find((known) => known.id === id);
    if (stored) stored.brief = briefOf(text);
    await tx.createTask(Reporter, { worker, text }, background(api.conversationId));
  }, context);
}

/** What a working conversation is doing now: the tool call it runs (`bash  bun test`) or `thinking…`, and when it began. */
export async function activity(
  reader: Pick<Harness, "snapshot" | "conversation" | "getTask">,
  conversation: ConversationId,
  context: Context,
  hidePageArguments = false,
): Promise<{ doing: string; since?: number }> {
  const live = await reader.snapshot(LiveDoc, conversation, context);
  const running = live?.tools?.find((slot) => slot.status !== "done");
  const taskId = running?.taskId ?? live?.run?.taskId;
  const since = taskId === undefined ? undefined : (await reader.getTask(taskId, context))?.startedAt;
  if (!running) return { doing: "thinking…", ...(since !== undefined && { since }) };
  if (hidePageArguments && ["page_list", "page_search", "page_read", "page_write"].includes(running.name))
    return { doing: running.name, ...(since !== undefined && { since }) };
  // Its call is in the answer before the round's results.
  const { items } = (await (await reader.conversation(conversation, context))?.entries({}, 20, undefined, context)) ?? {
    items: [],
  };
  const doing = items.flatMap(toolCalls).find((call) => call.id === running.callId)?.line ?? running.name;
  return { doing, ...(since !== undefined && { since }) };
}

/**
 * Updates each worker conversation the manager recorded to the extension selection its role has now: one commit
 * where it differs. A worker whose role is gone keeps running with the host default selection.
 */
export async function reconcileWorkers(
  harness: Harness,
  manager: ConversationId,
  roles: readonly Worker[],
  context: Context,
): Promise<void> {
  const doc = await harness.snapshot(Workers, manager, context);
  for (const worker of doc?.workers ?? []) {
    // Worker ids are `${number}-${role.name}`.
    const name = worker.id.slice(worker.id.indexOf("-") + 1);
    const role = roles.find((candidate) => candidate.name === name);
    await reconcileExtensionSelection(
      harness,
      worker.conversationId,
      role ? roleExtensionSelection(role) : defaultExtensionSelection(),
      context,
    );
  }
}

/** A manager's workers, in the order it created them. */
export async function listWorkers(reader: Pick<Harness, "snapshot">, manager: ConversationId, context: Context) {
  const doc = await reader.snapshot(Workers, manager, context);
  return Promise.all(
    (doc?.workers ?? []).map(async (worker) => ({
      id: worker.id,
      conversationId: worker.conversationId,
      ...(worker.brief && { brief: worker.brief }),
      working: await isWorking(reader, worker, context),
    })),
  );
}

/** Aborts a worker's current work. It stays in the room, and takes new messages. */
export async function stopWorker(api: ToolExecutionApi, id: string, context: Context): Promise<void> {
  const worker = await findWorker(api, api.conversationId, id, context);
  const conversation = await api.conversation(worker.conversationId, context);
  await conversation?.abort(context);
}

/** How a manager's workers' tasks are owned: by its conversation, outside its own run. */
function background(manager: ConversationId) {
  return { ownership: { kind: "conversation" }, conversationId: manager, background: true } as const;
}

/** One of a manager's workers, by id. */
export async function findWorker(
  reader: Pick<Harness, "snapshot">,
  manager: ConversationId,
  id: string,
  context: Context,
): Promise<WorkerRef> {
  const doc = await reader.snapshot(Workers, manager, context);
  const worker = doc?.workers.find((known) => known.id === id);
  if (!worker) throw new Error(`No worker "${id}".`);
  return worker;
}

/** Whether the worker has a run: from an input until its final answer. */
async function isWorking(reader: Pick<Harness, "snapshot">, worker: WorkerRef, context: Context): Promise<boolean> {
  return (await reader.snapshot(LiveDoc, worker.conversationId, context))?.run !== undefined;
}
