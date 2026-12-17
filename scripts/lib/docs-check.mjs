import fs from "node:fs";
import path from "node:path";
import { extractHeadings, slugifyHeading } from "./markdown.mjs";

const ROOT_FILES = ["README.md", "CONTRIBUTING.md", "DEPLOYMENTS.md", "ROADMAP.md", "SECURITY.md"];

export function collectMarkdownFiles(root) {
  const files = [];
  for (const name of [...ROOT_FILES, "CHANGELOG.md"]) {
    if (fs.existsSync(path.join(root, name))) files.push(name);
  }
  const examplesReadme = "examples/README.md";
  if (fs.existsSync(path.join(root, examplesReadme))) files.push(examplesReadme);
  const docsDir = path.join(root, "docs");
  if (fs.existsSync(docsDir)) {
    for (const entry of fs.readdirSync(docsDir).sort()) {
      if (entry.endsWith(".md")) files.push(path.posix.join("docs", entry));
    }
  }
  return files;
}

/** Removes fenced code blocks so examples inside documentation are not link-checked. */
function stripFences(markdown) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const output = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) output.push(line);
  }
  return output.join("\n");
}

export function checkFences(markdown) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let open = null;
  for (let index = 0; index < lines.length; index += 1) {
    if (/^\s*```/.test(lines[index])) {
      open = open === null ? index + 1 : null;
    }
  }
  return open === null ? null : `unclosed code fence opened on line ${open}`;
}

function extractLinks(markdown) {
  const text = stripFences(markdown);
  const links = [];
  // Bracket/paren sequences inside inline code (for example a regex such as
  // `/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/`) are not Markdown links.
  const codeSpans = [];
  const codePattern = /(`+)[\s\S]*?\1/g;
  let codeMatch;
  while ((codeMatch = codePattern.exec(text)) !== null) {
    codeSpans.push([codeMatch.index, codeMatch.index + codeMatch[0].length]);
  }
  const pattern = /(!?\[[^\]]*\]\(([^)]+)\))/g;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    if (codeSpans.some(([start, end]) => match.index >= start && match.index < end)) continue;
    const raw = match[2].trim();
    const target = raw.replace(/\s+"[^"]*"$/, "").trim().replace(/^<|>$/g, "");
    links.push({ raw, target });
  }
  return links;
}

function headingIds(markdown) {
  return new Set(extractHeadings(markdown).map((heading) => heading.id));
}

function anchorId(anchor) {
  try {
    return slugifyHeading(decodeURIComponent(anchor));
  } catch {
    return slugifyHeading(anchor);
  }
}

/**
 * Validates local relative links, heading anchors and balanced code fences
 * across the documentation set. External URLs are not fetched in CI.
 */
export function checkDocs(root) {
  const files = collectMarkdownFiles(root);
  const errors = [];
  const cache = new Map();
  const read = (relative) => {
    if (!cache.has(relative)) cache.set(relative, fs.readFileSync(path.join(root, relative), "utf8"));
    return cache.get(relative);
  };

  for (const relative of files) {
    const markdown = read(relative);
    const fenceError = checkFences(markdown);
    if (fenceError) errors.push(`${relative}: ${fenceError}`);

    for (const { target } of extractLinks(markdown)) {
      if (!target || /^(?:https?:|mailto:|tel:|data:|#)/i.test(target)) continue;
      const hashIndex = target.indexOf("#");
      const rawPath = hashIndex === -1 ? target : target.slice(0, hashIndex);
      const anchor = hashIndex === -1 ? "" : target.slice(hashIndex + 1);
      if (!rawPath) continue;
      let decoded;
      try {
        decoded = decodeURIComponent(rawPath);
      } catch {
        errors.push(`${relative}: malformed URL encoding in link ${target}`);
        continue;
      }
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(relative), decoded));
      if (resolved.startsWith("../") || resolved === "..") {
        errors.push(`${relative}: link escapes repository: ${target}`);
        continue;
      }
      const absolute = path.join(root, resolved);
      if (!fs.existsSync(absolute)) {
        errors.push(`${relative}: broken link ${target} (missing ${resolved})`);
        continue;
      }
      if (anchor && (resolved.endsWith(".md") || resolved.endsWith(".mdx"))) {
        const ids = headingIds(read(resolved));
        const wanted = anchorId(anchor);
        if (!ids.has(wanted)) {
          errors.push(`${relative}: missing heading anchor #${anchor} in ${resolved}`);
        }
      }
    }
  }
  return { files, errors };
}
