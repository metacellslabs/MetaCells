import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildMentionTokenParts,
  collectMentionTokenRanges,
  renderMentionTokensHtml,
} from '../imports/ui/metacell/runtime/mention-token-highlight-runtime.js';

test('collectMentionTokenRanges returns plain-text offsets for mentions', () => {
  assert.deepEqual(collectMentionTokenRanges('Use @A4 and @@brief'), [
    {
      start: 4,
      end: 7,
      token: '@A4',
      marker: '@',
      body: 'A4',
      kind: 'mention',
    },
    {
      start: 12,
      end: 19,
      token: '@@brief',
      marker: '@@',
      body: 'brief',
      kind: 'hidden-context',
    },
  ]);
});

test('buildMentionTokenParts preserves text between mention tokens', () => {
  assert.deepEqual(buildMentionTokenParts('Use @A4, then @D4:E4'), [
    { type: 'text', text: 'Use ' },
    { type: 'mention', text: '@A4', start: 4, end: 7, kind: 'mention' },
    { type: 'text', text: ', then ' },
    { type: 'mention', text: '@D4:E4', start: 14, end: 20, kind: 'mention' },
  ]);
});

test('collectMentionTokenRanges includes raw, sheet, and channel mention types', () => {
  assert.deepEqual(
    collectMentionTokenRanges("Use _@'Sheet 1'!A4:B5, @Sheet 2!C7:9, and /email"),
    [
      {
        start: 4,
        end: 21,
        token: "_@'Sheet 1'!A4:B5",
        marker: '@',
        body: "'Sheet 1'!A4:B5",
        kind: 'raw-source',
      },
      {
        start: 23,
        end: 36,
        token: '@Sheet 2!C7:9',
        marker: '@',
        body: 'Sheet 2!C7:9',
        kind: 'mention',
      },
      {
        start: 42,
        end: 48,
        token: '/email',
        marker: '/',
        body: 'email',
        kind: 'channel',
      },
    ],
  );
});

test('renderMentionTokensHtml highlights cell and named mentions', () => {
  var html = renderMentionTokensHtml('Use @A4, @@brief, and @D4:E4');
  assert.match(html, /<span class='mention-token-highlight'>@A4<\/span>/);
  assert.match(html, /<span class='mention-token-highlight'>@@brief<\/span>/);
  assert.match(html, /<span class='mention-token-highlight'>@D4:E4<\/span>/);
});

test('renderMentionTokensHtml highlights all edit-dialog mention forms', () => {
  var html = renderMentionTokensHtml(
    "Use _@A4, @@brief, @'Sheet 1'!B2:C3, @Sheet 2!D4:6, and /slack",
  );
  assert.match(html, /<span class='mention-token-highlight'>_@A4<\/span>/);
  assert.match(html, /<span class='mention-token-highlight'>@@brief<\/span>/);
  assert.match(
    html,
    /<span class='mention-token-highlight'>@&#39;Sheet 1&#39;!B2:C3<\/span>/,
  );
  assert.match(
    html,
    /<span class='mention-token-highlight'>@Sheet 2!D4:6<\/span>/,
  );
  assert.match(html, /<span class='mention-token-highlight'>\/slack<\/span>/);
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
