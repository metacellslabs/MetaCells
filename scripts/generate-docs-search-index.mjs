import fs from 'node:fs';
import path from 'node:path';

const DOCS_ROOT = path.resolve('docs');
const OUT_FILE = path.resolve('../../docs-site/static/search-index.json');

const includePatterns = [
  /^intro\.md$/,
  /^welcome\.md$/,
  /^quickstart\.md$/,
  /^app-[^/]+\.md$/,
  /^app-help-reference\/[^/]+\.md$/,
  /^products\/[^/]+\.md$/,
  /^setup\/[^/]+\.md$/,
  /^integrators\/[^/]+\.md$/,
  /^learn\/[^/]+\.md$/,
  /^solutions\/[^/]+\.md$/,
  /^miscellaneous\/[^/]+\.md$/,
];

function walk(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return full;
  });
}

function parseFrontmatter(raw) {
  if (!raw.startsWith('---\n')) return [{}, raw];
  const end = raw.indexOf('\n---\n', 4);
  if (end === -1) return [{}, raw];
  const frontmatter = {};
  const body = raw.slice(end + 5);
  for (const line of raw.slice(4, end).split('\n')) {
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (match) frontmatter[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
  return [frontmatter, body];
}

function titleFromBody(body, fallback) {
  const heading = /^#\s+(.+)$/m.exec(body);
  return heading ? heading[1].trim() : fallback;
}

function routeFromRel(rel, frontmatter) {
  if (frontmatter.slug) {
    const slug = frontmatter.slug.replace(/^\/+/, '').replace(/\/+$/, '');
    return slug ? `/docs/${slug}` : '/docs/';
  }
  const withoutExt = rel.replace(/\.mdx?$/, '');
  if (withoutExt === 'intro') return '/docs/';
  if (withoutExt.endsWith('/intro')) {
    return `/docs/${withoutExt.replace(/\/intro$/, '')}/`;
  }
  return `/docs/${withoutExt}`;
}

function stripMarkdown(body) {
  return body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
    .replace(/[`*_>#|[\]()-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const records = walk(DOCS_ROOT)
  .filter((file) => /\.mdx?$/.test(file))
  .map((file) => path.relative(DOCS_ROOT, file).replace(/\\/g, '/'))
  .filter((rel) => includePatterns.some((pattern) => pattern.test(rel)))
  .sort()
  .map((rel) => {
    const raw = fs.readFileSync(path.join(DOCS_ROOT, rel), 'utf8');
    const [frontmatter, body] = parseFrontmatter(raw);
    const title = titleFromBody(body, rel.replace(/\.mdx?$/, ''));
    const headings = Array.from(body.matchAll(/^#{2,3}\s+(.+)$/gm)).map((match) =>
      match[1].trim(),
    );
    return {
      title,
      path: routeFromRel(rel, frontmatter),
      section: rel.split('/')[0],
      headings,
      text: stripMarkdown(body).slice(0, 4000),
    };
  });

fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
fs.writeFileSync(
  OUT_FILE,
  `${JSON.stringify({ generatedAt: new Date().toISOString(), records }, null, 2)}\n`,
);

console.log(`Generated ${records.length} docs search records at ${OUT_FILE}`);
