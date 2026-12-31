import { realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { defineCommand } from "citty";
import { registrations, running } from "../boards.ts";
import { latest, VERSION } from "../version.ts";

// Tests point these at a local installer and release server, as install.sh's BOARD_RELEASES* do.
const INSTALLER = process.env.BOARD_INSTALLER ?? "https://raw.githubusercontent.com/usamaasfar/board/main/install.sh";

export default defineCommand({
  meta: { name: "update", description: "Update board to its newest release, or a version, and restart running Boards" },
  args: { version: { type: "positional", required: false, description: "A version: 0.2.0; the newest by default" } },
  run: async ({ args }) => {
    // An installed board is `<install>/versions/<version>/board`; one run from source updates with git.
    if (Bun.main.endsWith(".ts")) throw new Error("This board runs from source: update it with git pull.");
    const install = process.env.BOARD_INSTALL ?? dirname(dirname(dirname(realpathSync(process.execPath))));
    const version = args.version?.replace(/^v/, "") ?? (await latest());
    if (!version) throw new Error("Can't reach GitHub to find the newest release.");
    if (version === VERSION) return console.log(`board ${VERSION} is the newest.`);
    let order: number;
    try {
      order = Bun.semver.order(version, VERSION);
    } catch {
      throw new Error(`"${version}" isn't a version.`);
    }
    const boards = await registrations();
    if (order < 0 && boards.length) {
      const names = boards.map(({ name }) => name).join(", ");
      throw new Error(
        `Refusing to switch from board ${VERSION} to older board ${version}: board ${VERSION} has opened Board workspaces (${names}), and an older binary doesn't roll back newer data — it may refuse them ("Document ... has newer version ..."). Nothing was changed and running Boards are untouched. Stay on board ${VERSION}, or reinstall it with: board update ${VERSION}`,
      );
    }
    const active = await running();
    const scratch = await mkdtemp(join(tmpdir(), "board-update-"));
    try {
      const script = join(scratch, "install.sh");
      if ((await run(["curl", "-fsSL", INSTALLER, "-o", script], { BOARD_INSTALL: install })) !== 0)
        throw new Error(`Can't download the installer from ${INSTALLER}. Nothing was changed.`);
      if ((await run(["sh", script, version], { BOARD_INSTALL: install, BOARD_KEEP_VERSION: VERSION })) !== 0) {
        process.exitCode = 1;
        return;
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
    // Boards running before the update keep the old version until they restart; stopped Boards stay stopped.
    // The old version directory stays until every restart succeeds, so running Boards keep their runtime.
    let restarted = true;
    for (const reg of active) {
      if ((await run([join(install, "bin", "board"), "restart", reg.name])) !== 0) {
        restarted = false;
        process.exitCode = 1;
      }
    }
    if (restarted && version !== VERSION)
      await rm(join(install, "versions", VERSION), { recursive: true, force: true });
  },
});

async function run(command: string[], env: Record<string, string> = {}): Promise<number> {
  const child = Bun.spawn(command, { env: { ...process.env, ...env }, stdio: ["inherit", "inherit", "inherit"] });
  return await child.exited;
}
