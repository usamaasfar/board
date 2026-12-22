import { describe, expect, mock, test } from "bun:test";
import type { Changes } from "../shared/sandbox.ts";
import { sandboxDiff, sandboxExport, sandboxImport, sandboxRead } from "./sandbox.ts";

const base = "987abcd654321";
const changes: Changes = {
  base,
  diff: {
    files: [
      { path: "a.txt", status: "M", added: 1, removed: 2 },
      { path: " z ", status: "A", added: 2, removed: 0 },
    ],
    added: 3,
    removed: 2,
  },
};

describe("sandbox_diff", () => {
  test("shows an empty diff against the pinned base", async () => {
    const diff = async () => ({ base, diff: { files: [], added: 0, removed: 0 } });

    const result = await sandboxDiff({ rooms: { diff } }, { room: 3 });

    expect(result).toBe(`#3 · base 987abcd
No changes.`);
  });

  test("renders totals and quotes filenames that need it", async () => {
    const diff = async () => changes;

    const result = await sandboxDiff({ rooms: { diff } }, { room: 3 });

    expect(result).toBe(`#3 · base 987abcd
Changes  +3 −2
  M a.txt    +1 −2
  A " z "    +2 −0`);
  });

  test("forwards the requested path and returns the patch unchanged", async () => {
    const patch = `--- a/a.txt
+++ b/a.txt
@@ -1 +1 @@
-old
+new
`;
    const diff = mock(async (_room: number, _path?: string) => ({ ...changes, file: { patch } }));

    const result = await sandboxDiff({ rooms: { diff } }, { room: 3, path: "a.txt" });

    expect(result).toBe(patch);
    expect(diff.mock.calls).toEqual([[3, "a.txt"]]);
  });

  test("says when the path is not in the changes", async () => {
    const diff = async () => changes;

    const result = await sandboxDiff({ rooms: { diff } }, { room: 3, path: "missing.txt" });

    expect(result).toBe('Path "missing.txt" is not in #3\'s changes.');
  });

  test("throws when a listed path has no patch", async () => {
    const diff = async () => changes;

    await expect(sandboxDiff({ rooms: { diff } }, { room: 3, path: "a.txt" })).rejects.toThrow(
      'The patch for "a.txt" is unavailable.',
    );
  });

  test("propagates a failure instead of rendering an empty diff", async () => {
    const diff = async () => {
      throw new Error("Sandbox stopped.");
    };

    await expect(sandboxDiff({ rooms: { diff } }, { room: 3 })).rejects.toThrow("Sandbox stopped.");
  });
});

describe("sandbox_read", () => {
  test("forwards the path and returns text unchanged", async () => {
    const readFile = mock(async (_room: number, _path: string) => ({
      kind: "text" as const,
      text: "line\n",
      size: 5,
    }));
    expect(await sandboxRead({ rooms: { readFile } }, { room: 3, path: "/work/notes.txt" })).toBe("line\n");
    expect(readFile.mock.calls).toEqual([[3, "/work/notes.txt"]]);
  });

  test("returns the image bytes and MIME type in an image block", async () => {
    const readFile = async () => ({ kind: "image" as const, data: "AQID", mimeType: "image/png", size: 3 });
    expect(await sandboxRead({ rooms: { readFile } }, { room: 3, path: "/work/figure.png" })).toEqual({
      content: [{ type: "image", data: "AQID", mimeType: "image/png" }],
    });
  });

  test("propagates a refused read", async () => {
    const readFile = async () => {
      throw new Error("No file at path.");
    };
    await expect(sandboxRead({ rooms: { readFile } }, { room: 3, path: "/work/missing" })).rejects.toThrow(
      "No file at path.",
    );
  });
});

describe("sandbox_import", () => {
  test("forwards the named branch and reports queued import", async () => {
    const pull = mock(async (_room: number, _branch: string) => {});
    expect(await sandboxImport({ rooms: { pull } }, { room: 3, branch: "feature" })).toBe(
      "Importing feature into #3. Its manager will say how it went.",
    );
    expect(pull.mock.calls).toEqual([[3, "feature"]]);
  });

  test("propagates an import refusal", async () => {
    const pull = async () => {
      throw new Error("Room is closed.");
    };
    await expect(sandboxImport({ rooms: { pull } }, { room: 3, branch: "feature" })).rejects.toThrow("Room is closed.");
  });
});

describe("sandbox_export", () => {
  test("lets the room choose its default branch", async () => {
    const push = mock(async (_room: number, _branch?: string) => {});
    expect(await sandboxExport({ rooms: { push } }, { room: 3 })).toBe(
      "Exporting #3's work. Its manager will say how it went.",
    );
    expect(push.mock.calls).toEqual([[3, undefined]]);
  });

  test("forwards an explicit branch and includes it in the acknowledgement", async () => {
    const push = mock(async (_room: number, _branch?: string) => {});
    expect(await sandboxExport({ rooms: { push } }, { room: 3, branch: "review" })).toBe(
      "Exporting #3's work to review. Its manager will say how it went.",
    );
    expect(push.mock.calls).toEqual([[3, "review"]]);
  });

  test("propagates an export refusal", async () => {
    const push = async () => {
      throw new Error("Room is closed.");
    };
    await expect(sandboxExport({ rooms: { push } }, { room: 3 })).rejects.toThrow("Room is closed.");
  });
});
