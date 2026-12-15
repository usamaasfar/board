import { defineExtension, section } from "@earendil-works/pi-durable";
import type { Worker } from "../../config/schema.ts";
import type { Pages } from "../pages.ts";
import { roleExtensionName } from "../rooms/sessions.ts";

/**
 * What a participant's `board.yaml` adds to its prompt: its instructions, each page read again on every request so
 * its latest text applies, and the skills it can load.
 */
export function briefing(participant: Worker, pages: Pages): string[] {
  const { instructions, skills } = participant;
  const paths = pages.list().map(({ path }) => path);
  const written = Array.isArray(instructions)
    ? instructions.filter((path) => paths.includes(path)).map((path) => pages.read(path).content)
    : [instructions];
  const loadable = skills.map((name) => `skills/${name}`).filter((path) => paths.includes(path));
  return [...written, loadable.length > 0 ? `Skills you can load with page_read: ${loadable.join(", ")}.` : ""].filter(
    Boolean,
  );
}

/** For each role, what its workers run with: its instructions, and the skills it can load. */
export function createRoleExtensions(roles: readonly Worker[], pages: Pages) {
  return roles.map((role) =>
    defineExtension({
      name: roleExtensionName(role),
      sections: [
        // Built on every request, so a page's latest text applies.
        section("worker", () =>
          [`You are this room's ${role.name}. ${role.role}`, ...briefing(role, pages)].join("\n\n"),
        ),
      ],
    }),
  );
}
