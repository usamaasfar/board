import type { Board } from "../board/board.ts";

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
          // The client went away while the value was made: the stream is cancelled, and nobody reads it.
          if (controller.signal.aborted) return;
          if (next.done) sink.close();
          else sink.enqueue(encoder.encode(`${JSON.stringify(next.value)}\n`));
        } catch (error) {
          if (controller.signal.aborted) return;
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
 * What the terminal follows besides the overview, one at a time: a manager's or worker's conversation, a page's
 * current text, or one fresh direct read of a room's files, changes or one file's patch. Conversations and pages keep
 * streaming; a sandbox read sends one value and ends.
 */
export async function* detail(board: Board, params: URLSearchParams, signal: AbortSignal): AsyncGenerator<unknown> {
  const kind = params.get("kind");
  const room = Number(params.get("room"));
  const path = params.get("path") ?? "";
  switch (kind) {
    case "conversation": {
      const session = params.get("session") ?? "manager";
      yield* await board.transcript(room, session === "manager" ? "manager" : Number(session), signal);
      return;
    }
    case "page":
      yield* board.pages.watch(path, signal);
      return;
    case "files":
      yield await board.sandboxes.files(room, path, signal);
      return;
    case "changes":
      yield await board.sandboxes.changes(room, params.has("path") ? path : undefined, signal);
      return;
    case "patch": {
      const changes = await board.sandboxes.changes(room, path, signal);
      yield changes.file ?? { patch: "" };
      return;
    }
  }
  throw new Error(`No detail "${kind}".`);
}
