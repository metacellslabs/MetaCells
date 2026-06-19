import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildVirtualFormulaPackageRevision,
} from '../imports/api/virtual-formulas/index.js';
import { buildAttachmentSourceValue } from '../imports/engine/attachment-source.js';

export const REFERENCE_RUNTIME_FORMULA_ID =
  'reference_text_file_media_chain';
export const REFERENCE_RUNTIME_FORMULA_NAME =
  'REFERENCE_TEXT_FILE_MEDIA_CHAIN';
export const REFERENCE_RUNTIME_FORMULA_CELL = 'J2';
export const REFERENCE_RUNTIME_FORMULA_SHEET_ID = 'sheet-1';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FIXTURE_PATH = path.resolve(
  __dirname,
  '../tests/fixtures/reference-runtime-formulas/reference-text-file-media-chain.package.json',
);

function buildSampleFileAttachmentSource() {
  return buildAttachmentSourceValue({
    name: 'reference-input.txt',
    type: 'text/plain',
    content:
      'Reference input file for exported formula regression. It describes source material attached by the caller.',
    encoding: 'utf8',
  });
}

function buildSnapshotCell(cellId, source, role = 'derived', extra = {}) {
  return {
    sheetId: REFERENCE_RUNTIME_FORMULA_SHEET_ID,
    cellId,
    role,
    source,
    displayPreview: '',
    meta: null,
    versionInfo: {
      sourceVersion: 1,
      dependencyVersion: 1,
      dependencySignature: '',
    },
    ...extra,
  };
}

export function buildReferenceRuntimeFormulaWorkbookSnapshot() {
  return {
    version: 1,
    snapshotFormatVersion: 1,
    complete: true,
    tabs: [
      {
        id: REFERENCE_RUNTIME_FORMULA_SHEET_ID,
        name: 'Reference Formula',
        type: 'sheet',
      },
    ],
    namedRefs: {
      reference_text: {
        sheetId: REFERENCE_RUNTIME_FORMULA_SHEET_ID,
        cellId: 'A2',
      },
      reference_file: {
        sheetId: REFERENCE_RUNTIME_FORMULA_SHEET_ID,
        cellId: 'F2',
      },
      reference_website: {
        sheetId: REFERENCE_RUNTIME_FORMULA_SHEET_ID,
        cellId: 'H2',
      },
    },
    cells: [
      buildSnapshotCell('A2', 'Sample launch brief', 'input', {
        displayPreview: 'Sample launch brief',
      }),
      buildSnapshotCell('F2', buildSampleFileAttachmentSource(), 'resource', {
        displayPreview: 'reference-input.txt',
      }),
      buildSnapshotCell(
        'B2',
        '=AI("Summarize the caller text @@A2 and attached file @@F2 as a reusable production brief.")',
      ),
      buildSnapshotCell(
        'C2',
        '=LISTAI("Turn this production brief into exactly five checklist items: @@B2")',
      ),
      buildSnapshotCell(
        'D2',
        '=PDF("reference-brief.pdf", @@B2)',
      ),
      buildSnapshotCell(
        'E2',
        '=IMAGE("Create a clean editorial cover image for this brief: @@B2. Use the attached source context @@F2.")',
      ),
      buildSnapshotCell(
        'G2',
        '=VIDEO("Create a short social preview from this brief @@B2 and image @@E2", @E2, 4)',
      ),
      buildSnapshotCell(
        'H2',
        '=WEBSITE("Build a concise landing page from brief @@B2, checklist @@C2, PDF @@D2, image @@E2, video @@G2, and source file @@F2.", [@B2,@C2,@D2,@E2,@G2,@F2])',
        'output',
      ),
      buildSnapshotCell(
        REFERENCE_RUNTIME_FORMULA_CELL,
        `=NEWFORMULA("${REFERENCE_RUNTIME_FORMULA_NAME}", [@A2,@F2], @H2)`,
        'definition',
      ),
    ],
  };
}

