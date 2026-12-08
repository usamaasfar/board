import { homedir } from "node:os";
import { join } from "node:path";
import { type Credential, InMemoryCredentialStore, type Models } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";

/** Pi's own logins, so workers use the same providers as the user's pi. */
const PI_AUTH = join(homedir(), ".pi", "agent", "auth.json");

/**
 * Every built-in provider, signed in with Pi's stored credentials when there are any, otherwise with API keys from the
 * environment. Refreshed OAuth tokens stay in memory; Pi keeps its own file up to date.
 */
export async function loadModels(): Promise<Models> {
  const credentials = new InMemoryCredentialStore();
  const file = Bun.file(PI_AUTH);
  if (await file.exists()) {
    const stored: Record<string, Credential> = await file.json();
    for (const [provider, credential] of Object.entries(stored))
      await credentials.modify(provider, async () => credential);
  }
  return builtinModels({ credentials });
}
