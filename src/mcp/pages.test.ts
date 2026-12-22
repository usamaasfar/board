import { describe, expect, mock, test } from "bun:test";
import { pageDelete, pageList, pageRead, pageSearch, pageWrite } from "./pages.ts";

describe("page_list", () => {
  test("formats populated pages", () => {
    const list = () => [{ path: "design/plan", title: "Plan" }];

    const result = pageList({ pages: { list } });

    expect(result).toBe("design/plan  Plan");
  });

  test("reports an empty list", () => {
    expect(pageList({ pages: { list: () => [] } })).toBe("No pages.");
  });
});

describe("page_search", () => {
  test("forwards the query and formats matches", () => {
    const search = mock((_query: string) => [{ path: "notes/sky", title: "Sky" }]);

    const result = pageSearch({ pages: { search } }, { query: "blue sky" });

    expect(result).toBe("notes/sky  Sky");
    expect(search.mock.calls).toEqual([["blue sky"]]);
  });

  test("reports no matches", () => {
    const search = mock((_query: string): { path: string; title: string }[] => []);

    const result = pageSearch({ pages: { search } }, { query: "nothing" });

    expect(result).toBe("No pages.");
    expect(search.mock.calls).toEqual([["nothing"]]);
  });
});

describe("page_read", () => {
  test("returns the token, blank line and original Markdown", () => {
    const read = mock((_path: string) => ({ token: "edit-1", content: "# Title\n\nText\n" }));
    expect(pageRead({ pages: { read } }, { path: "notes/a" })).toBe("token: edit-1\n\n# Title\n\nText\n");
    expect(read.mock.calls).toEqual([["notes/a"]]);
  });

  test("propagates the missing page error", () => {
    const error = new Error("missing page");
    expect(() =>
      pageRead(
        {
          pages: {
            read: () => {
              throw error;
            },
          },
        },
        { path: "missing" },
      ),
    ).toThrow(error);
  });
});

describe("page_write", () => {
  test("writes without a token", () => {
    const write = mock((_path: string, _content: string, _token?: string) => ({ token: "new" }));
    expect(pageWrite({ pages: { write } }, { path: "notes/a", content: "# New" })).toBe(
      "Wrote notes/a. Its token: new",
    );
    expect(write.mock.calls).toEqual([["notes/a", "# New", undefined]]);
  });

  test("forwards a token and returns its replacement", () => {
    const write = mock((_path: string, _content: string, _token?: string) => ({ token: "replacement" }));
    expect(pageWrite({ pages: { write } }, { path: "notes/a", content: "Updated", token: "old" })).toBe(
      "Wrote notes/a. Its token: replacement",
    );
    expect(write.mock.calls).toEqual([["notes/a", "Updated", "old"]]);
  });

  test("propagates the same stale error without retry", () => {
    const error = new Error("stale");
    const write = mock((_path: string, _content: string, _token?: string): { token: string } => {
      throw error;
    });
    try {
      pageWrite({ pages: { write } }, { path: "notes/a", content: "Stale", token: "old" });
      throw new Error("expected refusal");
    } catch (caught) {
      expect(caught).toBe(error);
    }
    expect(write.mock.calls).toEqual([["notes/a", "Stale", "old"]]);
  });
});

describe("page_delete", () => {
  test("deletes the requested path", () => {
    const remove = mock((_path: string) => {});
    expect(pageDelete({ pages: { delete: remove } }, { path: "notes/a" })).toBe("Deleted notes/a.");
    expect(remove.mock.calls).toEqual([["notes/a"]]);
  });

  test("propagates a refusal", () => {
    const error = new Error("no page");
    expect(() =>
      pageDelete(
        {
          pages: {
            delete: () => {
              throw error;
            },
          },
        },
        { path: "missing" },
      ),
    ).toThrow(error);
  });
});