export function buildReferenceRuntimeFormulaPackage(options = {}) {
  const exportedAt =
    typeof options.exportedAt === 'string' && options.exportedAt.trim()
      ? options.exportedAt.trim()
      : '2026-06-19T00:00:00.000Z';
  const snapshot = buildReferenceRuntimeFormulaWorkbookSnapshot();
  const packageWithoutRevision = {
    manifest: {
      format: 'metacells-virtual-formula-package',
      version: 1,
      id: REFERENCE_RUNTIME_FORMULA_ID,
      packageVersion: 1,
      title: 'Reference Text File Media Chain',
      exportedAt,
      description:
        'Regression package for self-contained runtime formulas with text input, file resource, AI values, AI list, PDF, IMAGE, VIDEO, and WEBSITE output.',
      tags: ['reference', 'runtime-formula', 'media-chain'],
    },
    definition: {
      id: REFERENCE_RUNTIME_FORMULA_ID,
      name: REFERENCE_RUNTIME_FORMULA_NAME,
      title: 'Reference Text File Media Chain',
      version: 1,
      description:
        'Accepts caller text and a file, then exercises AI text, list, PDF, image, video, and website cells inside a portable runtime formula snapshot.',
      inputs: [
        {
          id: 'input-1',
          name: 'Text brief',
          type: 'string',
          required: true,
          description: 'Caller-provided text prompt or brief.',
          sourceRef: {
            kind: 'local-cell',
            sheetId: REFERENCE_RUNTIME_FORMULA_SHEET_ID,
            sheetName: 'Reference Formula',
            cellId: 'A2',
            token: '@A2',
          },
          mobile: {
            kind: 'text',
            label: 'Text brief',
          },
        },
      ],
      outputs: [
        {
          id: 'output-1',
          name: 'Website',
          type: 'cell',
          required: true,
          description: 'Generated WEBSITE attachment cell.',
          sourceRef: {
            kind: 'local-cell',
            sheetId: REFERENCE_RUNTIME_FORMULA_SHEET_ID,
            sheetName: 'Reference Formula',
            cellId: 'H2',
            token: '@H2',
          },
          mobile: {
            kind: 'website',
            label: 'Website',
          },
        },
      ],
      resourceRoles: [
        {
          id: 'file-1',
          label: 'Source file',
          kind: 'resource',
          required: true,
          multiplicity: 'one',
          bindingMode: 'cell-attachment',
          acceptedMimeTypes: ['text/plain', 'application/pdf', 'image/png', 'image/jpeg'],
          capabilities: [],
          schema: [],
          description: 'Caller-provided source file used by the formula chain.',
        },
      ],
      sourceRoles: [],
      bundledResources: [],
      configurableCells: [],
      requiredChannels: [],
      capabilities: [],
      defaults: {
        runtimeDefinitionCell: {
          sheetId: REFERENCE_RUNTIME_FORMULA_SHEET_ID,
          cellId: REFERENCE_RUNTIME_FORMULA_CELL,
        },
        runtimeInputCells: [
          {
            sheetId: REFERENCE_RUNTIME_FORMULA_SHEET_ID,
            cellId: 'A2',
          },
        ],
        portableInputRefs: [
          {
            kind: 'local-cell',
            sheetId: REFERENCE_RUNTIME_FORMULA_SHEET_ID,
            sheetName: 'Reference Formula',
            cellId: 'A2',
            token: '@A2',
          },
        ],
        runtimeResourceCells: [
          {
            roleId: 'file-1',
            sheetId: REFERENCE_RUNTIME_FORMULA_SHEET_ID,
            cellId: 'F2',
            mode: 'install',
          },
        ],
        runtimeOutput: {
          kind: 'cell',
          sheetId: REFERENCE_RUNTIME_FORMULA_SHEET_ID,
          cellId: 'H2',
          sourceCellId: 'H2',
        },
        runtimeOutputs: [
          {
            kind: 'cell',
            sheetId: REFERENCE_RUNTIME_FORMULA_SHEET_ID,
            cellId: 'H2',
            sourceCellId: 'H2',
          },
        ],
        portableOutputRef: {
          kind: 'local-cell',
          sheetId: REFERENCE_RUNTIME_FORMULA_SHEET_ID,
          sheetName: 'Reference Formula',
          cellId: 'H2',
          token: '@H2',
        },
        portableOutputRefs: [
          {
            kind: 'local-cell',
            sheetId: REFERENCE_RUNTIME_FORMULA_SHEET_ID,
            sheetName: 'Reference Formula',
            cellId: 'H2',
            token: '@H2',
          },
        ],
        portableExecution: {
          kind: 'cell',
          formulaName: 'WEBSITE',
          sourceRef: {
            kind: 'local-cell',
            sheetId: REFERENCE_RUNTIME_FORMULA_SHEET_ID,
            sheetName: 'Reference Formula',
            cellId: 'H2',
            token: '@H2',
          },
          rawSource:
            '=WEBSITE("Build a concise landing page from brief @@B2, checklist @@C2, PDF @@D2, image @@E2, video @@G2, and source file @@F2.", [@B2,@C2,@D2,@E2,@G2,@F2])',
        },
        portableWorkbookSnapshot: snapshot,
      },
      executionGraph: {
        version: 1,
        nodes: [
          {
            id: 'capture-inputs',
            kind: 'capture-inputs',
            dependsOn: [],
            config: {
              inputCount: 1,
            },
          },
          {
            id: 'eval-output-source',
            kind: 'eval-cell',
            dependsOn: ['capture-inputs'],
            config: {
              sheetId: REFERENCE_RUNTIME_FORMULA_SHEET_ID,
              cellId: 'H2',
              role: 'output-cell',
            },
          },
          {
            id: 'await-external',
            kind: 'await-external',
            dependsOn: ['eval-output-source'],
          },
          {
            id: 'materialize-output',
            kind: 'materialize-output',
            dependsOn: ['await-external'],
            config: {
              outputKind: 'cell',
            },
          },
          {
            id: 'finalize',
            kind: 'finalize',
            dependsOn: ['materialize-output'],
          },
        ],
      },
    },
    metadata: {
      sourceWorkbookId: 'reference-runtime-formula-fixture',
      sourceSheetId: REFERENCE_RUNTIME_FORMULA_SHEET_ID,
    },
  };
  return buildVirtualFormulaPackageRevision(packageWithoutRevision).package;
}

export async function writeReferenceRuntimeFormulaPackageFixture(filePath = FIXTURE_PATH) {
  const pkg = buildReferenceRuntimeFormulaPackage();
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(pkg, null, 2)}\n`);
  return {
    filePath,
    package: pkg,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await writeReferenceRuntimeFormulaPackageFixture();
  process.stdout.write(
    JSON.stringify(
      {
        filePath: result.filePath,
        definitionId: result.package.definition.id,
        packageRevisionId: result.package.definition.packageRevisionId,
        snapshotCellCount:
          result.package.definition.defaults.portableWorkbookSnapshot.cells.length,
      },
      null,
      2,
    ),
  );
  process.stdout.write('\n');
}
