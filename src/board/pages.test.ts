import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { openDatabase } from "./database.ts";
import { Pages } from "./pages.ts";

describe("Pages", () => {
  let db: ReturnType<typeof openDatabase>;
  let pages: Pages;

  beforeEach(() => {
    db = openDatabase(":memory:");
    pages = new Pages(db);
  });

  afterEach(() => db.close());

  describe("list", () => {
    test("returns no paths for an empty store", () => {
      expect(pages.list().map(({ path }) => path)).toEqual([]);
    });

    test("returns paths in order", () => {
      pages.write("project/setup", "Build instructions");
      pages.write("project/notes", "Release checklist");

      expect(pages.list().map(({ path }) => path)).toEqual(["project/notes", "project/setup"]);
    });
  });

  describe("read", () => {
    test("returns the stored page", () => {
      const page = pages.write("project/notes", "# Draft\n\nRelease checklist");

      expect(pages.read("project/notes")).toEqual(page);
    });

    test("reports a missing page", () => {
      expect(() => pages.read("project/notes")).toThrow('No page "project/notes"');
    });
  });

  describe("write", () => {
    test("creates a page when the path is new", () => {
      const page = pages.write("project/notes", "# Draft");

      expect(page.path).toBe("project/notes");
      expect(page.content).toBe("# Draft");
      expect(page.createdAt).toBe(page.updatedAt);
      expect(pages.list().map(({ path }) => path)).toEqual(["project/notes"]);
    });

    test("replaces existing content without changing the creation time", () => {
      const clock = spyOn(Date, "now").mockReturnValueOnce(1000).mockReturnValueOnce(2000);
      try {
        pages.write("project/notes", "# Draft");
        pages.write("project/notes", "# Revised");

        expect(pages.read("project/notes")).toEqual({
          path: "project/notes",
          content: "# Revised",
          token: expect.any(String),
          createdAt: 1000,
          updatedAt: 2000,
        });
      } finally {
        clock.mockRestore();
      }
    });

    test("rejects an invalid path without storing the page", () => {
      expect(() => pages.write("../notes", "Draft")).toThrow("isn't a page path");
      expect(pages.list().map(({ path }) => path)).toEqual([]);
    });
  });

  describe("delete", () => {
    test("removes the page from reads, listings, and search", () => {
      pages.write("project/notes", "Release checklist");
      pages.delete("project/notes");

      expect(() => pages.read("project/notes")).toThrow('No page "project/notes"');
      expect(pages.list().map(({ path }) => path)).toEqual([]);
      expect(pages.search("checklist").map(({ path }) => path)).toEqual([]);
    });

    test("reports a missing page", () => {
      expect(() => pages.delete("project/notes")).toThrow('No page "project/notes"');
    });
  });

  describe("search", () => {
    test("matches all words across the path and content, ignoring case", () => {
      pages.write("project/notes", "Release checklist");
      pages.write("project/setup", "Build instructions");
      pages.write("archive/notes", "Release checklist");

      expect(pages.search("PROJECT checklist").map(({ path }) => path)).toEqual(["project/notes"]);
    });

    test("returns no paths when nothing matches", () => {
      pages.write("project/notes", "Release checklist");

      expect(pages.search("budget").map(({ path }) => path)).toEqual([]);
    });

    test("lists all pages when the query is blank", () => {
      pages.write("project/setup", "Build instructions");
      pages.write("project/notes", "Release checklist");

      expect(pages.search("  ").map(({ path }) => path)).toEqual(["project/notes", "project/setup"]);
    });
  });
});

