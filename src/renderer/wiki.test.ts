import MarkdownIt from "markdown-it";
import { describe, expect, it } from "vitest";

import { wikiPlugin } from "./wiki";

function createMd() {
  return new MarkdownIt().use(wikiPlugin);
}

describe("wikiPlugin", () => {
  it("renders plain, aliased, and sectioned wiki links", () => {
    const md = createMd();
    expect(md.renderInline("[[Note]]")).toBe(
      '<a class="wiki-link" href="#" data-wiki-target="Note">Note</a>',
    );
    expect(md.renderInline("[[Note|Alias]]")).toBe(
      '<a class="wiki-link" href="#" data-wiki-target="Note">Alias</a>',
    );
    expect(md.renderInline("[[Note#Heading]]")).toBe(
      '<a class="wiki-link" href="#" data-wiki-target="Note" data-wiki-section="Heading">Note</a>',
    );
    expect(md.renderInline("[[Note#Heading|Custom]]")).toBe(
      '<a class="wiki-link" href="#" data-wiki-target="Note" data-wiki-section="Heading">Custom</a>',
    );
  });

  it("trims whitespace and falls back cleanly on empty label or section", () => {
    const md = createMd();
    expect(md.renderInline("[[  Folder/Doc #  Sec  |  Label  ]]")).toBe(
      '<a class="wiki-link" href="#" data-wiki-target="Folder/Doc" data-wiki-section="Sec">Label</a>',
    );
    expect(md.renderInline("[[Doc|   ]]")).toBe(
      '<a class="wiki-link" href="#" data-wiki-target="Doc">Doc</a>',
    );
    expect(md.renderInline("[[Doc#   ]]")).toBe(
      '<a class="wiki-link" href="#" data-wiki-target="Doc">Doc</a>',
    );
  });

  it("renders wiki embeds with optional section and label", () => {
    const md = createMd();
    expect(md.renderInline("![[diagram.png]]")).toBe(
      '<span class="wiki-embed" data-wiki-target="diagram.png">diagram.png</span>',
    );
    expect(md.renderInline("![[Guide#Setup|Install]]")).toBe(
      '<span class="wiki-embed" data-wiki-target="Guide" data-wiki-section="Setup">Install</span>',
    );
  });

  it("ignores malformed or empty wiki syntax", () => {
    const md = createMd();
    expect(md.renderInline("[[unclosed")).toBe("[[unclosed");
    expect(md.renderInline("[[   ]]")).toBe("[[   ]]");
    expect(md.renderInline("![[   ]]")).toBe("![[   ]]");
    expect(md.renderInline("[[#Heading]]")).toBe("[[#Heading]]");
    expect(md.renderInline("[[|Label]]")).toBe("[[|Label]]");
    expect(md.renderInline("[[line1\nline2]]")).toBe("[[line1\nline2]]");
    expect(md.renderInline("[[outer [[inner]]]]")).toBe(
      '[[outer <a class="wiki-link" href="#" data-wiki-target="inner">inner</a>]]',
    );
  });

  it("escapes HTML in target, section, and label and works inside inline formatting", () => {
    const md = createMd();
    expect(md.renderInline('[[a"b<c>#s"1|x<y>&z]]')).toBe(
      '<a class="wiki-link" href="#" data-wiki-target="a&quot;b&lt;c&gt;" data-wiki-section="s&quot;1">x&lt;y&gt;&amp;z</a>',
    );
    expect(md.renderInline("**[[BoldNote]]**")).toBe(
      '<strong><a class="wiki-link" href="#" data-wiki-target="BoldNote">BoldNote</a></strong>',
    );
  });
});
