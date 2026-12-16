import type { Harness } from "@earendil-works/pi-durable";
import type { Worker } from "../../config/schema.ts";
import type { Pages } from "../pages.ts";
import type { Tasks } from "../tasks.ts";
import { createManagerExtension } from "./manager.ts";
import { createRoleExtensions } from "./roles.ts";
import { createWorkspaceExtension } from "./workspace.ts";

/** Everything managers and workers get from the Board, built from the worker roles in `board.yaml`. */
export function createExtensions(
  manager: Worker,
  roles: readonly Worker[],
  tasks: Tasks,
  pages: Pages,
  harness: () => Harness,
) {
  return {
    /** Read-only tasks and pages: every conversation has these. */
    workspace: createWorkspaceExtension(tasks, pages),
    /** The manager's prompt and its worker tools. */
    manager: createManagerExtension(manager, roles, pages, harness),
    /** One per role: what its workers run with. */
    roles: createRoleExtensions(roles, pages),
  };
}
