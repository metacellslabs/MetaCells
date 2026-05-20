import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildPromptFileName } from '../imports/engine/formulas/prompt-file-name.js';

test('buildPromptFileName creates a short slug from an English prompt', () => {
  assert.equal(
    buildPromptFileName('Landing page for a workflow audit offer', 'html', 'H12'),
    'landing-page-for-a-workflow-audit-offer.html',
  );
});

test('buildPromptFileName transliterates Cyrillic prompts and strips unsafe characters', () => {
  assert.equal(
    buildPromptFileName('Лендинг для запуска: быстро & чисто!', 'png', 'A1'),
    'lending-dlya-zapuska-bystro-and-chisto.png',
  );
});

test('buildPromptFileName falls back to the cell-derived base when prompt has no slug text', () => {
  assert.equal(buildPromptFileName('---', 'mp4', 'B21'), 'b21.mp4');
});
