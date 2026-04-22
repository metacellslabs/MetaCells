import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { buildSimplePdfBase64 } from '../imports/engine/pdf-utils.js';

const require = createRequire(import.meta.url);
const { convertPdf } = require('../server/tools/file-converter-npm/dist/converters/PdfConverter.js');

test('file converter package falls back to raw PDF stream extraction', async () => {
  const pdfPath = path.join(
    os.tmpdir(),
    `metacells-file-converter-${Date.now()}.pdf`,
  );

  try {
    fs.writeFileSync(
      pdfPath,
      Buffer.from(
        buildSimplePdfBase64('Financial Policy\n\nUtilities Control'),
        'base64',
      ),
    );

    const result = await convertPdf(pdfPath);

    assert.match(String(result.markdown || ''), /Financial Policy/);
    assert.match(String(result.markdown || ''), /Utilities Control/);
  } finally {
    fs.rmSync(pdfPath, { force: true });
  }
});
