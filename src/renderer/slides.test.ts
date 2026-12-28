import { describe, expect, it } from "vitest";

import { splitSlides } from "./slides";

describe("splitSlides", () => {
  it("returns an empty array for empty or whitespace-only content", () => {
    expect(splitSlides("")).toEqual([]);
    expect(splitSlides("   \n\t\n  ")).toEqual([]);
  });

  it("returns a single trimmed slide when there are no thematic breaks", () => {
    expect(splitSlides("\n  # Single Slide\n\nBody text\n  ")).toEqual([
      "# Single Slide\n\nBody text",
    ]);
  });

  it("splits only on top-level thematic breaks and drops empty slides", () => {
    const content = [
      "---",
      "# Slide 1",
      "",
      "```md",
      "---",
      "```",
      "",
      "---",
      "---",
      "> Quoted",
      "> ---",
      "",
      "Setext Heading",
      "---",
      "---",
      "",
    ].join("\n");

    expect(splitSlides(content)).toEqual([
      "# Slide 1\n\n```md\n---\n```",
      "> Quoted\n> ---\n\nSetext Heading\n---",
    ]);
  });
});
