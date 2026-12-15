import { defineExtension, section } from "@earendil-works/pi-durable";
import type { Worker } from "../../config/schema.ts";
import type { Pages } from "../pages.ts";
import { roleExtensionName } from "../rooms/sessions.ts";

/** For each role, what its workers run with: its instructions, and the skills it can load. */
export function createRoleExtensions(roles: readonly Worker[], pages: Pages) {
  return roles.map((role) =>
    defineExtension({
      name: roleExtensionName(role),
      sections: [
        // Built on every request, so a page's latest text applies.
        section("worker", () => {
          const { instructions } = role;
          const paths = pages.list().map(({ path }) => path);
          const written = Array.isArray(instructions)
            ? instructions.filter((path) => paths.includes(path)).map((path) => pages.read(path).content)
            : [instructions];
          const skills = role.skills.map((name) => `skills/${name}`).filter((path) => paths.includes(path));
          const loadable = skills.length > 0 ? `Skills you can load with page_read: ${skills.join(", ")}.` : "";
          return [`You are this room's ${role.name}. ${role.role}`, ...written, loadable].filter(Boolean).join("\n\n");
        }),
      ],
    }),
  );
}
