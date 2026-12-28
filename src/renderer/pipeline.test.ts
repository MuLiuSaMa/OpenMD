import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
}));

import {
  dirnameOf,
  frontmatterLineOffset,
  isMarpDoc,
  renderFull,
  resolveLocalPath,
  stripFrontmatter,
} from "./pipeline";

describe("frontmatter and marp helpers", () => {
  it("detects marp boolean and string flags", () => {
    expect(isMarpDoc({ marp: true })).toBe(true);
    expect(isMarpDoc({ marp: "true" })).toBe(true);
    expect(isMarpDoc({ marp: false })).toBe(false);
    expect(isMarpDoc({ marp: "false" })).toBe(false);
    expect(isMarpDoc({})).toBe(false);
    expect(isMarpDoc(null)).toBe(false);
  });

  it("strips BOM and frontmatter and computes frontmatter line offset", () => {
    const withFm = "\uFEFF---\r\ntitle: Demo\r\nmarp: true\r\n---\r\n# Body\r\n";
    expect(stripFrontmatter(withFm)).toBe("# Body\r\n");
    expect(frontmatterLineOffset(withFm)).toBe(4);

    expect(stripFrontmatter("\uFEFF# Plain")).toBe("# Plain");
    expect(frontmatterLineOffset("# Plain")).toBe(0);
  });
});

describe("path helpers", () => {
  it("resolves relative, parent, encoded, and absolute local paths", () => {
    expect(resolveLocalPath("img/pic%201.png", "/vault/notes")).toBe("/vault/notes/img/pic 1.png");
    expect(resolveLocalPath("../shared/a.png", "/vault/notes")).toBe("/vault/shared/a.png");
    expect(resolveLocalPath("./sub/../a.png", "C:\\docs\\md")).toBe("C:\\docs\\md\\a.png");
    expect(resolveLocalPath("/abs/pic.png", "/vault")).toBe("/abs/pic.png");
    expect(resolveLocalPath("D:\\abs\\pic%202.png", "C:\\docs")).toBe("D:\\abs\\pic 2.png");
    expect(resolveLocalPath("\\\\srv\\share\\pic.png", "C:\\docs")).toBe("\\\\srv\\share\\pic.png");
    expect(resolveLocalPath("%E0%A4%A.png", "/vault")).toBe("/vault/%E0%A4%A.png");
  });

  it("extracts parent directory for posix and windows paths", () => {
    expect(dirnameOf("/a/b/c.md")).toBe("/a/b");
    expect(dirnameOf("C:\\docs\\note.md")).toBe("C:\\docs");
    expect(dirnameOf("note.md")).toBe("note.md");
    expect(dirnameOf("/note.md")).toBe("/note.md");
  });
});

describe("renderFull pipeline", () => {
  it("strips leading BOM so headings render and counts body words", () => {
    const result = renderFull("\uFEFF---\ntitle: Test\n---\n# Heading\n\nOne two three\n");
    expect(result.html).toContain("<h1");
    expect(result.frontmatter).toEqual({ title: "Test" });
    expect(result.wordCount).toBe(5);
  });

  it("ignores non-object or invalid YAML frontmatter", () => {
    expect(renderFull("---\n- item\n---\nBody\n").frontmatter).toBeNull();
    expect(renderFull("---\n: [\n---\nBody\n").frontmatter).toBeNull();
  });

  it("applies rtl/auto direction, source-line attrs, and Windows local links", () => {
    const html = renderFull(
      '<div dir="rtl">\n\nשלום\n\n</div>\n\nOutside [win](<C:\\notes\\my file.md>) [unc](\\\\\\\\srv\\share\\doc.md)\n',
    ).html;

    expect(html).toContain('dir="rtl"');
    expect(html).toContain('dir="auto"');
    expect(html).toContain('data-source-line="');
    expect(html).toContain('href="file:///C:/notes/my%20file.md"');
    expect(html).toContain('href="file://srv/share/doc.md"');
  });

  it("resolves relative media and srcset paths against baseDir", () => {
    const result = renderFull(
      '![alt](img/a.png)\n\n<video poster="poster.jpg" src="https://example.com/v.mp4"></video>\n\n<img srcset="thumb.png 1x, https://example.com/hi.png 2x">\n',
      "/vault/notes",
    );

    expect(result.assetPaths).toEqual([
      "/vault/notes/img/a.png",
      "/vault/notes/poster.jpg",
      "/vault/notes/thumb.png",
    ]);
    expect(result.html).toContain('data-original-src="img/a.png"');
    expect(result.html).toContain('data-original-poster="poster.jpg"');
    expect(result.html).toContain("asset://localhost/%2Fvault%2Fnotes%2Fthumb.png 1x, https://example.com/hi.png 2x");
  });
});
