// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  articleToMarkdown,
  blockElementToMarkdown,
  blockToMarkdown,
  markdownFromHtml,
} from "./backconvert";

function el(html: string): HTMLElement {
  const holder = document.createElement("div");
  holder.innerHTML = html.trim();
  const node = holder.firstElementChild;
  if (!(node instanceof HTMLElement)) throw new Error("expected HTMLElement");
  return node;
}

describe("markdownFromHtml rules", () => {
  it("converts extended inline markup, abbreviations, and definition lists", () => {
    const inline = markdownFromHtml(
      '<p><mark>hi</mark> H<sub>2</sub>O x<sup>2</sup> <ins>add</ins> <abbr title="HyperText">HTML</abbr> <abbr>PLAIN</abbr></p>',
    );
    expect(inline).toBe("==hi== H~2~O x^2^ ++add++ *[HTML]: HyperText PLAIN");

    const deflist = markdownFromHtml("<dl><dt>Term</dt><dd>Definition</dd></dl>");
    expect(deflist.trim()).toBe("Term\n: Definition");
  });

  it("keeps raw HTML tags without markdown equivalents verbatim", () => {
    expect(markdownFromHtml("<p><kbd>Ctrl</kbd> <small>note</small> <u>u</u></p>")).toBe(
      "<kbd>Ctrl</kbd> <small>note</small> <u>u</u>",
    );
    expect(markdownFromHtml("<details><summary>More</summary>Body</details>")).toBe(
      "<details><summary>More</summary>Body</details>",
    );
  });

  it("restores data-original-src on images and preserves sized images as HTML", () => {
    const unsized = markdownFromHtml(
      '<img src="http://asset.localhost/a.png" data-original-src="img/a.png" alt="pic [1]" title=\'say "hi"\'>',
    );
    expect(unsized).toBe('![pic \\[1\\]](img/a.png "say \\"hi\\"")');

    const sized = markdownFromHtml(
      '<img src="http://asset.localhost/b.png" data-original-src="img/b.png" alt="b [2]" width="240" title=\'say "ok"\'>',
    );
    expect(sized).toBe('<img src="img/b.png" alt="b \\[2\\]" width="240" title="say &quot;ok&quot;">');

    const nonNumericWidth = markdownFromHtml(
      '<img src="http://asset.localhost/c.png" data-original-src="img/c.png" alt="c" width="50%">',
    );
    expect(nonNumericWidth).toBe("![c](img/c.png)");
  });

  it("converts inline and display KaTeX nodes and GitHub alerts", () => {
    expect(
      markdownFromHtml(
        '<p>Inline <span class="katex"><annotation encoding="application/x-tex">a+b</annotation>a+b</span> text</p>',
      ),
    ).toBe("Inline $a+b$ text");

    expect(markdownFromHtml('<span class="katex">x</span>')).toBe("$x$");

    expect(
      markdownFromHtml(
        '<span class="katex-display"><span class="katex"><annotation encoding="application/x-tex">E=mc^2</annotation></span></span>',
      ).trim(),
    ).toBe("$$\nE=mc^2\n$$");

    expect(
      markdownFromHtml(
        '<div class="markdown-alert markdown-alert-warning"><p class="markdown-alert-title">Warning</p><p>Watch out</p></div>',
      ).trim(),
    ).toBe("> [!WARNING]\n> Watch out");

    expect(
      markdownFromHtml(
        '<div class="markdown-alert markdown-alert-tip"><p class="markdown-alert-title">Custom</p><p>Line 1</p><p>Line 2</p></div>',
      ).trim(),
    ).toBe("> [!TIP] Custom\n> Line 1\n> Line 2");
  });
});

describe("blockElementToMarkdown and articleToMarkdown", () => {
  it("restores .md-rich and .md-mermaid blocks as fenced code", () => {
    const rich = el('<div class="md-rich" data-rich-kind="vega-lite" data-rich-src=\'{"mark":"bar"}\n\'>svg</div>');
    expect(blockElementToMarkdown(rich)).toBe('```vega-lite\n{"mark":"bar"}\n```');

    const richDefault = el('<div class="md-rich" data-rich-src="hello">x</div>');
    expect(blockToMarkdown(richDefault)).toBe("```text\nhello\n```");

    const mermaid = el('<div class="md-mermaid" data-mermaid-src="graph TD;\nA-->B;\r\n"><svg></svg></div>');
    expect(blockElementToMarkdown(mermaid)).toBe("```mermaid\ngraph TD;\nA-->B;\n```");
  });

  it("strips editor metadata and restores image src on raw-html and aligned blocks", () => {
    const raw = el(
      '<div data-raw-html="" data-source-line="1" data-source-end="3" contenteditable="true">' +
        '<img src="http://asset.localhost/a.png" data-original-src="assets/a.png" alt="logo"></div>',
    );
    expect(blockElementToMarkdown(raw)).toBe('<div><img src="assets/a.png" alt="logo"></div>');

    const aligned = el(
      '<p align="center" data-source-line="4"><img src="http://asset.localhost/x.png" data-original-src="./x.png" alt="x"></p>',
    );
    expect(blockElementToMarkdown(aligned)).toBe('<p align="center"><img src="./x.png" alt="x"></p>');

    const nonAligned = el('<p align="justify">Plain text</p>');
    expect(blockElementToMarkdown(nonAligned)).toBe("Plain text");
  });

  it("strips copy buttons and editor attributes before turndown conversion", () => {
    const codeBlock = el(
      '<pre data-source-line="0" data-source-end="2">' +
        '<button class="code-copy-btn">Copy</button>' +
        '<code class="language-ts" contenteditable="false">const x = 1;</code></pre>',
    );
    expect(blockElementToMarkdown(codeBlock)).toBe("```ts\nconst x = 1;\n```");
  });

  it("joins non-empty article blocks and ignores non-HTMLElement children", () => {
    const article = document.createElement("article");
    article.innerHTML =
      '<h1>Title</h1><p></p><svg viewBox="0 0 1 1"></svg><div class="md-mermaid" data-mermaid-src="graph LR; A-->B;"></div><p align="right">End</p>';

    expect(articleToMarkdown(article)).toBe(
      "# Title\n\n```mermaid\ngraph LR; A-->B;\n```\n\n<p align=\"right\">End</p>",
    );
  });
});
