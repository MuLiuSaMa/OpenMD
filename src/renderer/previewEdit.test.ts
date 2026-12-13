// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { applyLinePatches, collectPatches, patchFromBlock, shiftForLine } from "./previewEdit";

function makeBlock(tag: string, text: string, start?: number, end?: number): HTMLElement {
  const el = document.createElement(tag);
  el.textContent = text;
  if (start !== undefined) el.dataset.sourceLine = String(start);
  if (end !== undefined) el.dataset.sourceEnd = String(end);
  return el;
}

function recordMutations(article: HTMLElement, fn: () => void): MutationRecord[] {
  const observer = new MutationObserver(() => {});
  observer.observe(article, { childList: true, subtree: true, characterData: true });
  fn();
  const records = observer.takeRecords();
  observer.disconnect();
  return records;
}

describe("patchFromBlock", () => {
  it("returns null when detached or missing valid source range", () => {
    expect(patchFromBlock(makeBlock("p", "hello", 0, 1))).toBeNull();

    const article = document.createElement("article");
    const unmarked = makeBlock("p", "hello");
    const invalid = makeBlock("p", "bad");
    invalid.dataset.sourceLine = "abc";
    invalid.dataset.sourceEnd = "1";
    article.append(unmarked, invalid);

    expect(patchFromBlock(unmarked)).toBeNull();
    expect(patchFromBlock(invalid)).toBeNull();
  });

  it("extracts range and converted markdown lines for an attached marked block", () => {
    const article = document.createElement("article");
    const h2 = makeBlock("h2", "Title", 3, 4);
    article.appendChild(h2);

    expect(patchFromBlock(h2)).toEqual({ start: 3, end: 4, lines: ["## Title"], el: h2 });
  });
});

describe("collectPatches", () => {
  it("deduplicates characterData edits within the same marked block", () => {
    const article = document.createElement("article");
    const p = makeBlock("p", "old", 2, 3);
    article.appendChild(p);

    const records = recordMutations(article, () => {
      p.firstChild!.textContent = "mid";
      p.firstChild!.textContent = "new";
    });

    expect(collectPatches(article, records)).toEqual({
      fallback: false,
      patches: [{ start: 2, end: 3, lines: ["new"], el: p }],
    });
  });

  it("anchors inserted top-level blocks and strips stale source attributes", () => {
    const article = document.createElement("article");
    const p1 = makeBlock("p", "first", 0, 1);
    const p3 = makeBlock("p", "third", 4, 5);
    article.append(p1, p3);

    const insertedAfter = makeBlock("p", "second", 99, 100);
    const insertedBefore = makeBlock("p", "zero", 88, 89);
    const records = recordMutations(article, () => {
      p1.after(insertedAfter);
      p1.before(insertedBefore);
    });

    const result = collectPatches(article, records);
    expect(result.fallback).toBe(false);
    expect(insertedAfter.dataset.sourceLine).toBeUndefined();
    expect(insertedAfter.dataset.sourceEnd).toBeUndefined();
    expect(result.patches).toEqual([
      { start: 0, end: 0, lines: ["zero"], el: insertedBefore },
      { start: 1, end: 1, lines: ["second"], el: insertedAfter },
    ]);
  });

  it("sets fallback for unanchored insertions or direct article text mutations", () => {
    const article = document.createElement("article");
    const looseText = document.createTextNode("raw");
    article.appendChild(looseText);
    const textRecords = recordMutations(article, () => { looseText.textContent = "changed"; });
    expect(collectPatches(article, textRecords).fallback).toBe(true);

    const emptyArticle = document.createElement("article");
    const addRecords = recordMutations(emptyArticle, () => { emptyArticle.appendChild(makeBlock("p", "orphan")); });
    expect(collectPatches(emptyArticle, addRecords).fallback).toBe(true);
  });

  it("emits deletion patches only for disconnected blocks and sorts by start", () => {
    const article = document.createElement("article");
    const other = document.createElement("div");
    const p1 = makeBlock("p", "one", 0, 1);
    const p2 = makeBlock("p", "two", 2, 3);
    const p3 = makeBlock("p", "three", 4, 5);
    article.append(p1, p2, p3);
    document.body.append(article, other);

    const records = recordMutations(article, () => {
      p3.firstChild!.textContent = "THREE";
      p1.remove();
      other.appendChild(p2);
    });
    const result = collectPatches(article, records);
    article.remove();
    other.remove();

    expect(result.fallback).toBe(false);
    expect(result.patches).toEqual([
      { start: 0, end: 1, lines: [], el: p1 },
      { start: 4, end: 5, lines: ["THREE"], el: p3 },
    ]);
  });
});

describe("applyLinePatches and shiftForLine", () => {
  it("splices patches with lineOffset, eats trailing blank on delete, and tracks shifts", () => {
    const source = "---\ntitle: Demo\n---\nfirst\n\nsecond\nthird";
    const delEl = makeBlock("p", "first", 0, 1);
    const repEl = makeBlock("h1", "Second Updated", 2, 3);
    const insEl = makeBlock("p", "inserted", 3, 3);
    const result = applyLinePatches(source, [
      { start: 0, end: 1, lines: [], el: delEl },
      { start: 2, end: 3, lines: ["# Second Updated"], el: repEl },
      { start: 3, end: 3, lines: ["", "inserted"], el: insEl },
    ], 3);

    expect(result.text).toBe("---\ntitle: Demo\n---\n# Second Updated\n\ninserted\nthird");
    expect(result.remapped).toEqual([
      { el: delEl, start: 0, end: 0 },
      { el: repEl, start: 0, end: 1 },
      { el: insEl, start: 1, end: 3 },
    ]);
    expect(result.shifts).toEqual([{ from: 1, delta: -2 }, { from: 3, delta: -2 }, { from: 3, delta: 0 }]);
    expect([0, 1, 3].map((line) => shiftForLine(result.shifts, line))).toEqual([0, -2, 0]);
  });
});
