import { boardPaths, urlOf } from "../config/paths.ts";
import type { BoardView } from "../shared/overview.ts";
import type { PageContent } from "../shared/pages.ts";
import type { ChangesState, FileChange, FileDiff, FilePatch, SandboxPath } from "../shared/sandbox.ts";
import type { Transcript } from "../shared/transcript.ts";

/** The Board the TUI follows: its name and port. */
export type Board = { name: string; port: number };

/**
 * What the main detail column follows: a room's manager or session, a page, or a folder/file in a room's sandbox. Its
 * fields are the detail stream's query. Changes and patches have their own room-scoped streams.
 */
export type Detail =
  | { kind: "conversation"; room: number; session: "manager" | number }
  | { kind: "page"; path: string }
  | { kind: "files"; room: number; path: string };

/** A followed detail: its latest value, whether it is waiting, and its stream. */
export interface Followed {
  detail: Detail;
  value?: Transcript | PageContent | SandboxPath;
  loading: boolean;
  unavailable?: boolean;
  error?: string;
  stop: AbortController;
}

/** The selected room's live changes state: its latest snapshot, errors and whether a one-shot stream ended. */
export interface FollowedChanges {
  room: number;
  value?: ChangesState;
  loading: boolean;
  error?: string;
  /** True once the stream ended normally (a closed room's one fresh snapshot). */
  ended: boolean;
  /** Bumped on every visible change so the app can handle each response once. */
  seq: number;
  stop: AbortController;
}

/** The selected changed file's patch request and latest okay outcome for that same path. */
export interface FollowedPatch {
  room: number;
  path: string;
  /** The live revision this request was issued for, as bookkeeping only. */
  revision: string;
  value?: { change: FileChange; file: FileDiff; revision: string };
  loading: boolean;
  /** The server answered `stale` for this request. */
  stale: boolean;
  error?: string;
  seq: number;
  stop: AbortController;
}

/** Files are one fresh value; conversations and pages keep streaming. */
const isSnapshot = (detail: Detail): boolean => detail.kind === "files";

/**
 * The TUI's private streams: the overview, the selected main detail, and the selected room's live changes and current
 * file patch. The room-scoped streams follow the explicitly selected room, not the view, so switching between its
 * conversation, Files and Changes keeps them alive; switching rooms, disconnecting and closing abort them.
 */
