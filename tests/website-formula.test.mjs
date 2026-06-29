import assert from 'node:assert/strict';
import test from 'node:test';

import WEBSITE from '../imports/engine/formulas/WEBSITE.js';
import {
  createFormulaMultiValue,
  createFormulaValueItem,
} from '../imports/engine/formula-value.js';
import { formulaHelpers } from '../imports/engine/formulas/helpers.js';
import {
  isAttachmentSourceValue,
  parseAttachmentSourceValue,
} from '../imports/engine/attachment-source.js';
import { AI_MODE } from '../imports/ui/metacell/runtime/constants.js';
import { AIService } from '../imports/ui/metacell/runtime/ai-service.js';

function parseAttachmentSource(raw) {
  const attachment = parseAttachmentSourceValue(raw);
  assert.ok(attachment);
  return attachment;
}

test('WEBSITE formula exposes WEBPAGE alias', () => {
  assert.ok(WEBSITE.aliases.includes('WEBPAGE'));
  assert.ok(WEBSITE.aliases.includes('PAGE'));
});

test('WEBSITE formula delegates page generation to the AI provider', () => {
  const calls = [];
  const result = WEBSITE.execute({
    args: ['Landing page for a workflow audit offer', 'Use a sharp B2B tone'],
    sheetId: 'sheet-1',
    cellId: 'B7',
    helpers: {
      firstScalar(value) {
        return value;
      },
    },
    engine: {
      buildAsyncCellQueueMeta(sheetId, cellId, extra) {
        return { sheetId, cellId, ...extra };
      },
      aiService: {
        generateWebsiteAttachment(prompt, options) {
          calls.push({ prompt, options });
          return '__ATTACHMENT__:{"name":"b7.html","type":"text/html; charset=utf-8"}';
        },
      },
    },
    options: { computeReasonAI: 'test' },
  });

  assert.equal(result, '__ATTACHMENT__:{"name":"b7.html","type":"text/html; charset=utf-8"}');
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /Landing page for a workflow audit offer/);
  assert.match(calls[0].prompt, /Additional context/);
  assert.equal(calls[0].options.fileName, 'landing-page-for-a-workflow-audit-offer.html');
  assert.equal(calls[0].options.queueMeta.formulaKind, 'website');
  assert.equal(calls[0].options.queueMeta.outputFormat, 'html_attachment');
});

test('WEBSITE formula passes range context and attachment placeholders to the AI provider', () => {
  const calls = [];
  const imageAttachment = {
    name: 'hero.png',
    type: 'image/png',
    binaryArtifactId: 'img-artifact-1',
  };
  const result = WEBSITE.execute({
    args: [
      'Create a campaign page',
      {
        rows: [
          [
            { kind: 'multi-value-item', ref: 'A1', value: 'Founder-led launch' },
            {
              kind: 'multi-value-item',
              ref: 'B1',
              value: '__ATTACHMENT__:' + JSON.stringify(imageAttachment),
            },
          ],
        ],
      },
    ],
    sheetId: 'sheet-1',
    cellId: 'H12',
    helpers: {
      firstScalar(value) {
        return value;
      },
      normalizeMultiValueArg(value) {
        return value && Array.isArray(value.rows) ? value : null;
      },
      unwrapFormulaValue(value) {
        return value && value.kind === 'multi-value-item' ? value.value : value;
      },
    },
    engine: {
      buildAsyncCellQueueMeta(sheetId, cellId, extra) {
        return { sheetId, cellId, ...extra };
      },
      aiService: {
        generateWebsiteAttachment(prompt, options) {
          calls.push({ prompt, options });
          return '__ATTACHMENT__:{"name":"h12.html","type":"text/html; charset=utf-8"}';
        },
      },
    },
    options: { computeReasonAI: 'test' },
  });

  assert.match(result, /^__ATTACHMENT__:/);
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /A1: Founder-led launch/);
  assert.match(calls[0].prompt, /B1 \| attachment hero\.png/);
  assert.match(calls[0].prompt, /\{\{WEBSITE_ASSET:img-artifact-1\}\}/);
  assert.equal(
    calls[0].options.queueMeta.websiteContextArtifacts[0].artifactId,
    'img-artifact-1',
  );
  assert.equal(calls[0].options.queueMeta.websiteContextArtifacts[0].kind, 'image');
});

