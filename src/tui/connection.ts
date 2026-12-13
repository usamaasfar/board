import { boardPaths, urlOf } from "../paths.ts";

/** The Board the TUI follows: its name and port. */
export type Board = { name: string; port: number };

/**
 * Follows one of the Board's private streams: each line a whole current value, until the stream ends, fails or
 * `signal` aborts. The token is read at every connection, so a restarted Board, which has a new one, is followed again.
 */
export async function* follow<T>(board: Board, path: string, signal: AbortSignal): AsyncGenerator<T> {
  const token = (await Bun.file(boardPaths(board.name).token).text()).trim();
  const response = await fetch(`${urlOf(board.port)}${path}`, {
    headers: { authorization: `Bearer ${token}` },
    signal,
  });
  if (!response.ok || !response.body) throw new Error(`${response.status} ${await response.text()}`);
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const value = JSON.parse(buffer.slice(0, newline)) as T | { error: string };
      buffer = buffer.slice(newline + 1);
      if (value && typeof value === "object" && "error" in value && Object.keys(value).length === 1)
        throw new Error(value.error);
      yield value as T;
      newline = buffer.indexOf("\n");
    }
  }
}
