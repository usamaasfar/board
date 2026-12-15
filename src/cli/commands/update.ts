import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { defineCommand } from "citty";
import { running } from "../boards.ts";
import { latest, VERSION } from "../version.ts";

const INSTALLER = "https://raw.githubusercontent.com/usamaasfar/board/main/install.sh";

export default defineCommand({
  meta: { name: "update", description: "Update board to its newest release, or a version, and restart running Boards" },
  args: { version: { type: "positional", required: false, description: "A version: 0.2.0; the newest by default" } },
  run: async ({ args }) => {
    // An installed board is `<install>/versions/<version>/board`; one run from source updates with git.
    if (Bun.main.endsWith(".ts")) throw new Error("This board runs from source: update it with git pull.");
    const install = dirname(dirname(dirname(realpathSync(process.execPath))));
    const version = args.version?.replace(/^v/, "") ?? (await latest());
    if (!version) throw new Error("Can't reach GitHub to find the newest release.");
    if (version === VERSION) return console.log(`board ${VERSION} is the newest.`);
    await run(["sh", "-c", `curl -fsSL ${INSTALLER} | sh -s -- ${version}`], { BOARD_INSTALL: install });
    // Running Boards keep the old version until they start again; their pending work stays pending.
    if ((await running()).length) await run([join(install, "bin", "board"), "restart", "--all"]);
  },
});

async function run(command: string[], env: Record<string, string> = {}): Promise<void> {
  const child = Bun.spawn(command, { env: { ...process.env, ...env }, stdio: ["inherit", "inherit", "inherit"] });
  if ((await child.exited) !== 0) process.exit(1);
}