test('WEBSITE formula treats remaining cells in a single range argument as context', () => {
  const calls = [];
  const imageAttachment = {
    name: 'pet-logo.png',
    type: 'image/png',
    binaryArtifactId: 'pet-logo-artifact',
  };
  const range = createFormulaMultiValue({
    source: '@C9:@C10',
    items: [
      createFormulaValueItem({
        itemKind: 'cell',
        ref: 'C9',
        source: 'C9',
        value: 'pet shop for kids',
      }),
      {
        ...createFormulaValueItem({
          itemKind: 'cell',
          ref: 'C10',
          source: 'C10',
          value: '__ATTACHMENT__:' + JSON.stringify(imageAttachment),
        }),
        attachment: imageAttachment,
      },
    ],
    rows: [],
  });
  range.rows = range.items.map((item) => [item]);

  const result = WEBSITE.execute({
    args: [range],
    sheetId: 'sheet-1',
    cellId: 'C11',
    helpers: formulaHelpers,
    engine: {
      buildAsyncCellQueueMeta(sheetId, cellId, extra) {
        return { sheetId, cellId, ...extra };
      },
      aiService: {
        generateWebsiteAttachment(prompt, options) {
          calls.push({ prompt, options });
          return '__ATTACHMENT__:{"name":"c11.html","type":"text/html; charset=utf-8"}';
        },
      },
    },
    options: { computeReasonAI: 'test' },
  });

  assert.match(result, /^__ATTACHMENT__:/);
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /^pet shop for kids/);
  assert.match(calls[0].prompt, /C10 \| attachment pet-logo\.png/);
  assert.match(calls[0].prompt, /\{\{WEBSITE_ASSET:pet-logo-artifact\}\}/);
  assert.equal(
    calls[0].options.queueMeta.websiteContextArtifacts[0].artifactId,
    'pet-logo-artifact',
  );
});

test('WEBSITE formula includes current INTERACT HTML when refining a page', () => {
  const calls = [];
  const result = WEBSITE.execute({
    args: ['Make the hero more concise'],
    sheetId: 'sheet-1',
    cellId: 'G25',
    helpers: {
      firstScalar(value) {
        return value;
      },
    },
    engine: {
      buildAsyncCellQueueMeta(sheetId, cellId, extra) {
        return { sheetId, cellId, ...extra };
      },
      aiService: {
        generateWebsiteAttachment(prompt, options) {
          calls.push({ prompt, options });
          return '__ATTACHMENT__:{"name":"g25.html","type":"text/html; charset=utf-8"}';
        },
      },
    },
    options: {
      computeReasonAI: 'interact-refine',
      interactionCurrentHtml:
        '<!doctype html><html><body><h1>Original hero</h1></body></html>',
    },
  });

  assert.match(result, /^__ATTACHMENT__:/);
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /Existing generated HTML to revise:/);
  assert.match(calls[0].prompt, /Original hero/);
  assert.match(calls[0].prompt, /instead of starting from scratch/i);
  assert.equal(calls[0].options.queueMeta.triggerReason, 'interact-refine');
});

