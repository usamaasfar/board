import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { defineCommand } from "citty";
import { running } from "../boards.ts";
import { latest, VERSION } from "../version.ts";

/** The installer `board update` runs again; tests point it at a local copy. */
const INSTALL = process.env.BOARD_INSTALLER ?? "https://raw.githubusercontent.com/usamaasfar/board/main/install.sh";

export default defineCommand({
  meta: { name: "update", description: "Update board to its newest release, or a version, and restart running Boards" },
  args: { version: { type: "positional", required: false, description: "A version: 0.2.0; the newest by default" } },
  run: async ({ args }) => {
    // An installed board is `<install>/versions/<version>/board`; one run from source updates with git.
    if (Bun.main.endsWith(".ts")) return fail("This board runs from source: update it with git pull.");
    const install = dirname(dirname(dirname(realpathSync(process.execPath))));
    const version = args.version?.replace(/^v/, "") ?? (await latest());
    if (!version) return fail("Can't reach GitHub to find the newest release.");
    if (version === VERSION) return console.log(`board ${VERSION} is the newest.`);
    // The same install as the first, into the same place.
    await run(["sh", "-c", `curl -fsSL ${INSTALL} | sh -s -- ${version}`], { BOARD_INSTALL: install });
    // Running Boards keep the old version until they start again: restart them with the new one. Their pending work
    // stays pending across the restart, and each Board's result is its own.
    if ((await running()).length) await run([join(install, "bin", "board"), "restart", "--all"]);
  },
});

async function run(command: string[], env: Record<string, string> = {}): Promise<void> {
  const child = Bun.spawn(command, { env: { ...process.env, ...env }, stdio: ["inherit", "inherit", "inherit"] });
  if ((await child.exited) !== 0) process.exit(1);
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
