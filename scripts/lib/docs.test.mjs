import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { escapeHtml, extractHeadings, renderMarkdown } from "./markdown.mjs";
import { checkDocs } from "./docs-check.mjs";
import { buildSite } from "./docs-site.mjs";

function makeRepo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wpay-docs-"));
  for (const [relative, content] of Object.entries(files)) {
    const absolute = path.join(root, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, content);
  }
  return root;
}

test("markdown renders headings, code fences, tables, lists and escapes raw HTML", () => {
  const markdown = [
    "# Title",
    "",
    "## Repeat",
    "## Repeat",
    "",
    "Hello <script>alert(1)</script> and `code <b>`",
    "",
    "```ts",
    "const x = '<tag>';",
    "```",
    "",
    "| A | B |",
    "| --- | --- |",
    "| 1 | 2 |",
    "",
    "- one",
    "- two",
  ].join("\n");
  const html = renderMarkdown(markdown);
  assert.match(html, /<h1 id="title">Title<\/h1>/);
  assert.match(html, /<h2 id="repeat">Repeat<\/h2>/);
  assert.match(html, /<h2 id="repeat-1">Repeat<\/h2>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /<code>code &lt;b&gt;<\/code>/);
  assert.match(html, /<pre><code class="language-ts">const x = &#39;&lt;tag&gt;&#39;;<\/code><\/pre>/);
  assert.match(html, /<table><thead><tr><th>A<\/th><th>B<\/th><\/tr><\/thead>/);
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  const headings = extractHeadings(markdown);
  assert.deepEqual(
    headings.map((heading) => [heading.level, heading.id]),
    [
      [1, "title"],
      [2, "repeat"],
      [2, "repeat-1"],
    ],
  );
});

test("markdown rewrites links and preserves code spans", () => {
  const html = renderMarkdown("[Guide](docs/guide.md#start) and `[not](link)`", {
    rewriteUrl: (url) => (url.startsWith("docs/") ? url.replace("docs/guide.md", "guide.html") : url),
  });
  assert.match(html, /<a href="guide.html#start">Guide<\/a>/);
  assert.match(html, /<code>\[not\]\(link\)<\/code>/);
  assert.equal(escapeHtml("\"&'<>"), "&quot;&amp;&#39;&lt;&gt;");
});

test("docs check finds broken links, anchors and unclosed fences", () => {
  const root = makeRepo({
    "README.md": [
      "# Readme",
      "[Good](docs/GUIDE.md)",
      "[Bad anchor](docs/GUIDE.md#missing)",
      "[Missing](docs/MISSING.md)",
      "```bash",
      "echo unclosed",
    ].join("\n"),
    "docs/GUIDE.md": "# Guide\n\n## Start here\n",
  });
  try {
    const result = checkDocs(root);
    assert.deepEqual(result.files.sort(), ["README.md", "docs/GUIDE.md"]);
    assert.ok(result.errors.some((error) => error.includes("missing heading anchor #missing")));
    assert.ok(result.errors.some((error) => error.includes("broken link docs/MISSING.md")));
    assert.ok(result.errors.some((error) => error.includes("unclosed code fence")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("docs check accepts valid relative links and ignores fenced examples", () => {
  const root = makeRepo({
    "README.md": "# Readme\n\n[Guide](docs/GUIDE.md#start-here) and slug `/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/` plus `[not](missing.md)`\n",
    "examples/README.md": "# Examples\n\n[Guide](../docs/GUIDE.md)\n",
    "docs/GUIDE.md": "# Guide\n\n## Start here\n\n```md\n[Ignored](missing.md)\n```\n",
  });
  try {
    const result = checkDocs(root);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.files.sort(), ["README.md", "docs/GUIDE.md", "examples/README.md"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("docs site builds pages, nav and rewrites links/assets", () => {
  const root = makeRepo({
    "README.md": "# W-Pay\n\n[Docs](docs/DEVELOPER_PORTAL.md) and [asset](docs/assets/mark.svg)\n",
    "docs/DEVELOPER_PORTAL.md": "# Portal\n\n[Quickstart](QUICKSTART.md) [Source](../scripts/tool.sh)\n",
    "docs/QUICKSTART.md": "# Quickstart\n\n[Portal](DEVELOPER_PORTAL.md)\n",
    "docs/API.md": "# API\n",
    "docs/ERRORS.md": "# Errors\n",
    "docs/ENVIRONMENT.md": "# Environment\n",
    "docs/assets/mark.svg": "<svg />",
    "examples/README.md": "# Examples\n\n[Quickstart](../docs/QUICKSTART.md)\n",
    "scripts/tool.sh": "#!/bin/sh\n",
  });
  try {
    const outDir = path.join(root, "docs", "dist");
    const result = buildSite({ root, outDir });
    assert.ok(result.pages.includes("index.html"));
    assert.ok(result.pages.includes("quickstart.html"));
    assert.ok(result.pages.includes("examples.html"));
    const index = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
    assert.match(index, /href="quickstart\.html"/);
    assert.match(
      index,
      /href="https:\/\/github\.com\/Win-Pay\/W-Pay\/blob\/main\/scripts\/tool\.sh"/,
    );
    assert.match(index, /<title>Portal — W-Pay docs<\/title>/);
    const readme = fs.readFileSync(path.join(outDir, "readme.html"), "utf8");
    assert.match(readme, /href="index\.html"/);
    assert.match(readme, /href="assets\/mark\.svg"/);
    assert.ok(fs.existsSync(path.join(outDir, "assets", "mark.svg")));
    const examples = fs.readFileSync(path.join(outDir, "examples.html"), "utf8");
    assert.match(examples, /href="quickstart\.html"/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
