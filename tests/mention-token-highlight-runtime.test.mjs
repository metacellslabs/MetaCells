import assert from 'node:assert/strict';
import test from 'node:test';

import { renderMentionTokensHtml } from '../imports/ui/metacell/runtime/mention-token-highlight-runtime.js';

test('renderMentionTokensHtml highlights cell and named mentions', () => {
  var html = renderMentionTokensHtml('Use @A4, @@brief, and @D4:E4');
  assert.match(html, /<span class='mention-token-highlight'>@A4<\/span>/);
  assert.match(html, /<span class='mention-token-highlight'>@@brief<\/span>/);
  assert.match(html, /<span class='mention-token-highlight'>@D4:E4<\/span>/);
});

test('renderMentionTokensHtml escapes html before inserting highlight spans', () => {
  var html = renderMentionTokensHtml('<b>@A4</b> & @B5');
  assert.equal(
    html,
    "&lt;b&gt;<span class='mention-token-highlight'>@A4</span>&lt;/b&gt; &amp; <span class='mention-token-highlight'>@B5</span>",
  );
});

test('renderMentionTokensHtml does not highlight email-style at signs', () => {
  var html = renderMentionTokensHtml('mail user@example.com and mention @A1');
  assert.equal(
    html,
    "mail user@example.com and mention <span class='mention-token-highlight'>@A1</span>",
  );
});