test('AIService WEBSITE path enqueues text generation and returns a pending HTML attachment', async () => {
  const cache = new Map();
  const storage = {
    getAIMode() {
      return AI_MODE.auto;
    },
    getCacheValue(key) {
      return cache.has(key) ? cache.get(key) : undefined;
    },
    setCacheValue(key, value) {
      cache.set(key, value);
    },
    getCellMeta() {
      return null;
    },
  };
  const enqueued = [];
  const service = new AIService(storage, () => {}, {
    acceptedOnlyTransport: true,
    sheetDocumentId: 'doc-1',
    getActiveSheetId: () => 'sheet-1',
  });
  service.enrichPromptWithFetchedUrls = (prompt) => Promise.resolve(prompt);
  service.requestChatAccepted = (messages, queueMeta) => {
    enqueued.push({ messages, queueMeta });
    return Promise.resolve({ accepted: true });
  };

  const pending = service.generateWebsiteAttachment('Build a launch page', {
    fileName: 'c3.html',
    queueMeta: {
      sourceCellId: 'C3',
      formulaKind: 'website',
      outputFormat: 'html_attachment',
    },
  });
  const attachment = parseAttachmentSource(pending);
  assert.equal(attachment.name, 'c3.html');
  assert.equal(attachment.type, 'text/html; charset=utf-8');
  assert.equal(attachment.generatedAs, 'WEBSITE');
  assert.equal(attachment.pending, true);

  await service.waitForPendingRequests();

  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0].messages[0].role, 'system');
  assert.match(enqueued[0].messages[0].content, /complete static HTML page/);
  assert.equal(enqueued[0].messages[1].content, 'Build a launch page');
  assert.equal(enqueued[0].queueMeta.preparedCacheKind, 'ask');
  assert.equal(enqueued[0].queueMeta.outputFormat, 'html_attachment');
});

test('AIService WEBSITE path returns pending attachment during force refresh even with cached HTML', async () => {
  const cache = new Map();
  const service = new AIService(
    {
      getAIMode() {
        return AI_MODE.auto;
      },
      getCacheValue(key) {
        return cache.has(key) ? cache.get(key) : undefined;
      },
      setCacheValue(key, value) {
        cache.set(key, value);
      },
      getCellMeta() {
        return null;
      },
    },
    () => {},
    {
      acceptedOnlyTransport: true,
      sheetDocumentId: 'doc-1',
      getActiveSheetId: () => 'sheet-1',
    },
  );
  service.enrichPromptWithFetchedUrls = (prompt) => Promise.resolve(prompt);
  service.requestChatAccepted = () => Promise.resolve({ accepted: true });

  const cacheKey = service.buildWebsiteAttachmentCacheKey('Build a launch page');
  cache.set(
    cacheKey,
    '__ATTACHMENT__:{"name":"old.html","type":"text/html; charset=utf-8","content":"old","generated":true,"generatedAs":"WEBSITE"}',
  );

  const result = service.generateWebsiteAttachment('Build a launch page', {
    fileName: 'new.html',
    forceRefresh: true,
    queueMeta: {
      sourceCellId: 'C3',
      formulaKind: 'website',
      outputFormat: 'html_attachment',
    },
  });
  const attachment = parseAttachmentSource(result);
  assert.equal(attachment.name, 'new.html');
  assert.equal(attachment.pending, true);

  await service.waitForPendingRequests();
});

test('AIService WEBSITE path stores generated provider HTML as a WEBSITE attachment', async () => {
  const cache = new Map();
  const storage = {
    getAIMode() {
      return AI_MODE.auto;
    },
    getCacheValue(key) {
      return cache.has(key) ? cache.get(key) : undefined;
    },
    setCacheValue(key, value) {
      cache.set(key, value);
    },
    getCellMeta() {
      return null;
    },
  };
  const service = new AIService(storage, () => {}, {});
  service.enrichPromptWithFetchedUrls = (prompt) => Promise.resolve(prompt);
  service.requestChat = () =>
    Promise.resolve(
      '```html\n<!doctype html><html><body><script>alert(1)</script><main>Generated offer page</main></body></html>\n```',
    );

  const pending = service.generateWebsiteAttachment('Build a launch page with pricing', {
    fileName: 'd4.html',
    queueMeta: { sourceCellId: 'D4', formulaKind: 'website' },
  });
  assert.equal(parseAttachmentSource(pending).pending, true);

  await service.waitForPendingRequests();
  const cached = Array.from(cache.values()).find((value) =>
    isAttachmentSourceValue(value),
  );
  const attachment = parseAttachmentSource(cached);
  assert.equal(attachment.name, 'd4.html');
  assert.equal(attachment.generatedAs, 'WEBSITE');
  assert.match(attachment.content, /Generated offer page/);
  assert.doesNotMatch(attachment.content, /<script/i);
});

