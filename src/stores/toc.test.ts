import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { extractToc, isObserverPaused, setActiveHeading, useToc } from "./toc";

describe("extractToc", () => {
  it("extracts h1-h6 entries with ids and trimmed text while skipping invalid headings", () => {
    const container = document.createElement("div");
    container.innerHTML = [
      '<h1 id="intro">  Introduction  </h1>',
      "<h2>Missing Id</h2>",
      '<h3 id="empty">   </h3>',
      '<h4 id="nested"><span>Nested</span> Text</h4>',
      '<h6 id="deep">Deep</h6>',
    ].join("");

    expect(extractToc(container)).toEqual([
      { id: "intro", text: "Introduction", level: 1 },
      { id: "nested", text: "Nested Text", level: 4 },
      { id: "deep", text: "Deep", level: 6 },
    ]);
  });
});

describe("useToc and setActiveHeading", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useToc.setState({ entries: [], activeId: null });
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });

  it("updates entries and activeId through store actions", () => {
    const entries = [{ id: "sec-1", text: "Section 1", level: 2 }];
    useToc.getState().setEntries(entries);
    useToc.getState().setActive("sec-1");

    expect(useToc.getState().entries).toEqual(entries);
    expect(useToc.getState().activeId).toBe("sec-1");
  });

  it("sets active heading and pauses the scroll observer for 800ms", () => {
    expect(isObserverPaused()).toBe(false);

    setActiveHeading("heading-2");
    expect(useToc.getState().activeId).toBe("heading-2");
    expect(isObserverPaused()).toBe(true);

    vi.advanceTimersByTime(799);
    expect(isObserverPaused()).toBe(true);

    vi.advanceTimersByTime(1);
    expect(isObserverPaused()).toBe(false);
  });
});
