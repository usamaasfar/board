import { createORPCClient } from "@orpc/client";
import { RPCLink, type RPCLinkOptions } from "@orpc/client/fetch";
import type { BoardClient } from "./contract/index.ts";
import { home } from "./paths.ts";

/** A client of the board server running on this machine. */
export function connect({ interceptors }: Pick<RPCLinkOptions<object>, "interceptors"> = {}): BoardClient {
  return createORPCClient(
    new RPCLink({
      interceptors,
      // The host is ignored: requests go over the unix socket.
      origin: "http://board",
      fetch: (url, init) => fetch(url, { ...init, unix: home.socket }),
    }),
  );
}
