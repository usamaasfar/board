/**
 * One Board's sign-ins: model logins by provider, and MCP OAuth state by server URL, in its own `auth.json`, readable
 * by its owner only. No Board reads another's. The Board's process and `board login` share the file: every change
 * rereads it and replaces it whole.
 */
import { randomUUID } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Credential, CredentialStore } from "@earendil-works/pi-ai";
import type { McpOAuthServerStore, McpOAuthState } from "@earendil-works/pi-mcp/oauth";

interface AuthFile {
  models: Record<string, Credential>;
  mcp: Record<string, McpOAuthState>;
}

/** A Board's sign-ins, in `file`. */
export class Auth {
  /** Changes run one at a time within this process. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly file: string) {}

  async read(): Promise<AuthFile> {
    const file = Bun.file(this.file);
    const saved: Partial<AuthFile> = (await file.exists()) ? await file.json() : {};
    return { models: saved.models ?? {}, mcp: saved.mcp ?? {} };
  }

  update<T>(change: (data: AuthFile) => T | Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      const data = await this.read();
      const result = await change(data);
      await this.write(data);
      return result;
    });
    this.queue = next.catch(() => {});
    return next;
  }

  /** Model logins, as pi-ai reads them. */
  readonly models: CredentialStore = {
    read: async (provider) => (await this.read()).models[provider],
    list: async () =>
      Object.entries((await this.read()).models).map(([providerId, { type }]) => ({ providerId, type })),
    modify: (provider, fn) =>
      this.update(async (data) => {
        const next = await fn(data.models[provider]);
        if (next) data.models[provider] = next;
        return next ?? data.models[provider];
      }),
    delete: (provider) =>
      this.update((data) => {
        delete data.models[provider];
      }),
  };

  /** Forgets a sign-in: a model provider's, or an MCP server's by its url. */
  forget(target: { provider: string } | { url: string }): Promise<void> {
    return this.update((data) => {
      if ("provider" in target) delete data.models[target.provider];
      else delete data.mcp[target.url];
    });
  }

  /** The OAuth state of the MCP server at `url`. */
  mcp(url: string): McpOAuthServerStore {
    return {
      load: async () => (await this.read()).mcp[url],
      save: (state) =>
        this.update((data) => {
          data.mcp[url] = state;
        }),
      withRefreshLock: (fn) => fn(),
    };
  }

  /** Writes the whole file at once, so a reader never sees half of it. */
  private async write(data: AuthFile): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${randomUUID()}`;
    await writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, this.file);
  }
}
