import type { Board } from "../board/board.ts";
import { watchPath } from "../board/sandbox/files.ts";
import { BoardError } from "../board/state.ts";
import type { SessionKey } from "../types.ts";

/**
 * A private read-only stream: newline-delimited JSON, one value per line, each the whole current value. Values are
 * made as the client reads, so a slow client gets the newest value instead of a backlog. A failure is the last line,
 * `{"error": ...}`. Closing the connection stops the watch, and only the watch.
 */
export function ndjson(watch: (signal: AbortSignal) => AsyncGenerator<unknown>): Response {
  const controller = new AbortController();
  const values = watch(controller.signal);
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(sink) {
        try {
          const next = await values.next();
          if (next.done) sink.close();
          else sink.enqueue(encoder.encode(`${JSON.stringify(next.value)}\n`));
        } catch (error) {
          if (!(error instanceof BoardError)) console.error(error);
          sink.enqueue(
            encoder.encode(`${JSON.stringify({ error: error instanceof Error ? error.message : String(error) })}\n`),
          );
          sink.close();
        }
      },
      async cancel() {
        controller.abort();
        await values.return(undefined);
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
}

/**
 * What the TUI follows besides the overview, one at a time: a manager's or session's conversation view, a page's
 * latest version, a folder or file in a room's clone, or one file's changes.
 */
export async function* detail(board: Board, params: URLSearchParams, signal: AbortSignal): AsyncGenerator<unknown> {
  const kind = params.get("kind");
  const room = Number(params.get("room"));
  const path = params.get("path") ?? "";
  switch (kind) {
    case "conversation": {
      const session = params.get("session") ?? "manager";
      const key: SessionKey = session === "manager" ? "manager" : Number(session);
      yield* board.watchConversation(await board.who(room, key), signal);
      return;
    }
    case "page":
      yield* board.pages.watch(path, signal);
      return;
    case "files": {
      const clone = board.sandboxes.path(await board.room(room));
      yield* watchPath(clone, path, signal);
      return;
    }
    case "patch": {
      const found = await board.room(room);
      const clone = board.sandboxes.path(found);
      // The top folder changes with any file, the deleted one too.
      let last: string | undefined;
      for await (const _ of watchPath(clone, "", signal)) {
        const patch = await board.sandboxes.patch(found, path);
        if (patch === last) continue;
        last = patch;
        yield patch;
      }
      return;
    }
  }
  throw new BoardError(`No detail "${kind}".`);
}
