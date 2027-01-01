import { beforeEach, describe, expect, it } from "vitest";

import { useRecent } from "./recent";

describe("useRecent", () => {
  beforeEach(() => {
    localStorage.clear();
    useRecent.setState({ files: [], removed: [] });
  });

  it("remembers paths with POSIX or Windows basenames and deduplicates by recency", () => {
    const store = useRecent.getState();
    store.remember("/notes/readme.md");
    store.remember("C:\\docs\\guide.md");
    store.remember("/notes/readme.md");

    const files = useRecent.getState().files;
    expect(files.map((f) => ({ path: f.path, name: f.name }))).toEqual([
      { path: "/notes/readme.md", name: "readme.md" },
      { path: "C:\\docs\\guide.md", name: "guide.md" },
    ]);
  });

  it("caps recent files at 10 entries", () => {
    const store = useRecent.getState();
    for (let i = 0; i < 12; i++) {
      store.remember(`/docs/file-${i}.md`);
    }

    const paths = useRecent.getState().files.map((f) => f.path);
    expect(paths).toHaveLength(10);
    expect(paths[0]).toBe("/docs/file-11.md");
    expect(paths[9]).toBe("/docs/file-2.md");
  });

  it("blocks re-remembering removed paths until cleared and caps removed history at 100", () => {
    const store = useRecent.getState();
    store.remember("/docs/a.md");
    store.remove("/docs/a.md");
    store.remember("/docs/a.md");

    expect(useRecent.getState().files).toEqual([]);
    expect(useRecent.getState().removed).toEqual(["/docs/a.md"]);

    store.clear();
    expect(useRecent.getState().removed).toEqual([]);
    store.remember("/docs/a.md");
    expect(useRecent.getState().files).toHaveLength(1);

    for (let i = 0; i < 101; i++) {
      store.remove(`/docs/old-${i}.md`);
    }
    const removed = useRecent.getState().removed;
    expect(removed).toHaveLength(100);
    expect(removed[0]).toBe("/docs/old-1.md");
    expect(removed[99]).toBe("/docs/old-100.md");
  });
});
