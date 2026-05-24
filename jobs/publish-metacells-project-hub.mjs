import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = process.cwd();
const apiBaseUrl = String(process.env.HUB_API_BASE_URL || 'https://hub.metacells.dev').replace(/\/+$/, '');
const username = String(process.env.HUB_USERNAME || process.argv[2] || '').trim();
const namespace = String(process.env.HUB_NAMESPACE || username || '').trim();
const passwordFromEnv = String(process.env.HUB_PASSWORD || '');
const skipWorkbook =
  String(process.env.PUBLISH_SKIP_WORKBOOK || '').trim() === '1' ||
  process.argv.includes('--skip-workbook');
const privateDraft =
  String(process.env.PUBLISH_PRIVATE || '').trim() === '1' ||
  process.argv.includes('--private') ||
  process.argv.includes('--draft');
const startArg = process.argv.find((arg) => String(arg || '').startsWith('--start-formula='));
const startFormulaIndex = Math.max(
  0,
  Number(
    process.env.PUBLISH_START_FORMULA ||
      (startArg ? String(startArg).split('=').slice(1).join('=') : 0),
  ) || 0,
);

if (!username) {
  console.error('Usage: node jobs/publish-metacells-project-hub.mjs <username>');
  process.exit(1);
}

async function readPassword() {
  if (passwordFromEnv) return passwordFromEnv;
  if (!process.stdin.isTTY) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString('utf8').trim();
  }
  process.stdout.write('Hub password: ');
  try {
    execFileSync('stty', ['-echo'], { stdio: ['inherit', 'ignore', 'ignore'] });
  } catch (_error) {
    // Continue without hidden input when the terminal does not support stty.
  }
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk));
    if (Buffer.concat(chunks).toString('utf8').includes('\n')) break;
  }
  try {
    execFileSync('stty', ['echo'], { stdio: ['inherit', 'ignore', 'ignore'] });
  } catch (_error) {
    // Ignore terminal restore failures.
  }
  process.stdout.write('\n');
  return Buffer.concat(chunks).toString('utf8').trim();
}

function createShortDescription(description) {
  const text = String(description || '').trim().replace(/\s+/g, ' ');
  if (text.length <= 160) return text;
  return `${text.slice(0, 157).trimEnd()}...`;
}

function normalizeTagList(tags) {
  const seen = new Set();
  return (Array.isArray(tags) ? tags : [])
    .map((tag) => String(tag || '').trim().toLowerCase())
    .filter((tag) => {
      if (!tag || seen.has(tag)) return false;
      seen.add(tag);
      return true;
    });
}

function buildNamespaceSolutionUrl(type, slugOrId) {
  const safeType = String(type || '').trim().toLowerCase();
  const safeSlug = String(slugOrId || '').trim();
  if (!namespace || !safeType || !safeSlug) return '';
  return `${apiBaseUrl}/@${encodeURIComponent(namespace)}/${encodeURIComponent(safeType)}s/${encodeURIComponent(safeSlug)}`;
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
    throw new Error(`${label} failed [${response.status}]: ${message}`);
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

async function uploadZip(token, filePath, name) {
  const buffer = fs.readFileSync(filePath);
  const formData = new FormData();
  formData.append('file', new Blob([buffer], { type: 'application/zip' }), name || path.basename(filePath));
  const payload = await fetchJson(
    `${apiBaseUrl}/api/uploads`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
    },
    `Upload ${name || path.basename(filePath)}`,
  );
  if (!String(payload.url || '').trim()) throw new Error(`Upload ${name || path.basename(filePath)} returned no URL`);
  return { ...payload, size: Number(payload.size) || buffer.length };
}

