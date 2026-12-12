// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import katex from "katex";
import { blockToMarkdown } from "./backconvert";
import { renderFull } from "./pipeline";

/** 取一段 HTML 的第一个元素,模拟预览编辑里各块级元素回写时的结构。 */
function block(html: string): HTMLElement {
  const holder = document.createElement("div");
  holder.innerHTML = html;
  const el = holder.firstElementChild;
  if (!(el instanceof HTMLElement)) throw new Error("no element");
  return el;
}

describe("preview block → markdown", () => {
  it("converts paragraph and headings", () => {
    expect(blockToMarkdown(block("<p>hello</p>"))).toBe("hello");
    expect(blockToMarkdown(block("<h2>hello</h2>"))).toBe("## hello");
  });

  it("converts quote and lists", () => {
    expect(blockToMarkdown(block("<blockquote><p>hello</p></blockquote>"))).toBe("> hello");
    expect(blockToMarkdown(block("<ul><li>hello</li></ul>"))).toMatch(/^-\s+hello$/);
    expect(blockToMarkdown(block("<ol><li>hello</li></ol>"))).toMatch(/^1\.\s+hello$/);
    const task = block(
      '<ul class="contains-task-list"><li class="task-list-item">' +
        '<input type="checkbox" class="task-list-item-checkbox"> hello</li></ul>',
    );
    expect(blockToMarkdown(task)).toMatch(/^-\s+\[ \]\s+hello$/);
  });

  it("converts fenced code, tables and horizontal rules", () => {
    expect(blockToMarkdown(block("<pre><code>const a = 1;</code></pre>"))).toBe(
      "```\nconst a = 1;\n```",
    );
    const table = block(
      "<table><thead><tr><th>A</th><th>B</th></tr></thead>" +
        "<tbody><tr><td></td><td></td></tr></tbody></table>",
    );
    expect(blockToMarkdown(table)).toContain("| A | B |");
    expect(blockToMarkdown(block("<hr>"))).toBe("---");
  });

  it("round-trips display math as a block", () => {
    const holder = document.createElement("div");
    holder.innerHTML = katex.renderToString("2^{53}-1", { displayMode: true });
    const math = block(`<section>${holder.innerHTML}</section>`);
    expect(blockToMarkdown(math).trim()).toBe("$$\n2^{53}-1\n$$");

    // 渲染器真实产出的块(包了 section/eqn)也要走块级回写。
    const rendered = document.createElement("div");
    rendered.innerHTML = renderFull("$$\n2^{53}-1\n$$").html;
    const first = rendered.firstElementChild as HTMLElement;
    expect(blockToMarkdown(first).trim()).toBe("$$\n2^{53}-1\n$$");
  });
});
