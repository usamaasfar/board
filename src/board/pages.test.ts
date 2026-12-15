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
