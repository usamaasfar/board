/**
 * Sign-ins every board on this machine shares: model logins (by provider) and MCP OAuth state (by server URL), in
 * `~/.board/auth.json`, readable by its owner only. Pi's own logins (`~/.pi/agent/auth.json`) are read too, so a
 * provider signed in to in pi works here; board never writes Pi's file.
 */
import { randomUUID } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Credential, CredentialStore } from "@earendil-works/pi-ai";
import type { McpOAuthServerStore, McpOAuthState } from "@earendil-works/pi-mcp/oauth";
import { home } from "./paths.ts";

interface AuthFile {
  models: Record<string, Credential>;
  mcp: Record<string, McpOAuthState>;
}

const PI_AUTH = join(homedir(), ".pi", "agent", "auth.json");

async function read(): Promise<AuthFile> {
  const file = Bun.file(home.auth);
  const saved: Partial<AuthFile> = (await file.exists()) ? await file.json() : {};
  return { models: saved.models ?? {}, mcp: saved.mcp ?? {} };
}

/** Writes the whole file at once, so a reader never sees half of it. */
async function write(data: AuthFile): Promise<void> {
  await mkdir(dirname(home.auth), { recursive: true, mode: 0o700 });
  const temporary = `${home.auth}.${randomUUID()}`;
  await writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, home.auth);
}

/** Changes to the file run one at a time within this process. */
let queue: Promise<unknown> = Promise.resolve();
function update<T>(change: (data: AuthFile) => T | Promise<T>): Promise<T> {
  const next = queue.then(async () => {
    const data = await read();
    const result = await change(data);
    await write(data);
    return result;
  });
  queue = next.catch(() => {});
  return next;
}

/** Model logins: board's own, over Pi's. */
export const modelCredentials: CredentialStore = {
  async read(provider) {
    const own = (await read()).models[provider];
    if (own) return own;
    const pi = Bun.file(PI_AUTH);
    return (await pi.exists()) ? (await pi.json())[provider] : undefined;
  },
  async list() {
    return Object.entries((await read()).models).map(([providerId, { type }]) => ({ providerId, type }));
  },
  modify: (provider, fn) =>
    update(async (data) => {
      const next = await fn(data.models[provider] ?? (await modelCredentials.read(provider)));
      if (next) data.models[provider] = next;
      return next ?? data.models[provider];
    }),
  delete: (provider) =>
    update((data) => {
      delete data.models[provider];
    }),
};

/** The OAuth state of the MCP server at `url`. */
export function mcpStore(url: string): McpOAuthServerStore {
  return {
    load: async () => (await read()).mcp[url],
    save: (state) =>
      update((data) => {
        data.mcp[url] = state;
      }),
    withRefreshLock: (fn) => fn(),
  };
}
