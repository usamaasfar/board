import { McpClient, StreamableHttpTransport } from "@earendil-works/pi-mcp";
import {
  completeMcpSignIn,
  createMcpAuthProvider,
  listenForLoopbackSignIn,
  type McpAuthProvider,
  McpOAuthAuthorizationRequiredError,
  type McpOAuthServerStore,
  type McpOAuthState,
  type OAuthChallenge,
  startMcpSignIn,
  waitForLoopbackSignIn,
} from "@earendil-works/pi-mcp/oauth";
import type { McpServer } from "../config/schema.ts";
import type { Auth } from "./auth.ts";

const CLIENT = { name: "board", version: "0" };

/** Signals that `server` needs a browser sign-in before it can connect. */
export class McpSignInRequired extends Error {
  constructor(
    readonly server: McpServer,
    readonly challenge?: OAuthChallenge,
  ) {
    super(`${server.name} isn't signed in. Run board login.`);
  }
}

/**
 * A connected client of `server` and the sign-in that refreshes it. `close()` closes the client, then waits for a token
 * refresh already running to be saved: a rotated refresh token that is never written back loses the sign-in.
 */
export type McpConnection = {
  readonly client: McpClient;
  readonly provider: McpAuthProvider;
  close(): Promise<void>;
};

/** A connected client of `server`, with its saved sign-in when it has one. */
export async function connectMcp(server: McpServer, auth: Auth): Promise<McpConnection> {
  let challenge: OAuthChallenge | undefined;
  const authProvider = createMcpAuthProvider({
    serverUrl: server.url,
    store: auth.mcp(server.url),
    settings: () => ({}),
    clientName: CLIENT.name,
    onChallenge: (value) => {
      challenge = value;
    },
  });
  const client = new McpClient(CLIENT);
  try {
    await client.connect(new StreamableHttpTransport({ url: server.url, authProvider }));
    return {
      client,
      provider: authProvider,
      // Closing the client first stops new requests; a refresh already running finishes and saves its tokens.
      async close() {
        try {
          await client.close();
        } finally {
          await authProvider.settled();
        }
      },
    };
  } catch (error) {
    if (error instanceof McpOAuthAuthorizationRequiredError) throw new McpSignInRequired(server, challenge);
    throw error;
  }
}

/**
 * Signs in to the server through the browser and saves its tokens. It starts without the saved tokens, so it always
 * asks, and replaces them only once it's done. `open` shows the sign-in URL; `paste` asks for the redirect URL, for when
 * the browser can't reach this machine.
 */
export async function signInMcp(
  { server, challenge }: McpSignInRequired,
  auth: Auth,
  open: (url: string) => void,
  paste: (signal: AbortSignal) => Promise<string | undefined>,
  signal: AbortSignal,
): Promise<void> {
  const saved = auth.mcp(server.url);
  const { tokens, tokensExpireAt, ...kept } = (await saved.load()) ?? { serverUrl: server.url };
  let state: McpOAuthState = kept;
  const store: McpOAuthServerStore = {
    load: () => state,
    save: (next) => {
      state = next;
    },
    withRefreshLock: (fn) => fn(),
  };
  const { callback, redirectUrl } = await listenForLoopbackSignIn({ serverUrl: server.url, store, settings: {} });
  try {
    const options = {
      serverUrl: server.url,
      store,
      settings: {},
      clientName: CLIENT.name,
      redirectUrl,
      challenge,
      signal,
    };
    const started = await startMcpSignIn(options);
    if (started.kind === "redirect") {
      open(started.authorizationUrl);
      const response = await waitForLoopbackSignIn({
        callback,
        authorization: started,
        promptForRedirectUrl: paste,
        signal,
      });
      await completeMcpSignIn({ ...options, authorization: started, response });
    }
    await saved.save(state);
  } finally {
    await callback.close();
  }
}