describe("role page access", () => {
  test("validates grants and applies strongest matching slash-boundary grant", async () => {
    const { File } = await import("../config/schema.ts");
    const { canPage } = await import("./pages.ts");
    const base = { name: "board", manager: { model: "test/model", thinking: "off" }, workers: {} };
    for (const path of ["./reports", "reports/", "reports//x", "Reports"]) {
      expect(File.safeParse({ ...base, manager: { ...base.manager, pages: { [path]: "read" } } }).success).toBe(false);
    }
    const parsed = File.parse({
      ...base,
      manager: {
        ...base.manager,
        pages: { reports: "write", "reports/narrow": "read", public: "read", "public/edit": "write" },
      },
    });
    const role = { name: "manager", ...parsed.manager };
    expect(canPage(role, "reports/narrow/deep", "write")).toBe(true);
    expect(canPage(role, "reports-private", "read")).toBe(false);
    expect(canPage(role, "public/edit", "write")).toBe(true);
    expect(canPage(role, "public", "write")).toBe(false);
    expect(canPage({ ...role, pages: {} }, "reports", "read")).toBe(false);
    expect(canPage({ ...role, pages: undefined }, "reports", "read")).toBe(true);
    expect(canPage({ ...role, pages: undefined }, "reports", "write")).toBe(false);
    expect(canPage(undefined, "reports", "read")).toBe(false);
  });

  test("briefings and warnings omit inaccessible configured paths", async () => {
    const { briefing, missingPageWarnings } = await import("./extensions/roles.ts");
    const db = openDatabase(":memory:");
    try {
      const pages = new Pages(db);
      pages.write("private/existing", "SECRET CONTENT");
      pages.write("skills/hidden", "SECRET SKILL");
      pages.write("public/instruction", "PUBLIC CONTENT");
      const role = {
        name: "engineer",
        role: "",
        model: "test/model",
        thinking: "off" as const,
        mcp: [],
        skills: ["hidden", "missing"],
        instructions: ["private/existing", "private/missing", "public/instruction", "public/missing"],
        pages: { public: "read" as const, "skills/missing": "read" as const },
      };
      const rendered = briefing(role, pages).join(" ");
      expect(rendered).toContain("PUBLIC CONTENT");
      expect(rendered).toContain("public/missing");
      expect(rendered).toContain("skills/missing");
      expect(rendered).not.toContain("private");
      expect(rendered).not.toContain("hidden");
      expect(
        missingPageWarnings(
          [role],
          pages.list().map(({ path }) => path),
        ),
      ).toEqual(["engineer: missing configured pages public/missing, skills/missing"]);
    } finally {
      db.close();
    }
  });

  test("existing scoped handles enforce the current role after revocation or removal", async () => {
    const db = openDatabase(":memory:");
    try {
      const pages = new Pages(db);
      let role: import("../config/schema.ts").Worker | undefined = {
        name: "writer",
        role: "",
        model: "test/model",
        thinking: "off",
        instructions: "",
        skills: [],
        mcp: [],
        pages: { reports: "write" },
      };
      const scoped = pages.forRole(() => role);
      const token = scoped.write("reports/doc", "first").token;
      expect(scoped.read("reports/doc").content).toBe("first");
      const updated = scoped.write("reports/doc", "updated", token);
      expect(updated.content).toBe("updated");
      expect(() => scoped.write("reports/doc", "stale", token)).toThrow("changed since");
      role = { ...role, pages: { reports: "read" } };
      expect(() => scoped.write("reports/doc", "second", token)).toThrow();
      role = undefined;
      expect(scoped.list()).toEqual([]);
      expect(() => scoped.read("reports/doc")).toThrow('No page "reports/doc"');
      expect(() => scoped.write("reports/doc", "third")).toThrow();
    } finally {
      db.close();
    }
  });

  test("manager activity hides page arguments while ordinary activity remains detailed", async () => {
    const { activity } = await import("./rooms/sessions.ts");
    const { BACKGROUND_CONTEXT } = await import("@earendil-works/chord/context");
    const reader = {
      snapshot: async () => ({ tools: [{ status: "running", name: "page_search", callId: "call", taskId: "task" }] }),
      getTask: async () => ({ startedAt: 123 }),
      conversation: async () => ({
        entries: async () => ({
          items: [
            {
              model: [
                {
                  role: "assistant",
                  content: [
                    { type: "toolCall", id: "call", name: "page_search", arguments: { query: "private secret" } },
                  ],
                },
              ],
            },
          ],
        }),
      }),
    } as unknown as Parameters<typeof activity>[0];
    const id = "conversation" as unknown as Parameters<typeof activity>[1];
    expect(await activity(reader, id, BACKGROUND_CONTEXT, true)).toEqual({ doing: "page_search", since: 123 });
    expect(await activity(reader, id, BACKGROUND_CONTEXT)).toEqual({
      doing: "page_search  private secret",
      since: 123,
    });
  });
});
