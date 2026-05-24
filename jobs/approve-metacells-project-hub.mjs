import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = process.cwd();
const apiBaseUrl = String(process.env.HUB_API_BASE_URL || 'https://hub.metacells.dev').replace(/\/+$/, '');
const username = String(process.env.HUB_USERNAME || process.argv[2] || '').trim();
const namespace = String(process.env.HUB_NAMESPACE || username || '').trim();

if (!username) {
  console.error('Usage: node jobs/approve-metacells-project-hub.mjs <username>');
  process.exit(1);
}

async function readPassword() {
  if (process.env.HUB_PASSWORD) return String(process.env.HUB_PASSWORD);
  if (!process.stdin.isTTY) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString('utf8').trim();
  }
  process.stdout.write('Hub password: ');
  try {
    execFileSync('stty', ['-echo'], { stdio: ['inherit', 'ignore', 'ignore'] });
  } catch (_error) {
    // Ignore.
  }
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk));
    if (Buffer.concat(chunks).toString('utf8').includes('\n')) break;
  }
  try {
    execFileSync('stty', ['echo'], { stdio: ['inherit', 'ignore', 'ignore'] });
  } catch (_error) {
    // Ignore.
  }
  process.stdout.write('\n');
  return Buffer.concat(chunks).toString('utf8').trim();
}

async function fetchJson(url, options, label) {
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const response = await fetch(url, options);
    const payload = await response.json().catch(() => ({}));
    if (response.ok) return payload;
    const message = String(payload.message || response.statusText || '').trim();
    if (response.status === 429 && attempt < 4) {
      const retryMatch = message.match(/retry in\s+(\d+)\s+seconds/i);
      const retrySeconds = retryMatch ? Number(retryMatch[1]) : 60;
      const waitMs = Math.max(5_000, Math.min(90_000, (retrySeconds + 2) * 1000));
      console.log(`${label} rate-limited; waiting ${Math.round(waitMs / 1000)}s`);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      continue;
    }
    const error = new Error(`${label} failed [${response.status}]: ${message}`);
    error.status = response.status;
    throw error;
  }
  throw new Error(`${label} failed`);
}

async function login(password) {
  const payload = await fetchJson(
    `${apiBaseUrl}/api/auth/login`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    },
    'Hub login',
  );
  const token = String(payload.token || '').trim();
  if (!token) throw new Error('Hub login did not return a token');
  return token;
}

function solutionUrl(item) {
  const type = String(item.type || '').toLowerCase();
  const slug = String(item.slug || item.id || '').trim();
  if (!type || !slug) return '';
  return `${apiBaseUrl}/@${encodeURIComponent(namespace)}/${encodeURIComponent(type)}s/${encodeURIComponent(slug)}`;
}

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'jobs', 'hub-export', 'metacells-project', 'manifest.json'), 'utf8'));
const expectedTitles = new Set([
  'MetaCells Project Workflow Library',
  ...manifest.formulas.map((item) => String(item.title || '').trim()).filter(Boolean),
]);

const token = await login(await readPassword());
const mine = await fetchJson(
  `${apiBaseUrl}/api/solutions/my`,
  { headers: { Authorization: `Bearer ${token}` } },
  'List my solutions',
);

const matching = (Array.isArray(mine) ? mine : [])
  .filter((item) => expectedTitles.has(String(item.title || '').trim()))
  .sort((left, right) => String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')));

const latestByTitle = new Map();
for (const item of matching) {
  const title = String(item.title || '').trim();
  if (!latestByTitle.has(title)) latestByTitle.set(title, item);
}

const results = [];
let adminPublishAvailable = true;
for (const title of expectedTitles) {
  const item = latestByTitle.get(title);
  if (!item) {
    results.push({ title, found: false });
    continue;
  }
  let current = item;
  if (String(item.status || '') !== 'PUBLISHED' && adminPublishAvailable) {
    try {
      current = await fetchJson(
        `${apiBaseUrl}/api/admin/solutions/${encodeURIComponent(item.id)}/status`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            status: 'PUBLISHED',
            comment: 'Published MetaCells project workflow library from local app export.',
          }),
        },
        `Publish ${title}`,
      );
      console.log(`Published: ${title}`);
    } catch (error) {
      if (error.status === 403) {
        adminPublishAvailable = false;
        console.log('Admin publish endpoint denied; leaving remaining items in review state.');
      } else {
        throw error;
      }
    }
  }
  results.push({
    title,
    found: true,
    id: String(current.id || item.id || ''),
    type: String(current.type || item.type || ''),
    status: String(current.status || item.status || ''),
    slug: String(current.slug || item.slug || ''),
    url: solutionUrl(current.slug ? current : item),
  });
}

const outputPath = path.join(root, 'jobs', 'hub-export', 'metacells-project', 'publish-results-all.json');
fs.writeFileSync(
  outputPath,
  JSON.stringify(
    {
      apiBaseUrl,
      namespace,
      checkedAt: new Date().toISOString(),
      adminPublishAvailable,
      solutions: results,
    },
    null,
    2,
  ),
);
console.log(`Matched ${results.filter((item) => item.found).length}/${expectedTitles.size}`);
console.log(path.relative(root, outputPath));
