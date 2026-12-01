import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const overlayCssPath = path.join(rootDir, 'imports', 'ui', 'app', 'components', 'workbook', 'workbook-attachment-overlays.css');

test('attachment content overlay uses the dialog layer so the toolbar cannot overlap it', () => {
  const css = readFileSync(overlayCssPath, 'utf8');
  const match = css.match(/\.attachment-content-overlay\s*\{[^}]*z-index:\s*([^;]+);/s);

  assert.ok(match, 'expected attachment-content-overlay rule in workbook-attachment-overlays.css');
  assert.equal(match[1].trim(), 'var(--z-dialog)');
});