export class Connection {
  disconnected = false;
  private followed: Followed | undefined;
  private changesState: FollowedChanges | undefined;
  private patchState: FollowedPatch | undefined;
  private forceStop: AbortController | undefined;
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
          if (this.disconnected) {
            // The Board is back: a detail followed while it was away may have failed, so the selection follows again.
            this.followed?.stop.abort();
            this.followed = undefined;
            this.disconnected = false;
          }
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
        this.stopScoped();
        this.events.changed();
      }
      await Bun.sleep(1000);
    }
  }

  close(): void {
    this.closed.abort();
    this.select(undefined);
    this.stopScoped();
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

  /**
   * Follows the selected room's live changes stream for an open room, or one fresh snapshot for a closed room. Same
   * room is a no-op; `undefined` aborts and drops the stream and its value.
   */
  changes(room: number | undefined): void {
    if (room === undefined) {
      if (!this.changesState) return;
      this.changesState.stop.abort();
      this.changesState = undefined;
      return;
    }
    if (this.changesState?.room === room) return;
    this.changesState?.stop.abort();
    const state: FollowedChanges = {
      room,
      loading: true,
      ended: false,
      seq: 0,
      stop: new AbortController(),
    };
    this.changesState = state;
    void this.followChangesStream(state);
  }

  changesFollow(): FollowedChanges | undefined {
    return this.changesState;
  }

  /**
   * Forces a fresh changes snapshot without dropping an active live watcher: a short-lived second `kind=changes`
   * subscription asks the shared room hub for a fresh recompute and ends after its first value. A closed one-shot
   * stream is restarted instead, keeping its value visible while the fresh snapshot loads.
   */
  refreshChanges(): void {
    const current = this.changesState;
    if (!current) return;
    if (!current.ended && !current.error) {
      this.forceFresh(current.room);
      return;
    }
    const previous = current.value;
    current.stop.abort();
    const next: FollowedChanges = {
      room: current.room,
      ...(previous !== undefined && { value: previous }),
      loading: true,
      ended: false,
      seq: 0,
      stop: new AbortController(),
    };
    this.changesState = next;
    void this.followChangesStream(next);
  }

  /**
   * Follows the selected changed file's patch request. Same room, path and revision is a no-op; a new path clears the
   * previous patch, while a new revision of the same path keeps its last text for the caller to mark non-current.
   */
  patch(room: number | undefined, path: string | undefined, revision = ""): void {
    if (room === undefined || path === undefined) {
      if (!this.patchState) return;
      this.patchState.stop.abort();
      this.patchState = undefined;
      return;
    }
    const current = this.patchState;
    if (current && current.room === room && current.path === path && current.revision === revision) return;
    const samePath = current && current.room === room && current.path === path;
    const keep = samePath ? current.value : undefined;
    current?.stop.abort();
    const state: FollowedPatch = {
      room,
      path,
      revision,
      ...(keep !== undefined && { value: keep }),
      loading: true,
      stale: false,
      seq: 0,
      stop: new AbortController(),
    };
    this.patchState = state;
    void this.followPatchStream(state);
  }

  patchFollow(): FollowedPatch | undefined {
    return this.patchState;
  }

  private stopScoped(): void {
    this.forceStop?.abort();
    this.forceStop = undefined;
    this.changes(undefined);
    this.patch(undefined, undefined, "");
  }

  /** One bootleg subscription whose first fresh value forces the shared hub to broadcast a new revision. */
  private forceFresh(room: number): void {
    this.forceStop?.abort();
    const stop = new AbortController();
    this.forceStop = stop;
    const query = new URLSearchParams({ kind: "changes", room: String(room) });
    void (async () => {
      try {
        for await (const _ of follow<ChangesState>(this.target, `/board/detail?${query}`, stop.signal)) {
          stop.abort();
          break;
        }
      } catch {
        // The main live stream reports any shared observation failure.
      } finally {
        if (this.forceStop === stop) this.forceStop = undefined;
      }
    })();
  }

  private async followChangesStream(state: FollowedChanges): Promise<void> {
    const query = new URLSearchParams({ kind: "changes", room: String(state.room) });
    const fresh = () => !state.stop.signal.aborted && this.changesState === state;
    try {
      for await (const value of follow<ChangesState>(this.target, `/board/detail?${query}`, state.stop.signal)) {
        if (!fresh()) return;
        state.value = value;
        state.loading = false;
        state.error = undefined;
        state.seq++;
        this.events.changed();
      }
      if (!fresh()) return;
      state.loading = false;
      state.ended = true;
      if (state.value === undefined) state.error = "The Board returned no value.";
      state.seq++;
      this.events.changed();
    } catch (error) {
      if (!fresh()) return;
      state.loading = false;
      state.ended = true;
      state.error = error instanceof Error ? error.message : String(error);
      state.seq++;
      this.events.changed();
    }
  }

  private async followPatchStream(state: FollowedPatch): Promise<void> {
    const query = new URLSearchParams({ kind: "patch", room: String(state.room), path: state.path });
    if (state.revision) query.set("revision", state.revision);
    const fresh = () => !state.stop.signal.aborted && this.patchState === state;
    let received = false;
    try {
      for await (const outcome of follow<FilePatch>(this.target, `/board/detail?${query}`, state.stop.signal)) {
        if (!fresh()) return;
        received = true;
        if (outcome.status === "ok") {
          state.value = { change: outcome.change, file: outcome.file, revision: outcome.revision };
          state.stale = false;
          state.error = undefined;
        } else if (outcome.status === "stale") {
          state.stale = true;
          state.error = undefined;
        } else {
          state.error = "The Board returned an unexpected patch.";
        }
        state.loading = false;
        state.seq++;
        this.events.changed();
      }
      if (!fresh()) return;
      if (!received) {
        state.loading = false;
        if (state.value === undefined && !state.stale && !state.error) state.error = "The Board returned no value.";
        state.seq++;
        this.events.changed();
      }
    } catch (error) {
      if (!fresh()) return;
      state.loading = false;
      state.error = error instanceof Error ? error.message : String(error);
      state.seq++;
      this.events.changed();
    }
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