test('AIService WEBSITE path unwraps job result objects before storing HTML', () => {
  const service = Object.create(AIService.prototype);
  const result = service.buildWebsiteAttachmentSource('h12.html', {
    result:
      '__ATTACHMENT__:{"name":"website.html","type":"text/html; charset=utf-8","content":"<!doctype html><html><body>Real page</body></html>","generatedAs":"WEBSITE"}',
  });
  const attachment = parseAttachmentSource(result);
  assert.equal(attachment.name, 'h12.html');
  assert.match(attachment.content, /Real page/);
  assert.doesNotMatch(attachment.content, /\[object Object\]/);
});

test('AIService WEBSITE path extracts nested provider object text before storing HTML', () => {
  const service = Object.create(AIService.prototype);
  const result = service.buildWebsiteAttachmentSource('c11.html', {
    output: {
      message: {
        content: [
          {
            text:
              '<!doctype html><html><body><main>Generated pet shop page</main></body></html>',
          },
        ],
      },
    },
  });
  const attachment = parseAttachmentSource(result);
  assert.equal(attachment.name, 'c11.html');
  assert.match(attachment.content, /Generated pet shop page/);
  assert.doesNotMatch(attachment.content, /\[object Object\]/);
});

test('AIService WEBSITE path rewrites asset placeholders into public website asset URLs', () => {
  const service = Object.create(AIService.prototype);
  const result = service.buildWebsiteAttachmentSource(
    'h12.html',
    '<!doctype html><html><body><img src="{{WEBSITE_ASSET:img-artifact-1}}"><img src="hero.png"><img src="WEBSITE_ASSET/hero.png"></body></html>',
    {
      websiteContextArtifacts: [
        {
          artifactId: 'img-artifact-1',
          name: 'hero.png',
          type: 'image/png',
          kind: 'image',
        },
      ],
      queueMeta: {
        sheetDocumentId: 'doc-1',
        activeSheetId: 'sheet-1',
        sourceCellId: 'H12',
      },
    },
  );
  const attachment = parseAttachmentSource(result);
  assert.equal(attachment.name, 'h12.html');
  assert.equal(attachment.websiteContextArtifacts[0].artifactId, 'img-artifact-1');
  assert.match(
    attachment.content,
    /\/public\/website-asset\/doc-1\/sheet-1\/H12\/img-artifact-1/,
  );
  assert.doesNotMatch(attachment.content, /src="hero\.png"/);
  assert.doesNotMatch(attachment.content, /WEBSITE_ASSET\/hero\.png/);
});

test('AIService WEBSITE path strips unresolved generated website asset URLs', () => {
  const service = Object.create(AIService.prototype);
  const result = service.buildWebsiteAttachmentSource(
    'h12.html',
    '<!doctype html><html><head><style>.hero{background:url(WEBSITE_ASSET/missing.jpg)}</style></head><body><img src="WEBSITE_ASSET/missing.jpg"><a href="WEBSITE_ASSET/missing.pdf">Download</a></body></html>',
    {
      queueMeta: {
        sheetDocumentId: 'doc-1',
        activeSheetId: 'sheet-1',
        sourceCellId: 'H12',
      },
    },
  );
  const attachment = parseAttachmentSource(result);
  assert.equal(attachment.name, 'h12.html');
  assert.doesNotMatch(attachment.content, /WEBSITE_ASSET/);
  assert.doesNotMatch(attachment.content, /<img\b[^>]*missing\.jpg/i);
  assert.match(attachment.content, /href="#"/);
  assert.match(attachment.content, /background:none/);
});