async function createSolution(token, solution) {
  const created = await fetchJson(
    `${apiBaseUrl}/api/solutions`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(solution),
    },
    `Create ${solution.type} solution ${solution.title}`,
  );
  const solutionId = String(created.id || '').trim();
  if (!solutionId) throw new Error(`Create ${solution.title} returned no solution id`);
  if (privateDraft) {
    return {
      ok: true,
      solutionId,
      slug: String(created.slug || '').trim(),
      status: String(created.status || 'NEW').trim(),
      solutionUrl:
        buildNamespaceSolutionUrl(String(solution.type || '').toLowerCase(), created.slug || solutionId) ||
        `${apiBaseUrl}/solutions/${encodeURIComponent(solutionId)}`,
    };
  }
  const submitted = await fetchJson(
    `${apiBaseUrl}/api/solutions/${encodeURIComponent(solutionId)}/submit`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    },
    `Submit ${solution.title}`,
  );
  return {
    ok: true,
    solutionId,
    slug: String(created.slug || '').trim(),
    status: String(submitted.status || created.status || '').trim(),
    solutionUrl:
      buildNamespaceSolutionUrl(String(solution.type || '').toLowerCase(), created.slug || solutionId) ||
      `${apiBaseUrl}/solutions/${encodeURIComponent(solutionId)}`,
  };
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

const password = await readPassword();
if (!password) throw new Error('Missing Hub password');

const manifestPath = path.join(root, 'jobs', 'hub-export', 'metacells-project', 'manifest.json');
const manifest = readJson(manifestPath);
const token = await login(password);

const workbookTitle = 'MetaCells Project Workflow Library';
const workbookDescription =
  'Atomic workflows for developing MetaCells across marketing, B2B sales, partnerships, fundraising, product engineering, and analysis. Includes persona-rich prompts, input cells, intermediate AI computations, and output cells.';
const workbookTags = ['metacells', 'workflow', 'marketing', 'sales', 'partnerships', 'fundraising', 'development', 'analysis'];
const workbookFile = path.join(root, manifest.workbook.file);
let workbookResult = null;
if (!skipWorkbook) {
  const workbookUpload = await uploadZip(token, workbookFile, 'metacells-project-workflows.workbook.zip');
  workbookResult = await createSolution(token, {
    title: workbookTitle,
    shortDescription: createShortDescription(workbookDescription),
    fullDescription: workbookDescription,
    type: 'WORKBOOK',
    tags: normalizeTagList(workbookTags),
    namespace,
    ownerNamespace: namespace,
    assets: [],
    files: [
      {
        fileKind: 'ZIP',
        fileUrl: String(workbookUpload.url || '').trim(),
        fileSize: workbookUpload.size,
        version: new Date().toISOString().slice(0, 10),
      },
    ],
  });
  console.log(`${privateDraft ? 'Created private draft workbook' : 'Published workbook'}: ${workbookResult.solutionUrl}`);
}

const formulaResults = [];
for (const formula of manifest.formulas.slice(startFormulaIndex)) {
  const pkg = readJson(path.join(root, formula.json));
  const title = String(pkg.manifest?.title || formula.title || formula.id).trim();
  const description = String(pkg.manifest?.description || pkg.definition?.description || '').trim();
  const tags = normalizeTagList([...(pkg.manifest?.tags || []), 'virtual-formula', formula.id]);
  const formulaUpload = await uploadZip(token, path.join(root, formula.file), `${formula.id}.zip`);
  const result = await createSolution(token, {
    title,
    shortDescription: createShortDescription(description),
    fullDescription: description,
    type: 'FORMULA',
    tags,
    namespace,
    ownerNamespace: namespace,
    assets: [],
    files: [
      {
        fileKind: 'JS_PACKAGE',
        fileUrl: String(formulaUpload.url || '').trim(),
        fileSize: formulaUpload.size,
        version: String(pkg.manifest?.packageVersion || '1'),
      },
    ],
  });
  formulaResults.push({
    id: formula.id,
    title,
    ...result,
  });
  console.log(`${privateDraft ? 'Created private draft formula' : 'Published formula'} ${startFormulaIndex + formulaResults.length}/${manifest.formulas.length}: ${title}`);
}

const outputPath = path.join(root, 'jobs', 'hub-export', 'metacells-project', 'publish-results.json');
const results = {
  apiBaseUrl,
  namespace,
  privateDraft,
  publishedAt: new Date().toISOString(),
  workbook: workbookResult || { skipped: true },
  formulas: formulaResults,
};
fs.writeFileSync(outputPath, JSON.stringify(results, null, 2));
if (workbookResult) console.log(`${privateDraft ? 'Created private draft workbook' : 'Published workbook'}: ${workbookResult.solutionUrl}`);
console.log(`${privateDraft ? 'Created private draft' : 'Published'} ${formulaResults.length} formulas`);
console.log(path.relative(root, outputPath));
