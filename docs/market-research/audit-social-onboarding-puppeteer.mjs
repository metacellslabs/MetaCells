import fs from 'node:fs/promises';
import path from 'node:path';
import puppeteer from 'puppeteer';

const outputDir = path.resolve('docs/market-research/social-content-factory-onboarding');

const services = [
  {
    id: 'canva',
    name: 'Canva',
    urls: ['https://www.canva.com/signup/', 'https://www.canva.com/features/ai-video-generator/'],
  },
  {
    id: 'predis',
    name: 'Predis.ai',
    urls: ['https://predis.ai/auto-post/', 'https://app.predis.ai/signup'],
  },
  {
    id: 'pippit',
    name: 'Pippit',
    urls: ['https://www.pippit.ai/', 'https://www.pippit.ai/create/e-commerce-platform/'],
  },
  {
    id: 'buffer',
    name: 'Buffer',
    urls: ['https://buffer.com/', 'https://login.buffer.com/signup'],
  },
  {
    id: 'metricool',
    name: 'Metricool',
    urls: ['https://metricool.com/', 'https://app.metricool.com/signup'],
  },
  {
    id: 'creatify',
    name: 'Creatify',
    urls: ['https://creatify.design/features/url-to-video', 'https://app.creatify.ai/'],
  },
  {
    id: 'heygen',
    name: 'HeyGen',
    urls: ['https://www.heygen.com/use-cases/ai-video-ads', 'https://app.heygen.com/'],
  },
  {
    id: 'invideo',
    name: 'InVideo',
    urls: ['https://invideo.io/', 'https://ai.invideo.io/'],
  },
];

const ctaPatterns = [
  /sign\s*up/i,
  /get\s*started/i,
  /start\s*free/i,
  /try\s*free/i,
  /create/i,
  /generate/i,
  /continue/i,
];

async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true });
}

async function visibleText(page, selector) {
  return page.$$eval(selector, (nodes) =>
    nodes
      .filter((node) => {
        const rect = node.getBoundingClientRect();
        const style = window.getComputedStyle(node);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      })
      .map((node) => (node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(0, 60),
  );
}

async function extractState(page) {
  return page.evaluate(() => {
    const clean = (value) => (value || '').replace(/\s+/g, ' ').trim();
    const isVisible = (node) => {
      const rect = node.getBoundingClientRect();
      const style = window.getComputedStyle(node);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const labelFor = new Map(
      Array.from(document.querySelectorAll('label[for]')).map((label) => [
        label.getAttribute('for'),
        clean(label.innerText || label.textContent),
      ]),
    );
    const fields = Array.from(document.querySelectorAll('input, textarea, select'))
      .filter(isVisible)
      .map((field) => {
        const id = field.getAttribute('id');
        const ariaLabelledBy = field.getAttribute('aria-labelledby');
        const labelledBy = ariaLabelledBy
          ? clean(
              ariaLabelledBy
                .split(/\s+/)
                .map((part) => document.getElementById(part)?.innerText || document.getElementById(part)?.textContent || '')
                .join(' '),
            )
          : '';
        return {
          tag: field.tagName.toLowerCase(),
          type: field.getAttribute('type') || '',
          name: field.getAttribute('name') || '',
          label: labelFor.get(id) || labelledBy || field.getAttribute('aria-label') || '',
          placeholder: field.getAttribute('placeholder') || '',
          required: Boolean(field.required || field.getAttribute('aria-required') === 'true'),
          options:
            field.tagName.toLowerCase() === 'select'
              ? Array.from(field.querySelectorAll('option')).map((option) => clean(option.textContent)).filter(Boolean)
              : [],
        };
      });
    const buttons = Array.from(document.querySelectorAll('button, a[role="button"], input[type="submit"], a'))
      .filter(isVisible)
      .map((node) => clean(node.innerText || node.textContent || node.getAttribute('value') || node.getAttribute('aria-label')))
      .filter(Boolean)
      .slice(0, 80);
    const headings = Array.from(document.querySelectorAll('h1,h2,h3'))
      .filter(isVisible)
      .map((node) => clean(node.innerText || node.textContent))
      .filter(Boolean)
      .slice(0, 30);
    const bodyText = clean(document.body.innerText || '').slice(0, 8000);
    const authHints = buttons.filter((text) => /google|apple|facebook|sso|email|continue/i.test(text));
    const blockers = [];
    if (/captcha|recaptcha|verify you are human|cloudflare/i.test(bodyText)) blockers.push('captcha_or_bot_check');
    if (/verification code|one-time code|otp|check your email|confirm your email/i.test(bodyText)) blockers.push('email_or_otp_verification');
    if (/credit card|payment|billing|trial/i.test(bodyText)) blockers.push('payment_or_trial_prompt');
    return {
      title: document.title,
      url: location.href,
      headings,
      fields,
      authHints,
      buttons,
      blockers,
    };
  });
}

async function dismissCookies(page) {
  const labels = [/accept all/i, /accept/i, /agree/i, /got it/i, /allow all/i, /reject all/i];
  for (const pattern of labels) {
    const handles = await page.$$('button, a[role="button"]');
    for (const handle of handles) {
      const text = await handle.evaluate((node) => (node.innerText || node.textContent || '').trim()).catch(() => '');
      if (pattern.test(text)) {
        await handle.click().catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 700));
        return;
      }
    }
  }
}

async function clickFirstCta(page) {
  const handles = await page.$$('a, button, [role="button"], input[type="submit"]');
  for (const pattern of ctaPatterns) {
    for (const handle of handles) {
      const text = await handle
        .evaluate((node) => (node.innerText || node.textContent || node.getAttribute('value') || node.getAttribute('aria-label') || '').trim())
        .catch(() => '');
      const href = await handle.evaluate((node) => node.href || '').catch(() => '');
      if (pattern.test(text) || pattern.test(href)) {
        await Promise.race([
          handle.click(),
          new Promise((resolve) => setTimeout(resolve, 1500)),
        ]).catch(() => {});
        await Promise.race([
          page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 8000 }),
          new Promise((resolve) => setTimeout(resolve, 2500)),
        ]).catch(() => {});
        return { clicked: text || href };
      }
    }
  }
  return { clicked: null };
}

