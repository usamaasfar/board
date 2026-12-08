import { createORPCClient } from "@orpc/client";
import { RPCLink, type RPCLinkOptions } from "@orpc/client/fetch";
import type { BoardClient } from "./contract/index.ts";
import { paths } from "./paths.ts";

/** A client of the board server at `root`. */
export function connect(
  root: string,
  { interceptors }: Pick<RPCLinkOptions<object>, "interceptors"> = {},
): BoardClient {
  const { socket } = paths(root);
  return createORPCClient(
    new RPCLink({
      interceptors,
      // The host is ignored: requests go over the unix socket.
      origin: "http://board",
      fetch: (url, init) => fetch(url, { ...init, unix: socket }),
    }),
  );
}
