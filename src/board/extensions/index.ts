import type { Harness } from "@earendil-works/pi-durable";
import type { Worker } from "../../config/schema.ts";
import type { Pages } from "../pages.ts";
import type { Tasks } from "../tasks.ts";
import { createManagerExtension } from "./manager.ts";
import { createRoleExtensions } from "./roles.ts";
import { createWorkspaceExtension } from "./workspace.ts";

/**
 * Everything managers and workers get from the Board, built from `roles` in `board.yaml`. `currentRoles` is read when a
 * manager renders its prompt or creates a worker, so those follow a reload.
 */
export function createExtensions(
  roles: readonly Worker[],
  currentManager: () => Worker,
  currentRoles: () => readonly Worker[],
  tasks: Tasks,
  pages: Pages,
  harness: () => Harness,
) {
  return {
    /** Read-only tasks: every conversation has these. */
    workspace: createWorkspaceExtension(tasks),
    /** The manager's prompt and its worker tools. */
    manager: createManagerExtension(currentManager, currentRoles, pages, harness),
    /** One per role: what its workers run with. */
    roles: createRoleExtensions(roles, pages, currentRoles),
  };
}
