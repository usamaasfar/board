/** A file a room's work changed: its `git diff` status (`A`, `M`, `D`, …) and the lines added and removed. */
export type FileChange = { path: string; status: string; added: number; removed: number };

/** A room's work against the commit it opened on: each file it changed, and the lines added and removed in all. */
export type Diff = { files: FileChange[]; added: number; removed: number };

/** One file's changes as `git diff` shows them, and its text now when it's readable, to show them in place. */
export type FileDiff = { patch: string; text?: string };

/** A room's work now against its pinned base, and one changed file's diff when a path was asked for. */
export type Changes = { base: string; diff: Diff; file?: FileDiff };

/** One published observation of a room's live changes: an opaque revision, its pinned base and its diff. */
export type ChangesState = { revision: string; base: string; diff: Diff };

/** A room's change totals, kept in the terminal only for the current session. */
export type ChangesSummary = { files: number; added: number; removed: number };

/** A lazy single-file patch read, or stale when its file entry no longer matches the live summary. */
export type FilePatch =
  | { status: "ok"; path: string; change: FileChange; file: FileDiff; revision: string }
  | { status: "stale" };

/** The totals of a diff, for a header or list summary that keeps no file list. */
export const summarizeChanges = ({ files, added, removed }: Diff): ChangesSummary => ({
  files: files.length,
  added,
  removed,
});

/** Whether two summary entries describe the same file the same way. */
export const sameFileChange = (a: FileChange, b: FileChange): boolean =>
  a.path === b.path && a.status === b.status && a.added === b.added && a.removed === b.removed;

/** An entry of a folder in a sandbox's clone; `files` counts what a folder holds at any depth. */
export type FileEntry =
  | { kind: "folder"; name: string; files: number }
  | { kind: "file"; name: string; size: number; modifiedAt: number };

/**
 * A path in a sandbox's clone: a folder's entries (folders first, then files, each by name), or a file's text, missing
 * when it's binary, a symbolic link or too large, as `skipped` says. Only the repo's files show, never ignored ones.
 */
export type SandboxPath =
  | { kind: "folder"; entries: FileEntry[] }
  | { kind: "file"; size: number; text?: string; skipped?: "binary" | "link" | "large" }
  | { kind: "missing"; reason: string };
