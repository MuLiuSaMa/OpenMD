import { beforeEach, describe, expect, it } from "vitest";

import { useReadingPosition } from "./readingPosition";

describe("useReadingPosition", () => {
  beforeEach(() => {
    localStorage.clear();
    useReadingPosition.setState({ positions: {} });
  });

  it("remembers rounded non-negative positions and recalls 0 for unknown paths", () => {
    const store = useReadingPosition.getState();
    expect(store.recall("/missing.md")).toBe(0);

    store.remember("", 120);
    store.remember("/zero.md", 0);
    store.remember("/negative.md", -12.4);
    expect(useReadingPosition.getState().positions).toEqual({});

    store.remember("/notes/a.md", 142.6);
    expect(useReadingPosition.getState().recall("/notes/a.md")).toBe(143);

    store.remember("/notes/a.md", 0);
    expect(useReadingPosition.getState().recall("/notes/a.md")).toBe(0);
    expect("/notes/a.md" in useReadingPosition.getState().positions).toBe(true);
  });

  it("evicts the least recently updated entries beyond 500 paths", () => {
    const store = useReadingPosition.getState();
    for (let i = 0; i < 501; i++) {
      store.remember(`/docs/file-${i}.md`, i + 1);
    }

    const afterInsert = useReadingPosition.getState();
    expect(Object.keys(afterInsert.positions)).toHaveLength(500);
    expect(afterInsert.recall("/docs/file-0.md")).toBe(0);
    expect(afterInsert.recall("/docs/file-1.md")).toBe(2);
    expect(afterInsert.recall("/docs/file-500.md")).toBe(501);

    // Touching file-1 refreshes its recency before inserting file-501.
    store.remember("/docs/file-1.md", 999);
    store.remember("/docs/file-501.md", 502);

    const afterRefresh = useReadingPosition.getState();
    expect(afterRefresh.recall("/docs/file-1.md")).toBe(999);
    expect(afterRefresh.recall("/docs/file-2.md")).toBe(0);
  });

  it("forgets stored positions and leaves state unchanged for absent paths", () => {
    const store = useReadingPosition.getState();
    store.remember("/docs/a.md", 80);
    const prevRef = useReadingPosition.getState().positions;

    store.forget("/docs/unknown.md");
    expect(useReadingPosition.getState().positions).toBe(prevRef);

    store.forget("/docs/a.md");
    expect(useReadingPosition.getState().recall("/docs/a.md")).toBe(0);
    expect("/docs/a.md" in useReadingPosition.getState().positions).toBe(false);
  });
});
