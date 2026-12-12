import { defineCommand } from "citty";
import type { Mode } from "../tui/app.ts";
import { client } from "./client.ts";

/** Opens the running board's TUI in one of its modes. */
export async function open(mode: Mode): Promise<void> {
  await client();
  const { openTui } = await import("../tui/index.ts");
  await openTui(mode);
}

export default defineCommand({
  meta: { name: "desk", description: "Your sessions with their managers" },
  run: () => open("desk"),
});
