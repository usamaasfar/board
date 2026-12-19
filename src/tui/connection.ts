import { boardPaths, urlOf } from "../config/paths.ts";
import type { BoardView } from "../shared/overview.ts";
import type { PageContent } from "../shared/pages.ts";
import type { Changes, FileDiff, SandboxPath } from "../shared/sandbox.ts";
import type { Transcript } from "../shared/transcript.ts";

/** The Board the TUI follows: its name and port. */
export type Board = { name: string; port: number };

/**
 * What the detail column follows: a room's manager or session, a page, a folder or file in a room's sandbox, or its
 * changes. Its fields are the detail stream's query.
 */
export type Detail =
  | { kind: "conversation"; room: number; session: "manager" | number }
  | { kind: "page"; path: string }
  | { kind: "files" | "patch"; room: number; path: string }
  | { kind: "changes"; room: number; path?: string };

/** A followed detail: its latest value, whether it is waiting, and its stream. */
export interface Followed {
  detail: Detail;
  value?: Transcript | PageContent | SandboxPath | FileDiff | Changes;
  loading: boolean;
  unavailable?: boolean;
  error?: string;
  stop: AbortController;
}

/** Sandbox reads are one fresh value; conversations and pages keep streaming. */
const isSnapshot = (detail: Detail): boolean =>
  detail.kind === "files" || detail.kind === "patch" || detail.kind === "changes";

/**
 * The TUI's two private streams: the overview, followed again whenever the Board goes away (as on `board restart`),
 * and the one detail the selection shows, released as soon as the selection moves on.
 */
export class Connection {
  disconnected = false;
  private followed: Followed | undefined;
  private readonly closed = new AbortController();

  constructor(
    private readonly target: Board,
    private readonly events: { board: (board: BoardView) => void; changed: () => void },
  ) {}

  /** Follows the overview; when it goes away, tries again every second until it's back. */
  async open(): Promise<void> {
    const { signal } = this.closed;
    while (!signal.aborted) {
      try {
        for await (const board of follow<BoardView>(this.target, "/board/overview", signal)) {
          this.disconnected = false;
          this.events.board(board);
        }
      } catch {
        // A failed stream is shown as disconnected, just like a closed stream.
      }
      if (signal.aborted) return;
      if (!this.disconnected) {
        this.disconnected = true;
        // The selection is followed again once the Board is back.
        this.select(undefined);
        this.events.changed();
      }
      await Bun.sleep(1000);
    }
  }

  close(): void {
    this.closed.abort();
    this.select(undefined);
  }

  /** Follows `detail`, and stops following the one before; nothing when it's already followed. */
  select(detail: Detail | undefined): void {
    if (same(detail, this.followed?.detail)) return;
    this.followed?.stop.abort();
    this.followed = detail && { detail, loading: true, stop: new AbortController() };
    if (this.followed) void this.follow(this.followed);
  }

  /** Reads the followed detail again, fresh, dropping the value it showed before. */
  refresh(): void {
    const current = this.followed;
    if (!current) return;
    current.stop.abort();
    this.followed = { detail: current.detail, loading: true, stop: new AbortController() };
    void this.follow(this.followed);
    this.events.changed();
  }

  /** The followed detail, while it's still `detail`. */
  live(detail: Detail | undefined): Followed | undefined {
    return same(detail, this.followed?.detail) ? this.followed : undefined;
  }

  /** The detail being followed now. */
  current(): Followed | undefined {
    return this.followed;
  }

  private async follow(followed: Followed): Promise<void> {
    const { detail, stop } = followed;
    const query = new URLSearchParams(
      Object.entries(detail).map(([key, value]): [string, string] => [key, String(value)]),
    );
    const fresh = () => !stop.signal.aborted && this.followed === followed;
    try {
      // A deleted page is null: what it showed goes, and the overview's next value moves the selection on.
      for await (const value of follow<Followed["value"] | null>(this.target, `/board/detail?${query}`, stop.signal)) {
        if (!fresh()) return;
        followed.value = value ?? undefined;
        followed.loading = false;
        followed.error = undefined;
        followed.unavailable = false;
        this.events.changed();
      }
      if (!fresh()) return;
      followed.loading = false;
      if (isSnapshot(detail) && followed.value === undefined) {
        followed.unavailable = true;
        followed.error = "The Board returned no value.";
      } else if (!isSnapshot(detail)) {
        followed.unavailable = true;
      }
      this.events.changed();
    } catch (error) {
      if (!fresh()) return;
      followed.loading = false;
      followed.unavailable = true;
      followed.error = error instanceof Error ? error.message : String(error);
      this.events.changed();
    }
  }
}

/**
 * Follows one of the Board's private streams: each line a whole current value, until the stream ends, fails or
 * `signal` aborts. The token is read at every connection, so a restarted Board, which has a new one, is followed again.
 */
async function* follow<T>(board: Board, path: string, signal: AbortSignal): AsyncGenerator<T> {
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

function same(a: Detail | undefined, b: Detail | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
