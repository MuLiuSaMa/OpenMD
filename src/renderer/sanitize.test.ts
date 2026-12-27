import { describe, expect, it } from "vitest";

import { sanitizeHtml } from "./sanitize";

describe("sanitizeHtml", () => {
  it("strips dangerous protocols on links and media while keeping safe ones", () => {
    const html = sanitizeHtml(
      [
        '<a href="javascript:alert(1)">js</a>',
        '<a href="https://example.com">https</a>',
        '<a href="mailto:test@example.com">mail</a>',
        '<a href="file:///F:/notes/doc.md">local</a>',
        '<img src="https://example.com/a.png" alt="ok">',
        '<img src="data:text/html,<script>alert(1)</script>" alt="data">',
      ].join(""),
    );

    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:text/html");
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('href="mailto:test@example.com"');
    expect(html).toContain('href="file:///F:/notes/doc.md"');
    expect(html).toContain('src="https://example.com/a.png"');
  });

  it("removes file: URLs from media attributes but allows them on links", () => {
    const html = sanitizeHtml(
      [
        '<img src="file:///C:/secret.png" alt="img">',
        '<img srcset="  FILE:///C:/secret-2x.png 2x" alt="set">',
        '<video poster="file:///C:/poster.jpg" src="https://example.com/v.mp4"></video>',
        '<a href="file:///C:/readme.md">Open</a>',
      ].join(""),
    );

    expect(html).toContain('<img alt="img">');
    expect(html).not.toMatch(/\ssrcset=/i);
    expect(html).not.toMatch(/\sposter=/i);
    expect(html).not.toContain("secret.png");
    expect(html).toContain('src="https://example.com/v.mp4"');
    expect(html).toContain('href="file:///C:/readme.md"');
  });

  it("enforces sandbox and referrerpolicy on iframes", () => {
    const html = sanitizeHtml(
      '<iframe src="https://example.com/embed" sandbox="allow-scripts" referrerpolicy="unsafe-url"></iframe>',
    );

    expect(html).toContain('sandbox="allow-same-origin"');
    expect(html).toContain('referrerpolicy="no-referrer"');
    expect(html).not.toContain("allow-scripts");
    expect(html).not.toContain("unsafe-url");
  });

  it("strips case-insensitive event handlers and srcdoc while preserving custom elements", () => {
    const html = sanitizeHtml(
      '<custom-card data-id="42" OnMouseOver="evil()" ONERROR="evil()"><svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"></circle></svg></custom-card><iframe SRCDOC="<p>hi</p>"></iframe>',
    );

    expect(html).toContain("<custom-card");
    expect(html).toContain('data-id="42"');
    expect(html).toContain("<svg");
    expect(html).toContain("<circle");
    expect(html).not.toMatch(/onmouseover/i);
    expect(html).not.toMatch(/onerror/i);
    expect(html).not.toMatch(/srcdoc/i);
  });
});
