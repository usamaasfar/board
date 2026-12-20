import type { Context } from "@earendil-works/chord/context";
import {
  AgentDoc,
  type AgentState,
  type ConversationId,
  type Extension,
  type Harness,
} from "@earendil-works/pi-durable";
import type { Worker } from "../../config/schema.ts";
import { mcpExtensionName } from "./mcp.ts";

/** The manager's extension: its prompt and worker tools. */
export const managerExtensionName = "board-manager";

/** A worker role's extension: its prompt. */
export const roleExtensionName = (role: Worker) => `board-worker:${role.name}`;

/** A participant's selection adds its own extension and granted MCP servers to the host default. */
export type ExtensionSelection = { add: Extension[] };

const selection = (names: readonly string[]): ExtensionSelection => ({ add: names.map((name) => ({ name })) });

/** The manager's extension selection: the manager extension and its MCP grants, over the host default. */
export const managerExtensionSelection = (manager: Worker): ExtensionSelection =>
  selection([managerExtensionName, ...manager.mcp.map(mcpExtensionName)]);

/** A worker role's extension selection: its role extension and its MCP grants, over the host default. */
export const roleExtensionSelection = (role: Worker): ExtensionSelection =>
  selection([roleExtensionName(role), ...role.mcp.map(mcpExtensionName)]);

/** A worker whose role is no longer configured keeps only the host default selection. */
export const defaultExtensionSelection = (): ExtensionSelection => selection([]);

/** Whether a stored `pi.agent` selection already adds exactly the selected extensions over the host default. */
function sameSelection(stored: AgentState["extensions"], selected: ExtensionSelection): boolean {
  const names = selected.add.map(({ name }) => name);
  if (stored === undefined) return names.length === 0;
  if (Array.isArray(stored)) return false;
  return (
    (stored.remove === undefined || stored.remove.length === 0) &&
    (stored.add?.length ?? 0) === names.length &&
    (stored.add ?? []).every((name, index) => name === names[index])
  );
}

/**
 * Applies `selected` to one conversation's stored `pi.agent` extensions when they differ, leaving its model, thinking
 * level and history unchanged: one commit only when the stored selection changes.
 */
export async function reconcileExtensionSelection(
  harness: Harness,
  conversationId: ConversationId,
  selected: ExtensionSelection,
  context: Context,
): Promise<void> {
  const stored = await harness.snapshot(AgentDoc, conversationId, context);
  if (sameSelection(stored?.extensions, selected)) return;
  await (await harness.conversation(conversationId, context))?.configure({ extensions: selected }, context);
}
