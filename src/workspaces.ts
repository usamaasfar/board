import { mkdir, writeFile } from "node:fs/promises";
import { home } from "./paths.ts";

/** Every workspace this machine has opened, by name: its `board.yaml`, and whether the server runs it. */
export type Workspaces = Record<string, { file: string; open: boolean }>;

export async function readWorkspaces(): Promise<Workspaces> {
  const file = Bun.file(home.workspaces);
  return (await file.exists()) ? file.json() : {};
}

/** Only the server writes it. */
export async function writeWorkspaces(workspaces: Workspaces): Promise<void> {
  await mkdir(home.dir, { recursive: true, mode: 0o700 });
  await writeFile(home.workspaces, `${JSON.stringify(workspaces, null, 2)}\n`);
}