async function capturePage(page, service, label, index) {
  const serviceDir = path.join(outputDir, service.id);
  await ensureDir(serviceDir);
  await dismissCookies(page);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const screenshot = path.join(serviceDir, `${String(index).padStart(2, '0')}-${label}.png`);
  await page.screenshot({ path: screenshot, fullPage: true });
  const state = await extractState(page);
  state.screenshot = path.relative(outputDir, screenshot);
  return state;
}

async function auditService(browser, service) {
  const page = await browser.newPage();
  page.setDefaultTimeout(20000);
  await page.setViewport({ width: 1440, height: 1100, deviceScaleFactor: 1 });
  await page.setUserAgent(
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  );

  const captures = [];
  const errors = [];
  for (const [urlIndex, url] of service.urls.entries()) {
    try {
      await page.goto(url, { waitUntil: 'networkidle2', timeout: 45000 });
      captures.push(await capturePage(page, service, `url-${urlIndex + 1}`, captures.length + 1));
      const cta = await clickFirstCta(page);
      if (cta.clicked) {
        captures.push(await capturePage(page, service, `after-cta-${urlIndex + 1}`, captures.length + 1));
      }
    } catch (error) {
      errors.push({ url, message: error.message });
    }
  }
  await page.close();
  return { ...service, captures, errors };
}

function summarizeFields(fields) {
  return fields
    .map((field) => {
      const name = [field.label, field.placeholder, field.name].filter(Boolean).join(' / ');
      const required = field.required ? ' required' : '';
      const type = [field.tag, field.type].filter(Boolean).join(':');
      return `- ${name || '(unlabeled field)'} (${type}${required})`;
    })
    .join('\n');
}

function buildMarkdown(results) {
  const lines = [
    '# Social Content Factory Onboarding Audit',
    '',
    `Дата: ${new Date().toISOString().slice(0, 10)}`,
    '',
    'Scope: public signup, landing, and onboarding-gate screens captured with Puppeteer. Accounts were not created where services required email/OTP/CAPTCHA/manual identity checks.',
    '',
    '## Summary',
    '',
    '| Service | Captures | Fields/questions found | Auth hints | Blockers |',
    '|---|---:|---:|---|---|',
  ];

  for (const result of results) {
    const fields = result.captures.flatMap((capture) => capture.fields || []);
    const authHints = Array.from(new Set(result.captures.flatMap((capture) => capture.authHints || []))).slice(0, 8);
    const blockers = Array.from(new Set(result.captures.flatMap((capture) => capture.blockers || [])));
    lines.push(
      `| ${result.name} | ${result.captures.length} | ${fields.length} | ${authHints.join('<br>') || '-'} | ${blockers.join('<br>') || '-'} |`,
    );
  }

  lines.push('', '## Details', '');
  for (const result of results) {
    lines.push(`### ${result.name}`, '');
    if (result.errors.length) {
      lines.push('Errors:', '');
      for (const error of result.errors) lines.push(`- ${error.url}: ${error.message}`);
      lines.push('');
    }
    for (const capture of result.captures) {
      lines.push(`#### ${capture.title || capture.url}`, '');
      lines.push(`- URL: ${capture.url}`);
      lines.push(`- Screenshot: [${capture.screenshot}](social-content-factory-onboarding/${capture.screenshot})`);
      if (capture.headings?.length) lines.push(`- Headings: ${capture.headings.slice(0, 8).join(' | ')}`);
      if (capture.authHints?.length) lines.push(`- Auth options/hints: ${capture.authHints.slice(0, 12).join(' | ')}`);
      if (capture.blockers?.length) lines.push(`- Blockers detected: ${capture.blockers.join(', ')}`);
      if (capture.fields?.length) {
        lines.push('', 'Fields/questions visible:', '', summarizeFields(capture.fields), '');
      } else {
        lines.push('- Fields/questions visible: none on this screen', '');
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

await ensureDir(outputDir);
const browser = await puppeteer.launch({
  headless: 'new',
  defaultViewport: null,
  userDataDir: '/private/tmp/metacells-social-onboarding-puppeteer-profile',
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
});

const results = [];
for (const service of services) {
  console.log(`Auditing ${service.name}`);
  results.push(await auditService(browser, service));
}

await browser.close();
await fs.writeFile(path.join(outputDir, 'audit.json'), JSON.stringify(results, null, 2));
await fs.writeFile(path.resolve('docs/market-research/social-content-factory-onboarding.md'), buildMarkdown(results));
console.log(`Wrote ${path.resolve('docs/market-research/social-content-factory-onboarding.md')}`);
