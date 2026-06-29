import { invokeRpc, isClient, isServer, tick } from './runtime-test-helpers.js';
import { invokeMethodWithContext } from '../lib/rpc.js';
import assert from 'assert';
import { registerWorkbookSpecTests } from './workbook-spec-framework.js';
import {
  isAttachmentSourceValue,
  parseAttachmentSourceValue,
} from '../imports/engine/attachment-source.js';

process.env.METACELLS_EXTENSION_PROFILE =
  process.env.METACELLS_EXTENSION_PROFILE || 'app-internal-full';

const HUB_TEST_AUTH_TOKEN = ['hub', 'token'].join('-');
const HUB_TEST_AUTH_CONTEXT = {
  userId: 'google:hub-test-user',
  user: {
    id: 'google:hub-test-user',
    email: 'hub-test-user@example.test',
    name: 'Hub Test User',
    username: 'hub-test-user',
    role: 'user',
  },
  request: {
    headers: {
      authorization: `Bearer ${HUB_TEST_AUTH_TOKEN}`,
    },
  },
};

function isTestAttachmentSource(value) {
  return isAttachmentSourceValue(value);
}

function parseTestAttachmentSource(value) {
  const attachment = parseAttachmentSourceValue(value);
  assert.ok(attachment, 'expected attachment value');
  return attachment;
}

describe('metacells', function () {
  it('package.json has correct name', async function () {
    const { name } = await import('../package.json');
    assert.strictEqual(name, 'metacells');
  });

  it('resolves grid cell clicks from pointer geometry before event target fallback', async function () {
    const { resolveGridCellInputFromEvent } = await import(
      '../imports/ui/metacell/runtime/grid-pointer-hit-test-runtime.js'
    );

    const table = { rows: [] };
    const makeInput = (id) => ({
      id,
      classList: {
        contains(name) {
          return name === 'cell-anchor-input';
        },
      },
    });
    const makeCell = (input, rect) => ({
      children: input ? [input] : [],
      getBoundingClientRect() {
        return rect;
      },
      closest(selector) {
        return selector === 'table' ? table : null;
      },
    });
    const makeRow = (rowIndex, top) => {
      const height = rowIndex === 0 ? 24 : 24;
      const row = {
        cells: [],
        getBoundingClientRect() {
          return { top, bottom: top + height, left: 0, right: 240 };
        },
      };
      row.cells.push(makeCell(null, { top, bottom: top + height, left: 0, right: 28 }));
      row.cells.push(
        makeCell(makeInput(`A${rowIndex}`), {
          top,
          bottom: top + height,
          left: 28,
          right: 108,
        }),
      );
      row.cells.push(
        makeCell(makeInput(`B${rowIndex}`), {
          top,
          bottom: top + height,
          left: 108,
          right: 188,
        }),
      );
      return row;
    };

    table.rows = [makeRow(0, 0), makeRow(1, 24), makeRow(2, 48), makeRow(3, 72)];
    const staleTarget = {
      closest(selector) {
        return selector === 'td' ? table.rows[1].cells[2] : null;
      },
    };

    const input = resolveGridCellInputFromEvent(
      { table },
      { target: staleTarget, clientX: 140, clientY: 82 },
    );

    assert.strictEqual(input.id, 'B3');
  });

  it('IMAGE formula delegates image generation to aiService and returns attachment source', async function () {
    const { default: IMAGE } = await import('../imports/engine/formulas/IMAGE.js');

    const calls = [];
    const result = IMAGE.execute({
      args: ['sunset over snowy forest'],
      engine: {
        aiService: {
          generateImageAttachment(prompt, options) {
            calls.push({
              prompt,
              options,
            });
            return '__ATTACHMENT__:{"name":"a1.png","type":"image/png","pending":true}';
          },
        },
      },
      sheetId: 'sheet-1',
      cellId: 'A1',
      options: {},
      helpers: {
        firstScalar(value) {
          return value;
        },
      },
    });

    assert.strictEqual(
      result,
      '__ATTACHMENT__:{"name":"a1.png","type":"image/png","pending":true}',
    );
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].prompt, 'sunset over snowy forest');
    assert.strictEqual(calls[0].options.fileName, 'sunset-over-snowy-forest.png');
    assert.strictEqual(calls[0].options.queueMeta.formulaKind, 'image');
    assert.strictEqual(calls[0].options.queueMeta.sourceCellId, 'A1');
  });

  it('VIDEO formula delegates video generation to aiService and returns attachment source', async function () {
    const { default: VIDEO } = await import('../imports/engine/formulas/VIDEO.js');

    const calls = [];
    const result = VIDEO.execute({
      args: ['tracking shot through a neon city'],
      engine: {
        aiService: {
          generateVideoAttachment(prompt, options) {
            calls.push({
              prompt,
              options,
            });
            return '__ATTACHMENT__:{"name":"b2.mp4","type":"video/mp4","pending":true}';
          },
        },
      },
      cellId: 'B2',
      options: {},
      helpers: {
        firstScalar(value) {
          return value;
        },
      },
    });

    assert.strictEqual(
      result,
      '__ATTACHMENT__:{"name":"b2.mp4","type":"video/mp4","pending":true}',
    );
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].prompt, 'tracking shot through a neon city');
    assert.strictEqual(calls[0].options.fileName, 'tracking-shot-through-a-neon-city.mp4');
    assert.strictEqual(calls[0].options.queueMeta.formulaKind, 'video');
    assert.strictEqual(calls[0].options.queueMeta.sourceCellId, 'B2');
  });

  it('IMAGE formula includes interaction queue metadata for iterative preview refreshes', async function () {
    const { default: IMAGE } = await import('../imports/engine/formulas/IMAGE.js');

    const calls = [];
    IMAGE.execute({
      args: ['storm over the harbor'],
      engine: {
        aiService: {
          generateImageAttachment(prompt, options) {
            calls.push({ prompt, options });
            return '__ATTACHMENT__:{"name":"a1.png","type":"image/png","pending":true}';
          },
        },
      },
      sheetId: 'sheet-1',
      cellId: 'A1',
      options: {
        interactionQueueMeta: {
          requestId: 'req-1',
          sheetDocumentId: 'doc-1',
        },
      },
      helpers: {
        firstScalar(value) {
          return value;
        },
      },
    });

    assert.strictEqual(calls.length, 1);
    assert.deepStrictEqual(calls[0].options.queueMeta.interaction, {
      requestId: 'req-1',
      sheetDocumentId: 'doc-1',
    });
  });

  it('attachment provider UI follows image-generation defaults before active provider fallback', async function () {
    const {
      collectAttachmentProviderUi,
    } = await import('../imports/ui/metacell/runtime/attachment-provider-runtime.js');

    const ui = collectAttachmentProviderUi(
      {
        activeAIProviderId: 'image-generator',
        defaultAIProviders: {
          imageGeneration: {
            providerId: 'gemini',
            modelId: 'gemini-2.5-flash-image',
          },
        },
        availableAIProviders: [
          {
            id: 'gemini',
            name: 'Gemini',
            model: 'gemini-2.5-flash-image',
            enabled: true,
            capabilities: {
              imageGeneration: {
                enabled: true,
                model: 'gemini-2.5-flash-image',
              },
            },
          },
          {
            id: 'image-generator',
            name: 'Local Image Generator',
            model: 'comfyui-local',
            enabled: true,
            capabilities: {
              imageGeneration: {
                enabled: true,
                model: 'comfyui-local',
                apiStyle: 'local-image-generator',
              },
            },
          },
        ],
        getCellMeta() {
          return null;
        },
      },
      'G12',
      '=IMAGE(@G9)',
      false,
    );

    assert.strictEqual(ui.visible, true);
    assert.strictEqual(ui.currentProviderId, 'gemini');
    assert.strictEqual(ui.currentModelId, 'gemini-2.5-flash-image');
  });

  it('attachment provider UI keeps explicit cell override ahead of defaults', async function () {
    const {
      collectAttachmentProviderUi,
    } = await import('../imports/ui/metacell/runtime/attachment-provider-runtime.js');

    const ui = collectAttachmentProviderUi(
      {
        activeAIProviderId: 'gemini',
        defaultAIProviders: {
          imageGeneration: {
            providerId: 'gemini',
            modelId: 'gemini-2.5-flash-image',
          },
        },
        availableAIProviders: [
          {
            id: 'gemini',
            name: 'Gemini',
            model: 'gemini-2.5-flash-image',
            enabled: true,
            capabilities: {
              imageGeneration: {
                enabled: true,
                model: 'gemini-2.5-flash-image',
              },
            },
          },
          {
            id: 'image-generator',
            name: 'Local Image Generator',
            model: 'comfyui-local',
            enabled: true,
            capabilities: {
              imageGeneration: {
                enabled: true,
                model: 'comfyui-local',
                apiStyle: 'local-image-generator',
              },
            },
          },
        ],
        getCellMeta() {
          return {
            ai: {
              providerId: 'image-generator',
              modelId: 'comfyui-local',
            },
          };
        },
      },
      'G12',
      '=IMAGE(@G9)',
      false,
    );

    assert.strictEqual(ui.currentProviderId, 'image-generator');
    assert.strictEqual(ui.currentModelId, 'comfyui-local');
    assert.strictEqual(ui.overrideProviderId, 'image-generator');
  });

  it('INTERACT formula evaluates nested IMAGE preview and exposes interaction runtime metadata', async function () {
    const { FormulaEngine } = await import('../imports/engine/formula-engine.js');

    const cells = {
      A1: '=INTERACT(IMAGE("storm over the harbor"))',
    };
    const storageService = {
      getCellValue(sheetId, cellId) {
        return cells[String(cellId || '').toUpperCase()] || '';
      },
      getCellState() {
        return 'pending';
      },
      resolveNamedCell() {
        return null;
      },
    };
    const aiService = {
      generateImageAttachment(prompt) {
        assert.strictEqual(prompt, 'storm over the harbor');
        return '__ATTACHMENT__:{"name":"a1.png","type":"image/png","url":"https://example.test/a1.png","previewUrl":"https://example.test/a1-preview.png"}';
      },
      getMode() {
        return 'auto';
      },
    };
    const formulaEngine = new FormulaEngine(
      storageService,
      aiService,
      () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      ['A1'],
    );

    const runtimeMeta = {};
    const result = formulaEngine.evaluateCell('sheet-1', 'A1', {}, { runtimeMeta });

    assert.strictEqual(result, '');
    assert.ok(runtimeMeta.actionFormulaInvocation);
    assert.strictEqual(runtimeMeta.actionFormulaInvocation.pending, true);
    assert.strictEqual(runtimeMeta.actionFormulaInvocation.kind, 'interact');
    assert.strictEqual(
      runtimeMeta.actionFormulaInvocation.interactionSpec.wrappedFormulaSource,
      'IMAGE("storm over the harbor")',
    );
    assert.strictEqual(
      runtimeMeta.actionFormulaInvocation.interactionSpec.preview.kind,
      'image',
    );
    assert.strictEqual(
      runtimeMeta.actionFormulaInvocation.interactionSpec.preview.attachment.previewUrl,
      'https://example.test/a1-preview.png',
    );
    assert.strictEqual(
      runtimeMeta.actionFormulaInvocation.interactionSpec.slots[0].effectiveValue,
      'storm over the harbor',
    );
  });

  it('INTERACT formula resolves an optional system prompt argument into interaction metadata', async function () {
    const { FormulaEngine } = await import('../imports/engine/formula-engine.js');

    const cells = {
      A1: '=INTERACT(IMAGE("storm over the harbor"), "Ask for lighting changes before confirmation.")',
    };
    const storageService = {
      getCellValue(sheetId, cellId) {
        return cells[String(cellId || '').toUpperCase()] || '';
      },
      getCellState() {
        return 'pending';
      },
      resolveNamedCell() {
        return null;
      },
    };
    const aiService = {
      generateImageAttachment() {
        return '__ATTACHMENT__:{"name":"a1.png","type":"image/png","previewUrl":"https://example.test/a1-preview.png"}';
      },
      getMode() {
        return 'auto';
      },
    };
    const formulaEngine = new FormulaEngine(
      storageService,
      aiService,
      () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      ['A1'],
    );

    const runtimeMeta = {};
    formulaEngine.evaluateCell('sheet-1', 'A1', {}, { runtimeMeta });

    assert.strictEqual(
      runtimeMeta.actionFormulaInvocation.interactionSpec.wrappedFormulaSource,
      'IMAGE("storm over the harbor")',
    );
    assert.strictEqual(
      runtimeMeta.actionFormulaInvocation.interactionSpec.systemPrompt,
      'Ask for lighting changes before confirmation.',
    );
  });

  it('reports a formula syntax error for malformed CONFIRM formulas', async function () {
    const { FormulaEngine } = await import('../imports/engine/formula-engine.js');

    const cells = {
      A1: '=COnfirm("hello"',
    };
    const storageService = {
      getCellValue(sheetId, cellId) {
        return cells[String(cellId || '').toUpperCase()] || '';
      },
      getCellState() {
        return 'resolved';
      },
      getCellMeta() {
        return null;
      },
      getCellFormat() {
        return 'text';
      },
      getGeneratedCellSource() {
        return '';
      },
      resolveNamedCell() {
        return null;
      },
    };
    const formulaEngine = new FormulaEngine(
      storageService,
      { getMode() { return 'auto'; } },
      () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      ['A1'],
    );

    assert.throws(
      () => formulaEngine.evaluateCell('sheet-1', 'A1', {}),
      /Formula syntax error:/,
    );
  });

  it('reports a formula syntax error for a bare function reference without parentheses', async function () {
    const { FormulaEngine } = await import('../imports/engine/formula-engine.js');

    const cells = {
      A1: '=ABS',
    };
    const storageService = {
      getCellValue(sheetId, cellId) {
        return cells[String(cellId || '').toUpperCase()] || '';
      },
      getCellState() {
        return 'resolved';
      },
      getCellMeta() {
        return null;
      },
      getCellFormat() {
        return 'text';
      },
      getGeneratedCellSource() {
        return '';
      },
      resolveNamedCell() {
        return null;
      },
    };
    const formulaEngine = new FormulaEngine(
      storageService,
      { getMode() { return 'auto'; } },
      () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      ['A1'],
    );

    assert.throws(
      () => formulaEngine.evaluateCell('sheet-1', 'A1', {}),
      /Missing \(\) after function name "ABS"/,
    );
  });

  it('treats built-in formula names as case-insensitive during evaluation', async function () {
    const { FormulaEngine } = await import('../imports/engine/formula-engine.js');

    const cells = {
      A1: '=COnfirm("hello")',
    };
    const storageService = {
      getCellValue(sheetId, cellId) {
        return cells[String(cellId || '').toUpperCase()] || '';
      },
      getCellState() {
        return 'resolved';
      },
      getCellMeta() {
        return null;
      },
      getCellFormat() {
        return 'text';
      },
      getGeneratedCellSource() {
        return '';
      },
      resolveNamedCell() {
        return null;
      },
    };
    const formulaEngine = new FormulaEngine(
      storageService,
      { getMode() { return 'auto'; } },
      () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      ['A1'],
    );

    const runtimeMeta = {};
    const result = formulaEngine.evaluateCell('sheet-1', 'A1', {}, { runtimeMeta });

    assert.strictEqual(result, false);
    assert.ok(runtimeMeta.actionFormulaInvocation);
    assert.strictEqual(runtimeMeta.actionFormulaInvocation.kind, 'confirm');
    assert.strictEqual(runtimeMeta.actionFormulaInvocation.message, 'hello');
  });

  it('evaluates runtime NEWFORMULA invocations with an isolated dependency graph instance', async function () {
    const { FormulaEngine } = await import('../imports/engine/formula-engine.js');

    const cells = {
      A1: '=NEWFORMULA("WRAP", @B1, @D1)',
      B1: 'template input',
      C1: '=WRAP(@E1)',
      D1: '=@B1 + ":" + @Z1',
      E1: 'outer input',
      Z1: 'inner template dependency',
    };
    const storageService = {
      listAllCellIds() {
        return Object.keys(cells).map((cellId) => ({ sheetId: 'sheet-1', cellId }));
      },
      getCellValue(sheetId, cellId) {
        return cells[String(cellId || '').toUpperCase()] || '';
      },
      getCellComputedValue() {
        return '';
      },
      getCellDisplayValue() {
        return '';
      },
      getCellState() {
        return 'resolved';
      },
      getCellMeta() {
        return null;
      },
      getCellFormat() {
        return 'text';
      },
      getGeneratedCellSource() {
        return '';
      },
      resolveNamedCell() {
        return null;
      },
    };
    const formulaEngine = new FormulaEngine(
      storageService,
      { getMode() { return 'auto'; } },
      () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      Object.keys(cells),
    );
    const callerDependencyKeys = [];
    const dependencyCollector = {
      addCell(sheetId, cellId) {
        callerDependencyKeys.push(
          `${String(sheetId || '').trim()}:${String(cellId || '').trim().toUpperCase()}`,
        );
      },
      addNamedRef() {},
      addChannel() {},
      addAttachment() {},
    };

    const result = formulaEngine.evaluateCell('sheet-1', 'C1', {}, {
      dependencyCollector,
    });

    assert.strictEqual(result, 'outer input:inner template dependency');
    assert.deepStrictEqual(
      Array.from(new Set(callerDependencyKeys)).sort(),
      ['sheet-1:A1', 'sheet-1:E1'],
    );
  });

  it('promotes pending runtime NEWFORMULA cell outputs to virtual formula runs', async function () {
    const { FormulaEngine } = await import('../imports/engine/formula-engine.js');

    const cells = {
      A1: '=NEWFORMULA("WRAP_AI", @B1, @D1)',
      B1: 'template input',
      C1: '=WRAP_AI(@E1)',
      D1: 'Write a summary for @B1',
      E1: 'outer input',
    };
    const storageService = {
      listAllCellIds() {
        return Object.keys(cells).map((cellId) => ({ sheetId: 'sheet-1', cellId }));
      },
      getCellValue(sheetId, cellId) {
        return cells[String(cellId || '').toUpperCase()] || '';
      },
      getCellComputedValue() {
        return '';
      },
      getCellDisplayValue() {
        return '';
      },
      getCellState() {
        return 'resolved';
      },
      getCellMeta(sheetId, cellId) {
        return String(cellId || '').toUpperCase() === 'D1'
          ? { ai: { resultMode: 'value' } }
          : null;
      },
      getCellFormat() {
        return 'text';
      },
      getGeneratedCellSource() {
        return '';
      },
      resolveNamedCell() {
        return null;
      },
    };
    const formulaEngine = new FormulaEngine(
      storageService,
      {
        getMode() {
          return 'auto';
        },
        ask() {
          return '...';
        },
      },
      () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      Object.keys(cells),
    );

    const runtimeMeta = {};
    const result = formulaEngine.evaluateCell('sheet-1', 'C1', {}, { runtimeMeta });

    assert.strictEqual(result, '...');
    assert.strictEqual(runtimeMeta.virtualFormulaInvocation.pending, true);
    assert.strictEqual(runtimeMeta.virtualFormulaInvocation.definitionName, 'WRAP_AI');
    assert.strictEqual(runtimeMeta.virtualFormulaInvocation.outputKind, 'cell');
    assert.strictEqual(runtimeMeta.virtualFormulaInvocation.outputSourceCellId, 'D1');
    assert.deepStrictEqual(runtimeMeta.virtualFormulaInvocation.waitingOn, [
      'ai.request_chat',
    ]);
  });

  it('promotes pending attachment NEWFORMULA cell outputs to virtual formula runs', async function () {
    const { FormulaEngine } = await import('../imports/engine/formula-engine.js');

    const cells = {
      A1: '=NEWFORMULA("WEB", @B1, @D1)',
      B1: 'template input',
      C1: '=WEB(@E1)',
      D1: '=WEBSITE(@B1)',
      E1: 'outer input',
    };
    const storageService = {
      listAllCellIds() {
        return Object.keys(cells).map((cellId) => ({ sheetId: 'sheet-1', cellId }));
      },
      getCellValue(sheetId, cellId) {
        return cells[String(cellId || '').toUpperCase()] || '';
      },
      getCellComputedValue() {
        return '';
      },
      getCellDisplayValue() {
        return '';
      },
      getCellState() {
        return 'resolved';
      },
      getCellMeta() {
        return null;
      },
      getCellFormat() {
        return 'text';
      },
      getGeneratedCellSource() {
        return '';
      },
      resolveNamedCell() {
        return null;
      },
    };
    const formulaEngine = new FormulaEngine(
      storageService,
      {
        getMode() {
          return 'auto';
        },
        generateWebsiteAttachment() {
          return '__ATTACHMENT__:{"name":"website.html","type":"text/html; charset=utf-8","content":"","generated":true,"generatedAs":"WEBSITE","pending":true,"statusText":"Generating website..."}';
        },
      },
      () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      Object.keys(cells),
    );

    const runtimeMeta = {};
    const result = formulaEngine.evaluateCell('sheet-1', 'C1', {}, { runtimeMeta });

    assert.match(result, /^__ATTACHMENT__:/);
    assert.strictEqual(runtimeMeta.virtualFormulaInvocation.pending, true);
    assert.strictEqual(runtimeMeta.virtualFormulaInvocation.definitionName, 'WEB');
    assert.strictEqual(runtimeMeta.virtualFormulaInvocation.outputKind, 'cell');
    assert.strictEqual(runtimeMeta.virtualFormulaInvocation.outputSourceCellId, 'D1');
    assert.deepStrictEqual(runtimeMeta.virtualFormulaInvocation.waitingOn, [
      'ai.request_chat',
    ]);
  });

  it('does not let an empty runtime NEWFORMULA shadow an existing built-in formula', async function () {
    const { FormulaEngine } = await import('../imports/engine/formula-engine.js');

    const cells = {
      A1: '=NEWFORMULA("WEB", @B1, @D1)',
      B1: '',
      C1: '=WEB("ai consultancy agency")',
      D1: '',
    };
    const storageService = {
      listAllCellIds() {
        return Object.keys(cells).map((cellId) => ({ sheetId: 'sheet-1', cellId }));
      },
      getCellValue(sheetId, cellId) {
        return cells[String(cellId || '').toUpperCase()] || '';
      },
      getCellComputedValue() {
        return '';
      },
      getCellDisplayValue() {
        return '';
      },
      getCellState() {
        return 'resolved';
      },
      getCellMeta() {
        return null;
      },
      getCellFormat() {
        return 'text';
      },
      getGeneratedCellSource() {
        return '';
      },
      resolveNamedCell() {
        return null;
      },
    };
    const formulaEngine = new FormulaEngine(
      storageService,
      {
        getMode() {
          return 'auto';
        },
        generateWebsiteAttachment(prompt) {
          return `builtin website: ${prompt}`;
        },
      },
      () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      Object.keys(cells),
    );

    const result = formulaEngine.evaluateCell('sheet-1', 'C1', {}, {});

    assert.strictEqual(result, 'builtin website: ai consultancy agency');
  });

  it('promotes asking runtime NEWFORMULA cell outputs to virtual formula runs', async function () {
    const { FormulaEngine } = await import('../imports/engine/formula-engine.js');

    const cells = {
      A1: '=NEWFORMULA("NEEDS_REVIEW", @B1, @D1)',
      B1: 'template input',
      C1: '=NEEDS_REVIEW(@E1)',
      D1: '=CONFIRM("Approve " + @B1)',
      E1: 'outer input',
    };
    const storageService = {
      listAllCellIds() {
        return Object.keys(cells).map((cellId) => ({ sheetId: 'sheet-1', cellId }));
      },
      getCellValue(sheetId, cellId) {
        return cells[String(cellId || '').toUpperCase()] || '';
      },
      getCellComputedValue() {
        return '';
      },
      getCellDisplayValue() {
        return '';
      },
      getCellState() {
        return 'resolved';
      },
      getCellMeta() {
        return null;
      },
      getCellFormat() {
        return 'text';
      },
      getGeneratedCellSource() {
        return '';
      },
      resolveNamedCell() {
        return null;
      },
    };
    const formulaEngine = new FormulaEngine(
      storageService,
      { getMode() { return 'auto'; } },
      () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      Object.keys(cells),
    );

    const runtimeMeta = {};
    const result = formulaEngine.evaluateCell('sheet-1', 'C1', {}, { runtimeMeta });

    assert.strictEqual(result, false);
    assert.strictEqual(runtimeMeta.virtualFormulaInvocation.pending, true);
    assert.strictEqual(runtimeMeta.virtualFormulaInvocation.definitionName, 'NEEDS_REVIEW');
    assert.strictEqual(runtimeMeta.virtualFormulaInvocation.statusText, 'Waiting for confirmation');
    assert.deepStrictEqual(runtimeMeta.virtualFormulaInvocation.waitingOn, [
      'human.action',
    ]);
  });

  it('does not recurse into the active output cell when reading pending list AI results', async function () {
    const { FormulaEngine } = await import('../imports/engine/formula-engine.js');

    const cells = {
      B7: 'Suggest next steps',
      B8: '=PDF("Startup_Analysis.pdf", @next_steps)',
    };
    const storageService = {
      getCellValue(sheetId, cellId) {
        return cells[String(cellId || '').toUpperCase()] || '';
      },
      getCellComputedValue() {
        return '';
      },
      getCellDisplayValue() {
        return '';
      },
      getCellState() {
        return 'pending';
      },
      getCellMeta(sheetId, cellId) {
        return String(cellId || '').toUpperCase() === 'B7'
          ? { ai: { resultMode: 'list' } }
          : null;
      },
      getCellFormat() {
        return 'text';
      },
      getGeneratedCellSource() {
        return '';
      },
      listGeneratedCellsBySource() {
        return [];
      },
      resolveNamedCell(name) {
        return String(name || '').trim() === 'next_steps'
          ? { sheetId: 'sheet-1', cellId: 'B7' }
          : null;
      },
    };
    const formulaEngine = new FormulaEngine(
      storageService,
      { getMode() { return 'auto'; } },
      () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      Object.keys(cells),
    );

    const runtimeMeta = {};
    const result = formulaEngine.evaluateCell('sheet-1', 'B8', {}, { runtimeMeta });

    assert.strictEqual(result, '...');
    assert.strictEqual(runtimeMeta.displayValue, 'Waiting for AI response');
  });

  it('does not overwrite non-generated formula cells with AI spill output', async function () {
    const { FormulaEngine } = await import('../imports/engine/formula-engine.js');

    const cells = {
      B3: 'list source',
      B4: '=PDF("Startup_Analysis.pdf", @next_steps)',
    };
    const writes = [];
    const storageService = {
      getCellValue(sheetId, cellId) {
        return cells[String(cellId || '').toUpperCase()] || '';
      },
      getGeneratedCellSource() {
        return '';
      },
      clearGeneratedCellsBySource() {
        return 0;
      },
      setCellValue(sheetId, cellId, value, meta) {
        writes.push({
          cellId: String(cellId || '').toUpperCase(),
          value,
          generatedBy: String((meta && meta.generatedBy) || '').toUpperCase(),
        });
        cells[String(cellId || '').toUpperCase()] = value;
      },
      resolveNamedCell() {
        return null;
      },
    };
    const formulaEngine = new FormulaEngine(
      storageService,
      { getMode() { return 'auto'; } },
      () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      Object.keys(cells),
    );

    formulaEngine.spillMatrixToSheet('sheet-1', 'B3', [
      ['persona 1'],
      ['persona 2'],
    ], { preserveSourceCell: true });

    assert.deepStrictEqual(writes, []);
    assert.strictEqual(cells.B4, '=PDF("Startup_Analysis.pdf", @next_steps)');
  });

  it('treats multiline ellipsis AI spill placeholders as pending dependencies', async function () {
    const { FormulaEngine } = await import('../imports/engine/formula-engine.js');

    const cells = {
      B3: 'List target users',
      B8: '=PDF("Startup_Analysis.pdf", @target_users)',
    };
    const runtimeMeta = {
      B3: {
        state: 'resolved',
        value: '...\n...\n...',
        displayValue: 'Waiting for AI response',
      },
    };
    const storageService = {
      getCellValue(sheetId, cellId) {
        return cells[String(cellId || '').toUpperCase()] || '';
      },
      getCellComputedValue(sheetId, cellId) {
        const runtime = runtimeMeta[String(cellId || '').toUpperCase()];
        return runtime ? runtime.value : '';
      },
      getCellDisplayValue(sheetId, cellId) {
        const runtime = runtimeMeta[String(cellId || '').toUpperCase()];
        return runtime ? runtime.displayValue : '';
      },
      getCellState(sheetId, cellId) {
        const runtime = runtimeMeta[String(cellId || '').toUpperCase()];
        return runtime ? runtime.state : 'stale';
      },
      getCellMeta(sheetId, cellId) {
        return String(cellId || '').toUpperCase() === 'B3'
          ? { ai: { resultMode: 'list' } }
          : null;
      },
      getCellFormat() {
        return 'text';
      },
      getGeneratedCellSource() {
        return '';
      },
      listGeneratedCellsBySource() {
        return [];
      },
      resolveNamedCell(name) {
        return String(name || '').trim() === 'target_users'
          ? { sheetId: 'sheet-1', cellId: 'B3' }
          : null;
      },
    };
    const formulaEngine = new FormulaEngine(
      storageService,
      { getMode() { return 'auto'; } },
      () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      Object.keys(cells),
    );

    const resultMeta = {};
    const result = formulaEngine.evaluateCell('sheet-1', 'B8', {}, {
      runtimeMeta: resultMeta,
    });

    assert.strictEqual(result, '...');
    assert.strictEqual(resultMeta.displayValue, 'Waiting for AI response');
  });

  it('INTERACT formula uses the first attachment mention as preview media for channel actions', async function () {
    const { FormulaEngine } = await import('../imports/engine/formula-engine.js');

    const cells = {
      C2: '=INTERACT(INSTAGRAM_POST(@C10, "hello my friend?"))',
      C10: '=VIDEO("a pig jumping at the field with sunflowers!")',
    };
    const computed = {
      C10: '__ATTACHMENT__:{"name":"c10.mp4","type":"video/mp4","url":"https://example.test/c10.mp4","previewUrl":"https://example.test/c10-preview.mp4","binaryArtifactId":"bin-1"}',
    };
    const storageService = {
      getCellValue(sheetId, cellId) {
        return cells[String(cellId || '').toUpperCase()] || '';
      },
      getCellComputedValue(sheetId, cellId) {
        return computed[String(cellId || '').toUpperCase()] || '';
      },
      getCellState(sheetId, cellId) {
        const normalized = String(cellId || '').toUpperCase();
        if (normalized === 'C10') return 'resolved';
        return 'pending';
      },
      getCellDisplayValue(sheetId, cellId) {
        return computed[String(cellId || '').toUpperCase()] || '';
      },
      resolveNamedCell() {
        return null;
      },
    };
    const aiService = {
      getMode() {
        return 'auto';
      },
    };
    const formulaEngine = new FormulaEngine(
      storageService,
      aiService,
      () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      ['C2', 'C10'],
    );

    const runtimeMeta = {};
    formulaEngine.evaluateCell('sheet-1', 'C2', {}, { runtimeMeta });

    assert.strictEqual(
      runtimeMeta.actionFormulaInvocation.interactionSpec.preview.kind,
      'video',
    );
    assert.strictEqual(
      runtimeMeta.actionFormulaInvocation.interactionSpec.preview.attachment.previewUrl,
      'https://example.test/c10-preview.mp4',
    );
    assert.strictEqual(runtimeMeta.channelFormulaInvocation, undefined);
  });

  it('INTERACT requests seed a deterministic opener and can proceed from interpreted chat replies', async function () {
    const { Sheets } = await import('../imports/api/sheets/index.js');
    const { getMethodHandler, registerMethods } = await import('../lib/rpc.js');

    const originalRequestChat = getMethodHandler('ai.requestChat');
    const originalGenerateImageAttachment = getMethodHandler('ai.generateImageAttachment');
    const chatCalls = [];
    registerMethods({
      async 'ai.requestChat'(messages, queueMeta) {
        chatCalls.push({
          messages: Array.isArray(messages) ? messages : [],
          queueMeta,
        });
        return JSON.stringify({
          assistant_reply: 'Understood. Proceeding with these inputs.',
          clarification_needed: false,
          apply_changes: false,
          proceed: true,
          cancel: false,
          slot_updates: [],
          revisions: [],
        });
      },
      async 'ai.generateImageAttachment'() {
        return '__ATTACHMENT__:{"name":"a1.png","type":"image/png","url":"https://example.test/a1.png","previewUrl":"https://example.test/a1-preview.png"}';
      },
    });

    const sheetId = await invokeRpc('sheets.create', 'Interact Provider Chat');

    try {
      await invokeRpc('sheets.saveWorkbook', sheetId, {
        version: 1,
        tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        activeTabId: 'sheet-1',
        aiMode: 'auto',
        namedCells: {},
        sheets: {
          'sheet-1': {
            cells: {
              A1: {
                source:
                  '=INTERACT(IMAGE("storm over the harbor"), "Ask for lighting changes before confirmation.")',
                sourceType: 'formula',
                value: '',
                state: 'stale',
                generatedBy: '',
                version: 1,
              },
            },
            columnWidths: {},
            rowHeights: {},
            reportContent: '',
          },
        },
        caches: {},
        globals: {},
      });

      await invokeRpc('sheets.computeGrid', sheetId, 'sheet-1', {});

      let request = null;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const items = await invokeRpc('actions.listPending', {
          actorId: 'local-user',
          sheetDocumentId: sheetId,
        });
        request = items[0] || null;
        const chat =
          request &&
          request.payload &&
          request.payload.interaction &&
          Array.isArray(request.payload.interaction.chat)
            ? request.payload.interaction.chat
            : [];
        if (chat.length) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      assert.ok(request);
      assert.strictEqual(request.kind, 'interact');
      assert.strictEqual(
        request.payload.interaction.systemPrompt,
        'Ask for lighting changes before confirmation.',
      );
      assert.strictEqual(request.payload.interaction.chat[0].role, 'assistant');
      assert.ok(
        request.payload.interaction.chat[0].text.includes('If they are fine, say "proceed"'),
      );
      assert.strictEqual(chatCalls.length, 0);

      const resolved = await invokeRpc('actions.respond', {
        requestId: request._id,
        actorId: 'local-user',
        decision: 'message',
        message: 'proceed',
        channel: 'desktop',
      });

      assert.strictEqual(resolved.status, 'confirmed');
      assert.ok(chatCalls.length >= 1);
      const systemMessages = chatCalls[0].messages
        .filter((item) => String(item && item.role ? item.role : '') === 'system')
        .map((item) => String(item && item.content ? item.content : ''));
      assert.ok(
        systemMessages.some((text) =>
          text.includes('Return JSON only'),
        ),
      );
    } finally {
      registerMethods({
        'ai.requestChat': originalRequestChat,
        'ai.generateImageAttachment': originalGenerateImageAttachment,
      });
      await Sheets.removeAsync({ _id: sheetId });
    }
  });

  it('interact action runtime returns final resolved values after confirmation', async function () {
    const {
      resolveActionFormulaInvocation,
      applyActionFormulaRuntimeMeta,
    } = await import('../imports/api/actions/formula-runtime.js');

    const resolved = await resolveActionFormulaInvocation({
      kind: 'interact',
      ensureRequest: async () => ({
        _id: 'req-1',
        kind: 'interact',
        status: 'confirmed',
        statusText: '',
        payload: {
          interaction: {
            preview: {
              kind: 'image',
            },
          },
        },
        result: {
          finalValue: '__ATTACHMENT__:{"name":"a1.png","type":"image/png"}',
          finalRawValue: '__ATTACHMENT__:{"name":"a1.png","type":"image/png"}',
          finalDisplayValue: 'a1.png',
          finalPreviewKind: 'image',
        },
      }),
    });

    assert.strictEqual(
      resolved.computedValue,
      '__ATTACHMENT__:{"name":"a1.png","type":"image/png"}',
    );
    assert.strictEqual(resolved.displayValue, 'a1.png');

    const runtimeMeta = {};
    applyActionFormulaRuntimeMeta(resolved, runtimeMeta);
    assert.strictEqual(runtimeMeta.actionFormulaInvocation, undefined);
  });

  it('uses execution-aware identity for runtime-controlled interaction requests', async function () {
    const {
      ensureActionRequest,
      ActionRequests,
      ActionResponses,
      ActionDeliveries,
    } = await import('../imports/api/actions/index.js');

    await ActionRequests.removeAsync({});
    await ActionResponses.removeAsync({});
    await ActionDeliveries.removeAsync({});

    const first = await ensureActionRequest({
      actorId: 'local-user',
      kind: 'runtime-interaction',
      formulaName: 'RUNTIME_REVIEW',
      scope: 'runtime-step',
      sheetDocumentId: 'sheet-doc-identity',
      sheetId: 'sheet-1',
      cellId: 'F11',
      interactionSpec: {
        sourceKind: 'runtime-step',
        control: {
          kind: 'virtual-formula-run',
          runId: 'run-1',
          stepId: 'await-external',
        },
        slots: [
          {
            id: 'arg:0',
            label: 'Prompt',
            baseValue: 'hello',
            effectiveValue: 'hello',
          },
        ],
        preview: {
          kind: 'text',
          value: 'hello',
          rawValue: 'hello',
          displayValue: 'hello',
          pending: false,
        },
      },
    });

    const second = await ensureActionRequest({
      actorId: 'local-user',
      kind: 'runtime-interaction',
      formulaName: 'RUNTIME_REVIEW',
      scope: 'runtime-step',
      sheetDocumentId: 'sheet-doc-identity',
      sheetId: 'sheet-1',
      cellId: 'F11',
      interactionSpec: {
        sourceKind: 'runtime-step',
        control: {
          kind: 'virtual-formula-run',
          runId: 'run-2',
          stepId: 'await-external',
        },
        slots: [
          {
            id: 'arg:0',
            label: 'Prompt',
            baseValue: 'world',
            effectiveValue: 'world',
          },
        ],
        preview: {
          kind: 'text',
          value: 'world',
          rawValue: 'world',
          displayValue: 'world',
          pending: false,
        },
      },
    });

    assert.notStrictEqual(first._id, second._id);
    assert.notStrictEqual(first.requestKey, second.requestKey);
    assert.strictEqual(first.scope, 'runtime-step');
    assert.strictEqual(first.runId, 'run-1');
    assert.strictEqual(first.stepId, 'await-external');
    assert.strictEqual(second.scope, 'runtime-step');
    assert.strictEqual(second.runId, 'run-2');
    assert.strictEqual(second.stepId, 'await-external');

    const rows = await ActionRequests.find(
      { sheetDocumentId: 'sheet-doc-identity' },
      { sort: { createdAt: 1 } },
    ).fetchAsync();
    assert.strictEqual(rows.length, 2);
    assert.deepStrictEqual(
      rows.map((row) => row.status),
      ['pending', 'pending'],
    );
  });

  it('preserves attachment thumbnails in action request media payloads', async function () {
    const {
      ensureActionRequest,
      ActionRequests,
      ActionResponses,
      ActionDeliveries,
    } = await import('../imports/api/actions/index.js');
    const { buildAttachmentSourceValue } = await import('../imports/api/artifacts/index.js');

    await ActionRequests.removeAsync({});
    await ActionResponses.removeAsync({});
    await ActionDeliveries.removeAsync({});

    const request = await ensureActionRequest({
      actorId: 'local-user',
      kind: 'confirm',
      formulaName: 'CONFIRM',
      scope: 'cell-evaluation',
      sheetDocumentId: 'sheet-doc-media-thumbnails',
      sheetId: 'sheet-1',
      cellId: 'B7',
      message: 'Review attachment',
      media: buildAttachmentSourceValue({
        name: 'poster.png',
        type: 'image/png',
        binaryArtifactId: 'binary-1',
        downloadUrl: '/artifacts/original-art',
        previewUrl: '/artifacts/original-art',
        thumbnails: {
          cell: {
            url: '/artifacts/cell-art',
          },
          preview: {
            url: '/artifacts/preview-art',
          },
        },
      }),
    });

    assert.deepStrictEqual(request.payload.media.thumbnails, {
      cell: {
        binaryArtifactId: '',
        url: '/artifacts/cell-art',
        width: 0,
        height: 0,
        type: '',
        name: '',
      },
      preview: {
        binaryArtifactId: '',
        url: '/artifacts/preview-art',
        width: 0,
        height: 0,
        type: '',
        name: '',
      },
    });
  });

  it('backfills thumbnails for legacy pending action request media during listPending', async function () {
    const {
      ActionRequests,
      ActionResponses,
      ActionDeliveries,
      listPendingActionRequestsForActor,
    } = await import('../imports/api/actions/index.js');
    const {
      createBinaryArtifact,
      buildArtifactPath,
    } = await import('../imports/api/artifacts/index.js');

    await ActionRequests.removeAsync({});
    await ActionResponses.removeAsync({});
    await ActionDeliveries.removeAsync({});

    const binaryArtifact = await createBinaryArtifact({
      fileName: 'legacy-poster.png',
      mimeType: 'image/png',
      base64Data:
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5c8AAAAASUVORK5CYII=',
    });

    await ActionRequests.insertAsync({
      _id: 'legacy-thumbless-request',
      kind: 'confirm',
      scope: 'cell-evaluation',
      sheetDocumentId: 'sheet-doc-legacy-thumbs',
      sheetId: 'sheet-1',
      cellId: 'B7',
      formulaName: 'CONFIRM',
      status: 'pending',
      statusText: 'Waiting for confirmation',
      resolutionPolicy: {
        mode: 'single',
        requiredApprovals: 1,
        eligibleActors: ['local-user'],
        rejectionPolicy: 'single-cancel-fails',
      },
      payload: {
        text: 'Legacy request',
        media: {
          kind: 'attachment',
          name: 'legacy-poster.png',
          type: 'image/png',
          binaryArtifactId: binaryArtifact._id,
          downloadUrl: buildArtifactPath(binaryArtifact._id),
          previewUrl: buildArtifactPath(binaryArtifact._id),
        },
      },
      aggregate: {
        approvalsCount: 0,
        rejectionsCount: 0,
        pendingActorsCount: 1,
        respondedActorsCount: 0,
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const items = await listPendingActionRequestsForActor('local-user', {
      sheetDocumentId: 'sheet-doc-legacy-thumbs',
    });

    assert.ok(items[0].payload.media.thumbnails);
    assert.ok(items[0].payload.media.thumbnails.preview.url.startsWith('/artifacts/'));

    const stored = await ActionRequests.findOneAsync({ _id: 'legacy-thumbless-request' });
    assert.ok(stored.payload.media.thumbnails);
  });

  it('AUDIO formula delegates audio generation to aiService and returns attachment source', async function () {
    const { default: AUDIO } = await import('../imports/engine/formulas/AUDIO.js');

    const calls = [];
    const result = AUDIO.execute({
      args: ['Weekly update ready for distribution'],
      engine: {
        aiService: {
          generateAudioAttachment(prompt, options) {
            calls.push({
              prompt,
              options,
            });
            return '__ATTACHMENT__:{"name":"c3.mp3","type":"audio/mpeg","pending":true}';
          },
        },
      },
      cellId: 'C3',
      options: {},
      helpers: {
        firstScalar(value) {
          return value;
        },
      },
    });

    assert.strictEqual(
      result,
      '__ATTACHMENT__:{"name":"c3.mp3","type":"audio/mpeg","pending":true}',
    );
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].prompt, 'Weekly update ready for distribution');
    assert.strictEqual(calls[0].options.fileName, 'c3.mp3');
    assert.strictEqual(calls[0].options.queueMeta.formulaKind, 'audio');
    assert.strictEqual(calls[0].options.queueMeta.sourceCellId, 'C3');
  });

  it('SPEAK formula returns the input text for client-side system TTS playback', async function () {
    const { default: SPEAK } = await import('../imports/engine/formulas/SPEAK.js');

    const result = SPEAK.execute({
      args: ['Weekly update ready for playback'],
      helpers: {
        firstScalar(value) {
          return value;
        },
      },
    });

    assert.strictEqual(result, 'Weekly update ready for playback');
  });

  it('AIService accepted-only mode keeps formula request pending until workbook cache resolves', async function () {
    const { AIService } = await import(
      '../imports/ui/metacell/runtime/ai-service.js'
    );
    const { AI_MODE } = await import(
      '../imports/ui/metacell/runtime/constants.js'
    );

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
      removeCacheValue(key) {
        cache.delete(key);
      },
    };
    let invalidations = 0;
    const service = new AIService(
      storage,
      function () {
        invalidations += 1;
      },
      {
        acceptedOnlyTransport: true,
      },
    );
    service.enrichPromptWithFetchedUrls = function (prompt) {
      return Promise.resolve(prompt);
    };
    service.requestChatAccepted = function () {
      return Promise.resolve({ accepted: true });
    };

    const firstValue = service.ask('hello');
    assert.strictEqual(firstValue, '...');

    await tick();

    const cacheKey = 'AI_CACHE:\n---\nhello';
    assert.ok(service.pending[cacheKey]);
    assert.strictEqual(cache.has(cacheKey), false);
    assert.strictEqual(invalidations, 0);

    storage.setCacheValue(cacheKey, 'final answer');
    const secondValue = service.ask('hello');
    assert.strictEqual(secondValue, 'final answer');
    assert.strictEqual(service.pending[cacheKey], undefined);
  });

  if (isClient) {
    it('client is not server', function () {
      assert.strictEqual(isServer, false);
    });

    it('does not infer dependency overlays from attachment cell metadata', async function () {
      const { collectAppUiStateSnapshot } = await import(
        '../imports/ui/metacell/runtime/ui-snapshot-runtime.js'
      );

      const attachmentRaw =
        '__ATTACHMENT__:{"name":"architecture.png","type":"image/png","content":"D5 E6 F8"}';
      const makeRect = () => ({
        left: 0,
        top: 0,
        width: 100,
        height: 24,
      });
      const cellShell = {
        getBoundingClientRect: makeRect,
      };

      const app = {
        activeSheetId: 'sheet-1',
        tableWrap: {
          scrollLeft: 0,
          scrollTop: 0,
          getBoundingClientRect: makeRect,
        },
        table: {
          rows: [
            { cells: [{ getBoundingClientRect: makeRect }, { getBoundingClientRect: makeRect }] },
            { cells: [{ getBoundingClientRect: makeRect }, cellShell] },
          ],
        },
        inputById: {
          D5: { id: 'D5', parentElement: cellShell },
        },
        getSelectionActiveCellId() {
          return 'D5';
        },
        getSelectionAnchorCellId() {
          return 'D5';
        },
        getVisibleSheetId() {
          return 'sheet-1';
        },
        getRawCellValue() {
          return attachmentRaw;
        },
        parseAttachmentSource(value) {
          return parseAttachmentSourceValue(value);
        },
        getCellInput(cellId) {
          return this.inputById[cellId] || null;
        },
        storage: {
          getCellDependencies() {
            return {};
          },
          resolveNamedCell() {
            return null;
          },
        },
      };

      const snapshot = collectAppUiStateSnapshot(app);

      assert.deepStrictEqual(snapshot.selectionUi.dependencyRects, []);
    });

    it('preserves caret position when the editor overlay takes focus from the formula bar', async function () {
      const { focusEditorOverlayInput } = await import(
        '../imports/ui/metacell/runtime/editor-overlay-runtime.js'
      );

      const activeInput = document.createElement('input');
      activeInput.value = 'alpha beta gamma';
      activeInput.id = 'B2';
      activeInput.className = 'cell-anchor-input';
      activeInput.readOnly = true;
      document.body.appendChild(activeInput);

      const formulaInput = document.createElement('textarea');
      formulaInput.value = 'alpha beta gamma';
      document.body.appendChild(formulaInput);
      formulaInput.focus();
      formulaInput.setSelectionRange(6, 10);

      const overlayInput = document.createElement('textarea');
      overlayInput.value = 'alpha beta gamma';
      document.body.appendChild(overlayInput);

      const app = {
        activeInput,
        formulaInput,
        editorOverlayInput: overlayInput,
        editorOverlayReturnTarget: 'formula',
        editorOverlayPendingFocus: true,
        editorOverlayUiState: {
          visible: true,
          selectionStart: 6,
          selectionEnd: 10,
        },
        isEditingCell(input) {
          return input === activeInput;
        },
        setEditorSelectionRange(start, end, input) {
          input.setSelectionRange(start, end);
        },
      };

      try {
        focusEditorOverlayInput(app);

        assert.strictEqual(document.activeElement, overlayInput);
        assert.strictEqual(overlayInput.selectionStart, 6);
        assert.strictEqual(overlayInput.selectionEnd, 10);
      } finally {
        overlayInput.remove();
        formulaInput.remove();
        activeInput.remove();
      }
    });

    it('snaps stale collapsed overlay caret to the end when the source editor already blurred', async function () {
      const { focusEditorOverlayInput } = await import(
        '../imports/ui/metacell/runtime/editor-overlay-runtime.js'
      );
      const { resolveEditorSelectionRange } = await import(
        '../imports/ui/metacell/runtime/editor-selection-runtime.js'
      );

      const activeInput = document.createElement('input');
      activeInput.type = 'text';
      activeInput.value = 'alpha';
      activeInput.id = 'B2';
      document.body.appendChild(activeInput);
      activeInput.focus();
      activeInput.setSelectionRange(4, 4);

      const blurTarget = document.createElement('button');
      document.body.appendChild(blurTarget);
      blurTarget.focus();

      const overlayInput = document.createElement('textarea');
      overlayInput.value = 'alpha';
      document.body.appendChild(overlayInput);

      const app = {
        activeInput,
        editorOverlayInput: overlayInput,
        editorOverlayReturnTarget: 'cell',
        editorOverlayPendingFocus: true,
        editorOverlayUiState: {
          visible: true,
          selectionStart: 4,
          selectionEnd: 4,
        },
        isEditingCell(input) {
          return input === activeInput;
        },
        resolveEditorSelectionRange,
        setEditorSelectionRange(start, end, input) {
          input.setSelectionRange(start, end);
        },
      };

      try {
        focusEditorOverlayInput(app);

        assert.strictEqual(document.activeElement, overlayInput);
        assert.strictEqual(overlayInput.selectionStart, 5);
        assert.strictEqual(overlayInput.selectionEnd, 5);
      } finally {
        overlayInput.remove();
        blurTarget.remove();
        activeInput.remove();
      }
    });

    it('keeps floating cell actions anchored while the menu is open', async function () {
      const {
        ensureFloatingCellActions,
        performCellActionMenuItem,
        showFloatingCellActions,
        toggleCellActionMenu,
      } = await import('../imports/ui/metacell/runtime/cell-actions-runtime.js');

      const originalElementFromPoint = document.elementFromPoint;
      const wrap = document.createElement('div');
      const table = document.createElement('table');
      const tbody = document.createElement('tbody');
      const rowA = document.createElement('tr');
      const rowB = document.createElement('tr');
      const cellA = document.createElement('td');
      const cellB = document.createElement('td');
      const inputA = document.createElement('input');
      const inputB = document.createElement('input');

      inputA.id = 'A1';
      inputA.className = 'cell-anchor-input';
      inputB.id = 'A2';
      inputB.className = 'cell-anchor-input';
      cellA.appendChild(inputA);
      cellB.appendChild(inputB);
      rowA.appendChild(cellA);
      rowB.appendChild(cellB);
      tbody.appendChild(rowA);
      tbody.appendChild(rowB);
      table.appendChild(tbody);
      wrap.appendChild(table);
      document.body.appendChild(wrap);

      const makeRect = (left, top, right, bottom) => ({
        left,
        top,
        right,
        bottom,
        width: Math.max(0, right - left),
        height: Math.max(0, bottom - top),
      });

      wrap.getBoundingClientRect = () => makeRect(0, 0, 480, 320);
      cellA.getBoundingClientRect = () => makeRect(24, 24, 144, 48);
      cellB.getBoundingClientRect = () => makeRect(24, 56, 144, 80);

      const app = {
        activeSheetId: 'sheet-1',
        tableWrap: wrap,
        table,
        openFullscreenCellCalls: [],
        aiService: {
          getMode() {
            return 'auto';
          },
        },
        getRawCellValue() {
          return 'plain text';
        },
        storage: {
          getCellValue() {
            return 'plain text';
          },
          getCellDisplayValue() {
            return '';
          },
          getCellComputedValue() {
            return '';
          },
        },
        openFullscreenCell(input) {
          this.openFullscreenCellCalls.push(input);
        },
      };

      try {
        showFloatingCellActions(app, inputA);
        const actions = ensureFloatingCellActions(app);
        const trigger = actions.querySelector('.cell-action-trigger');
        toggleCellActionMenu(app, inputA, trigger);

        assert.strictEqual(actions.classList.contains('is-open'), true);
        assert.strictEqual(app.floatingCellActionsInput, inputA);

        document.elementFromPoint = () => cellB;
        actions.dispatchEvent(
          new window.MouseEvent('mousemove', {
            bubbles: true,
            clientX: 48,
            clientY: 60,
          }),
        );

        assert.strictEqual(app.floatingCellActionsInput, inputA);
        assert.strictEqual(actions.classList.contains('is-open'), true);

        performCellActionMenuItem(app, inputA, 'fullscreen');
        assert.deepStrictEqual(app.openFullscreenCellCalls, [inputA]);

        const menuItem = actions.querySelector("[data-menu-action='fullscreen']");
        assert.ok(menuItem);

        menuItem.dispatchEvent(
          new window.MouseEvent('click', {
            bubbles: true,
            clientX: 48,
            clientY: 60,
          }),
        );

        assert.deepStrictEqual(app.openFullscreenCellCalls, [inputA, inputA]);
      } finally {
        document.elementFromPoint = originalElementFromPoint;
        if (app.floatingCellActionsRoot && app.floatingCellActionsRoot.remove) {
          app.floatingCellActionsRoot.remove();
          app.floatingCellActionsRoot = null;
        }
        wrap.remove();
      }
    });

    it('reports editor overlay saving state in the UI snapshot', async function () {
      const { collectAppUiStateSnapshot } = await import(
        '../imports/ui/metacell/runtime/ui-snapshot-runtime.js'
      );

      const app = {
        activeSheetId: 'sheet-1',
        editorOverlaySavePendingCellId: 'B2',
        editorOverlayUiState: {
          visible: true,
          cellId: 'B2',
          left: 10,
          top: 20,
          width: 120,
          height: 80,
          inputLeft: 10,
          inputTop: 20,
          inputWidth: 120,
          inputHeight: 80,
          selectionStart: 3,
          selectionEnd: 5,
          saving: true,
        },
        editorOverlayInput: { id: 'editor-overlay-input-B2' },
      };

      const snapshot = collectAppUiStateSnapshot(app);

      assert.strictEqual(snapshot.editorOverlayUi.saving, true);
      assert.strictEqual(snapshot.editorOverlayUi.selectionStart, 3);
      assert.strictEqual(snapshot.editorOverlayUi.selectionEnd, 5);
    });

    it('applies mention autocomplete selections inside the fullscreen editor', async function () {
      const { applyMentionAutocompleteSelection } = await import(
        '../imports/ui/metacell/runtime/mention-runtime.js'
      );

      const fullscreenEditor = {
        value: 'Hello @arc',
        selectionStart: 10,
        selectionEnd: 10,
        focused: false,
        focus() {
          this.focused = true;
        },
        setSelectionRange(start, end) {
          this.selectionStart = start;
          this.selectionEnd = end;
        },
      };

      const app = {
        fullscreenEditor,
        fullscreenEditMode: 'value',
        fullscreenValueDraft: 'Hello @arc',
        mentionAutocompleteState: {
          input: fullscreenEditor,
          start: 6,
          end: 10,
          items: [{ token: "@'Architecture'!A1", label: "@'Architecture'!A1" }],
          activeIndex: 0,
        },
        published: 0,
        setFullscreenDraft(next) {
          this.fullscreenValueDraft = next;
          fullscreenEditor.value = next;
        },
        setEditorSelectionRange(start, end, input) {
          input.setSelectionRange(start, end);
        },
        publishUiState() {
          this.published += 1;
        },
      };

      applyMentionAutocompleteSelection(app, 0);

      assert.strictEqual(app.fullscreenValueDraft, "Hello @'Architecture'!A1");
      assert.strictEqual(fullscreenEditor.value, "Hello @'Architecture'!A1");
      assert.strictEqual(fullscreenEditor.selectionStart, 24);
      assert.strictEqual(fullscreenEditor.selectionEnd, 24);
      assert.strictEqual(fullscreenEditor.focused, true);
      assert.strictEqual(app.mentionAutocompleteState, null);
    });

    it('opens fullscreen with the full computed value instead of the shortened display value', async function () {
      const { openFullscreenCell } = await import(
        '../imports/ui/metacell/runtime/fullscreen-runtime.js'
      );

      const fullscreenEditor = {
        value: '',
        focus() {},
        setSelectionRange() {},
      };
      const fullscreenPreview = { innerHTML: '' };
      const app = {
        fullscreenOverlay: {},
        fullscreenOverlayContent: {},
        fullscreenEditor,
        fullscreenPreview,
        fullscreenCellId: '',
        fullscreenEditMode: 'value',
        fullscreenIsEditing: false,
        fullscreenFormulaDraft: '',
        fullscreenValueDraft: '',
        renderMarkdown(value) {
          return String(value || '');
        },
        publishUiState() {},
        getVisibleSheetId() {
          return 'sheet-1';
        },
        getRawCellValue() {
          return '=AI(\"prompt\")';
        },
        storage: {
          getCellDisplayValue() {
            return 'Short display...';
          },
          getCellComputedValue() {
            return 'Full computed value that should appear in fullscreen';
          },
          getCellRecord() {
            return null;
          },
        },
      };
      const input = {
        id: 'A1',
        parentElement: {
          dataset: {
            computedValue: 'Rendered short value...',
          },
        },
      };

      openFullscreenCell(app, input);

      assert.strictEqual(
        app.fullscreenValueDraft,
        'Full computed value that should appear in fullscreen',
      );
      assert.strictEqual(
        fullscreenEditor.value,
        'Full computed value that should appear in fullscreen',
      );
    });

    it('refreshes fullscreen with hydrated cell content even when local storage only has a shortened value', async function () {
      const { registerMethods, getMethodHandler } = await import('../lib/rpc.js');
      const { openFullscreenCell } = await import(
        '../imports/ui/metacell/runtime/fullscreen-runtime.js'
      );

      const originalCellContent = getMethodHandler('sheets.cellContent');
      registerMethods({
        'sheets.cellContent': async function () {
          return {
            value: 'Write prompts as a single flowing paragraph of four sentences.',
            displayValue: 'Write prompts as a single flowing paragraph of fou...',
          };
        },
      });

      try {
        const fullscreenEditor = {
          value: '',
          focus() {},
          setSelectionRange() {},
        };
        const fullscreenPreview = { innerHTML: '' };
        const app = {
          sheetDocumentId: 'sheet-doc-1',
          fullscreenOverlay: {},
          fullscreenOverlayContent: {},
          fullscreenEditor,
          fullscreenPreview,
          fullscreenCellId: '',
          fullscreenEditMode: 'value',
          fullscreenIsEditing: false,
          fullscreenFormulaDraft: '',
          fullscreenValueDraft: '',
          renderMarkdown(value) {
            return String(value || '');
          },
          publishUiState() {},
          getVisibleSheetId() {
            return 'sheet-1';
          },
          getRawCellValue() {
            return '=AI("prompt")';
          },
          storage: {
            getCellDisplayValue() {
              return 'Write prompts as a single flowing paragraph of fou...';
            },
            getCellComputedValue() {
              return 'Write prompts as a single flowing paragraph of fou...';
            },
          },
        };
        const input = {
          id: 'A1',
          parentElement: {
            dataset: {
              computedValue: 'Write prompts as a single flowing paragraph of fou...',
            },
          },
        };

        openFullscreenCell(app, input);
        await tick();

        assert.strictEqual(
          app.fullscreenValueDraft,
          'Write prompts as a single flowing paragraph of four sentences.',
        );
        assert.strictEqual(
          fullscreenEditor.value,
          'Write prompts as a single flowing paragraph of four sentences.',
        );
      } finally {
        registerMethods({
          'sheets.cellContent': originalCellContent || undefined,
        });
      }
    });


    it('uses raw values directly in formula bar display and edits', async function () {
      const {
        getFormulaBarDisplayValue,
        buildFormulaBarRawValue,
      } = await import('../imports/ui/metacell/runtime/formula-bar-display-runtime.js');

      const app = {
        activeCellId: 'C3',
        getRawCellValue() {
          return 'hello';
        },
        getCellMeta() {
          return { ai: { resultMode: 'value' } };
        },
      };

      assert.strictEqual(getFormulaBarDisplayValue(app, 'hello', 'C3'), 'hello');
      assert.strictEqual(
        buildFormulaBarRawValue(app, 'hello', {
          cellId: 'C3',
          baseRawValue: 'hello',
        }),
        'hello',
      );
    });

    it('keeps formula bar drafts out of the cell source until commit', async function () {
      const { bindFormulaBarEvents, commitFormulaBarValue } = await import(
        '../imports/ui/metacell/runtime/formula-bar-runtime.js'
      );
      const {
        beginEditingSession,
        clearEditingSession,
        getEditingSessionDraft,
        isEditingCell,
        updateEditingSessionDraft,
      } = await import('../imports/ui/metacell/runtime/editing-session-runtime.js');
      const {
        cancelCellEditing,
        commitFormulaBarEditing,
        syncFormulaBarDraft,
      } = await import('../imports/ui/metacell/runtime/editor-controller-runtime.js');

      const cellShell = document.createElement('div');
      const activeInput = document.createElement('input');
      activeInput.id = 'A1';
      activeInput.value = 'old';
      cellShell.appendChild(activeInput);
      document.body.appendChild(cellShell);

      const formulaInput = document.createElement('input');
      formulaInput.value = 'old';
      document.body.appendChild(formulaInput);

      const rawByCell = { A1: 'old' };
      const commits = [];
      const app = {
        activeInput,
        activeSheetId: 'sheet-1',
        editStartRawByCell: {},
        editingSession: {
          sheetId: '',
          cellId: '',
          draftRaw: '',
          origin: '',
          startedAt: 0,
        },
        formulaInput,
        grid: {
          setEditing(input, editing) {
            input.readOnly = !editing;
            input.classList.toggle('editing', !!editing);
            input.parentElement.classList.toggle('editing', !!editing);
          },
        },
        getActiveCellInput() {
          return this.activeInput;
        },
        getCrossSheetPickContext() {
          return null;
        },
        getEditingOwnerSheetId() {
          return this.activeSheetId;
        },
        getVisibleSheetId() {
          return this.activeSheetId;
        },
        ensureEditableSourceCells() {
          return true;
        },
        isCellLocked() {
          return false;
        },
        showLockedCellsNotice() {},
        getRawCellValue(cellId) {
          return rawByCell[String(cellId || '').toUpperCase()] || '';
        },
        parseAttachmentSource() {
          return null;
        },
        beginCellUpdateTrace() {
          return null;
        },
        runTablePromptForCell() {
          return false;
        },
        commitRawCellEdit(cellId, raw) {
          const normalizedCellId = String(cellId || '').toUpperCase();
          rawByCell[normalizedCellId] = String(raw || '');
          commits.push({ cellId: normalizedCellId, raw: String(raw || '') });
        },
        isEditingCell(input) {
          return isEditingCell(this, input);
        },
        beginEditingSession(input, options) {
          beginEditingSession(this, input, options);
        },
        updateEditingSessionDraft(value, options) {
          updateEditingSessionDraft(this, value, options);
        },
        getEditingSessionDraft(cellId) {
          return getEditingSessionDraft(this, cellId);
        },
        clearEditingSession(options) {
          clearEditingSession(this, options);
        },
        cancelCellEditing(input, options) {
          return cancelCellEditing(this, input, options);
        },
        commitFormulaBarEditing(input, options) {
          return commitFormulaBarEditing(this, input, options);
        },
        commitFormulaBarValue(options) {
          return commitFormulaBarValue(this, options);
        },
        syncFormulaBarDraft(input, raw, options) {
          return syncFormulaBarDraft(this, input, raw, options);
        },
        handleMentionAutocompleteKeydown() {
          return false;
        },
        handleFormulaAutocompleteKeydown() {
          return false;
        },
        finishCrossTabMentionAndReturnToSource() {
          return false;
        },
        syncCrossTabMentionSourceValue() {
          return false;
        },
        syncAIDraftLock() {},
        syncServerEditLock() {},
        syncAIModeUI() {},
        updateMentionAutocomplete() {},
        updateFormulaAutocomplete() {},
        syncEditorOverlay() {},
        hideMentionAutocompleteSoon() {},
        hideFormulaAutocompleteSoon() {},
        restoreFocusAfterEditingExit() {},
        publishUiState() {},
      };

      bindFormulaBarEvents(app);

      formulaInput.focus();
      formulaInput.value = 'draft';
      formulaInput.dispatchEvent(new Event('input', { bubbles: true }));

      assert.strictEqual(rawByCell.A1, 'old');
      assert.strictEqual(activeInput.value, 'old');
      assert.strictEqual(commits.length, 0);
      assert.strictEqual(app.getEditingSessionDraft('A1'), 'draft');

      formulaInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );

      assert.strictEqual(rawByCell.A1, 'draft');
      assert.strictEqual(activeInput.value, 'draft');
      assert.deepStrictEqual(commits, [{ cellId: 'A1', raw: 'draft' }]);

      rawByCell.A1 = 'old';
      activeInput.value = 'old';
      formulaInput.focus();
      formulaInput.value = '=SUM(A1:A2)';
      formulaInput.dispatchEvent(new Event('input', { bubbles: true }));
      formulaInput.blur();

      assert.strictEqual(rawByCell.A1, '=SUM(A1:A2)');
      assert.strictEqual(activeInput.value, '=SUM(A1:A2)');
      assert.strictEqual(app.getEditingSessionDraft('A1'), null);
    });

    it('routes structured paste from an editing cell into grid paste mode', async function () {
      const { bindCellInputEditingEvents } = await import(
        '../imports/ui/metacell/runtime/editing-input-runtime.js'
      );

      const cellShell = document.createElement('div');
      const input = document.createElement('input');
      input.id = 'A1';
      cellShell.appendChild(input);
      document.body.appendChild(cellShell);

      const pasted = [];
      const gridEditingCalls = [];
      const clearedSessions = [];
      const publishedStates = [];
      const app = {
        activeInput: input,
        editStartRawByCell: { A1: 'old value' },
        formulaMentionPreview: { inputId: 'A1' },
        formulaRefCursorId: 'A1',
        grid: {
          setEditing(target, editing) {
            gridEditingCalls.push({ id: target.id, editing: !!editing });
            target.readOnly = !editing;
          },
        },
        isEditingCell(target) {
          return target === input;
        },
        handleAttachmentPaste() {
          return false;
        },
        applyPastedText(text) {
          pasted.push(text);
        },
        clearEditingSession(options) {
          clearedSessions.push(options);
        },
        syncAIDraftLock() {
          publishedStates.push('sync-lock');
        },
        publishUiState() {
          publishedStates.push('publish');
        },
        setActiveInput() {},
        handleCellEditingBlur() {},
        handleMentionAutocompleteKeydown() {
          return false;
        },
        handleFormulaAutocompleteKeydown() {
          return false;
        },
        finishCrossTabMentionAndReturnToSource() {
          return false;
        },
        handleCellEditingEnter() {},
        handleCellEditingEscape() {},
        handleCellInputDraft() {},
        hideMentionAutocompleteSoon() {},
        hideFormulaAutocompleteSoon() {},
        syncEditorOverlay() {},
      };

      try {
        bindCellInputEditingEvents(app, input);

        const event = new Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'clipboardData', {
          value: {
            getData(type) {
              return type === 'text/plain' ? 'A\tB\nC\tD' : '';
            },
          },
        });

        input.dispatchEvent(event);

        assert.strictEqual(event.defaultPrevented, true);
        assert.deepStrictEqual(pasted, ['A\tB\nC\tD']);
        assert.deepStrictEqual(gridEditingCalls, [{ id: 'A1', editing: false }]);
        assert.deepStrictEqual(clearedSessions, [{ cellId: 'A1' }]);
        assert.strictEqual(app.editStartRawByCell.A1, undefined);
        assert.strictEqual(app.formulaRefCursorId, null);
        assert.strictEqual(app.formulaMentionPreview, null);
        assert.deepStrictEqual(publishedStates, ['sync-lock', 'publish']);
      } finally {
        cellShell.remove();
      }
    });

    it('leaves single-line paste inside an editing cell to the native input behavior', async function () {
      const { bindCellInputEditingEvents } = await import(
        '../imports/ui/metacell/runtime/editing-input-runtime.js'
      );

      const cellShell = document.createElement('div');
      const input = document.createElement('input');
      input.id = 'A1';
      cellShell.appendChild(input);
      document.body.appendChild(cellShell);

      let pastedText = null;
      let editingChanges = 0;
      const app = {
        grid: {
          setEditing() {
            editingChanges += 1;
          },
        },
        isEditingCell(target) {
          return target === input;
        },
        handleAttachmentPaste() {
          return false;
        },
        applyPastedText(text) {
          pastedText = text;
        },
        setActiveInput() {},
        syncAIDraftLock() {},
        handleCellEditingBlur() {},
        handleMentionAutocompleteKeydown() {
          return false;
        },
        handleFormulaAutocompleteKeydown() {
          return false;
        },
        finishCrossTabMentionAndReturnToSource() {
          return false;
        },
        handleCellEditingEnter() {},
        handleCellEditingEscape() {},
        handleCellInputDraft() {},
        hideMentionAutocompleteSoon() {},
        hideFormulaAutocompleteSoon() {},
      };

      try {
        bindCellInputEditingEvents(app, input);

        const event = new Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'clipboardData', {
          value: {
            getData(type) {
              return type === 'text/plain' ? 'just one line' : '';
            },
          },
        });

        input.dispatchEvent(event);

        assert.strictEqual(event.defaultPrevented, false);
        assert.strictEqual(pastedText, null);
        assert.strictEqual(editingChanges, 0);
      } finally {
        cellShell.remove();
      }
    });

    it('does not swallow cmd+v on the workbook surface before the paste event arrives', async function () {
      const { handleWorkbookGlobalKeydown } = await import(
        '../imports/ui/metacell/runtime/keyboard-shortcuts-runtime.js'
      );

      const activeInput = document.createElement('input');
      activeInput.id = 'A1';
      activeInput.readOnly = true;
      document.body.appendChild(activeInput);
      activeInput.focus();

      let pasteShortcutCalls = 0;
      const app = {
        formulaInput: null,
        cellNameInput: null,
        reportEditor: null,
        activeInput,
        isReportActive() {
          return false;
        },
        hasUnsavedFormulaBarEdit() {
          return false;
        },
        pasteFromClipboard() {
          pasteShortcutCalls += 1;
        },
      };

      try {
        const event = new KeyboardEvent('keydown', {
          key: 'v',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        });

        const handled = handleWorkbookGlobalKeydown(app, event);

        assert.strictEqual(handled, false);
        assert.strictEqual(event.defaultPrevented, false);
        assert.strictEqual(pasteShortcutCalls, 0);
      } finally {
        activeInput.remove();
      }
    });

    it('applies document paste text to the active workbook selection', async function () {
      const { handleWorkbookGlobalPaste } = await import(
        '../imports/ui/metacell/runtime/keyboard-shortcuts-runtime.js'
      );

      const activeInput = document.createElement('input');
      activeInput.id = 'A1';
      activeInput.readOnly = true;
      document.body.appendChild(activeInput);
      activeInput.focus();

      const pasted = [];
      const app = {
        formulaInput: null,
        cellNameInput: null,
        reportEditor: null,
        activeInput,
        isReportActive() {
          return false;
        },
        handleAttachmentPaste() {
          return false;
        },
        applyPastedText(text) {
          pasted.push(text);
        },
      };

      try {
        const event = new Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'clipboardData', {
          value: {
            getData(type) {
              return type === 'text/plain' ? '@hero\tmale\n@classroom\troom' : '';
            },
          },
        });

        const handled = handleWorkbookGlobalPaste(app, event);

        assert.strictEqual(handled, true);
        assert.strictEqual(event.defaultPrevented, true);
        assert.deepStrictEqual(pasted, ['@hero\tmale\n@classroom\troom']);
      } finally {
        activeInput.remove();
      }
    });

    it('routes cmd+7 debug copy through the selected cell', async function () {
      const { handleWorkbookGlobalKeydown } = await import(
        '../imports/ui/metacell/runtime/keyboard-shortcuts-runtime.js'
      );

      let copied = 0;
      const app = {
        formulaInput: null,
        cellNameInput: null,
        reportEditor: null,
        activeInput: { id: 'C3' },
        activeCellId: 'C3',
        isReportActive() {
          return false;
        },
        hasPendingLocalEdit() {
          return false;
        },
        getSelectedCellIds() {
          return ['C3'];
        },
        copySelectedRangeDebugToClipboard() {
          copied += 1;
        },
      };

      const event = {
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        key: '7',
        preventDefaultCalled: false,
        preventDefault() {
          this.preventDefaultCalled = true;
        },
      };

      const handled = handleWorkbookGlobalKeydown(app, event);

      assert.strictEqual(handled, true);
      assert.strictEqual(event.preventDefaultCalled, true);
      assert.strictEqual(copied, 1);
    });

    it('routes cmd+1 through cmd+5 to AI result modes and attachment selection', async function () {
      const { handleWorkbookGlobalKeydown } = await import(
        '../imports/ui/metacell/runtime/keyboard-shortcuts-runtime.js'
      );

      const calls = [];
      const app = {
        formulaInput: null,
        cellNameInput: null,
        reportEditor: null,
        activeInput: { id: 'C3' },
        activeCellId: 'C3',
        isReportActive() {
          return false;
        },
        applyAIResultMode(mode) {
          calls.push(['mode', mode]);
        },
        prepareActiveCellAttachmentSelection() {
          calls.push(['attach']);
        },
      };

      ['1', '2', '3', '4', '5'].forEach((key) => {
        const event = {
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
          key,
          preventDefaultCalled: false,
          preventDefault() {
            this.preventDefaultCalled = true;
          },
        };

        const handled = handleWorkbookGlobalKeydown(app, event);
        assert.strictEqual(handled, true);
        assert.strictEqual(event.preventDefaultCalled, true);
      });

      assert.deepStrictEqual(calls, [
        ['mode', 'none'],
        ['mode', 'value'],
        ['mode', 'list'],
        ['mode', 'table'],
        ['attach'],
      ]);
    });

    it('resolves attachment-backed report mentions as attachments instead of raw text', async function () {
      const { resolveReportMention } = await import(
        '../imports/ui/metacell/runtime/report-mention-runtime.js'
      );

      const attachmentRaw =
        '__ATTACHMENT__:{"name":"policy.pdf","type":"application/pdf","content":"policy body"}';
      const app = {
        storage: {
          resolveNamedCell(name) {
            if (name === 'policy_file') {
              return { sheetId: 'sheet-1', cellId: 'B3' };
            }
            return null;
          },
          getCellValue(sheetId, cellId) {
            if (sheetId === 'sheet-1' && cellId === 'B3') return attachmentRaw;
            return '';
          },
        },
        parseAttachmentSource(value) {
          return parseAttachmentSourceValue(value);
        },
        readCellMentionValue() {
          return attachmentRaw;
        },
        readCellComputedValue() {
          return attachmentRaw;
        },
        formulaEngine: {
          parseListShortcutPrompt() {
            return null;
          },
          parseTablePromptSpec() {
            return null;
          },
        },
      };

      const resolved = resolveReportMention(app, '@policy_file');

      assert.deepStrictEqual(resolved, {
        type: 'attachment',
        sheetId: 'sheet-1',
        cellId: 'B3',
        value: attachmentRaw,
      });
    });
  }

  if (isServer) {
    it('server is not client', function () {
      assert.strictEqual(isClient, false);
    });

    it('normalizes a virtual formula package with portable dependencies', async function () {
      const { normalizeVirtualFormulaPackage } = await import(
        '../imports/api/virtual-formulas/index.js'
      );

      const normalized = normalizeVirtualFormulaPackage({
        manifest: {
          title: 'Support Triage',
          tags: ['support', 'triage'],
        },
        definition: {
          inputs: [{ name: 'prompt', type: 'string' }],
          outputs: [{ name: 'table', type: 'table' }],
          sourceRoles: [
            {
              id: 'customer_messages',
              label: 'Customer messages',
              capabilities: [{ name: 'message.text' }],
            },
          ],
          resourceRoles: [
            {
              id: 'tone_rules',
              kind: 'file',
              bindingMode: 'user-provided',
              acceptedMimeTypes: ['text/markdown'],
            },
          ],
          bundledResources: [
            {
              name: 'prompt-template.md',
              mimeType: 'text/markdown',
              content: '# Prompt',
            },
          ],
          configurableCells: [
            {
              configKey: 'triage_prompt',
              sheetId: 'sheet-1',
              cellId: 'C8',
            },
          ],
          executionSteps: [{ kind: 'await-ai', label: 'Ask AI' }],
        },
      });

      assert.strictEqual(normalized.manifest.format, 'metacells-virtual-formula-package');
      assert.strictEqual(normalized.definition.name, 'Support Triage');
      assert.strictEqual(normalized.definition.sourceRoles[0].id, 'customer_messages');
      assert.strictEqual(normalized.definition.resourceRoles[0].bindingMode, 'user-provided');
      assert.strictEqual(normalized.definition.bundledResources[0].name, 'prompt-template.md');
      assert.strictEqual(normalized.definition.configurableCells[0].cellId, 'C8');
      assert.strictEqual(normalized.definition.executionGraph.nodes[0].kind, 'await-ai');
    });

    it('records virtual formula revisions and pins runs to a revision', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});

      const basePackage = {
        manifest: { title: 'Revisioned Formula' },
        definition: {
          name: 'Revisioned Formula',
          inputs: [{ name: 'topic', type: 'string' }],
          outputs: [{ name: 'script', type: 'string' }],
          executionGraph: {
            version: 1,
            nodes: [{ id: 'finalize', kind: 'finalize', label: 'Finalize' }],
          },
        },
      };

      const first = await invokeRpc('virtualFormulas.saveDefinition', {
        package: basePackage,
      });
      const second = await invokeRpc('virtualFormulas.saveDefinition', {
        package: basePackage,
      });
      const changed = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          ...basePackage,
          definition: {
            ...basePackage.definition,
            executionGraph: {
              version: 1,
              nodes: [
                { id: 'capture-inputs', kind: 'capture-inputs', label: 'Capture inputs' },
                {
                  id: 'finalize',
                  kind: 'finalize',
                  label: 'Finalize',
                  dependsOn: ['capture-inputs'],
                },
              ],
            },
          },
        },
      });

      assert.ok(first.latestRevisionId);
      assert.strictEqual(first.revisionHistory.length, 1);
      assert.strictEqual(second.latestRevisionId, first.latestRevisionId);
      assert.strictEqual(second.revisionHistory.length, 1);
      assert.notStrictEqual(changed.latestRevisionId, first.latestRevisionId);
      assert.strictEqual(changed.revisionHistory.length, 2);
      assert.strictEqual(changed.latestRevision.previousRevisionId, first.latestRevisionId);
      assert.strictEqual(changed.latestRevision.changeKind, 'patch');

      const run = await invokeRpc('virtualFormulas.createRun', {
        definitionId: changed.definition.id,
        sheetDocumentId: 'sheet-doc-revisioned',
        activeSheetId: 'sheet-1',
        rootCellId: 'A1',
        invocationFormula: '=revisioned_formula("Doctors")',
      });

      assert.strictEqual(run.packageRevisionId, changed.latestRevisionId);
      assert.strictEqual(run.formulaVersion, changed.latestRevision.formulaVersion);
      assert.strictEqual(run.snapshotFormatVersion, changed.latestRevision.snapshotFormatVersion);
    });

    it('stores virtual formula runs, watchers, and commit status', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaWatchers,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaWatchers.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Langs' },
          definition: {
            name: 'Langs',
            inputs: [{ name: 'text', type: 'string' }],
            outputs: [{ name: 'table', type: 'table' }],
          },
        },
      });

      const run = await invokeRpc('virtualFormulas.createRun', {
        definitionId: definition.definition.id,
        sheetDocumentId: 'sheet-doc-1',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
        invocationFormula: '=langs(@F10)',
      });
      const commitResult = await invokeRpc(
        'virtualFormulas.commitRun',
        run._id,
        'Waiting for AI response',
      );
      const watcher = await invokeRpc('virtualFormulas.upsertWatcher', {
        definitionId: definition.definition.id,
        sheetDocumentId: 'sheet-doc-1',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
        channelLabels: ['support'],
        inputRefs: ['sheet-1:F10'],
      });

      assert.strictEqual(run.status, 'queued');
      assert.strictEqual(commitResult.run.statusText, 'Waiting for AI response');
      assert.strictEqual(commitResult.commit.message, 'Waiting for AI response');
      assert.strictEqual(watcher.rootCellId, 'F11');
      assert.deepStrictEqual(watcher.channelLabels, ['support']);
    });

    it('summarizes install requirements for portable virtual formula packages', async function () {
      const { VirtualFormulaDefinitions } = await import(
        '../imports/api/virtual-formulas/index.js'
      );

      await VirtualFormulaDefinitions.removeAsync({});

      await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Support Triage' },
          definition: {
            name: 'Support Triage',
            sourceRoles: [
              {
                id: 'customer_messages',
                label: 'Customer messages',
                required: true,
                capabilities: [{ name: 'message.text' }],
              },
            ],
            resourceRoles: [
              {
                id: 'tone_rules',
                label: 'Tone rules',
                kind: 'file',
                required: true,
                bindingMode: 'user-provided',
                acceptedMimeTypes: ['text/markdown'],
              },
            ],
            bundledResources: [
              {
                id: 'prompt-template',
                name: 'prompt-template.md',
                mimeType: 'text/markdown',
                content: '# Prompt',
              },
            ],
            configurableCells: [
              {
                configKey: 'triage_prompt',
                sheetId: 'sheet-1',
                cellId: 'C8',
                label: 'Triage prompt',
                required: true,
              },
            ],
          },
        },
      });

      const requirements = await invokeRpc(
        'virtualFormulas.getInstallationRequirements',
        'support-triage',
      );

      assert.strictEqual(requirements.definitionId, 'support-triage');
      assert.strictEqual(requirements.requiredSourceRoles.length, 1);
      assert.strictEqual(requirements.requiredSourceRoles[0].roleId, 'customer_messages');
      assert.strictEqual(requirements.requiredResourceRoles[0].roleId, 'tone_rules');
      assert.strictEqual(requirements.bundledResources[0].installMode, 'bundled');
      assert.strictEqual(requirements.configurableCells[0].configKey, 'triage_prompt');
    });

    it('validates installation bindings and configurable overrides before saving', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaInstallations,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaInstallations.removeAsync({});

      await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Install Validation' },
          definition: {
            name: 'Install Validation',
            sourceRoles: [
              {
                id: 'customer_messages',
                label: 'Customer messages',
                required: true,
              },
            ],
            resourceRoles: [
              {
                id: 'tone_rules',
                label: 'Tone rules',
                kind: 'file',
                required: true,
                acceptedMimeTypes: ['text/markdown'],
              },
            ],
            configurableCells: [
              {
                configKey: 'triage_prompt',
                sheetId: 'sheet-1',
                cellId: 'C8',
                required: true,
              },
            ],
          },
        },
      });

      const invalid = await invokeRpc('virtualFormulas.validateInstallation', {
        definitionId: 'install-validation',
        bindingEntries: [
          {
            roleId: 'tone_rules',
            bindingType: 'user-provided',
            localResourceId: 'file-1',
            config: { mimeType: 'application/pdf' },
          },
        ],
        configurableCellOverrides: [],
      });

      assert.strictEqual(invalid.ok, false);
      assert.strictEqual(invalid.missingBindings.includes('customer_messages'), true);
      assert.strictEqual(invalid.invalidBindings.includes('tone_rules'), true);
      assert.strictEqual(
        invalid.missingConfigurableCells.includes('triage_prompt'),
        true,
      );

      const saved = await invokeRpc('virtualFormulas.saveInstallation', {
        definitionId: 'install-validation',
        ownerId: 'user-1',
        bindingEntries: [
          {
            roleId: 'customer_messages',
            bindingType: 'channel',
            localResourceId: 'channel-support',
          },
          {
            roleId: 'tone_rules',
            bindingType: 'user-provided',
            localResourceId: 'file-1',
            config: { mimeType: 'text/markdown' },
          },
        ],
        configurableCellOverrides: [
          {
            configKey: 'triage_prompt',
            value: '# classify support issue',
          },
        ],
      });

      assert.strictEqual(saved.validation.ok, true);
      assert.deepStrictEqual(saved.validation.invalidBindings, []);
    });

    it('exports, previews, imports, and installs portable virtual formula packages', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaInstallations,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaInstallations.removeAsync({});

      await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: {
            title: 'Hub Langs',
            tags: ['translation', 'hub'],
          },
          definition: {
            name: 'Hub Langs',
            sourceRoles: [
              {
                id: 'customer_messages',
                label: 'Customer messages',
                required: true,
              },
            ],
            resourceRoles: [
              {
                id: 'tone_rules',
                label: 'Tone rules',
                kind: 'file',
                required: true,
                acceptedMimeTypes: ['text/markdown'],
              },
            ],
            bundledResources: [
              {
                id: 'prompt-template',
                name: 'prompt-template.md',
                mimeType: 'text/markdown',
                content: '# Prompt',
              },
            ],
            configurableCells: [
              {
                configKey: 'prompt_cell',
                sheetId: 'sheet-1',
                cellId: 'C8',
                required: true,
              },
            ],
          },
        },
        publishState: 'draft',
      });

      const exportedPkg = await invokeRpc(
        'virtualFormulas.exportDefinition',
        'hub-langs',
      );
      assert.strictEqual(exportedPkg.manifest.id, 'hub-langs');
      assert.ok(exportedPkg.manifest.exportedAt);
      assert.deepStrictEqual(exportedPkg.manifest.tags, ['translation', 'hub']);

      const preview = await invokeRpc(
        'virtualFormulas.previewImportPackage',
        exportedPkg,
      );
      assert.strictEqual(preview.package.definition.id, 'hub-langs');
      assert.strictEqual(preview.requirements.bindingRequirements.length, 2);
      assert.strictEqual(preview.requirements.bundledResources.length, 1);

      const importedDefinition = await invokeRpc('virtualFormulas.importDefinition', {
        package: exportedPkg,
        publishState: 'published',
      });
      assert.strictEqual(importedDefinition.publishState, 'published');

      const installResult = await invokeRpc('virtualFormulas.installPackage', {
        package: exportedPkg,
        publishState: 'published',
        ownerId: 'user-2',
        bindingEntries: [
          {
            roleId: 'customer_messages',
            bindingType: 'channel',
            localResourceId: 'channel-1',
          },
          {
            roleId: 'tone_rules',
            bindingType: 'user-provided',
            localResourceId: 'file-1',
            config: { mimeType: 'text/markdown' },
          },
        ],
        configurableCellOverrides: [
          {
            configKey: 'prompt_cell',
            value: '# Translate this text',
          },
        ],
      });

      assert.strictEqual(installResult.definition.definition.id, 'hub-langs');
      assert.strictEqual(installResult.installation.ownerId, 'user-2');
      assert.strictEqual(installResult.installation.validation.ok, true);
      assert.strictEqual(installResult.requirements.bundledResources[0].name, 'prompt-template.md');
    });

    it('publishes virtual formula packages to hub as formula solutions', async function () {
      const { VirtualFormulaDefinitions } = await import(
        '../imports/api/virtual-formulas/index.js'
      );

      await VirtualFormulaDefinitions.removeAsync({});
      await invokeRpc('settings.updateHubPublishSettings', {
        apiBaseUrl: 'https://hub.example.test',
      });

      await VirtualFormulaDefinitions.createAsync({
        package: {
          manifest: {
            format: 'metacells-virtual-formula-package',
            version: 1,
            id: 'hub-publish-formula',
            packageVersion: 3,
            title: 'Hub Publish Formula',
            exportedAt: '',
            description: 'Formula for hub publish testing',
            tags: ['translation'],
          },
          definition: {
            id: 'hub-publish-formula',
            name: 'Hub Publish Formula',
            version: 3,
            description: 'Formula for hub publish testing',
            inputs: [{ id: 'text', name: 'text', type: 'string', required: true }],
            outputs: [{ id: 'result', name: 'result', type: 'string', required: true }],
            sourceRoles: [],
            resourceRoles: [],
            bundledResources: [],
            configurableCells: [],
            defaults: {},
            executionGraph: {
              version: 1,
              nodes: [{ id: 'finalize', kind: 'finalize', dependsOn: [] }],
            },
          },
          metadata: {},
        },
        definition: {
          id: 'hub-publish-formula',
          name: 'Hub Publish Formula',
          version: 3,
          description: 'Formula for hub publish testing',
          inputs: [{ id: 'text', name: 'text', type: 'string', required: true }],
          outputs: [{ id: 'result', name: 'result', type: 'string', required: true }],
          sourceRoles: [],
          resourceRoles: [],
          bundledResources: [],
          configurableCells: [],
          capabilities: [],
          defaults: {},
          executionGraph: {
            version: 1,
            nodes: [{ id: 'finalize', kind: 'finalize', dependsOn: [] }],
          },
        },
        manifest: {
          format: 'metacells-virtual-formula-package',
          version: 1,
          id: 'hub-publish-formula',
          packageVersion: 3,
          title: 'Hub Publish Formula',
          exportedAt: '',
          description: 'Formula for hub publish testing',
          tags: ['translation'],
        },
        metadata: {},
        publishState: 'draft',
      });

      const originalFetch = global.fetch;
      const calls = [];
      global.fetch = async (url, options = {}) => {
        const target = String(url || '');
        calls.push({
          url: target,
          method: String(options.method || 'GET').toUpperCase(),
          body: typeof options.body === 'string' ? JSON.parse(options.body) : null,
        });
        if (target === 'https://hub.example.test/api/uploads') {
          return {
            ok: true,
            async json() {
              return {
                url: '/uploads/formula-package.zip',
                size: 4096,
              };
            },
          };
        }
        if (target === 'https://hub.example.test/api/solutions') {
          return {
            ok: true,
            async json() {
              return {
                id: 'solution-formula-1',
                slug: 'hub-publish-formula',
                status: 'NEW',
              };
            },
          };
        }
        if (target === 'https://hub.example.test/api/solutions/solution-formula-1/submit') {
          return {
            ok: true,
            async json() {
              return {
                status: 'REVIEW',
              };
            },
          };
        }
        throw new Error(`Unexpected fetch: ${target}`);
      };

      try {
        const result = await invokeMethodWithContext(HUB_TEST_AUTH_CONTEXT, 'hub.publishVirtualFormula', {
          definitionId: 'hub-publish-formula',
          title: 'Hub Publish Formula',
          description: 'This is a publishable virtual formula for hub integration tests.',
          tags: ['translation'],
          images: [],
        });

        assert.strictEqual(result.ok, true);
        assert.strictEqual(result.solutionId, 'solution-formula-1');

        const createCall = calls.find(
          (call) => call.url === 'https://hub.example.test/api/solutions'
        );
        assert.ok(createCall);
        assert.strictEqual(createCall.body.type, 'FORMULA');
        assert.deepStrictEqual(createCall.body.tags, [
          'translation',
          'virtual-formula',
          'hub-publish-formula',
        ]);
        assert.strictEqual(createCall.body.files[0].fileKind, 'JS_PACKAGE');
        assert.strictEqual(createCall.body.files[0].version, '3');
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('imports marketplace virtual formula packages from hub', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaInstallations,
      } = await import('../imports/api/virtual-formulas/index.js');
      const JSZip = (await import('jszip')).default;

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaInstallations.removeAsync({});
      await invokeRpc('settings.updateHubPublishSettings', {
        apiBaseUrl: 'https://hub.example.test',
      });

      const pkg = {
        manifest: {
          format: 'metacells-virtual-formula-package',
          version: 1,
          id: 'hub-import-formula',
          packageVersion: 2,
          title: 'Hub Import Formula',
          exportedAt: new Date().toISOString(),
          description: 'Import package',
          tags: ['hub', 'formula'],
        },
        definition: {
          id: 'hub-import-formula',
          name: 'Hub Import Formula',
          version: 2,
          description: 'Import package',
          inputs: [{ id: 'text', name: 'text', type: 'string', required: true }],
          outputs: [{ id: 'result', name: 'result', type: 'string', required: true }],
          sourceRoles: [
            {
              id: 'customer_messages',
              label: 'Customer Messages',
              kind: 'source',
              required: true,
              multiplicity: 'one',
              schema: [],
              capabilities: [],
            },
          ],
          resourceRoles: [],
          bundledResources: [],
          configurableCells: [
            {
              configKey: 'prompt_cell',
              sheetId: 'sheet-1',
              cellId: 'C8',
              label: 'Prompt',
              required: true,
              inputType: 'text',
            },
          ],
          capabilities: [],
          defaults: {},
          executionGraph: {
            version: 1,
            nodes: [{ id: 'finalize', kind: 'finalize', dependsOn: [] }],
          },
        },
        metadata: {},
      };

      const zip = new JSZip();
      zip.file(
        'manifest.json',
        JSON.stringify(
          {
            format: 'metacells-hub-package',
            kind: 'virtual-formula',
            version: 1,
            title: 'Hub Import Formula',
          },
          null,
          2,
        ),
      );
      zip.file('virtual-formula.package.json', JSON.stringify(pkg, null, 2));
      const zipBuffer = await zip.generateAsync({
        type: 'nodebuffer',
        compression: 'DEFLATE',
      });

      const originalFetch = global.fetch;
      global.fetch = async (url, options = {}) => {
        const target = String(url || '');
        if (
          target === 'https://hub.example.test/api/solutions/solution-import-1/download' &&
          String(options.method || 'GET').toUpperCase() === 'POST'
        ) {
          return {
            ok: true,
            async json() {
              return {
                url: '/uploads/hub-import-formula.zip',
              };
            },
          };
        }
        if (target === 'https://hub.example.test/api/uploads/hub-import-formula.zip') {
          return {
            ok: true,
            async arrayBuffer() {
              return zipBuffer;
            },
          };
        }
        throw new Error(`Unexpected fetch: ${target}`);
      };

      try {
        const previewOnly = await invokeRpc('hub.importMarketplaceVirtualFormula', {
          solution: {
            id: 'solution-import-1',
            slug: 'hub-import-formula',
            title: 'Hub Import Formula',
          },
        });
        assert.strictEqual(previewOnly.package.definition.id, 'hub-import-formula');
        assert.strictEqual(previewOnly.requirements.bindingRequirements.length, 1);

        const installed = await invokeRpc('hub.importMarketplaceVirtualFormula', {
          solution: {
            id: 'solution-import-1',
            slug: 'hub-import-formula',
            title: 'Hub Import Formula',
          },
          ownerId: 'user-hub',
          bindingEntries: [
            {
              roleId: 'customer_messages',
              bindingType: 'channel',
              localResourceId: 'channel-1',
            },
          ],
          configurableCellOverrides: [
            {
              configKey: 'prompt_cell',
              value: 'Translate this',
            },
          ],
        });

        assert.strictEqual(installed.definition.definition.id, 'hub-import-formula');
        assert.strictEqual(installed.installation.ownerId, 'user-hub');
        assert.strictEqual(installed.installation.validation.ok, true);
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('imports marketplace virtual formula packages from hub when download URLs are malformed', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaInstallations,
      } = await import('../imports/api/virtual-formulas/index.js');
      const JSZip = (await import('jszip')).default;

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaInstallations.removeAsync({});
      await invokeRpc('settings.updateHubPublishSettings', {
        apiBaseUrl: 'https://hub.example.test',
      });

      const pkg = {
        manifest: {
          format: 'metacells-virtual-formula-package',
          version: 1,
          id: 'hub-import-formula-bad-url',
          packageVersion: 3,
          title: 'Hub Import Formula Bad URL',
          exportedAt: new Date().toISOString(),
          description: 'Import package with malformed hub upload URL',
          tags: ['hub', 'formula'],
        },
        definition: {
          id: 'hub-import-formula-bad-url',
          name: 'Hub Import Formula Bad URL',
          version: 3,
          description: 'Import package with malformed hub upload URL',
          inputs: [{ id: 'text', name: 'text', type: 'string', required: true }],
          outputs: [{ id: 'result', name: 'result', type: 'string', required: true }],
          sourceRoles: [],
          resourceRoles: [],
          bundledResources: [],
          configurableCells: [],
          capabilities: [],
          defaults: {},
          executionGraph: {
            version: 1,
            nodes: [{ id: 'finalize', kind: 'finalize', dependsOn: [] }],
          },
        },
        metadata: {},
      };

      const zip = new JSZip();
      zip.file(
        'manifest.json',
        JSON.stringify(
          {
            format: 'metacells-hub-package',
            kind: 'virtual-formula',
            version: 1,
            title: 'Hub Import Formula Bad URL',
          },
          null,
          2,
        ),
      );
      zip.file('virtual-formula.package.json', JSON.stringify(pkg, null, 2));
      const zipBuffer = await zip.generateAsync({
        type: 'nodebuffer',
        compression: 'DEFLATE',
      });

      const originalFetch = global.fetch;
      global.fetch = async (url, options = {}) => {
        const target = String(url || '');
        if (
          target === 'https://hub.example.test/api/solutions/solution-import-origin/download' &&
          String(options.method || 'GET').toUpperCase() === 'POST'
        ) {
          return {
            ok: true,
            async json() {
              return {
                url: 'https://hub.example.test/api/api/uploads/hub-import-formula-origin.zip',
              };
            },
          };
        }
        if (target === 'https://hub.example.test/api/uploads/hub-import-formula-origin.zip') {
          return {
            ok: true,
            async arrayBuffer() {
              return zipBuffer;
            },
          };
        }
        throw new Error(`Unexpected fetch: ${target}`);
      };

      try {
        const previewOnly = await invokeRpc('hub.importMarketplaceVirtualFormula', {
          solution: {
            id: 'solution-import-origin',
            slug: 'hub-import-formula-bad-url',
            title: 'Hub Import Formula Bad URL',
          },
        });
        assert.strictEqual(
          previewOnly.package.definition.id,
          'hub-import-formula-bad-url',
        );
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('retries transient fetch failures when importing marketplace virtual formulas from hub', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaInstallations,
      } = await import('../imports/api/virtual-formulas/index.js');
      const JSZip = (await import('jszip')).default;

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaInstallations.removeAsync({});
      await invokeRpc('settings.updateHubPublishSettings', {
        apiBaseUrl: 'https://hub.example.test',
      });

      const pkg = {
        manifest: {
          format: 'metacells-virtual-formula-package',
          version: 1,
          id: 'hub-import-formula-retry',
          packageVersion: 1,
          title: 'Hub Import Formula Retry',
          exportedAt: new Date().toISOString(),
          description: 'Import package with transient fetch failure',
          tags: ['hub', 'formula'],
        },
        definition: {
          id: 'hub-import-formula-retry',
          name: 'Hub Import Formula Retry',
          version: 1,
          description: 'Import package with transient fetch failure',
          inputs: [{ id: 'text', name: 'text', type: 'string', required: true }],
          outputs: [{ id: 'result', name: 'result', type: 'string', required: true }],
          sourceRoles: [],
          resourceRoles: [],
          bundledResources: [],
          configurableCells: [],
          capabilities: [],
          defaults: {},
          executionGraph: {
            version: 1,
            nodes: [{ id: 'finalize', kind: 'finalize', dependsOn: [] }],
          },
        },
        metadata: {},
      };

      const zip = new JSZip();
      zip.file(
        'manifest.json',
        JSON.stringify(
          {
            format: 'metacells-hub-package',
            kind: 'virtual-formula',
            version: 1,
            title: 'Hub Import Formula Retry',
          },
          null,
          2,
        ),
      );
      zip.file('virtual-formula.package.json', JSON.stringify(pkg, null, 2));
      const zipBuffer = await zip.generateAsync({
        type: 'nodebuffer',
        compression: 'DEFLATE',
      });

      let downloadAttemptCount = 0;
      const originalFetch = global.fetch;
      global.fetch = async (url, options = {}) => {
        const target = String(url || '');
        if (
          target === 'https://hub.example.test/api/solutions/solution-import-retry/download' &&
          String(options.method || 'GET').toUpperCase() === 'POST'
        ) {
          downloadAttemptCount += 1;
          if (downloadAttemptCount === 1) {
            throw new TypeError('fetch failed', {
              cause: new Error('socket hang up'),
            });
          }
          return {
            ok: true,
            async json() {
              return {
                url: '/uploads/hub-import-formula-retry.zip',
              };
            },
          };
        }
        if (target === 'https://hub.example.test/api/uploads/hub-import-formula-retry.zip') {
          return {
            ok: true,
            async arrayBuffer() {
              return zipBuffer;
            },
          };
        }
        throw new Error(`Unexpected fetch: ${target}`);
      };

      try {
        const previewOnly = await invokeRpc('hub.importMarketplaceVirtualFormula', {
          solution: {
            id: 'solution-import-retry',
            slug: 'hub-import-formula-retry',
            title: 'Hub Import Formula Retry',
          },
        });
        assert.strictEqual(previewOnly.package.definition.id, 'hub-import-formula-retry');
        assert.strictEqual(downloadAttemptCount, 2);
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('exports runtime NEWFORMULA definitions as portable packages', async function () {
      const sheetId = await invokeRpc('sheets.create', 'Runtime Formula Export');
      await invokeRpc('sheets.saveWorkbook', sheetId, {
        sheets: {
          'sheet-1': {
            cells: {
              C5: { source: 'hello' },
              F5: {
                source:
                  '=NEWFORMULA("langs",@C5,@C9:D14,"view a translation in 5 languages. table 5")',
              },
            },
          },
        },
      });

      const pkg = await invokeRpc(
        'sheets.exportRuntimeVirtualFormulaPackage',
        sheetId,
        'sheet-1',
        'F5',
      );

      assert.strictEqual(pkg.definition.name, 'LANGS');
      assert.strictEqual(pkg.definition.defaults.runtimeDefinitionCell.cellId, 'F5');
      assert.strictEqual(pkg.definition.selfContained, true);
      assert.strictEqual(pkg.definition.defaults.runtimeInputCells[0].cellId, 'C5');
      assert.strictEqual(pkg.definition.defaults.runtimeOutput.kind, 'region');
      assert.strictEqual(pkg.definition.defaults.runtimeOutputSourceCellId, 'F5');
      assert.strictEqual(pkg.definition.defaults.portableWorkbookSnapshot.version, 1);
      assert.ok(
        pkg.definition.defaults.portableWorkbookSnapshot.cells.some(
          (cell) => cell.sheetId === 'sheet-1' && cell.cellId === 'C5' && cell.role === 'input',
        ),
      );
      assert.ok(
        pkg.definition.defaults.portableWorkbookSnapshot.cells.some(
          (cell) => cell.sheetId === 'sheet-1' && cell.cellId === 'F5' && cell.role === 'output',
        ),
      );
      assert.deepStrictEqual(
        pkg.definition.executionGraph.nodes.map((node) => node.kind),
        ['capture-inputs', 'eval-cell', 'await-external', 'materialize-output', 'finalize'],
      );
    });

    it('rejects self-contained NEWFORMULA exports with incomplete portable snapshots', async function () {
      const sheetId = await invokeRpc('sheets.create', 'Runtime Formula Incomplete Snapshot');
      await invokeRpc('sheets.saveWorkbook', sheetId, {
        sheets: {
          'sheet-1': {
            cells: {
              C5: { source: 'hello' },
              D10: { source: '=UPPER(C5)' },
              F5: {
                source: '=NEWFORMULA("needs_snapshot",@C5,@D10)',
              },
            },
          },
        },
      });

      await assert.rejects(
        () =>
          invokeRpc(
            'sheets.exportRuntimeVirtualFormulaPackage',
            sheetId,
            'sheet-1',
            'F5',
          ),
        /portable snapshot is incomplete|dependency-signature-missing/i,
      );
    });

    it('exports self-contained NEWFORMULA cells with static mention dependencies without signatures', async function () {
      const sheetId = await invokeRpc('sheets.create', 'Runtime Formula Static Mentions Snapshot');
      await invokeRpc('sheets.saveWorkbook', sheetId, {
        sheets: {
          'sheet-1': {
            cells: {
              C5: { source: 'hello' },
              D10: { source: '=UPPER(@C5)' },
              F5: {
                source: '=NEWFORMULA("static_mentions",@C5,@D10)',
              },
            },
          },
        },
      });

      const pkg = await invokeRpc(
        'sheets.exportRuntimeVirtualFormulaPackage',
        sheetId,
        'sheet-1',
        'F5',
      );

      assert.strictEqual(pkg.definition.name, 'STATIC_MENTIONS');
      assert.strictEqual(
        pkg.definition.defaults.portableWorkbookSnapshot.complete,
        true,
      );
      assert.ok(
        pkg.definition.defaults.portableWorkbookSnapshot.cells.some(
          (cell) => cell.sheetId === 'sheet-1' && cell.cellId === 'D10',
        ),
      );
      assert.ok(
        pkg.definition.defaults.portableWorkbookSnapshot.cells.some(
          (cell) => cell.sheetId === 'sheet-1' && cell.cellId === 'C5',
        ),
      );
    });

    it('exports row-shorthand NEWFORMULA outputs as regions', async function () {
      const sheetId = await invokeRpc('sheets.create', 'Runtime Formula Row Shorthand Output');
      await invokeRpc('sheets.saveWorkbook', sheetId, {
        sheets: {
          'sheet-1': {
            cells: {
              B15: { source: 'sun' },
              F20: {
                source: '=NEWFORMULA("mega_poetry_2",@B15,@B19:22)',
              },
            },
          },
        },
      });

      const pkg = await invokeRpc(
        'sheets.exportRuntimeVirtualFormulaPackage',
        sheetId,
        'sheet-1',
        'F20',
      );

      assert.strictEqual(pkg.definition.name, 'MEGA_POETRY_2');
      assert.strictEqual(pkg.definition.defaults.runtimeOutput.kind, 'region');
      assert.strictEqual(pkg.definition.defaults.runtimeOutput.startCellId, 'B19');
      assert.strictEqual(pkg.definition.defaults.runtimeOutput.endCellId, 'B22');
      assert.strictEqual(pkg.definition.outputs[0].type, 'region');
      assert.strictEqual(pkg.definition.outputs[0].sourceRef.startCellId, 'B19');
      assert.strictEqual(pkg.definition.outputs[0].sourceRef.endCellId, 'B22');
    });

    it('exports multi-output runtime NEWFORMULA definitions with publish metadata', async function () {
      const sheetId = await invokeRpc('sheets.create', 'Runtime Formula Multi Output');
      await invokeRpc('sheets.saveWorkbook', sheetId, {
        sheets: {
          'sheet-1': {
            cells: {
              B2: { source: 'coffee beans' },
              B3: { source: 'compare vendor files' },
              F5: {
                source: '=NEWFORMULA("prices",[@B2,@B3],[@D10,@E10])',
              },
            },
          },
        },
      });

      const pkg = await invokeRpc(
        'sheets.exportRuntimeVirtualFormulaPackage',
        sheetId,
        'sheet-1',
        'F5',
        {
          publishMetadata: {
            formulaName: 'PRICES',
            title: 'Prices Formula',
            description: 'Compare price inputs and generate a summary plus a file output.',
            inputs: [
              { name: 'Product Query', description: 'What to search for.' },
              { name: 'Instructions', description: 'How to compare the results.' },
            ],
            outputs: [
              { name: 'Summary', description: 'Short answer for the user.' },
              { name: 'Spreadsheet', description: 'Generated comparison file.', type: 'file' },
            ],
          },
        },
      );

      assert.strictEqual(pkg.manifest.title, 'Prices Formula');
      assert.strictEqual(pkg.definition.title, 'Prices Formula');
      assert.strictEqual(pkg.definition.name, 'PRICES');
      assert.strictEqual(pkg.definition.inputs.length, 2);
      assert.strictEqual(pkg.definition.inputs[0].name, 'Product Query');
      assert.strictEqual(pkg.definition.outputs.length, 2);
      assert.strictEqual(pkg.definition.outputs[0].name, 'Summary');
      assert.strictEqual(pkg.definition.outputs[1].name, 'Spreadsheet');
      assert.strictEqual(pkg.definition.outputs[1].type, 'file');
      assert.strictEqual(pkg.definition.defaults.runtimeOutputs.length, 2);
      assert.strictEqual(pkg.definition.defaults.portableOutputRefs.length, 2);
      assert.strictEqual(pkg.definition.defaults.runtimeOutputs[0].cellId, 'D10');
      assert.strictEqual(pkg.definition.defaults.runtimeOutputs[1].cellId, 'E10');
      const evalNodes = pkg.definition.executionGraph.nodes.filter(
        (node) => node.kind === 'eval-cell',
      );
      assert.strictEqual(evalNodes.length, 2);
      assert.deepStrictEqual(
        evalNodes.map((node) => node.config.cellId),
        ['D10', 'E10'],
      );
      assert.deepStrictEqual(
        pkg.definition.executionGraph.nodes.find((node) => node.id === 'await-external').dependsOn,
        ['eval-output-source', 'eval-output-source-2'],
      );
    });

    it('exports runtime NEWFORMULA range inputs as one mobile region field', async function () {
      const sheetId = await invokeRpc('sheets.create', 'Runtime Formula Mobile Range Input');
      await invokeRpc('sheets.saveWorkbook', sheetId, {
        sheets: {
          'sheet-1': {
            cells: {
              B2: { source: 'Vendor A notes' },
              B3: { source: 'Vendor B notes' },
              B4: { source: 'Vendor C notes' },
              F5: {
                source: '=NEWFORMULA("compare_docs",@B2:B4,@D10)',
              },
            },
          },
        },
      });

      const pkg = await invokeRpc(
        'sheets.exportRuntimeVirtualFormulaPackage',
        sheetId,
        'sheet-1',
        'F5',
        {
          publishMetadata: {
            formulaName: 'COMPARE_DOCS',
            title: 'Compare Docs',
            inputs: [{ name: 'Source documents', description: 'Paste notes or attach files.' }],
            outputs: [{ name: 'Summary' }],
          },
        },
      );

      assert.strictEqual(pkg.definition.inputs.length, 1);
      assert.strictEqual(pkg.definition.inputs[0].name, 'Source documents');
      assert.strictEqual(pkg.definition.inputs[0].type, 'region');
      assert.strictEqual(pkg.definition.inputs[0].sourceRef.kind, 'local-region');
      assert.strictEqual(pkg.definition.inputs[0].sourceRef.startCellId, 'B2');
      assert.strictEqual(pkg.definition.inputs[0].sourceRef.endCellId, 'B4');
      assert.deepStrictEqual(pkg.definition.inputs[0].mobile, {
        kind: 'region',
        acceptsText: true,
        acceptsFiles: true,
        multipleFiles: true,
      });
      assert.strictEqual(pkg.definition.defaults.portableInputRefs.length, 1);
      assert.strictEqual(pkg.definition.defaults.runtimeInputCells.length, 3);
      assert.deepStrictEqual(
        pkg.definition.defaults.runtimeInputCells.map((entry) => entry.cellId),
        ['B2', 'B3', 'B4'],
      );
    });

    it('exports runtime NEWFORMULA definitions when the output cell is still empty', async function () {
      const sheetId = await invokeRpc('sheets.create', 'Runtime Formula Empty Output');
      await invokeRpc('sheets.saveWorkbook', sheetId, {
        sheets: {
          'sheet-1': {
            cells: {
              C5: { source: 'hello' },
              F5: {
                source: '=NEWFORMULA("summary",@C5,@B20,"summarise the input")',
              },
            },
          },
        },
      });

      const pkg = await invokeRpc(
        'sheets.exportRuntimeVirtualFormulaPackage',
        sheetId,
        'sheet-1',
        'F5',
      );

      assert.strictEqual(pkg.definition.name, 'SUMMARY');
      assert.strictEqual(pkg.definition.defaults.runtimeDefinitionCell.cellId, 'F5');
      assert.strictEqual(pkg.definition.defaults.runtimeInputCells[0].cellId, 'C5');
      assert.strictEqual(pkg.definition.defaults.runtimeOutput.kind, 'cell');
      assert.strictEqual(pkg.definition.defaults.runtimeOutput.cellId, 'B20');
      assert.deepStrictEqual(
        pkg.definition.executionGraph.nodes.map((node) => node.kind),
        ['capture-inputs', 'eval-cell', 'await-external', 'materialize-output', 'finalize'],
      );
      assert.strictEqual(pkg.definition.defaults.portableExecution, null);
    });

    it('exports portable execution prompt spec for prompt-driven runtime formulas', async function () {
      const sheetId = await invokeRpc('sheets.create', 'Runtime Portable Prompt Export');
      await invokeRpc('sheets.saveWorkbook', sheetId, {
        sheets: {
          'sheet-1': {
            cells: {
              A1: {
                source: 'translate this into russian: @A1',
                meta: { ai: { resultMode: 'value' } },
              },
              F5: {
                source: '=NEWFORMULA("rus_portable",@A1,@B2,"translate into russian")',
              },
            },
          },
        },
      });

      const pkg = await invokeRpc(
        'sheets.exportRuntimeVirtualFormulaPackage',
        sheetId,
        'sheet-1',
        'F5',
      );

      assert.deepStrictEqual(pkg.definition.defaults.portableExecution, {
        mode: 'ask',
        promptTemplate: 'translate this into russian: @A1',
        rawSource: 'translate this into russian: @A1',
        sourceRef: {
          kind: 'local-cell',
          token: '@A1',
          sheetId: 'sheet-1',
          sheetName: 'Sheet 1',
          cellId: 'A1',
        },
      });
    });

    it('preserves portable named and sheet refs in exported runtime packages', async function () {
      const sheetId = await invokeRpc('sheets.create', 'Portable Ref Export');
      await invokeRpc('sheets.saveWorkbook', sheetId, {
        tabs: [
          { id: 'sheet-1', name: 'Sheet 1', type: 'sheet' },
          { id: 'sheet-2', name: 'Ideas', type: 'sheet' },
          { id: 'report', name: 'Report', type: 'report' },
        ],
        activeTabId: 'sheet-1',
        namedCells: {
          brief: {
            sheetId: 'sheet-2',
            cellId: 'B3',
          },
        },
        sheets: {
          'sheet-1': {
            cells: {
              F5: {
                source:
                  '=NEWFORMULA("portable_refs",@brief,@report,"portable refs test")',
              },
            },
          },
          'sheet-2': {
            cells: {
              B3: {
                source: 'Ship the mobile automation runner.',
              },
              C4: {
                source: 'Additional context',
              },
            },
          },
        },
      });

      const pkg = await invokeRpc(
        'sheets.exportRuntimeVirtualFormulaPackage',
        sheetId,
        'sheet-1',
        'F5',
      );

      assert.deepStrictEqual(pkg.definition.defaults.portableDefinitionRef, {
        kind: 'local-cell',
        sheetId: 'sheet-1',
        sheetName: 'Sheet 1',
        cellId: 'F5',
        token: '@F5',
      });
      assert.deepStrictEqual(pkg.definition.defaults.portableInputRefs, [
        {
          kind: 'named-cell',
          token: '@brief',
          name: 'brief',
          sheetId: 'sheet-2',
          sheetName: 'Ideas',
          cellId: 'B3',
        },
      ]);
      assert.deepStrictEqual(pkg.definition.defaults.portableOutputRef, {
        kind: 'report',
        token: '@report',
        reportName: 'report',
        reportTabId: 'report',
      });
    });

    it('preserves portable sheet-qualified refs in exported runtime packages', async function () {
      const sheetId = await invokeRpc('sheets.create', 'Portable Sheet Ref Export');
      await invokeRpc('sheets.saveWorkbook', sheetId, {
        tabs: [
          { id: 'sheet-1', name: 'Sheet 1', type: 'sheet' },
          { id: 'sheet-2', name: 'Ideas', type: 'sheet' },
        ],
        activeTabId: 'sheet-1',
        namedCells: {},
        sheets: {
          'sheet-1': {
            cells: {
              F5: {
                source:
                  '=NEWFORMULA("portable_sheet_refs",@\'Ideas\'!B3,@\'Ideas\'!C4,"portable sheet refs test")',
              },
            },
          },
          'sheet-2': {
            cells: {
              B3: {
                source: 'Input from another sheet',
              },
              C4: {
                source: 'Output target on another sheet',
              },
            },
          },
        },
      });

      const pkg = await invokeRpc(
        'sheets.exportRuntimeVirtualFormulaPackage',
        sheetId,
        'sheet-1',
        'F5',
      );

      assert.deepStrictEqual(pkg.definition.defaults.portableInputRefs, [
        {
          kind: 'sheet-cell',
          token: "@'Ideas'!B3",
          sheetName: 'Ideas',
          sheetId: 'sheet-2',
          cellId: 'B3',
        },
      ]);
      assert.deepStrictEqual(pkg.definition.defaults.portableOutputRef, {
        kind: 'sheet-cell',
        token: "@'Ideas'!C4",
        sheetName: 'Ideas',
        sheetId: 'sheet-2',
        cellId: 'C4',
      });
    });

    it('previews indirect attachment dependencies for runtime NEWFORMULA exports', async function () {
      const sheetId = await invokeRpc('sheets.create', 'Runtime Formula File Preview');
      await invokeRpc('sheets.saveWorkbook', sheetId, {
        sheets: {
          'sheet-1': {
            cells: {
              F4: {
                source:
                  '__ATTACHMENT__:{"name":"policy.txt","type":"text/plain","content":"Policy body"}',
              },
              G4: {
                source: '= @F4',
              },
              G10: {
                source: 'summarise it: @G4, in Russian',
                meta: { ai: { resultMode: 'value' } },
              },
              G16: {
                source: '=NEWFORMULA("file_test",@F4,@G10,"file test formula")',
              },
            },
          },
        },
      });

      await invokeRpc('sheets.computeGrid', sheetId, {
        workbook: {
          sheets: {
            'sheet-1': {
              cells: {
                F4: {
                  source:
                    '__ATTACHMENT__:{"name":"policy.txt","type":"text/plain","content":"Policy body"}',
                },
                G4: {
                  source: '= @F4',
                },
                G10: {
                  source: 'summarise it: @G4, in Russian',
                  meta: { ai: { resultMode: 'value' } },
                },
                G16: {
                  source: '=NEWFORMULA("file_test",@F4,@G10,"file test formula")',
                },
              },
            },
          },
        },
        activeSheetId: 'sheet-1',
      });

      const preview = await invokeRpc(
        'sheets.previewRuntimeVirtualFormulaPackageExport',
        sheetId,
        'sheet-1',
        'G16',
      );

      assert.ok(Array.isArray(preview.fileDependencies));
      assert.strictEqual(preview.fileDependencies.length, 1);
      assert.strictEqual(preview.fileDependencies[0].cellId, 'F4');
      assert.strictEqual(preview.fileDependencies[0].name, 'policy.txt');
    });

    it('exports runtime NEWFORMULA file inputs as distinct resource roles', async function () {
      const sheetId = await invokeRpc('sheets.create', 'Runtime Formula Multi File Inputs');
      await invokeRpc('sheets.saveWorkbook', sheetId, {
        sheets: {
          'sheet-1': {
            cells: {
              B2: { source: 'extract prices from these files' },
              B3: {
                source:
                  '__ATTACHMENT__:{"name":"vendor-a.pdf","type":"application/pdf","content":"Vendor A"}',
              },
              B4: {
                source:
                  '__ATTACHMENT__:{"name":"vendor-b.pdf","type":"application/pdf","content":"Vendor B"}',
              },
              F5: {
                source: '=NEWFORMULA("prices",[@B2,@B3,@B4],[@D10,@E10])',
              },
            },
          },
        },
      });

      const pkg = await invokeRpc(
        'sheets.exportRuntimeVirtualFormulaPackage',
        sheetId,
        'sheet-1',
        'F5',
        {
          fileDependencies: [
            {
              id: 'file-1',
              mode: 'install',
              name: 'Vendor A PDF',
              description: 'First supplier price list.',
            },
            {
              id: 'file-2',
              mode: 'install',
              name: 'Vendor B PDF',
              description: 'Second supplier price list.',
            },
          ],
          publishMetadata: {
            formulaName: 'PRICES',
            title: 'Prices Formula',
            description: 'Compare two supplier files and return the result.',
            inputs: [{ name: 'Query', description: 'Product or SKU to compare.' }],
            outputs: [
              { name: 'Summary', description: 'Short comparison result.' },
              { name: 'Workbook', description: 'Generated comparison workbook.', type: 'file' },
            ],
          },
        },
      );

      assert.strictEqual(pkg.definition.inputs.length, 1);
      assert.strictEqual(pkg.definition.inputs[0].name, 'Query');
      assert.strictEqual(pkg.definition.resourceRoles.length, 2);
      assert.strictEqual(pkg.definition.resourceRoles[0].label, 'Vendor A PDF');
      assert.strictEqual(pkg.definition.resourceRoles[0].description, 'First supplier price list.');
      assert.strictEqual(pkg.definition.resourceRoles[1].label, 'Vendor B PDF');
      assert.strictEqual(pkg.definition.resourceRoles[1].description, 'Second supplier price list.');
      assert.strictEqual(pkg.definition.defaults.runtimeResourceCells.length, 2);
    });

    it('recognizes installed Hub formulas as formula invocations', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaInstallations,
        loadInstalledVirtualFormulaDefinitions,
      } = await import('../imports/api/virtual-formulas/index.js');
      const { FormulaEngine } = await import('../imports/engine/formula-engine.js');
      const { StorageService } = await import('../imports/engine/storage-service.js');
      const { WorkbookStorageAdapter } = await import(
        '../imports/engine/workbook-storage-adapter.js'
      );
      const { AIService } = await import('../imports/ui/metacell/runtime/ai-service.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaInstallations.removeAsync({});

      const installed = await invokeRpc('virtualFormulas.installPackage', {
        package: {
          manifest: {
            title: 'Hello',
          },
          definition: {
            id: 'hello',
            name: 'HELLO',
            inputs: [{ id: 'text', name: 'text', type: 'string', required: true }],
            outputs: [{ id: 'result', name: 'result', type: 'string', required: true }],
            executionGraph: {
              version: 1,
              nodes: [{ id: 'finalize', kind: 'finalize', dependsOn: [] }],
            },
          },
        },
        ownerId: 'local-runtime',
        bindingEntries: [],
        configurableCellOverrides: [],
      });

      assert.strictEqual(installed.installation.ownerId, 'local-runtime');

      const workbook = {
        sheets: {
          'sheet-1': {
            cells: {
              D11: { source: '=HELLO("bad guy")' },
            },
          },
        },
      };
      const storageService = new StorageService(new WorkbookStorageAdapter(workbook));
      const aiService = new AIService(storageService, () => {}, {
        sheetDocumentId: 'sheet-doc-installed-formula',
        getActiveSheetId: () => 'sheet-1',
      });
      const formulaEngine = new FormulaEngine(
        storageService,
        aiService,
        () => storageService.readTabs(),
        ['D11'],
      );
      formulaEngine.installedVirtualFormulaDefinitions =
        await loadInstalledVirtualFormulaDefinitions('local-runtime');

      const invocation = formulaEngine.parseRuntimeFormulaInvocationSource(
        '=HELLO("bad guy")',
      );

      assert.ok(invocation);
      assert.strictEqual(invocation.definition.kind, 'installed');
      assert.strictEqual(invocation.definition.definitionId, 'hello');
      assert.deepStrictEqual(invocation.args, ['"bad guy"']);
    });

    it('uses completed installed formula result patches instead of finalized status labels', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaInstallations,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
      } = await import('../imports/api/virtual-formulas/index.js');
      const { computeSheetSnapshot } = await import(
        '../imports/api/sheets/server/compute.js'
      );

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaInstallations.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});

      await invokeRpc('virtualFormulas.installPackage', {
        package: {
          manifest: {
            title: 'Hello',
          },
          definition: {
            id: 'hello',
            name: 'HELLO',
            inputs: [{ id: 'text', name: 'text', type: 'string', required: true }],
            outputs: [{ id: 'result', name: 'result', type: 'string', required: true }],
            executionGraph: {
              version: 1,
              nodes: [
                {
                  id: 'finalize',
                  kind: 'finalize',
                  label: 'finalise',
                  dependsOn: [],
                  config: {
                    resultPatch: {
                      cells: {
                        'sheet-1:D8': 'HELLO room',
                      },
                    },
                  },
                },
              ],
            },
          },
        },
        ownerId: 'local-runtime',
        bindingEntries: [],
        configurableCellOverrides: [],
      });

      const result = await computeSheetSnapshot({
        sheetDocumentId: 'sheet-doc-installed-formula-compute',
        workbookData: {
          sheets: {
            'sheet-1': {
              cells: {
                D8: { source: '=HELLO("room")' },
              },
            },
          },
        },
        activeSheetId: 'sheet-1',
      });

      assert.strictEqual(result.valuesBySheet['sheet-1'].D8, 'HELLO room');
      assert.strictEqual(
        result.workbook.sheets['sheet-1'].cells.D8.displayValue,
        'HELLO room',
      );
      assert.notStrictEqual(
        result.workbook.sheets['sheet-1'].cells.D8.displayValue,
        'finalise',
      );
    });

    it('publishes virtual formula packages directly to hub from package payloads', async function () {
      await invokeRpc('settings.updateHubPublishSettings', {
        apiBaseUrl: 'https://hub.example.test',
      });

      const originalFetch = global.fetch;
      const calls = [];
      global.fetch = async (url, options = {}) => {
        const target = String(url || '');
        calls.push({
          url: target,
          method: String(options.method || 'GET').toUpperCase(),
          body: typeof options.body === 'string' ? JSON.parse(options.body) : null,
        });
        if (target === 'https://hub.example.test/api/uploads') {
          return {
            ok: true,
            async json() {
              return {
                url: '/uploads/runtime-package.zip',
                size: 2048,
              };
            },
          };
        }
        if (target === 'https://hub.example.test/api/solutions') {
          return {
            ok: true,
            async json() {
              return {
                id: 'solution-package-1',
                slug: 'runtime-package',
                status: 'NEW',
              };
            },
          };
        }
        if (target === 'https://hub.example.test/api/solutions/solution-package-1/submit') {
          return {
            ok: true,
            async json() {
              return {
                status: 'REVIEW',
              };
            },
          };
        }
        throw new Error(`Unexpected fetch: ${target}`);
      };

      try {
        const result = await invokeMethodWithContext(HUB_TEST_AUTH_CONTEXT, 'hub.publishVirtualFormulaPackage', {
          package: {
            manifest: {
              format: 'metacells-virtual-formula-package',
              version: 1,
              id: 'runtime-package',
              packageVersion: 7,
              title: 'Runtime Package',
              exportedAt: new Date().toISOString(),
              description: 'Runtime package',
              tags: ['runtime'],
            },
            definition: {
              id: 'runtime-package',
              name: 'Runtime Package',
              version: 7,
              inputs: [],
              outputs: [],
              sourceRoles: [],
              resourceRoles: [],
              bundledResources: [],
              configurableCells: [],
              defaults: {},
              executionGraph: {
                version: 1,
                nodes: [{ id: 'finalize', kind: 'finalize', dependsOn: [] }],
              },
            },
            metadata: {},
          },
          title: 'Runtime Package',
          description: 'This package was published directly from a package payload.',
          tags: ['runtime'],
          images: [],
        });

        assert.strictEqual(result.ok, true);
        assert.strictEqual(result.solutionId, 'solution-package-1');

        const createCall = calls.find(
          (call) => call.url === 'https://hub.example.test/api/solutions'
        );
        assert.ok(createCall);
        assert.deepStrictEqual(createCall.body.tags, [
          'runtime',
          'virtual-formula',
          'runtime-package',
        ]);
        assert.strictEqual(createCall.body.files[0].version, '7');
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('maps workbook dependency changes into watcher dispatch signals', async function () {
      const { buildWatcherSignalsFromDependencyChanges } = await import(
        '../imports/api/sheets/index.js'
      );

      const signals = buildWatcherSignalsFromDependencyChanges([
        { kind: 'cell', sheetId: 'sheet-1', cellId: 'F10' },
        { kind: 'named-ref', name: 'tone_rules' },
        { kind: 'channel', label: 'support' },
        { kind: 'cell', sheetId: 'sheet-1', cellId: 'F10' },
      ]);

      assert.deepStrictEqual(signals, [
        { kind: 'cell', sheetId: 'sheet-1', cellId: 'F10' },
        { kind: 'resource', ref: 'attachment:sheet-1:F10' },
        { kind: 'resource', ref: 'named:tone_rules' },
        { kind: 'channel', label: 'support' },
      ]);
    });

    it('plans, claims, checkpoints, and completes durable virtual-formula steps', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
        VirtualFormulaRunCheckpoints,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});
      await VirtualFormulaRunCheckpoints.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Durable Langs' },
          definition: {
            name: 'Durable Langs',
            executionGraph: {
              version: 1,
              nodes: [
                {
                  id: 'commit-ready',
                  kind: 'commit',
                  label: 'Ready',
                  config: { message: 'Ready to ask AI' },
                },
                {
                  id: 'finalize',
                  kind: 'finalize',
                  label: 'Done',
                  dependsOn: ['commit-ready'],
                  config: { resultPatch: { cells: { F12: 'ok' } } },
                },
              ],
            },
          },
        },
      });

      const run = await invokeRpc('virtualFormulas.createRun', {
        definitionId: definition.definition.id,
        sheetDocumentId: 'sheet-doc-1',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
        invocationFormula: '=durable_langs(@F10)',
      });

      const steps = await invokeRpc('virtualFormulas.planRun', run._id);
      assert.strictEqual(steps.length, 2);
      assert.strictEqual(steps[0].kind, 'commit');
      assert.strictEqual(steps[1].kind, 'finalize');

      const claimedCommit = await invokeRpc(
        'virtualFormulas.claimNextRunStep',
        run._id,
        'worker-1',
        { leaseMs: 5000 },
      );
      assert.strictEqual(claimedCommit.stepId, 'commit-ready');

      const commitResult = await invokeRpc(
        'virtualFormulas.processRunStep',
        run._id,
        claimedCommit.stepId,
      );
      assert.strictEqual(commitResult.run.statusText, 'Ready to ask AI');
      assert.strictEqual(commitResult.commit.message, 'Ready to ask AI');

      const claimedFinalize = await invokeRpc(
        'virtualFormulas.claimNextRunStep',
        run._id,
        'worker-1',
        { leaseMs: 5000 },
      );
      assert.strictEqual(claimedFinalize.stepId, 'finalize');

      const finalizeResult = await invokeRpc(
        'virtualFormulas.processRunStep',
        run._id,
        claimedFinalize.stepId,
      );
      assert.strictEqual(finalizeResult.run.status, 'completed');
      assert.deepStrictEqual(finalizeResult.run.resultPatch, {
        cells: { F12: 'ok' },
      });

      const checkpoints = await invokeRpc('virtualFormulas.listRunCheckpoints', run._id);
      assert.strictEqual(checkpoints.length >= 3, true);
      assert.strictEqual(
        checkpoints.some((entry) => entry.statusText === 'Ready to ask AI'),
        true,
      );
    });

    it('starts generic durable runs through a single auto-advance entrypoint', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Auto Start Formula' },
          definition: {
            name: 'Auto Start Formula',
            executionGraph: {
              version: 1,
              nodes: [
                {
                  id: 'commit-ready',
                  kind: 'commit',
                  label: 'Ready',
                  config: { message: 'Ready to ask AI' },
                },
                {
                  id: 'finalize',
                  kind: 'finalize',
                  label: 'Done',
                  dependsOn: ['commit-ready'],
                  config: { resultPatch: { cells: { F12: 'ok' } } },
                },
              ],
            },
          },
        },
      });

      const run = await invokeRpc('virtualFormulas.createRun', {
        definitionId: definition.definition.id,
        sheetDocumentId: 'sheet-doc-auto-start',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
        invocationFormula: '=auto_start(@F10)',
      });

      const startedRun = await invokeRpc('virtualFormulas.startRun', run._id);
      assert.strictEqual(startedRun.status, 'completed');
      assert.strictEqual(startedRun.statusText, 'Done');
      assert.deepStrictEqual(startedRun.resultPatch, {
        cells: { F12: 'ok' },
      });

      const steps = await VirtualFormulaRunSteps.find(
        { runId: startedRun._id },
        { sort: { sequence: 1 } },
      ).fetchAsync();
      assert.deepStrictEqual(
        steps.map((entry) => entry.status),
        ['completed', 'completed'],
      );
    });

    it('can create and auto-start a generic run in one call', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Create Auto Start Formula' },
          definition: {
            name: 'Create Auto Start Formula',
            executionGraph: {
              version: 1,
              nodes: [
                {
                  id: 'commit-ready',
                  kind: 'commit',
                  label: 'Ready',
                  config: { message: 'Ready to ask AI' },
                },
                {
                  id: 'finalize',
                  kind: 'finalize',
                  label: 'Done',
                  dependsOn: ['commit-ready'],
                  config: { resultPatch: { cells: { F13: 'done' } } },
                },
              ],
            },
          },
        },
      });

      const run = await invokeRpc('virtualFormulas.createRun', {
        definitionId: definition.definition.id,
        sheetDocumentId: 'sheet-doc-create-auto-start',
        activeSheetId: 'sheet-1',
        rootCellId: 'F12',
        invocationFormula: '=create_auto_start(@F10)',
        autoStart: true,
      });

      assert.strictEqual(run.status, 'completed');
      assert.deepStrictEqual(run.resultPatch, {
        cells: { F13: 'done' },
      });

      const steps = await VirtualFormulaRunSteps.find(
        { runId: run._id },
        { sort: { sequence: 1 } },
      ).fetchAsync();
      assert.deepStrictEqual(
        steps.map((entry) => entry.status),
        ['completed', 'completed'],
      );
    });

    it('processes resource, channel snapshot, fetch-url, and materialize step kinds', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaInstallations,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaInstallations.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Step Processors' },
          definition: {
            name: 'Step Processors',
            resourceRoles: [
              {
                id: 'tone_rules',
                kind: 'file',
                required: true,
                acceptedMimeTypes: ['text/markdown'],
              },
            ],
            executionGraph: {
              version: 1,
              nodes: [
                { id: 'capture-inputs', kind: 'capture-inputs', label: 'Capture' },
                {
                  id: 'resolve-resource',
                  kind: 'resolve-resource',
                  label: 'Resolve resources',
                  dependsOn: ['capture-inputs'],
                  config: { roleId: 'tone_rules' },
                },
                {
                  id: 'snapshot-channel',
                  kind: 'snapshot-channel',
                  label: 'Snapshot support',
                  dependsOn: ['resolve-resource'],
                  config: { label: 'support' },
                },
                {
                  id: 'fetch-url',
                  kind: 'fetch-url',
                  label: 'Fetch data URL',
                  dependsOn: ['snapshot-channel'],
                  config: { url: 'data:text/plain,hello%20world' },
                },
                {
                  id: 'materialize-output',
                  kind: 'materialize-output',
                  label: 'Materialize',
                  dependsOn: ['fetch-url'],
                  config: {
                    outputKind: 'cell',
                    resultPatch: { cells: { F12: 'done' } },
                  },
                },
                {
                  id: 'finalize',
                  kind: 'finalize',
                  label: 'Done',
                  dependsOn: ['materialize-output'],
                },
              ],
            },
          },
        },
      });

      const installation = await invokeRpc('virtualFormulas.saveInstallation', {
        definitionId: definition.definition.id,
        ownerId: 'user-steps',
        bindingEntries: [
          {
            roleId: 'tone_rules',
            bindingType: 'user-provided',
            localResourceId: 'file-1',
            config: { mimeType: 'text/markdown' },
          },
        ],
      });

      const run = await invokeRpc('virtualFormulas.createRun', {
        definitionId: definition.definition.id,
        installationId: installation._id,
        sheetDocumentId: 'sheet-doc-steps',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
        invocationFormula: '=step_processors(@F10)',
        snapshot: {
          channels: [{ label: 'support' }],
          resources: [
            {
              roleId: 'tone_rules',
              bindingType: 'cell-attachment',
              localSheetId: 'sheet-1',
              localCellId: 'Z1',
              cell: {
                source: '__ATTACHMENT__:tone-rules.md',
                displayValue: 'tone-rules.md',
              },
              file: {
                name: 'tone-rules.md',
                mimeType: 'text/markdown',
              },
            },
          ],
        },
      });

      await invokeRpc('virtualFormulas.planRun', run._id);

      const capture = await invokeRpc(
        'virtualFormulas.processRunStep',
        run._id,
        'capture-inputs',
      );
      assert.strictEqual(capture.step.output.inputCount, 0);

      const resolved = await invokeRpc(
        'virtualFormulas.processRunStep',
        run._id,
        'resolve-resource',
      );
      assert.strictEqual(resolved.step.output.resources[0].roleId, 'tone_rules');
      assert.strictEqual(resolved.step.output.resources[0].sourceKind, 'snapshot');
      assert.strictEqual(
        resolved.step.output.resources[0].resolvedValue.cell.displayValue,
        'tone-rules.md',
      );

      const snapshotted = await invokeRpc(
        'virtualFormulas.processRunStep',
        run._id,
        'snapshot-channel',
      );
      assert.deepStrictEqual(snapshotted.step.output.labels, ['support']);

      const fetched = await invokeRpc(
        'virtualFormulas.processRunStep',
        run._id,
        'fetch-url',
      );
      assert.strictEqual(fetched.step.output.ok, true);
      assert.strictEqual(fetched.step.output.body, 'hello world');

      const materialized = await invokeRpc(
        'virtualFormulas.processRunStep',
        run._id,
        'materialize-output',
      );
      assert.deepStrictEqual(materialized.run.resultPatch, {
        cells: { F12: 'done' },
      });

      const finalized = await invokeRpc(
        'virtualFormulas.processRunStep',
        run._id,
        'finalize',
      );
      assert.strictEqual(finalized.run.status, 'completed');
      assert.deepStrictEqual(finalized.run.resultPatch, {
        cells: { F12: 'done' },
      });
    });

    it('processes eval-cell steps through the registered runtime hook', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
        registerVirtualFormulaRuntimeHooks,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Eval Cell Step' },
          definition: {
            name: 'Eval Cell Step',
            defaults: {
              runtimeInputCells: [{ sheetId: 'sheet-1', cellId: 'C5' }],
            },
            executionGraph: {
              version: 1,
              nodes: [
                {
                  id: 'eval-output-source',
                  kind: 'eval-cell',
                  label: 'Evaluate source',
                  config: { sheetId: 'sheet-1', cellId: 'C8' },
                },
              ],
            },
          },
        },
      });

      const run = await invokeRpc('virtualFormulas.createRun', {
        definitionId: definition.definition.id,
        sheetDocumentId: 'sheet-doc-eval',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
      });
      await VirtualFormulaRuns.updateAsync(run._id, {
        $set: {
          invocationArgs: ['world'],
        },
      });
      await invokeRpc('virtualFormulas.planRun', run._id);

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async (input) => ({
          pending: true,
          statusText: 'Waiting for AI response',
          computedValue: '...',
          displayValue: 'Waiting for AI response',
          spillMatrix: [['Language', 'Word'], ['English', 'Hello']],
          runtimeOutput: {
            kind: 'region',
            sheetId: 'sheet-1',
            startCellId: 'C9',
            endCellId: 'D14',
            sourceCellId: 'C8',
          },
          dependencySnapshot: {
            cells: [{ sheetId: 'sheet-1', cellId: 'C5' }],
          },
          pendingInvocation: {
            definitionName: 'LANGS',
          },
          echoedArgs: input.invocationArgs,
        }),
      });

      const result = await invokeRpc(
        'virtualFormulas.processRunStep',
        run._id,
        'eval-output-source',
      );

      assert.strictEqual(result.step.output.pending, true);
      assert.strictEqual(result.step.output.computedValue, '...');
      assert.strictEqual(result.step.output.dependencySnapshot.cells[0].cellId, 'C5');
      assert.strictEqual(result.step.output.spillMatrix.length, 2);
      assert.strictEqual(result.step.output.runtimeOutput.kind, 'region');

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => null,
      });
    });

    it('waits for pending attachment outputs even without an explicit pendingInvocation', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
        registerVirtualFormulaRuntimeHooks,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Runtime Pending Attachment' },
          definition: {
            name: 'Runtime Pending Attachment',
            executionGraph: {
              version: 1,
              nodes: [
                {
                  id: 'eval-output-source',
                  kind: 'eval-cell',
                  label: 'Evaluate source',
                  config: { sheetId: 'sheet-1', cellId: 'C8' },
                },
                {
                  id: 'await-external',
                  kind: 'await-external',
                  label: 'Await generated attachment',
                  dependsOn: ['eval-output-source'],
                },
                {
                  id: 'finalize',
                  kind: 'finalize',
                  label: 'Done',
                  dependsOn: ['await-external'],
                },
              ],
            },
          },
        },
      });

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => ({
          pending: false,
          statusText: 'Generating image...',
          computedValue:
            '__ATTACHMENT__:{"name":"g12.png","type":"image/png","pending":true,"statusText":"Generating image..."}',
          displayValue: 'g12.png',
          pendingInvocation: null,
        }),
      });

      const run = await invokeRpc('virtualFormulas.createRun', {
        definitionId: definition.definition.id,
        sheetDocumentId: 'sheet-doc-runtime-pending-attachment',
        activeSheetId: 'sheet-77',
        rootCellId: 'G12',
      });
      await invokeRpc('virtualFormulas.planRun', run._id);
      await invokeRpc('virtualFormulas.processRunStep', run._id, 'eval-output-source');

      const awaited = await invokeRpc(
        'virtualFormulas.processRunStep',
        run._id,
        'await-external',
      );
      assert.strictEqual(awaited.run.status, 'waiting');
      assert.deepStrictEqual(awaited.run.waitingOn, ['attachment.processing']);
      assert.strictEqual(awaited.step.output.pendingInvocation.kind, 'attachment');
      assert.strictEqual(awaited.step.output.pendingInvocation.upstreamSheetId, 'sheet-77');
      assert.strictEqual(awaited.step.output.pendingInvocation.upstreamCellId, 'G12');
      assert.strictEqual(awaited.step.output.pendingInvocation.statusText, 'Generating image...');

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => null,
      });
    });

    it('reconciles waiting attachment runs when the producer job has already failed', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
      } = await import('../imports/api/virtual-formulas/index.js');
      const { Jobs, DeadLetterJobs } = await import('../imports/api/jobs/index.js');
      const { Sheets } = await import('../imports/api/sheets/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});
      await Jobs.removeAsync({});
      await DeadLetterJobs.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Runtime Reconcile Waiting Run' },
          definition: {
            id: 'runtime-reconcile-waiting-run',
            name: 'RUNTIME_RECONCILE_WAITING_RUN',
            executionGraph: {
              version: 1,
              nodes: [
                { id: 'capture-inputs', kind: 'capture-inputs', label: 'Capture inputs' },
                {
                  id: 'eval-output-source',
                  kind: 'eval-cell',
                  label: 'Evaluate source',
                  dependsOn: ['capture-inputs'],
                },
                {
                  id: 'await-external',
                  kind: 'await-external',
                  label: 'Wait for async result',
                  dependsOn: ['eval-output-source'],
                },
                {
                  id: 'materialize-output',
                  kind: 'materialize-output',
                  label: 'Materialize output',
                  dependsOn: ['await-external'],
                },
                {
                  id: 'finalize',
                  kind: 'finalize',
                  label: 'Finalize',
                  dependsOn: ['materialize-output'],
                },
              ],
            },
          },
        },
      });

      const sheetId = await invokeRpc('sheets.create', 'Runtime Reconcile Waiting Run');
      try {
        await invokeRpc('sheets.saveWorkbook', sheetId, {
          tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
          activeTabId: 'sheet-1',
          sheets: {
            'sheet-1': {
              cells: {
                G12: {
                  source: '=IMAGE(@G9)',
                  value:
                    '__ATTACHMENT__:{"name":"g12.png","type":"image/png","content":"","generated":true,"pending":true,"statusText":"Generating image..."}',
                  displayValue: 'g12.png',
                },
              },
            },
          },
        });

        const run = await invokeRpc('virtualFormulas.createRun', {
          definitionId: definition.definition.id,
          sheetDocumentId: sheetId,
          activeSheetId: 'sheet-1',
          rootCellId: 'A1',
        });
        await invokeRpc('virtualFormulas.planRun', run._id);

        const steps = await VirtualFormulaRunSteps.find(
          { runId: run._id },
          { sort: { sequence: 1, createdAt: 1 } },
        ).fetchAsync();
        const captureStep = steps.find((step) => step.stepId === 'capture-inputs');
        const evalStep = steps.find((step) => step.stepId === 'eval-output-source');
        const waitStep = steps.find((step) => step.stepId === 'await-external');

        await VirtualFormulaRunSteps.updateAsync(captureStep._id, {
          $set: {
            status: 'completed',
            statusText: 'capture-inputs',
            completedAt: new Date(),
            output: {
              invocationFormula: '=RUNTIME_RECONCILE_WAITING_RUN()',
            },
          },
        });
        await VirtualFormulaRunSteps.updateAsync(evalStep._id, {
          $set: {
            status: 'completed',
            statusText: 'g12.png',
            completedAt: new Date(),
            output: {
              computedValue:
                '__ATTACHMENT__:{"name":"g12.png","type":"image/png","content":"","generated":true,"pending":true,"statusText":"Generating image..."}',
              displayValue: 'g12.png',
              runtimeOutput: {
                kind: 'cell',
                sheetId: 'sheet-1',
                cellId: 'G12',
              },
            },
          },
        });
        await VirtualFormulaRunSteps.updateAsync(waitStep._id, {
          $set: {
            status: 'waiting',
            statusText: 'g12.png',
            output: {
              waiting: true,
              waitingOn: ['attachment.processing'],
              pendingInvocation: {
                pending: true,
                kind: 'attachment',
                waitingOn: ['attachment.processing'],
                statusText: 'Generating image...',
              },
              previousOutputs: {
                'eval-output-source': {
                  runtimeOutput: {
                    kind: 'cell',
                    sheetId: 'sheet-1',
                    cellId: 'G12',
                  },
                },
              },
            },
          },
        });
        await VirtualFormulaRuns.updateAsync(run._id, {
          $set: {
            status: 'waiting',
            statusText: 'g12.png',
            currentStepId: 'await-external',
            currentPhase: 'await-external',
            waitingOn: ['attachment.processing'],
            updatedAt: new Date(),
          },
        });

        await Jobs.insertAsync({
          type: 'ai.request_chat',
          status: 'failed',
          attempts: 1,
          maxAttempts: 1,
          createdAt: new Date(),
          updatedAt: new Date(),
          completedAt: new Date(),
          lastError: 'producer failed',
          payload: {
            queueMeta: {
              sheetDocumentId: sheetId,
              activeSheetId: 'sheet-1',
              sourceCellId: 'G12',
              formulaKind: 'image',
            },
          },
        });

        const reconciled = await invokeRpc('virtualFormulas.reconcileRun', run._id);
        assert.strictEqual(reconciled.status, 'failed');
        assert.strictEqual(reconciled.error, 'producer failed');
      } finally {
        await Sheets.removeAsync({ _id: sheetId });
      }
    });

    it('reconciles waiting attachment runs from runtime workbook attachment state', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
      } = await import('../imports/api/virtual-formulas/index.js');
      const { Sheets } = await import('../imports/api/sheets/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Runtime Reconcile Waiting Run From Runtime Workbook' },
          definition: {
            id: 'runtime-reconcile-waiting-run-runtime-workbook',
            name: 'RUNTIME_RECONCILE_WAITING_RUN_RUNTIME_WORKBOOK',
            executionGraph: {
              version: 1,
              nodes: [
                { id: 'capture-inputs', kind: 'capture-inputs', label: 'Capture inputs' },
                {
                  id: 'eval-output-source',
                  kind: 'eval-cell',
                  label: 'Evaluate source',
                  dependsOn: ['capture-inputs'],
                },
                {
                  id: 'await-external',
                  kind: 'await-external',
                  label: 'Wait for async result',
                  dependsOn: ['eval-output-source'],
                },
                {
                  id: 'materialize-output',
                  kind: 'materialize-output',
                  label: 'Materialize output',
                  dependsOn: ['await-external'],
                },
                {
                  id: 'finalize',
                  kind: 'finalize',
                  label: 'Finalize',
                  dependsOn: ['materialize-output'],
                },
              ],
            },
          },
        },
      });

      const sheetId = await invokeRpc(
        'sheets.create',
        'Runtime Reconcile Waiting Run From Runtime Workbook',
      );
      try {
        await invokeRpc('sheets.saveWorkbook', sheetId, {
          tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
          activeTabId: 'sheet-1',
          sheets: {
            'sheet-1': {
              cells: {
                G12: {
                  source: '=IMAGE(@G9)',
                  value: '',
                  displayValue: '',
                },
              },
            },
          },
        });
        await Sheets.updateAsync(
          { _id: sheetId },
          {
            $set: {
              runtimeWorkbook: {
                version: 1,
                tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
                activeTabId: 'sheet-1',
                sheets: {
                  'sheet-1': {
                    cells: {
                      G12: {
                        value:
                          '__ATTACHMENT__:{"name":"g12.png","type":"image/png","generated":true,"pending":false,"error":"TIMEOUT"}',
                        displayValue: 'g12.png',
                        state: 'resolved',
                      },
                    },
                  },
                },
              },
              updatedAt: new Date(),
            },
          },
        );

        const run = await invokeRpc('virtualFormulas.createRun', {
          definitionId: definition.definition.id,
          sheetDocumentId: sheetId,
          activeSheetId: 'sheet-1',
          rootCellId: 'A1',
        });
        await invokeRpc('virtualFormulas.planRun', run._id);

        const steps = await VirtualFormulaRunSteps.find(
          { runId: run._id },
          { sort: { sequence: 1, createdAt: 1 } },
        ).fetchAsync();
        const captureStep = steps.find((step) => step.stepId === 'capture-inputs');
        const evalStep = steps.find((step) => step.stepId === 'eval-output-source');
        const waitStep = steps.find((step) => step.stepId === 'await-external');

        await VirtualFormulaRunSteps.updateAsync(captureStep._id, {
          $set: {
            status: 'completed',
            statusText: 'capture-inputs',
            completedAt: new Date(),
            output: {
              invocationFormula: '=RUNTIME_RECONCILE_WAITING_RUN_RUNTIME_WORKBOOK()',
            },
          },
        });
        await VirtualFormulaRunSteps.updateAsync(evalStep._id, {
          $set: {
            status: 'completed',
            statusText: 'g12.png',
            completedAt: new Date(),
            output: {
              computedValue:
                '__ATTACHMENT__:{"name":"g12.png","type":"image/png","content":"","generated":true,"pending":true,"statusText":"Generating image..."}',
              displayValue: 'g12.png',
              runtimeOutput: {
                kind: 'cell',
                sheetId: 'sheet-1',
                cellId: 'G12',
              },
            },
          },
        });
        await VirtualFormulaRunSteps.updateAsync(waitStep._id, {
          $set: {
            status: 'waiting',
            statusText: 'g12.png',
            output: {
              waiting: true,
              waitingOn: ['attachment.processing'],
              pendingInvocation: {
                pending: true,
                kind: 'attachment',
                waitingOn: ['attachment.processing'],
                statusText: 'Generating image...',
              },
              previousOutputs: {
                'eval-output-source': {
                  runtimeOutput: {
                    kind: 'cell',
                    sheetId: 'sheet-1',
                    cellId: 'G12',
                  },
                },
              },
            },
          },
        });
        await VirtualFormulaRuns.updateAsync(run._id, {
          $set: {
            status: 'waiting',
            statusText: 'g12.png',
            currentStepId: 'await-external',
            currentPhase: 'await-external',
            waitingOn: ['attachment.processing'],
            updatedAt: new Date(),
          },
        });

        const reconciled = await invokeRpc('virtualFormulas.reconcileRun', run._id);
        assert.strictEqual(reconciled.status, 'failed');
        assert.strictEqual(reconciled.error, 'TIMEOUT');
      } finally {
        await Sheets.removeAsync({ _id: sheetId });
      }
    });

    it('recovers waiting attachment runs from completed media producer jobs', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
      } = await import('../imports/api/virtual-formulas/index.js');
      const { Jobs } = await import('../imports/api/jobs/index.js');
      const { Sheets } = await import('../imports/api/sheets/index.js');
      const { createBinaryArtifact } = await import('../imports/api/artifacts/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});
      await Jobs.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Runtime Reconcile Completed Media Job' },
          definition: {
            id: 'runtime-reconcile-completed-media-job',
            name: 'RUNTIME_RECONCILE_COMPLETED_MEDIA_JOB',
            executionGraph: {
              version: 1,
              nodes: [
                { id: 'capture-inputs', kind: 'capture-inputs', label: 'Capture inputs' },
                {
                  id: 'eval-output-source',
                  kind: 'eval-cell',
                  label: 'Evaluate source',
                  dependsOn: ['capture-inputs'],
                },
                {
                  id: 'await-external',
                  kind: 'await-external',
                  label: 'Wait for async result',
                  dependsOn: ['eval-output-source'],
                },
                {
                  id: 'materialize-output',
                  kind: 'materialize-output',
                  label: 'Materialize output',
                  dependsOn: ['await-external'],
                },
                {
                  id: 'finalize',
                  kind: 'finalize',
                  label: 'Finalize',
                  dependsOn: ['materialize-output'],
                },
              ],
            },
          },
        },
      });

      const sheetId = await invokeRpc(
        'sheets.create',
        'Runtime Reconcile Completed Media Job',
      );
      try {
        await invokeRpc('sheets.saveWorkbook', sheetId, {
          tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
          activeTabId: 'sheet-1',
          sheets: {
            'sheet-1': {
              cells: {
                G12: {
                  source: '=IMAGE(@G9)',
                  value:
                    '__ATTACHMENT__:{"name":"g12.png","type":"image/png","content":"","generated":true,"pending":true,"statusText":"Generating image...","attachmentRequestId":"req-1","startedAt":"2026-06-19T12:00:00.000Z"}',
                  displayValue: 'g12.png',
                },
              },
            },
          },
        });

        const binaryArtifact = await createBinaryArtifact({
          base64Data:
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3e9QAAAABJRU5ErkJggg==',
          mimeType: 'image/png',
          fileName: 'g12.png',
          owner: {
            ownerType: 'workbook-cell',
            ownerId: `${sheetId}:sheet-1:G12`,
          },
        });

        const run = await invokeRpc('virtualFormulas.createRun', {
          definitionId: definition.definition.id,
          sheetDocumentId: sheetId,
          activeSheetId: 'sheet-1',
          rootCellId: 'A1',
        });
        await invokeRpc('virtualFormulas.planRun', run._id);

        const steps = await VirtualFormulaRunSteps.find(
          { runId: run._id },
          { sort: { sequence: 1, createdAt: 1 } },
        ).fetchAsync();
        const captureStep = steps.find((step) => step.stepId === 'capture-inputs');
        const evalStep = steps.find((step) => step.stepId === 'eval-output-source');
        const waitStep = steps.find((step) => step.stepId === 'await-external');

        await VirtualFormulaRunSteps.updateAsync(captureStep._id, {
          $set: {
            status: 'completed',
            statusText: 'capture-inputs',
            completedAt: new Date(),
            output: {
              invocationFormula: '=RUNTIME_RECONCILE_COMPLETED_MEDIA_JOB()',
            },
          },
        });
        await VirtualFormulaRunSteps.updateAsync(evalStep._id, {
          $set: {
            status: 'completed',
            statusText: 'g12.png',
            completedAt: new Date(),
            output: {
              computedValue:
                '__ATTACHMENT__:{"name":"g12.png","type":"image/png","content":"","generated":true,"pending":true,"statusText":"Generating image...","attachmentRequestId":"req-1","startedAt":"2026-06-19T12:00:00.000Z"}',
              displayValue: 'g12.png',
              runtimeOutput: {
                kind: 'cell',
                sheetId: 'sheet-1',
                cellId: 'G12',
              },
            },
          },
        });
        await VirtualFormulaRunSteps.updateAsync(waitStep._id, {
          $set: {
            status: 'waiting',
            statusText: 'g12.png',
            output: {
              waiting: true,
              waitingOn: ['attachment.processing'],
              pendingInvocation: {
                pending: true,
                kind: 'attachment',
                waitingOn: ['attachment.processing'],
                statusText: 'Generating image...',
              },
              previousOutputs: {
                'eval-output-source': {
                  runtimeOutput: {
                    kind: 'cell',
                    sheetId: 'sheet-1',
                    cellId: 'G12',
                  },
                },
              },
            },
          },
        });
        await VirtualFormulaRuns.updateAsync(run._id, {
          $set: {
            status: 'waiting',
            statusText: 'g12.png',
            currentStepId: 'await-external',
            currentPhase: 'await-external',
            waitingOn: ['attachment.processing'],
            updatedAt: new Date(),
          },
        });

        await Jobs.insertAsync({
          type: 'ai.generate_image',
          status: 'completed',
          attempts: 1,
          maxAttempts: 1,
          createdAt: new Date(),
          updatedAt: new Date(),
          completedAt: new Date(),
          payload: {
            queueMeta: {
              sheetDocumentId: sheetId,
              activeSheetId: 'sheet-1',
              sourceCellId: 'G12',
              formulaKind: 'image',
              attachmentRequestId: 'req-1',
            },
          },
          result:
            `__ATTACHMENT__:{"name":"g12.png","type":"image/png","content":"prompt","generated":true,"pending":false,"binaryArtifactId":"${binaryArtifact._id}","downloadUrl":"/artifacts/${binaryArtifact._id}","previewUrl":"/artifacts/${binaryArtifact._id}"}`,
        });

        const reconciled = await invokeRpc('virtualFormulas.reconcileRun', run._id);
        assert.strictEqual(reconciled.status, 'running');
        assert.deepStrictEqual(reconciled.waitingOn, []);

        const updatedWaitStep = await VirtualFormulaRunSteps.findOneAsync(waitStep._id);
        assert.strictEqual(updatedWaitStep.status, 'pending');

        const updatedSheet = await Sheets.findOneAsync({ _id: sheetId });
        assert.match(
          JSON.stringify(updatedSheet.runtimeWorkbook || {}),
          new RegExp(String(binaryArtifact._id)),
        );
      } finally {
        await Sheets.removeAsync({ _id: sheetId });
      }
    });

    it('reconciles running runs when the advance job has already failed', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
      } = await import('../imports/api/virtual-formulas/index.js');
      const { Jobs, DeadLetterJobs } = await import('../imports/api/jobs/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});
      await Jobs.removeAsync({});
      await DeadLetterJobs.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Runtime Reconcile Advance Run' },
          definition: {
            id: 'runtime-reconcile-advance-run',
            name: 'RUNTIME_RECONCILE_ADVANCE_RUN',
            executionGraph: {
              version: 1,
              nodes: [
                { id: 'capture-inputs', kind: 'capture-inputs', label: 'Capture inputs' },
                {
                  id: 'eval-output-source',
                  kind: 'eval-cell',
                  label: 'Evaluate source',
                  dependsOn: ['capture-inputs'],
                },
              ],
            },
          },
        },
      });

      const run = await invokeRpc('virtualFormulas.createRun', {
        definitionId: definition.definition.id,
        sheetDocumentId: 'sheet-doc-reconcile-advance-run',
        activeSheetId: 'sheet-1',
        rootCellId: 'A1',
      });
      await VirtualFormulaRuns.updateAsync(run._id, {
        $set: {
          status: 'running',
          statusText: 'capture-inputs',
          currentStepId: 'eval-output-source',
          currentPhase: 'capture-inputs',
          updatedAt: new Date(),
        },
      });

      await Jobs.insertAsync({
        type: 'virtual_formulas.advance_run',
        status: 'failed',
        attempts: 1,
        maxAttempts: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
        completedAt: new Date(),
        lastError: 'advance job failed',
        payload: {
          runId: run._id,
          reason: 'start-run',
          stopAtStepIds: [],
        },
      });

      const reconciled = await invokeRpc('virtualFormulas.reconcileRun', run._id);
      assert.strictEqual(reconciled.status, 'failed');
      assert.strictEqual(reconciled.error, 'advance job failed');
    });

    it('repairs runs that reached finalize but kept a stale waiting step', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
      } = await import('../imports/api/virtual-formulas/index.js');
      const { Jobs, DeadLetterJobs } = await import('../imports/api/jobs/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});
      await Jobs.removeAsync({});
      await DeadLetterJobs.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Runtime Repair Stale Waiting Finalize Run' },
          definition: {
            id: 'runtime-repair-stale-waiting-finalize-run',
            name: 'RUNTIME_REPAIR_STALE_WAITING_FINALIZE_RUN',
            executionGraph: {
              version: 1,
              nodes: [
                { id: 'capture-inputs', kind: 'capture-inputs', label: 'Capture inputs' },
                {
                  id: 'eval-output-source',
                  kind: 'eval-cell',
                  label: 'Evaluate source',
                  dependsOn: ['capture-inputs'],
                },
                {
                  id: 'await-external',
                  kind: 'await-external',
                  label: 'Wait for async result',
                  dependsOn: ['eval-output-source'],
                },
                {
                  id: 'materialize-output',
                  kind: 'materialize-output',
                  label: 'Materialize output',
                  dependsOn: ['await-external'],
                },
                {
                  id: 'finalize',
                  kind: 'finalize',
                  label: 'Finalize',
                  dependsOn: ['materialize-output'],
                },
              ],
            },
          },
        },
      });

      const run = await invokeRpc('virtualFormulas.createRun', {
        definitionId: definition.definition.id,
        sheetDocumentId: 'sheet-doc-repair-stale-waiting-finalize-run',
        activeSheetId: 'sheet-1',
        rootCellId: 'A1',
      });
      await invokeRpc('virtualFormulas.planRun', run._id);

      const steps = await VirtualFormulaRunSteps.find({ runId: run._id }).fetchAsync();
      for (const step of steps) {
        await VirtualFormulaRunSteps.updateAsync(step._id, {
          $set: {
            status: step.stepId === 'await-external' ? 'waiting' : 'completed',
            statusText: step.stepId,
            completedAt: step.stepId === 'await-external' ? null : new Date(),
            output:
              step.stepId === 'finalize'
                ? { finalized: true }
                : step.stepId === 'materialize-output'
                  ? { materialized: true }
                  : {},
          },
        });
      }
      await VirtualFormulaRuns.updateAsync(run._id, {
        $set: {
          status: 'running',
          statusText: 'finalize',
          currentStepId: 'await-external',
          currentPhase: 'await-external',
          waitingOn: [],
          resultPatch: {
            cells: {
              'sheet-1:I2': 'Final mobile result',
            },
          },
          updatedAt: new Date(),
        },
      });

      const repaired = await invokeRpc('virtualFormulas.repairTerminalRunState', run._id);
      assert.strictEqual(repaired.status, 'completed');
      assert.strictEqual(repaired.currentStepId, '');
      assert.deepStrictEqual(repaired.waitingOn, []);
      assert.strictEqual(repaired.resultPatch.cells['sheet-1:I2'], 'Final mobile result');
    });

    it('does not fail running runs for queued advance jobs that have not started', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
      } = await import('../imports/api/virtual-formulas/index.js');
      const { Jobs, DeadLetterJobs } = await import('../imports/api/jobs/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});
      await Jobs.removeAsync({});
      await DeadLetterJobs.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Runtime Reconcile Queued Advance Run' },
          definition: {
            id: 'runtime-reconcile-queued-advance-run',
            name: 'RUNTIME_RECONCILE_QUEUED_ADVANCE_RUN',
            executionGraph: {
              version: 1,
              nodes: [
                { id: 'capture-inputs', kind: 'capture-inputs', label: 'Capture inputs' },
                {
                  id: 'eval-output-source',
                  kind: 'eval-cell',
                  label: 'Evaluate source',
                  dependsOn: ['capture-inputs'],
                },
              ],
            },
          },
        },
      });

      const run = await invokeRpc('virtualFormulas.createRun', {
        definitionId: definition.definition.id,
        sheetDocumentId: 'sheet-doc-reconcile-queued-advance-run',
        activeSheetId: 'sheet-1',
        rootCellId: 'A1',
      });
      await VirtualFormulaRuns.updateAsync(run._id, {
        $set: {
          status: 'running',
          statusText: 'capture-inputs',
          currentStepId: 'eval-output-source',
          currentPhase: 'capture-inputs',
          updatedAt: new Date(),
        },
      });

      await Jobs.insertAsync({
        type: 'virtual_formulas.advance_run',
        status: 'queued',
        attempts: 0,
        maxAttempts: 20,
        createdAt: new Date(Date.now() - 30_000),
        updatedAt: new Date(Date.now() - 30_000),
        timeoutMs: 120_000,
        payload: {
          runId: run._id,
          reason: 'start-run',
          stopAtStepIds: [],
        },
      });

      const reconciled = await invokeRpc('virtualFormulas.reconcileRun', run._id);
      assert.strictEqual(reconciled.status, 'running');
      assert.strictEqual(reconciled.error || '', '');
    });

    it('processes await-external and derives runtime materialized output from eval-cell output', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
        registerVirtualFormulaRuntimeHooks,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Runtime Materialize Step' },
          definition: {
            name: 'Runtime Materialize Step',
            defaults: {
              runtimeInputCells: [{ sheetId: 'sheet-1', cellId: 'C5' }],
            },
            executionGraph: {
              version: 1,
              nodes: [
                {
                  id: 'eval-output-source',
                  kind: 'eval-cell',
                  label: 'Evaluate source',
                  config: { sheetId: 'sheet-1', cellId: 'C8' },
                },
                {
                  id: 'await-external',
                  kind: 'await-external',
                  label: 'Await AI',
                  dependsOn: ['eval-output-source'],
                },
                {
                  id: 'materialize-output',
                  kind: 'materialize-output',
                  label: 'Materialize runtime output',
                  dependsOn: ['await-external'],
                },
              ],
            },
          },
        },
      });

      const run = await invokeRpc('virtualFormulas.createRun', {
        definitionId: definition.definition.id,
        sheetDocumentId: 'sheet-doc-runtime-materialize',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
      });
      await VirtualFormulaRuns.updateAsync(run._id, {
        $set: {
          invocationArgs: ['world'],
        },
      });
      await invokeRpc('virtualFormulas.planRun', run._id);

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => ({
          pending: true,
          statusText: 'Waiting for AI response',
          computedValue: '...',
          displayValue: 'Waiting for AI response',
          spillMatrix: [['Language', 'Greeting'], ['English', 'Hello']],
          runtimeOutput: {
            kind: 'region',
            sheetId: 'sheet-1',
            startCellId: 'C9',
            endCellId: 'D14',
            sourceCellId: 'C8',
          },
          dependencySnapshot: {
            cells: [{ sheetId: 'sheet-1', cellId: 'C5' }],
          },
          pendingInvocation: {
            definitionName: 'LANGS',
            waitingOn: ['ai.request_chat'],
          },
        }),
      });

      const evaluated = await invokeRpc(
        'virtualFormulas.processRunStep',
        run._id,
        'eval-output-source',
      );
      assert.strictEqual(evaluated.step.output.pending, true);

      const awaited = await invokeRpc(
        'virtualFormulas.processRunStep',
        run._id,
        'await-external',
      );
      assert.strictEqual(awaited.run.status, 'waiting');
      assert.deepStrictEqual(awaited.run.waitingOn, ['ai.request_chat']);
      assert.strictEqual(awaited.step.output.waiting, true);

      await VirtualFormulaRunSteps.updateAsync(
        { runId: run._id, stepId: 'await-external' },
        {
          $set: {
            status: 'completed',
            output: {
              waiting: false,
              ready: true,
            },
            error: '',
            completedAt: new Date(),
          },
        },
      );

      const materialized = await invokeRpc(
        'virtualFormulas.processRunStep',
        run._id,
        'materialize-output',
      );
      assert.deepStrictEqual(materialized.run.resultPatch, {
        cells: {
          'sheet-1:F12': 'Language',
          'sheet-1:G12': 'Greeting',
          'sheet-1:F13': 'English',
          'sheet-1:G13': 'Hello',
        },
      });
      assert.deepStrictEqual(materialized.step.output.derivedResultPatch, {
        cells: {
          'sheet-1:F12': 'Language',
          'sheet-1:G12': 'Greeting',
          'sheet-1:F13': 'English',
          'sheet-1:G13': 'Hello',
        },
      });

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => null,
      });
    });

    it('does not keep await-external waiting when attachment output is already materialized', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
        registerVirtualFormulaRuntimeHooks,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Runtime Materialized Attachment' },
          definition: {
            name: 'Runtime Materialized Attachment',
            defaults: {
              runtimeInputCells: [{ sheetId: 'sheet-1', cellId: 'A1' }],
            },
            executionGraph: {
              version: 1,
              nodes: [
                {
                  id: 'eval-output-source',
                  kind: 'eval-cell',
                  label: 'Evaluate text',
                  config: { sheetId: 'sheet-1', cellId: 'I2' },
                },
                {
                  id: 'eval-output-source-2',
                  kind: 'eval-cell',
                  label: 'Evaluate image',
                  config: { sheetId: 'sheet-1', cellId: 'H3' },
                },
                {
                  id: 'await-external',
                  kind: 'await-external',
                  label: 'Await outputs',
                  dependsOn: ['eval-output-source', 'eval-output-source-2'],
                },
                {
                  id: 'materialize-output',
                  kind: 'materialize-output',
                  label: 'Materialize runtime output',
                  dependsOn: ['await-external'],
                },
              ],
            },
          },
        },
      });

      const run = await invokeRpc('virtualFormulas.createRun', {
        definitionId: definition.definition.id,
        sheetDocumentId: 'sheet-doc-runtime-materialized-attachment',
        activeSheetId: 'sheet-1',
        rootCellId: 'A1',
      });
      await invokeRpc('virtualFormulas.planRun', run._id);

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async ({ step }) => {
          if (step && step.config && step.config.cellId === 'H3') {
            const attachment = {
              type: 'image',
              name: 'ready.png',
              url: 'https://example.test/ready.png',
              generated: true,
              artifactStatus: 'ready',
            };
            return {
              pending: true,
              statusText: 'Generating image...',
              computedValue: JSON.stringify(attachment),
              displayValue: JSON.stringify(attachment),
              runtimeOutput: {
                kind: 'cell',
                sheetId: 'sheet-1',
                cellId: 'H3',
              },
              runtimeOutputs: [
                {
                  kind: 'cell',
                  sheetId: 'sheet-1',
                  cellId: 'H3',
                },
              ],
              dependencySnapshot: {},
              pendingInvocation: {
                pending: true,
                kind: 'attachment',
                waitingOn: ['attachment.processing'],
                statusText: 'Generating image...',
                upstreamSheetId: 'sheet-1',
                upstreamCellId: 'H3',
              },
            };
          }
          return {
            pending: false,
            statusText: 'Ready text',
            computedValue: 'Scenario ready',
            displayValue: 'Scenario ready',
            runtimeOutput: {
              kind: 'cell',
              sheetId: 'sheet-1',
              cellId: 'I2',
            },
            runtimeOutputs: [
              {
                kind: 'cell',
                sheetId: 'sheet-1',
                cellId: 'I2',
              },
            ],
            dependencySnapshot: {},
          };
        },
      });

      await invokeRpc('virtualFormulas.processRunStep', run._id, 'eval-output-source');
      await invokeRpc('virtualFormulas.processRunStep', run._id, 'eval-output-source-2');

      const awaited = await invokeRpc(
        'virtualFormulas.processRunStep',
        run._id,
        'await-external',
      );
      assert.strictEqual(awaited.run.status, 'running');
      assert.deepStrictEqual(awaited.run.waitingOn, []);
      assert.strictEqual(awaited.step.status, 'completed');
      assert.strictEqual(awaited.step.output.waiting, false);

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => null,
      });
    });

    it('resumes attachment waits without resetting completed output evaluations', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
        registerVirtualFormulaRuntimeHooks,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Runtime Resume Without Reset' },
          definition: {
            name: 'Runtime Resume Without Reset',
            executionGraph: {
              version: 1,
              nodes: [
                {
                  id: 'eval-output-source',
                  kind: 'eval-cell',
                  label: 'Evaluate text',
                  config: { sheetId: 'sheet-1', cellId: 'I2' },
                },
                {
                  id: 'eval-output-source-2',
                  kind: 'eval-cell',
                  label: 'Evaluate image',
                  config: { sheetId: 'sheet-1', cellId: 'H3' },
                },
                {
                  id: 'await-external',
                  kind: 'await-external',
                  label: 'Await outputs',
                  dependsOn: ['eval-output-source', 'eval-output-source-2'],
                },
                {
                  id: 'materialize-output',
                  kind: 'materialize-output',
                  label: 'Materialize runtime output',
                  dependsOn: ['await-external'],
                },
              ],
            },
          },
        },
      });

      const run = await invokeRpc('virtualFormulas.createRun', {
        definitionId: definition.definition.id,
        sheetDocumentId: 'sheet-doc-runtime-resume-without-reset',
        activeSheetId: 'sheet-1',
        rootCellId: 'A1',
      });
      await invokeRpc('virtualFormulas.planRun', run._id);

      const pendingAttachment = JSON.stringify({
        type: 'image',
        name: 'pending.png',
        generated: true,
        artifactStatus: 'generating',
      });
      const readyAttachment = JSON.stringify({
        type: 'image',
        name: 'ready.png',
        generated: true,
        artifactStatus: 'ready',
        url: 'https://example.test/ready.png',
      });

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async ({ step }) => {
          if (step && step.config && step.config.cellId === 'H3') {
            return {
              pending: true,
              statusText: 'Generating image...',
              computedValue: pendingAttachment,
              displayValue: 'Generating image...',
              runtimeOutput: {
                kind: 'cell',
                sheetId: 'sheet-1',
                cellId: 'H3',
              },
              runtimeOutputs: [
                {
                  kind: 'cell',
                  sheetId: 'sheet-1',
                  cellId: 'H3',
                },
              ],
              dependencySnapshot: {},
              pendingInvocation: {
                pending: true,
                kind: 'attachment',
                waitingOn: ['attachment.processing'],
                statusText: 'Generating image...',
                upstreamSheetId: 'sheet-1',
                upstreamCellId: 'H3',
              },
            };
          }
          return {
            pending: false,
            statusText: 'Ready text',
            computedValue: 'Scenario ready',
            displayValue: 'Scenario ready',
            runtimeOutput: {
              kind: 'cell',
              sheetId: 'sheet-1',
              cellId: 'I2',
            },
            runtimeOutputs: [
              {
                kind: 'cell',
                sheetId: 'sheet-1',
                cellId: 'I2',
              },
            ],
            dependencySnapshot: {},
          };
        },
      });

      await invokeRpc('virtualFormulas.processRunStep', run._id, 'eval-output-source');
      await invokeRpc('virtualFormulas.processRunStep', run._id, 'eval-output-source-2');
      const awaited = await invokeRpc(
        'virtualFormulas.processRunStep',
        run._id,
        'await-external',
      );
      assert.strictEqual(awaited.run.status, 'waiting');

      await invokeRpc('virtualFormulas.resumeRunExternalSuccess', run._id, {
        statusText: 'Attachment became available',
        output: {
          waiting: false,
          ready: true,
          appliedAIResultsByCell: {
            'sheet-1:H3': readyAttachment,
          },
        },
      });

      const evalStep = await VirtualFormulaRunSteps.findOneAsync({
        runId: run._id,
        stepId: 'eval-output-source-2',
      });
      assert.strictEqual(evalStep.status, 'completed');
      assert.notDeepStrictEqual(evalStep.output, {});

      const materialized = await invokeRpc(
        'virtualFormulas.processRunStep',
        run._id,
        'materialize-output',
      );
      assert.strictEqual(
        materialized.run.resultPatch.cells['sheet-1:H3'],
        readyAttachment,
      );

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => null,
      });
    });

    it('fails blocked fetch-url steps deterministically', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Blocked Fetch' },
          definition: {
            name: 'Blocked Fetch',
            executionGraph: {
              version: 1,
              nodes: [
                {
                  id: 'fetch-url',
                  kind: 'fetch-url',
                  label: 'Fetch blocked',
                  config: { url: 'http://localhost:3000/private' },
                },
              ],
            },
          },
        },
      });

      const run = await invokeRpc('virtualFormulas.createRun', {
        definitionId: definition.definition.id,
        sheetDocumentId: 'sheet-doc-fetch',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
      });
      await invokeRpc('virtualFormulas.planRun', run._id);

      const result = await invokeRpc(
        'virtualFormulas.processRunStep',
        run._id,
        'fetch-url',
      );
      assert.strictEqual(result.run.status, 'failed');
      assert.strictEqual(
        /allowed http, https, or data URL/i.test(result.run.error),
        true,
      );
    });

    it('tracks runtime NEWFORMULA invocations as durable runs through queue completion', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
        VirtualFormulaWatchers,
        ensureRuntimeVirtualFormulaRun,
        completeRuntimeVirtualFormulaRun,
        registerVirtualFormulaRuntimeHooks,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});
      await VirtualFormulaWatchers.removeAsync({});

      const waitingRun = await ensureRuntimeVirtualFormulaRun({
        sheetDocumentId: 'sheet-doc-2',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
        invocationFormula: '=langs(@F10)',
        definitionName: 'LANGS',
        definition: {
          name: 'LANGS',
          description: 'Runtime langs formula',
          sheetId: 'sheet-1',
          cellId: 'F5',
          inputs: [{ sheetId: 'sheet-1', cellId: 'C5' }],
          output: {
            kind: 'region',
            sheetId: 'sheet-1',
            startCellId: 'C9',
            endCellId: 'D14',
          },
        },
        outputKind: 'region',
        outputSourceCellId: 'C8',
        args: ['have a good day'],
        statusText: 'Waiting for AI response',
        waitingOn: ['ai.request_chat'],
        dependencySnapshot: {
          cells: [
            { sheetId: 'sheet-1', cellId: 'F10' },
            { sheetId: 'sheet-1', cellId: 'C5' },
          ],
          channelLabels: ['support'],
          attachments: [{ sheetId: 'sheet-1', cellId: 'B3' }],
          namedRefs: ['tone_rules'],
        },
      });

      assert.strictEqual(waitingRun.status, 'waiting');
      assert.strictEqual(waitingRun.currentStepId, 'await-external');
      const waitingSteps = await VirtualFormulaRunSteps.find(
        { runId: waitingRun._id },
        { sort: { sequence: 1 } },
      ).fetchAsync();
      assert.deepStrictEqual(
        waitingSteps.map((entry) => entry.stepId),
        [
          'capture-inputs',
          'eval-output-source',
          'await-external',
          'materialize-output',
          'finalize',
        ],
      );
      assert.strictEqual(waitingSteps[0].status, 'completed');
      assert.strictEqual(waitingSteps[2].status, 'waiting');
      const watcher = await VirtualFormulaWatchers.findOneAsync({
        sheetDocumentId: 'sheet-doc-2',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
      });
      assert.deepStrictEqual(watcher.channelLabels, ['support']);
      assert.deepStrictEqual(watcher.inputRefs.sort(), ['sheet-1:C5', 'sheet-1:F10']);
      assert.deepStrictEqual(
        watcher.resourceRefs.sort(),
        ['attachment:sheet-1:B3', 'named:tone_rules'],
      );
      assert.strictEqual(watcher.lastRunId, waitingRun._id);

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => ({
          pending: false,
          statusText: 'Materialized output',
          computedValue: '',
          displayValue: '',
          spillMatrix: [['Language', 'Hello'], ['English', 'Hello']],
          runtimeOutput: {
            kind: 'region',
            sheetId: 'sheet-1',
            startCellId: 'C9',
            endCellId: 'D14',
            sourceCellId: 'C8',
          },
          dependencySnapshot: {
            cells: [{ sheetId: 'sheet-1', cellId: 'C5' }],
          },
          pendingInvocation: null,
        }),
      });

      const completedRun = await completeRuntimeVirtualFormulaRun(
        {
          sheetDocumentId: 'sheet-doc-2',
          activeSheetId: 'sheet-1',
          sourceCellId: 'F11',
          virtualFormula: {
            definitionName: 'LANGS',
            statusText: 'AI result received',
          },
        },
        {
          cacheKey: 'AI_TABLE_CACHE:test',
          cacheKind: 'table',
        },
      );

      assert.strictEqual(completedRun.status, 'completed');
      assert.deepStrictEqual(completedRun.resultPatch, {
        cells: {
          'sheet-1:F12': 'Language',
          'sheet-1:G12': 'Hello',
          'sheet-1:F13': 'English',
          'sheet-1:G13': 'Hello',
        },
      });
      const completedSteps = await VirtualFormulaRunSteps.find(
        { runId: completedRun._id },
        { sort: { sequence: 1 } },
      ).fetchAsync();
      assert.deepStrictEqual(
        completedSteps.map((entry) => entry.status),
        ['completed', 'completed', 'completed', 'completed', 'completed'],
      );

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => null,
      });
    });

    it('resumes external success/failure through generic run RPCs', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
        ensureRuntimeVirtualFormulaRun,
        registerVirtualFormulaRuntimeHooks,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => ({
          pending: false,
          statusText: 'Materialized output',
          computedValue: '',
          displayValue: '',
          spillMatrix: [['Language', 'Hello'], ['English', 'Hello']],
          runtimeOutput: {
            kind: 'region',
            sheetId: 'sheet-1',
            startCellId: 'C9',
            endCellId: 'D14',
            sourceCellId: 'C8',
          },
          dependencySnapshot: {
            cells: [{ sheetId: 'sheet-1', cellId: 'C5' }],
          },
          pendingInvocation: null,
        }),
      });

      const successRun = await ensureRuntimeVirtualFormulaRun({
        sheetDocumentId: 'sheet-doc-generic-external-success',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
        invocationFormula: '=langs(@F10)',
        definitionName: 'LANGS',
        definition: {
          name: 'LANGS',
          sheetId: 'sheet-1',
          cellId: 'F5',
          inputs: [{ sheetId: 'sheet-1', cellId: 'C5' }],
          output: {
            kind: 'region',
            sheetId: 'sheet-1',
            startCellId: 'C9',
            endCellId: 'D14',
          },
        },
        outputKind: 'region',
        outputSourceCellId: 'C8',
        args: ['hello'],
        statusText: 'Waiting for AI response',
      });

      const resumedSuccess = await invokeRpc(
        'virtualFormulas.resumeRunExternalSuccess',
        successRun._id,
        {
          statusText: 'AI result received',
          output: {
            waiting: false,
            ready: true,
          },
        },
      );
      assert.strictEqual(resumedSuccess.status, 'completed');
      assert.deepStrictEqual(resumedSuccess.resultPatch, {
        cells: {
          'sheet-1:F12': 'Language',
          'sheet-1:G12': 'Hello',
          'sheet-1:F13': 'English',
          'sheet-1:G13': 'Hello',
        },
      });

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => ({
          pending: true,
          statusText: 'Waiting for AI response',
          computedValue: '...',
          displayValue: 'Waiting for AI response',
          spillMatrix: [],
          runtimeOutput: {
            kind: 'region',
            sheetId: 'sheet-1',
            startCellId: 'C9',
            endCellId: 'D14',
            sourceCellId: 'C8',
          },
          dependencySnapshot: {
            cells: [{ sheetId: 'sheet-1', cellId: 'C5' }],
          },
          pendingInvocation: {
            definitionName: 'LANGS',
            waitingOn: ['ai.request_chat'],
          },
        }),
      });

      const failedRun = await ensureRuntimeVirtualFormulaRun({
        sheetDocumentId: 'sheet-doc-generic-external-failed',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
        invocationFormula: '=langs(@F10)',
        definitionName: 'LANGS',
        definition: {
          name: 'LANGS',
          sheetId: 'sheet-1',
          cellId: 'F5',
          inputs: [{ sheetId: 'sheet-1', cellId: 'C5' }],
          output: {
            kind: 'region',
            sheetId: 'sheet-1',
            startCellId: 'C9',
            endCellId: 'D14',
          },
        },
        outputKind: 'region',
        outputSourceCellId: 'C8',
        args: ['hello'],
        statusText: 'Waiting for AI response',
      });

      const resumedFailure = await invokeRpc(
        'virtualFormulas.failRunExternal',
        failedRun._id,
        {
          statusText: 'AI request failed',
          error: 'Provider timeout',
          output: { failed: true },
        },
      );
      assert.strictEqual(resumedFailure.status, 'failed');
      assert.strictEqual(resumedFailure.error, 'Provider timeout');

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => null,
      });
    });

    it('resumes queued external success/failure by generic queue meta runId', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
        ensureRuntimeVirtualFormulaRun,
        resumeQueuedExternalRun,
        failQueuedExternalRun,
        registerVirtualFormulaRuntimeHooks,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => ({
          pending: false,
          statusText: 'Materialized output',
          computedValue: '',
          displayValue: '',
          spillMatrix: [['Language', 'Hello'], ['English', 'Hello']],
          runtimeOutput: {
            kind: 'region',
            sheetId: 'sheet-1',
            startCellId: 'C9',
            endCellId: 'D14',
            sourceCellId: 'C8',
          },
          dependencySnapshot: {
            cells: [{ sheetId: 'sheet-1', cellId: 'C5' }],
          },
          pendingInvocation: null,
        }),
      });

      const successRun = await ensureRuntimeVirtualFormulaRun({
        sheetDocumentId: 'sheet-doc-queued-runid-success',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
        invocationFormula: '=langs(@F10)',
        definitionName: 'LANGS',
        definition: {
          name: 'LANGS',
          sheetId: 'sheet-1',
          cellId: 'F5',
          inputs: [{ sheetId: 'sheet-1', cellId: 'C5' }],
          output: {
            kind: 'region',
            sheetId: 'sheet-1',
            startCellId: 'C9',
            endCellId: 'D14',
          },
        },
        outputKind: 'region',
        outputSourceCellId: 'C8',
        args: ['hello'],
        statusText: 'Waiting for AI response',
      });

      const resumedSuccess = await resumeQueuedExternalRun(
        { runId: successRun._id },
        {
          waiting: false,
          ready: true,
        },
      );
      assert.strictEqual(resumedSuccess.status, 'completed');
      assert.deepStrictEqual(resumedSuccess.resultPatch, {
        cells: {
          'sheet-1:F12': 'Language',
          'sheet-1:G12': 'Hello',
          'sheet-1:F13': 'English',
          'sheet-1:G13': 'Hello',
        },
      });

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => ({
          pending: true,
          statusText: 'Waiting for AI response',
          computedValue: '...',
          displayValue: 'Waiting for AI response',
          spillMatrix: [],
          runtimeOutput: {
            kind: 'region',
            sheetId: 'sheet-1',
            startCellId: 'C9',
            endCellId: 'D14',
            sourceCellId: 'C8',
          },
          dependencySnapshot: {
            cells: [{ sheetId: 'sheet-1', cellId: 'C5' }],
          },
          pendingInvocation: {
            definitionName: 'LANGS',
            waitingOn: ['ai.request_chat'],
          },
        }),
      });

      const failedRun = await ensureRuntimeVirtualFormulaRun({
        sheetDocumentId: 'sheet-doc-queued-runid-failed',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
        invocationFormula: '=langs(@F10)',
        definitionName: 'LANGS',
        definition: {
          name: 'LANGS',
          sheetId: 'sheet-1',
          cellId: 'F5',
          inputs: [{ sheetId: 'sheet-1', cellId: 'C5' }],
          output: {
            kind: 'region',
            sheetId: 'sheet-1',
            startCellId: 'C9',
            endCellId: 'D14',
          },
        },
        outputKind: 'region',
        outputSourceCellId: 'C8',
        args: ['hello'],
        statusText: 'Waiting for AI response',
      });

      const resumedFailure = await failQueuedExternalRun(
        { runId: failedRun._id },
        {
          error: 'Provider timeout',
          failed: true,
        },
      );
      assert.strictEqual(resumedFailure.status, 'failed');
      assert.strictEqual(resumedFailure.error, 'Provider timeout');

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => null,
      });
    });

    it('resumes queued external success by generic externalKey metadata', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
        ensureRuntimeVirtualFormulaRun,
        resumeQueuedExternalRun,
        registerVirtualFormulaRuntimeHooks,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => ({
          pending: false,
          statusText: 'Materialized output',
          computedValue: '',
          displayValue: '',
          spillMatrix: [['Language', 'Hello'], ['English', 'Hello']],
          runtimeOutput: {
            kind: 'region',
            sheetId: 'sheet-1',
            startCellId: 'C9',
            endCellId: 'D14',
            sourceCellId: 'C8',
          },
          dependencySnapshot: {
            cells: [{ sheetId: 'sheet-1', cellId: 'C5' }],
          },
          pendingInvocation: null,
        }),
      });

      const successRun = await ensureRuntimeVirtualFormulaRun({
        sheetDocumentId: 'sheet-doc-queued-external-key',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
        invocationFormula: '=langs(@F10)',
        definitionName: 'LANGS',
        definition: {
          name: 'LANGS',
          sheetId: 'sheet-1',
          cellId: 'F5',
          inputs: [{ sheetId: 'sheet-1', cellId: 'C5' }],
          output: {
            kind: 'region',
            sheetId: 'sheet-1',
            startCellId: 'C9',
            endCellId: 'D14',
          },
        },
        outputKind: 'region',
        outputSourceCellId: 'C8',
        args: ['hello'],
        statusText: 'Waiting for AI response',
      });

      assert.ok(String(successRun.externalKey || '').trim());

      const resumedSuccess = await resumeQueuedExternalRun(
        { externalKey: successRun.externalKey },
        {
          waiting: false,
          ready: true,
        },
      );
      assert.strictEqual(resumedSuccess.status, 'completed');
      assert.deepStrictEqual(resumedSuccess.resultPatch, {
        cells: {
          'sheet-1:F12': 'Language',
          'sheet-1:G12': 'Hello',
          'sheet-1:F13': 'English',
          'sheet-1:G13': 'Hello',
        },
      });

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => null,
      });
    });

    it('marks runtime NEWFORMULA runs as failed when queued AI work fails', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
        ensureRuntimeVirtualFormulaRun,
        failRuntimeVirtualFormulaRun,
        registerVirtualFormulaRuntimeHooks,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});

      const waitingRun = await ensureRuntimeVirtualFormulaRun({
        sheetDocumentId: 'sheet-doc-3',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
        invocationFormula: '=langs(@F10)',
        definitionName: 'LANGS',
        definition: {
          name: 'LANGS',
          sheetId: 'sheet-1',
          cellId: 'F5',
          inputs: [{ sheetId: 'sheet-1', cellId: 'C5' }],
          output: {
            kind: 'region',
            sheetId: 'sheet-1',
            startCellId: 'C9',
            endCellId: 'D14',
          },
        },
        outputKind: 'region',
        outputSourceCellId: 'C8',
        args: ['hello'],
        statusText: 'Waiting for AI response',
      });

      assert.strictEqual(waitingRun.status, 'waiting');

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => ({
          pending: true,
          statusText: 'Waiting for AI response',
          computedValue: '...',
          displayValue: 'Waiting for AI response',
          spillMatrix: [],
          runtimeOutput: {
            kind: 'region',
            sheetId: 'sheet-1',
            startCellId: 'C9',
            endCellId: 'D14',
            sourceCellId: 'C8',
          },
          dependencySnapshot: {
            cells: [{ sheetId: 'sheet-1', cellId: 'C5' }],
          },
          pendingInvocation: {
            definitionName: 'LANGS',
            waitingOn: ['ai.request_chat'],
          },
        }),
      });

      const failedRun = await failRuntimeVirtualFormulaRun(
        {
          sheetDocumentId: 'sheet-doc-3',
          activeSheetId: 'sheet-1',
          sourceCellId: 'F11',
          virtualFormula: {
            definitionName: 'LANGS',
          },
        },
        {
          message: 'Provider timeout',
        },
      );

      assert.strictEqual(failedRun.status, 'failed');
      assert.strictEqual(failedRun.statusText, 'AI request failed');
      assert.strictEqual(failedRun.error, 'Provider timeout');
      const failedSteps = await VirtualFormulaRunSteps.find(
        { runId: failedRun._id },
        { sort: { sequence: 1 } },
      ).fetchAsync();
      assert.deepStrictEqual(
        failedSteps.map((entry) => entry.status),
        ['completed', 'completed', 'failed', 'pending', 'pending'],
      );

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => null,
      });
    });

    it('triggers watcher reruns by superseding the previous active run', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
        VirtualFormulaWatchers,
        ensureRuntimeVirtualFormulaRun,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});
      await VirtualFormulaWatchers.removeAsync({});

      const waitingRun = await ensureRuntimeVirtualFormulaRun({
        sheetDocumentId: 'sheet-doc-4',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
        invocationFormula: '=langs(@F10)',
        definitionName: 'LANGS',
        definition: {
          name: 'LANGS',
          sheetId: 'sheet-1',
          cellId: 'F5',
          inputs: [{ sheetId: 'sheet-1', cellId: 'C5' }],
        },
        outputKind: 'region',
        args: ['hello'],
        statusText: 'Waiting for AI response',
        dependencySnapshot: {
          cells: [{ sheetId: 'sheet-1', cellId: 'F10' }],
          channelLabels: ['support'],
        },
      });

      const watcher = await VirtualFormulaWatchers.findOneAsync({
        sheetDocumentId: 'sheet-doc-4',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
      });

      const triggerResult = await invokeRpc(
        'virtualFormulas.triggerWatcher',
        watcher._id,
        { triggerKind: 'channel-event' },
      );

      assert.strictEqual(triggerResult.run.status, 'waiting');
      assert.strictEqual(triggerResult.run.currentStepId, 'await-external');
      assert.strictEqual(triggerResult.run.triggerKind, 'channel-event');
      assert.notStrictEqual(triggerResult.run._id, waitingRun._id);
      assert.strictEqual(triggerResult.watcher.lastRunId, triggerResult.run._id);
      assert.ok(triggerResult.watcher.lastTriggeredAt);

      const supersededRun = await VirtualFormulaRuns.findByIdAsync(waitingRun._id);
      assert.strictEqual(supersededRun.status, 'superseded');
      assert.strictEqual(supersededRun.supersededByRunId, triggerResult.run._id);
    });

    it('dispatches dependency signals to matching watchers and dedupes by root cell', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
        VirtualFormulaWatchers,
        ensureRuntimeVirtualFormulaRun,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});
      await VirtualFormulaWatchers.removeAsync({});

      const runA = await ensureRuntimeVirtualFormulaRun({
        sheetDocumentId: 'sheet-doc-5',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
        invocationFormula: '=langs(@F10)',
        definitionName: 'LANGS',
        definition: {
          name: 'LANGS',
          sheetId: 'sheet-1',
          cellId: 'F5',
          inputs: [{ sheetId: 'sheet-1', cellId: 'C5' }],
        },
        outputKind: 'region',
        args: ['hello'],
        dependencySnapshot: {
          cells: [{ sheetId: 'sheet-1', cellId: 'F10' }],
          channelLabels: ['support'],
          attachments: [{ sheetId: 'sheet-1', cellId: 'B3' }],
        },
      });

      const runB = await ensureRuntimeVirtualFormulaRun({
        sheetDocumentId: 'sheet-doc-5',
        activeSheetId: 'sheet-1',
        rootCellId: 'F12',
        invocationFormula: '=langs(@F20)',
        definitionName: 'LANGS',
        definition: {
          name: 'LANGS',
          sheetId: 'sheet-1',
          cellId: 'F5',
          inputs: [{ sheetId: 'sheet-1', cellId: 'C5' }],
        },
        outputKind: 'region',
        args: ['world'],
        dependencySnapshot: {
          cells: [{ sheetId: 'sheet-1', cellId: 'F20' }],
          channelLabels: ['ops'],
        },
      });

      const dispatchResult = await invokeRpc(
        'virtualFormulas.dispatchWatcherSignals',
        {
          sheetDocumentId: 'sheet-doc-5',
          triggerKind: 'signal-dispatch',
          signals: [
            { kind: 'cell', sheetId: 'sheet-1', cellId: 'F10' },
            { kind: 'channel', label: 'support' },
            { kind: 'resource', ref: 'attachment:sheet-1:B3' },
          ],
        },
      );

      assert.strictEqual(dispatchResult.triggered.length, 1);
      const newRun = await VirtualFormulaRuns.findByIdAsync(
        dispatchResult.triggered[0].runId,
      );
      assert.strictEqual(newRun.triggerKind, 'signal-dispatch');
      assert.strictEqual(newRun.rootCellId, 'F11');
      assert.strictEqual(newRun.status, 'waiting');
      assert.strictEqual(newRun.currentStepId, 'await-external');

      const supersededRunA = await VirtualFormulaRuns.findByIdAsync(runA._id);
      const untouchedRunB = await VirtualFormulaRuns.findByIdAsync(runB._id);
      assert.strictEqual(supersededRunA.status, 'superseded');
      assert.strictEqual(untouchedRunB.status, 'waiting');
    });

    it('refreshes runtime watcher reruns from the latest invocation context when available', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
        VirtualFormulaWatchers,
        ensureRuntimeVirtualFormulaRun,
        registerVirtualFormulaRuntimeHooks,
      } = await import('../imports/api/virtual-formulas/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});
      await VirtualFormulaWatchers.removeAsync({});

      const waitingRun = await ensureRuntimeVirtualFormulaRun({
        installationId: 'install-1',
        sheetDocumentId: 'sheet-doc-6',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
        invocationFormula: '=langs(@F10)',
        definitionName: 'LANGS',
        definition: {
          name: 'LANGS',
          sheetId: 'sheet-1',
          cellId: 'F5',
          inputs: [{ sheetId: 'sheet-1', cellId: 'C5' }],
        },
        outputKind: 'region',
        args: ['hello'],
        dependencySnapshot: {
          cells: [{ sheetId: 'sheet-1', cellId: 'F10' }],
          channelLabels: ['support'],
        },
      });

      const watcher = await VirtualFormulaWatchers.findOneAsync({
        sheetDocumentId: 'sheet-doc-6',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
      });

      registerVirtualFormulaRuntimeHooks({
        refreshRuntimeInvocation: async () => ({
          pending: true,
          installationId: 'install-1',
          sheetDocumentId: 'sheet-doc-6',
          activeSheetId: 'sheet-1',
          rootCellId: 'F11',
          invocationFormula: '=langs(@F10)',
          definitionName: 'LANGS',
          definition: {
            name: 'LANGS',
            sheetId: 'sheet-1',
            cellId: 'F5',
            inputs: [{ sheetId: 'sheet-1', cellId: 'C5' }],
          },
          outputKind: 'region',
          args: ['world'],
          waitingOn: ['ai.request_chat'],
          statusText: 'Waiting for AI response',
          dependencySnapshot: {
            cells: [{ sheetId: 'sheet-1', cellId: 'F20' }],
            channelLabels: ['ops'],
            attachments: [{ sheetId: 'sheet-1', cellId: 'B3' }],
            namedRefs: ['tone_rules'],
          },
          snapshot: {
            workbookRevision: 'rev-2',
            cells: [{ sheetId: 'sheet-1', cellId: 'F20' }],
            channels: [{ label: 'ops' }],
            resources: [{ kind: 'attachment', sheetId: 'sheet-1', cellId: 'B3' }],
            configurableCells: [],
          },
        }),
      });

      const triggerResult = await invokeRpc(
        'virtualFormulas.triggerWatcher',
        watcher._id,
        { triggerKind: 'channel-event' },
      );

      assert.notStrictEqual(triggerResult.run._id, waitingRun._id);
      assert.deepStrictEqual(triggerResult.run.invocationArgs, ['world']);
      assert.strictEqual(
        triggerResult.run.snapshot.workbookRevision,
        'rev-2',
      );
      assert.strictEqual(triggerResult.run.installationId, 'install-1');

      const updatedWatcher = await VirtualFormulaWatchers.findByIdAsync(watcher._id);
      assert.deepStrictEqual(updatedWatcher.channelLabels, ['ops']);
      assert.deepStrictEqual(updatedWatcher.inputRefs, ['sheet-1:F20']);
      assert.deepStrictEqual(
        updatedWatcher.resourceRefs.sort(),
        ['attachment:sheet-1:B3', 'named:tone_rules'],
      );
      assert.strictEqual(updatedWatcher.installationId, 'install-1');

      registerVirtualFormulaRuntimeHooks({
        refreshRuntimeInvocation: async () => null,
      });
    });

    it('materializes waiting virtual runs with interaction payload into runtime chat requests', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
        registerVirtualFormulaRuntimeHooks,
      } = await import('../imports/api/virtual-formulas/index.js');
      const {
        ActionRequests,
        ActionResponses,
        ActionDeliveries,
      } = await import('../imports/api/actions/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});
      await ActionRequests.removeAsync({});
      await ActionResponses.removeAsync({});
      await ActionDeliveries.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Runtime Review Formula' },
          definition: {
            name: 'Runtime Review Formula',
            executionGraph: {
              version: 1,
              nodes: [
                {
                  id: 'eval-output-source',
                  kind: 'eval-cell',
                  label: 'Evaluate source',
                  config: { sheetId: 'sheet-1', cellId: 'C8' },
                },
                {
                  id: 'await-external',
                  kind: 'await-external',
                  label: 'Await review',
                  dependsOn: ['eval-output-source'],
                },
                {
                  id: 'finalize',
                  kind: 'finalize',
                  label: 'Finalize',
                  dependsOn: ['await-external'],
                },
              ],
            },
          },
        },
      });

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async (input) => {
          const prompt =
            Array.isArray(input && input.invocationArgs) &&
            String(input.invocationArgs[0] || '').trim()
              ? String(input.invocationArgs[0] || '').trim()
              : 'hello world';
          return {
            pending: true,
            statusText: 'Waiting for review',
            computedValue: '...',
            displayValue: 'Waiting for review',
            pendingInvocation: {
              kind: 'runtime-interaction',
              definitionName: 'Runtime Review Formula',
              statusText: 'Waiting for review',
              interaction: {
                sourceKind: 'runtime-step',
                slots: [
                  {
                    id: 'arg:0',
                    label: 'Prompt',
                    baseValue: prompt,
                    effectiveValue: prompt,
                  },
                ],
                preview: {
                  kind: 'text',
                  value: 'Draft preview',
                  rawValue: 'Draft preview',
                  displayValue: 'Draft preview',
                  pending: false,
                },
              },
            },
          };
        },
      });

      const run = await invokeRpc('virtualFormulas.createRun', {
        definitionId: definition.definition.id,
        sheetDocumentId: 'sheet-doc-runtime-chat',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
      });
      await invokeRpc('virtualFormulas.planRun', run._id);
      await invokeRpc('virtualFormulas.processRunStep', run._id, 'eval-output-source');
      await invokeRpc('virtualFormulas.processRunStep', run._id, 'await-external');

      const requests = await invokeRpc('actions.listPending', {
        actorId: 'local-user',
        sheetDocumentId: 'sheet-doc-runtime-chat',
      });
      assert.strictEqual(requests.length, 1);
      assert.strictEqual(requests[0].kind, 'runtime-interaction');
      assert.strictEqual(requests[0].payload.interaction.control.runId, run._id);
      assert.ok(
        requests[0].payload.interaction.chat[0].text.includes('Review this runtime step first.'),
      );

      const afterMessage = await invokeRpc('actions.respond', {
        requestId: requests[0]._id,
        actorId: 'local-user',
        decision: 'message',
        message: 'Prompt: hello from runtime review',
        channel: 'desktop',
      });

      assert.strictEqual(
        afterMessage.payload.interaction.slots[0].effectiveValue,
        'hello from runtime review',
      );

      const updatedWaitStep = await VirtualFormulaRunSteps.findOneAsync({
        runId: run._id,
        stepId: 'await-external',
      });
      assert.strictEqual(
        updatedWaitStep.output.pendingInvocation.interaction.slots[0].effectiveValue,
        'hello from runtime review',
      );

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => null,
      });
    });

    it('lists a unified interaction thread across runtime reruns', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
        registerVirtualFormulaRuntimeHooks,
      } = await import('../imports/api/virtual-formulas/index.js');
      const {
        ActionRequests,
        ActionResponses,
        ActionDeliveries,
        ActionRequestMessages,
      } = await import('../imports/api/actions/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});
      await ActionRequests.removeAsync({});
      await ActionResponses.removeAsync({});
      await ActionDeliveries.removeAsync({});
      await ActionRequestMessages.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Runtime Review Thread' },
          definition: {
            name: 'Runtime Review Thread',
            executionGraph: {
              version: 1,
              nodes: [
                {
                  id: 'eval-output-source',
                  kind: 'eval-cell',
                  label: 'Evaluate source',
                  config: { sheetId: 'sheet-1', cellId: 'C8' },
                },
                {
                  id: 'await-external',
                  kind: 'await-external',
                  label: 'Await review',
                  dependsOn: ['eval-output-source'],
                },
                {
                  id: 'finalize',
                  kind: 'finalize',
                  label: 'Finalize',
                  dependsOn: ['await-external'],
                },
              ],
            },
          },
        },
      });

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async (input) => {
          const prompt =
            Array.isArray(input && input.invocationArgs) &&
            String(input.invocationArgs[0] || '').trim()
              ? String(input.invocationArgs[0] || '').trim()
              : 'first draft';
          return {
            pending: true,
            statusText: 'Waiting for review',
            computedValue: '...',
            displayValue: 'Waiting for review',
            pendingInvocation: {
              kind: 'runtime-interaction',
              definitionName: 'Runtime Review Thread',
              statusText: 'Waiting for review',
              interaction: {
                sourceKind: 'runtime-step',
                slots: [
                  {
                    id: 'arg:0',
                    label: 'Prompt',
                    baseValue: prompt,
                    effectiveValue: prompt,
                  },
                ],
                preview: {
                  kind: 'text',
                  value: `Need review: ${prompt}`,
                  rawValue: `Need review: ${prompt}`,
                  displayValue: `Need review: ${prompt}`,
                  pending: false,
                },
              },
            },
          };
        },
      });

      const run = await invokeRpc('virtualFormulas.createRun', {
        definitionId: definition.definition.id,
        sheetDocumentId: 'sheet-doc-runtime-thread',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
      });
      await invokeRpc('virtualFormulas.planRun', run._id);
      await invokeRpc('virtualFormulas.processRunStep', run._id, 'eval-output-source');
      await invokeRpc('virtualFormulas.processRunStep', run._id, 'await-external');

      const requests = await invokeRpc('actions.listPending', {
        actorId: 'local-user',
        sheetDocumentId: 'sheet-doc-runtime-thread',
      });
      assert.strictEqual(requests.length, 1);

      const initialMessages = await invokeRpc('actions.listMessages', {
        requestId: requests[0]._id,
        actorId: 'local-user',
      });
      assert.strictEqual(initialMessages.length, 1);
      assert.strictEqual(initialMessages[0].role, 'assistant');
      assert.ok(initialMessages[0].text.includes('Review this runtime step first.'));

      const rerunRequest = await invokeRpc('actions.respond', {
        requestId: requests[0]._id,
        actorId: 'local-user',
        decision: 'message',
        message: 'Prompt: hello from runtime review',
        channel: 'desktop',
      });

      assert.notStrictEqual(rerunRequest._id, requests[0]._id);
      assert.strictEqual(rerunRequest.requestKey, requests[0].requestKey);

      const rerunMessages = await invokeRpc('actions.listMessages', {
        requestId: rerunRequest._id,
        actorId: 'local-user',
      });
      assert.deepStrictEqual(
        rerunMessages.map((item) => item.role),
        ['assistant', 'user', 'assistant'],
      );
      assert.ok(rerunMessages[1].text.includes('hello from runtime review'));
      assert.ok(rerunMessages[2].text.includes('Say proceed when ready.'));

      const sameThreadByKey = await invokeRpc('actions.listMessages', {
        requestKey: rerunRequest.requestKey,
        actorId: 'local-user',
      });
      assert.strictEqual(sameThreadByKey.length, rerunMessages.length);
      assert.deepStrictEqual(
        sameThreadByKey.map((item) => item.externalId),
        rerunMessages.map((item) => item.externalId),
      );

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => null,
      });
    });

    it('confirms runtime interaction requests by resuming the waiting virtual run', async function () {
      const {
        VirtualFormulaDefinitions,
        VirtualFormulaRuns,
        VirtualFormulaRunSteps,
        registerVirtualFormulaRuntimeHooks,
      } = await import('../imports/api/virtual-formulas/index.js');
      const {
        ActionRequests,
        ActionResponses,
        ActionDeliveries,
      } = await import('../imports/api/actions/index.js');

      await VirtualFormulaDefinitions.removeAsync({});
      await VirtualFormulaRuns.removeAsync({});
      await VirtualFormulaRunSteps.removeAsync({});
      await ActionRequests.removeAsync({});
      await ActionResponses.removeAsync({});
      await ActionDeliveries.removeAsync({});

      const definition = await invokeRpc('virtualFormulas.saveDefinition', {
        package: {
          manifest: { title: 'Runtime Review Confirm' },
          definition: {
            name: 'Runtime Review Confirm',
            executionGraph: {
              version: 1,
              nodes: [
                {
                  id: 'eval-output-source',
                  kind: 'eval-cell',
                  label: 'Evaluate source',
                  config: { sheetId: 'sheet-1', cellId: 'C8' },
                },
                {
                  id: 'await-external',
                  kind: 'await-external',
                  label: 'Await review',
                  dependsOn: ['eval-output-source'],
                },
                {
                  id: 'finalize',
                  kind: 'finalize',
                  label: 'Finalize',
                  dependsOn: ['await-external'],
                },
              ],
            },
          },
        },
      });

      let evaluationCount = 0;
      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => {
          evaluationCount += 1;
          if (evaluationCount === 1) {
            return {
              pending: true,
              statusText: 'Waiting for review',
              computedValue: '...',
              displayValue: 'Waiting for review',
              pendingInvocation: {
                kind: 'runtime-interaction',
                definitionName: 'Runtime Review Confirm',
                statusText: 'Waiting for review',
                interaction: {
                  sourceKind: 'runtime-step',
                  slots: [
                    {
                      id: 'arg:0',
                      label: 'Prompt',
                      baseValue: 'first draft',
                      effectiveValue: 'first draft',
                    },
                  ],
                  preview: {
                    kind: 'text',
                    value: 'Need approval',
                    rawValue: 'Need approval',
                    displayValue: 'Need approval',
                    pending: false,
                  },
                },
              },
            };
          }
          return {
            pending: false,
            statusText: 'Completed',
            computedValue: 'done',
            displayValue: 'done',
            pendingInvocation: null,
          };
        },
      });

      const run = await invokeRpc('virtualFormulas.createRun', {
        definitionId: definition.definition.id,
        sheetDocumentId: 'sheet-doc-runtime-confirm',
        activeSheetId: 'sheet-1',
        rootCellId: 'F11',
      });
      await invokeRpc('virtualFormulas.planRun', run._id);
      await invokeRpc('virtualFormulas.processRunStep', run._id, 'eval-output-source');
      await invokeRpc('virtualFormulas.processRunStep', run._id, 'await-external');

      const requests = await invokeRpc('actions.listPending', {
        actorId: 'local-user',
        sheetDocumentId: 'sheet-doc-runtime-confirm',
      });
      assert.strictEqual(requests.length, 1);

      const resolved = await invokeRpc('actions.respond', {
        requestId: requests[0]._id,
        actorId: 'local-user',
        decision: 'confirm',
        channel: 'desktop',
      });

      assert.strictEqual(resolved.status, 'confirmed');
      const completedRun = await VirtualFormulaRuns.findByIdAsync(run._id);
      assert.strictEqual(completedRun.status, 'completed');

      const waitStep = await VirtualFormulaRunSteps.findOneAsync({
        runId: run._id,
        stepId: 'await-external',
      });
      assert.strictEqual(
        waitStep.output.interactionResolution.decision,
        'confirm',
      );

      registerVirtualFormulaRuntimeHooks({
        evaluateRuntimeCell: async () => null,
      });
    });

    it('builds a topological evaluation plan for same-sheet dependencies', async function () {
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');

      const cells = {
        A1: 'seed',
        B1: '=A1',
        C1: '=B1',
        D1: '=C1',
      };
      const storageService = {
        getCellValue(sheetId, cellId) {
          return cells[cellId] || '';
        },
        getCellState() {
          return 'resolved';
        },
        resolveNamedCell() {
          return null;
        },
      };
      const formulaEngine = new FormulaEngine(
        storageService,
        {},
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        ['A1', 'B1', 'C1', 'D1'],
      );

      const plan = formulaEngine.buildEvaluationPlan('sheet-1');

      assert.deepStrictEqual(plan, ['A1', 'B1', 'C1', 'D1']);
    });

    it('falls back safely when dependency cycles exist', async function () {
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');

      const cells = {
        A1: '=B1',
        B1: '=A1',
        C1: '=B1',
      };
      const storageService = {
        getCellValue(sheetId, cellId) {
          return cells[cellId] || '';
        },
        getCellState() {
          return 'resolved';
        },
        resolveNamedCell() {
          return null;
        },
      };
      const formulaEngine = new FormulaEngine(
        storageService,
        {},
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        ['A1', 'B1', 'C1'],
      );

      const plan = formulaEngine.buildEvaluationPlan('sheet-1');

      assert.strictEqual(plan.length, 3);
      assert.deepStrictEqual([...plan].sort(), ['A1', 'B1', 'C1']);
      assert.strictEqual(plan[2], 'C1');
    });

    it('evaluates registered spreadsheet formulas from file-based modules', async function () {
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');
      const { setCachedTextEmbedding } =
        await import('../imports/engine/vector-search.js');

      const cells = {
        A1: '10',
        A2: '20',
        A3: '30',
        B1: '=SUM(A1:A3)',
        B2: '=AVERAGE(A1:A3)',
        B3: '=IF(A1>5, "yes", "no")',
        C1: 'Basic',
        C2: 'Pro',
        D1: '9',
        D2: '19',
        E1: '=VLOOKUP("Pro", C1:D2, 2)',
        E4: '=VECSEARCH(C1:D2, "pro plan")',
        E2: '=COUNT(A1:A3)',
        E3: '=COUNTA(A1:A3)',
        F1: '=LEN("hello")',
        F2: '=SUMIF(A1:A3, ">15")',
        F3: '=INDEX(C1:D2, 2, 2)',
        G1: '=XLOOKUP("Pro", C1:C2, D1:D2, "missing")',
        H1: '=COUNTIF(A1:A3, ">15")',
        H2: '=TRIM("  hello   world  ")',
        H3: '=DATEDIF("2024-01-01", "2024-01-11", "D")',
        I1: '=FILTER(C1:D2, C1:C2, "Pro")',
        I2: '=TODAY()',
        I3: '=VECLOOKUPS(C1:D2, "professional", 2, 2)',
      };
      const storageService = {
        caches: {},
        getCellValue(sheetId, cellId) {
          return cells[cellId] || '';
        },
        getCellState() {
          return 'resolved';
        },
        getGeneratedCellSource() {
          return '';
        },
        getCacheValue(key) {
          return this.caches[key];
        },
        setCacheValue(key, value) {
          this.caches[key] = value;
        },
        resolveNamedCell() {
          return null;
        },
      };
      const formulaEngine = new FormulaEngine(
        storageService,
        {},
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        Object.keys(cells),
      );
      setCachedTextEmbedding(storageService, 'pro plan', 'query', [1, 0]);
      setCachedTextEmbedding(storageService, 'professional', 'query', [1, 0]);
      setCachedTextEmbedding(storageService, 'Basic', 'passage', [0, 1]);
      setCachedTextEmbedding(storageService, 'Pro', 'passage', [1, 0]);
      setCachedTextEmbedding(storageService, '9', 'passage', [0.2, 0.1]);
      setCachedTextEmbedding(storageService, '19', 'passage', [0.9, 0.05]);

      assert.strictEqual(formulaEngine.evaluateCell('sheet-1', 'B1', {}), 60);
      assert.strictEqual(formulaEngine.evaluateCell('sheet-1', 'B2', {}), 20);
      assert.strictEqual(
        formulaEngine.evaluateCell('sheet-1', 'B3', {}),
        'yes',
      );
      assert.strictEqual(formulaEngine.evaluateCell('sheet-1', 'E1', {}), '19');
      assert.strictEqual(formulaEngine.evaluateCell('sheet-1', 'E4', {}), 'Pro');
      assert.strictEqual(formulaEngine.evaluateCell('sheet-1', 'E2', {}), 3);
      assert.strictEqual(formulaEngine.evaluateCell('sheet-1', 'E3', {}), 3);
      assert.strictEqual(formulaEngine.evaluateCell('sheet-1', 'F1', {}), 5);
      assert.strictEqual(formulaEngine.evaluateCell('sheet-1', 'F2', {}), 50);
      assert.strictEqual(formulaEngine.evaluateCell('sheet-1', 'F3', {}), '19');
      assert.strictEqual(formulaEngine.evaluateCell('sheet-1', 'G1', {}), '19');
      assert.strictEqual(formulaEngine.evaluateCell('sheet-1', 'H1', {}), 2);
      assert.strictEqual(
        formulaEngine.evaluateCell('sheet-1', 'H2', {}),
        'hello world',
      );
      assert.strictEqual(formulaEngine.evaluateCell('sheet-1', 'H3', {}), 10);
      assert.strictEqual(
        formulaEngine.evaluateCell('sheet-1', 'I1', {}),
        'Pro,19',
      );
      assert.strictEqual(formulaEngine.evaluateCell('sheet-1', 'I3', {}), 19);
      assert.match(
        String(formulaEngine.evaluateCell('sheet-1', 'I2', {})),
        /^\d{4}-\d{2}-\d{2}$/,
      );

      cells.G2 = '=SUM(@A1:A3)';
      assert.strictEqual(formulaEngine.evaluateCell('sheet-1', 'G2', {}), 60);
    });

    it('evaluates FILE, PDF and DOCX formulas to attachment values', async function () {
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');

      const cells = {
        A1: 'Hello World',
        A2: '# Report\n\n- item 1',
        B1: '=FILE("report.txt", A1)',
        B2: '=FILE("report.pdf", A1, "PDF")',
        B3: '=FILE("doc.docx", A2, "DOCX_MD")',
        C1: '=PDF("invoice.pdf", A1)',
        C2: '=DOCX("summary.docx", A2)',
        C3: '=PDF("summary.pdf", A2)',
        C5: '=PDF(A1)',
        D1: '=FILE("", A1)',
      };
      const storageService = {
        getCellValue(sheetId, cellId) {
          return cells[cellId] || '';
        },
        getCellState() {
          return 'resolved';
        },
        resolveNamedCell() {
          return null;
        },
      };
      const formulaEngine = new FormulaEngine(
        storageService,
        {},
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        Object.keys(cells),
      );

      const fileResult = formulaEngine.evaluateCell('sheet-1', 'B1', {});
      assert.ok(isTestAttachmentSource(fileResult), 'FILE result should be an attachment');
      const fileData = parseTestAttachmentSource(fileResult);
      assert.strictEqual(fileData.name, 'report.txt');
      assert.strictEqual(fileData.content, 'Hello World');
      assert.strictEqual(fileData.generated, true);

      const filePdfResult = formulaEngine.evaluateCell('sheet-1', 'B2', {});
      const filePdfData = parseTestAttachmentSource(filePdfResult);
      assert.strictEqual(filePdfData.name, 'report.pdf');
      assert.strictEqual(filePdfData.type, 'application/pdf');
      assert.strictEqual(filePdfData.encoding, 'base64');
      assert.ok(
        String(filePdfData.content || '').startsWith('JVBER'),
        'FILE(..., \"PDF\") should contain a real PDF payload',
      );
      assert.strictEqual(filePdfData.generatedAs, 'PDF');

      const fileDocxResult = formulaEngine.evaluateCell('sheet-1', 'B3', {});
      const fileDocxData = parseTestAttachmentSource(fileDocxResult);
      assert.strictEqual(fileDocxData.name, 'doc.docx');
      assert.strictEqual(
        fileDocxData.type,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      );
      assert.strictEqual(fileDocxData.generatedAs, 'DOCX_MD');

      const pdfResult = formulaEngine.evaluateCell('sheet-1', 'C1', {});
      const pdfData = parseTestAttachmentSource(pdfResult);
      assert.strictEqual(pdfData.name, 'invoice.pdf');
      assert.strictEqual(pdfData.type, 'application/pdf');
      assert.strictEqual(pdfData.encoding, 'base64');
      assert.ok(
        String(pdfData.content || '').startsWith('JVBER'),
        'PDF() should contain a real PDF payload',
      );
      assert.match(
        Buffer.from(String(pdfData.content || ''), 'base64').toString('utf8'),
        /Hello World/,
      );
      assert.strictEqual(pdfData.generatedAs, 'PDF');

      const multilinePdfResult = formulaEngine.evaluateCell('sheet-1', 'C3', {});
      const multilinePdfData = parseTestAttachmentSource(multilinePdfResult);
      assert.match(
        Buffer.from(String(multilinePdfData.content || ''), 'base64').toString(
          'utf8',
        ),
        /item 1/,
      );

      cells.C4 = '=PDF("markdown.pdf", "# Title\\n\\n- one\\n- **two**\\n[doc](https://example.com)")';
      const markdownPdfResult = formulaEngine.evaluateCell('sheet-1', 'C4', {});
      const markdownPdfData = parseTestAttachmentSource(markdownPdfResult);
      const markdownPdfText = Buffer.from(
        String(markdownPdfData.content || ''),
        'base64',
      ).toString('utf8');
      assert.doesNotMatch(markdownPdfText, /# Title/);
      assert.match(markdownPdfText, /\(Title\) Tj/);
      assert.match(markdownPdfText, /\(\* one\) Tj/);
      assert.match(markdownPdfText, /\(\* two\) Tj/);
      assert.match(markdownPdfText, /\(doc \(https:\/\/example\.com\)\) Tj/);
      assert.strictEqual(pdfData.content, 'Hello World');

      const shorthandPdfResult = formulaEngine.evaluateCell('sheet-1', 'C5', {});
      const shorthandPdfData = parseTestAttachmentSource(shorthandPdfResult);
      assert.strictEqual(shorthandPdfData.type, 'application/pdf');
      assert.strictEqual(shorthandPdfData.generatedAs, 'PDF');
      assert.strictEqual(shorthandPdfData.content, 'Hello World');
      assert.strictEqual(shorthandPdfData.name, 'Hello World.pdf');

      const docxResult = formulaEngine.evaluateCell('sheet-1', 'C2', {});
      const docxData = parseTestAttachmentSource(docxResult);
      assert.strictEqual(docxData.name, 'summary.docx');
      assert.strictEqual(
        docxData.type,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      );

      assert.strictEqual(
        formulaEngine.evaluateCell('sheet-1', 'D1', {}),
        '',
        'FILE with empty name should return empty string',
      );
    });

    it('wraps PDF text within page margins and splits long output across pages', async function () {
      const { buildSimplePdfBase64 } = await import('../imports/engine/pdf-utils.js');

      const longToken = 'W'.repeat(180);
      const wrappedPdfText = Buffer.from(
        buildSimplePdfBase64(longToken),
        'base64',
      ).toString('utf8');
      assert.match(wrappedPdfText, /64 728 Td/);
      assert.ok(
        (wrappedPdfText.match(/\) Tj/g) || []).length >= 2,
        'long unbroken text should be wrapped into multiple draw operations',
      );
      assert.doesNotMatch(
        wrappedPdfText,
        new RegExp('\\(' + longToken + '\\) Tj'),
      );

      const manyLines = Array.from({ length: 120 }, function (_value, index) {
        return 'Line ' + String(index + 1);
      }).join('\n');
      const pagedPdfText = Buffer.from(
        buildSimplePdfBase64(manyLines),
        'base64',
      ).toString('utf8');
      const pageCountMatch = pagedPdfText.match(/\/Count\s+(\d+)/);
      assert.ok(pageCountMatch, 'multi-page PDF should include a page count');
      assert.ok(
        Number(pageCountMatch[1]) >= 2,
        'long output should span multiple PDF pages',
      );
    });

    it('collects dependency references for all AI formula shapes', async function () {
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');

      const cells = {
        A1: 'sum @B1',
        A2: 'items from @B2',
        A3: 'table from @B3;2;2',
        A4: '=askAI("explain @B4")',
        A5: '=listAI("ideas from @B5", 3)',
        B1: '11',
        B2: '12',
        B3: '13',
        B4: '14',
        B5: '15',
      };
      const storageService = {
        getCellValue(sheetId, cellId) {
          return cells[cellId] || '';
        },
        getCellMeta(sheetId, cellId) {
          if (cellId === 'A1') return { ai: { resultMode: 'value' } };
          if (cellId === 'A2') return { ai: { resultMode: 'list' } };
          if (cellId === 'A3') return { ai: { resultMode: 'table' } };
          return null;
        },
        getCellState() {
          return 'resolved';
        },
        resolveNamedCell() {
          return null;
        },
      };
      const formulaEngine = new FormulaEngine(
        storageService,
        {},
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        Object.keys(cells),
      );

      const a1Deps = formulaEngine.collectCellDependencies('sheet-1', 'A1');
      const a2Deps = formulaEngine.collectCellDependencies('sheet-1', 'A2');
      const a3Deps = formulaEngine.collectCellDependencies('sheet-1', 'A3');
      const a4Deps = formulaEngine.collectCellDependencies('sheet-1', 'A4');
      const a5Deps = formulaEngine.collectCellDependencies('sheet-1', 'A5');

      assert.ok(
        a1Deps.some(
          (item) => item.sheetId === 'sheet-1' && item.cellId === 'B1',
        ),
      );
      assert.ok(
        a2Deps.some(
          (item) => item.sheetId === 'sheet-1' && item.cellId === 'B2',
        ),
      );
      assert.ok(
        a3Deps.some(
          (item) => item.sheetId === 'sheet-1' && item.cellId === 'B3',
        ),
      );
      assert.ok(
        a4Deps.some(
          (item) => item.sheetId === 'sheet-1' && item.cellId === 'B4',
        ),
      );
      assert.ok(
        a5Deps.some(
          (item) => item.sheetId === 'sheet-1' && item.cellId === 'B5',
        ),
      );
    });

    it('exposes tableAI in formula context', async function () {
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');

      const cells = {
        A1: '=tableAI("ops triage", 3, 3)',
      };
      const calls = [];
      const storageService = {
        getCellValue(sheetId, cellId) {
          return cells[cellId] || '';
        },
        getCellState() {
          return 'resolved';
        },
        getCellFormat() {
          return 'text';
        },
        getCellMeta() {
          return null;
        },
        resolveNamedCell() {
          return null;
        },
        listGeneratedCellsBySource() {
          return [];
        },
      };
      const formulaEngine = new FormulaEngine(
        storageService,
        {
          askTable(prompt, cols, rows) {
            calls.push([prompt, cols, rows]);
            return [['Owner', 'Priority', 'Next action']];
          },
        },
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        Object.keys(cells),
      );
      const runtimeMeta = {};

      assert.strictEqual(
        formulaEngine.evaluateCell('sheet-1', 'A1', {}, { runtimeMeta }),
        '...',
      );
      assert.deepStrictEqual(calls, [['ops triage', 3, 3]]);
      assert.deepStrictEqual(runtimeMeta.spillMatrix, [
        ['Owner', 'Priority', 'Next action'],
      ]);
    });

    it('stores empty mention params as empty values and exposes display placeholders', async function () {
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');

      const cells = {
        A1: '',
        B1: 'summarize @A1 and @name',
        B2: 'ideas from @A1 and @name',
        B3: 'compare @A1 and @name;2;2',
        B4: '=SUM(@A1, 1)',
      };
      const storageService = {
        getCellValue(sheetId, cellId) {
          return cells[cellId] || '';
        },
        getCellState() {
          return 'resolved';
        },
        getCellDisplayValue() {
          return '';
        },
        getCellMeta(sheetId, cellId) {
          if (cellId === 'B1') return { ai: { resultMode: 'value' } };
          if (cellId === 'B2') return { ai: { resultMode: 'list' } };
          if (cellId === 'B3') return { ai: { resultMode: 'table' } };
          return null;
        },
        resolveNamedCell(name) {
          if (name === 'name') return { sheetId: 'sheet-1', cellId: 'A1' };
          return null;
        },
      };
      const formulaEngine = new FormulaEngine(
        storageService,
        {},
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        Object.keys(cells),
      );

      const b1Meta = {};
      const b2Meta = {};
      const b3Meta = {};
      const b4Meta = {};

      assert.strictEqual(
        formulaEngine.evaluateCell(
          'sheet-1',
          'B1',
          {},
          { runtimeMeta: b1Meta },
        ),
        '',
      );
      assert.strictEqual(b1Meta.displayValue, 'Params: @A1, @name are empty');
      assert.strictEqual(
        formulaEngine.evaluateCell(
          'sheet-1',
          'B2',
          {},
          { runtimeMeta: b2Meta },
        ),
        '',
      );
      assert.strictEqual(b2Meta.displayValue, 'Params: @A1, @name are empty');
      assert.strictEqual(
        formulaEngine.evaluateCell(
          'sheet-1',
          'B3',
          {},
          { runtimeMeta: b3Meta },
        ),
        '',
      );
      assert.strictEqual(b3Meta.displayValue, 'Params: @A1, @name are empty');
      assert.strictEqual(
        formulaEngine.evaluateCell(
          'sheet-1',
          'B4',
          {},
          { runtimeMeta: b4Meta },
        ),
        1,
      );
      assert.strictEqual(b4Meta.displayValue, undefined);
    });
    it('accepts an optional question marker after formula prompts', async function () {
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');

      const cells = {
        A1: '5',
        B1: '=? @A1 + 2',
      };
      const storageService = {
        getCellValue(sheetId, cellId) {
          return cells[cellId] || '';
        },
        getCellState() {
          return 'resolved';
        },
        getCellDisplayValue() {
          return '';
        },
        resolveNamedCell() {
          return null;
        },
      };
      const formulaEngine = new FormulaEngine(
        storageService,
        {},
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        Object.keys(cells),
      );

      assert.strictEqual(formulaEngine.evaluateCell('sheet-1', 'B1', {}), 7);
      assert.deepStrictEqual(
        formulaEngine.parseListShortcutSpec('? brainstorm @A1'),
        {
          prompt: 'brainstorm @A1',
          includeAttachments: false,
          days: 1,
          placeholder: '',
        },
      );
      assert.deepStrictEqual(
        formulaEngine.parseTablePromptSpec('? compare @A1;3;3'),
        {
          prompt: 'compare @A1',
          cols: 3,
          rows: 3,
          placeholder: '',
        },
      );
    });

    it('supports display placeholders for empty formula values', async function () {
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');

      const cells = {
        A1: '',
        B1: 'summarize @A1:[Waiting for input]',
        B2: '=TRIM(A1):[Nothing yet]',
      };
      const storageService = {
        getCellValue(sheetId, cellId) {
          return cells[cellId] || '';
        },
        getCellState() {
          return 'resolved';
        },
        getCellDisplayValue() {
          return '';
        },
        getCellMeta(sheetId, cellId) {
          if (cellId === 'B1') return { ai: { resultMode: 'value' } };
          return null;
        },
        resolveNamedCell() {
          return null;
        },
      };
      const formulaEngine = new FormulaEngine(
        storageService,
        {},
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        Object.keys(cells),
      );

      const askMeta = {};
      const eqMeta = {};
      assert.strictEqual(
        formulaEngine.evaluateCell(
          'sheet-1',
          'B1',
          {},
          { runtimeMeta: askMeta },
        ),
        '',
      );
      assert.strictEqual(askMeta.displayValue, 'Waiting for input');
      assert.strictEqual(
        formulaEngine.evaluateCell(
          'sheet-1',
          'B2',
          {},
          { runtimeMeta: eqMeta },
        ),
        '',
      );
      assert.strictEqual(eqMeta.displayValue, undefined);
    });

    it('highlights only empty cells referenced by mention-style formulas', async function () {
      const { shouldHighlightEmptyMentionedCell } =
        await import('../imports/ui/metacell/runtime/cell-render-model.js');

      const app = {
        storage: {
          getDependencyGraph() {
            return {
              dependentsByCell: {
                'sheet-1:A1': ['sheet-1:B1'],
                'sheet-1:C5': ['sheet-1:D4'],
              },
            };
          },
          getCellValue(sheetId, cellId) {
            if (sheetId === 'sheet-1' && cellId === 'B1') return '=SUM(@A1, 1)';
            if (sheetId === 'sheet-1' && cellId === 'D4')
              return '# top 5 countries by gdp';
            return '';
          },
        },
      };

      assert.strictEqual(
        shouldHighlightEmptyMentionedCell(app, 'sheet-1', 'A1', ''),
        true,
      );
      assert.strictEqual(
        shouldHighlightEmptyMentionedCell(app, 'sheet-1', 'C5', ''),
        false,
      );
    });

    it('keeps attachment formulas visible in formula view', async function () {
      const { shouldShowRawFormulaInFormulaView } =
        await import('../imports/ui/metacell/runtime/cell-render-model.js');

      assert.strictEqual(
        shouldShowRawFormulaInFormulaView('=IMAGE(@A1)', true),
        true,
      );
      assert.strictEqual(
        shouldShowRawFormulaInFormulaView(' = video(@A1, @B1, 6)', true),
        true,
      );
      assert.strictEqual(
        shouldShowRawFormulaInFormulaView('=PDF("report.pdf", A1)', true),
        true,
      );
      assert.strictEqual(
        shouldShowRawFormulaInFormulaView('=FILE("report.txt", A1)', true),
        true,
      );
      assert.strictEqual(
        shouldShowRawFormulaInFormulaView('=DRIVE_FILE(@D24)', true),
        true,
      );
      assert.strictEqual(
        shouldShowRawFormulaInFormulaView('=GOOGLE_DRIVE_FILE("file-123")', true),
        true,
      );
      assert.strictEqual(
        shouldShowRawFormulaInFormulaView('=DOCX("report.docx", A1)', true),
        false,
      );
      assert.strictEqual(
        shouldShowRawFormulaInFormulaView('=IMAGE(@A1)', false),
        false,
      );
    });

    it('treats unresolved DRIVE_FILE formulas as attachment previews', async function () {
      const { resolveCellAttachment } =
        await import('../imports/ui/metacell/runtime/attachment-cell-facade.js');

      const app = {
        activeSheetId: 'sheet-1',
        storage: {
          getCellValue(sheetId, cellId) {
            if (sheetId === 'sheet-1' && cellId === 'A1') {
              return '=DRIVE_FILE(@D24)';
            }
            return '';
          },
          getCellComputedValue() {
            return '';
          },
          getCellDisplayValue() {
            return '';
          },
        },
        parseAttachmentSource(value) {
          return parseAttachmentSourceValue(value);
        },
        runWithAISuppressed(fn) {
          return fn();
        },
        formulaEngine: {
          evaluateCell() {
            return '';
          },
        },
      };

      assert.deepStrictEqual(resolveCellAttachment(app, 'sheet-1', 'A1'), {
        name: 'Attached file',
        type: 'application/octet-stream',
        generated: true,
        sourceConnectorId: 'google-drive',
        content: '',
        encoding: 'utf8',
      });
    });

    it('persists display placeholders separately from computed values', async function () {
      const { WorkbookStorageAdapter } =
        await import('../imports/engine/workbook-storage-adapter.js');

      const storage = new WorkbookStorageAdapter({
        sheets: {
          'sheet-1': {
            cells: {
              B1: {
                source: 'summarize @A1',
                sourceType: 'formula',
                value: '',
                state: 'resolved',
                meta: { ai: { resultMode: 'value' } },
              },
            },
          },
        },
      });

      storage.setComputedCellValue('sheet-1', 'B1', '', 'resolved', '', {
        displayValue: 'Params: @A1 are empty',
      });

      assert.strictEqual(storage.getCellComputedValue('sheet-1', 'B1'), '');
      assert.strictEqual(
        storage.getCellDisplayValue('sheet-1', 'B1'),
        'Params: @A1 are empty',
      );
    });

    it('expands quoted mentions inside question-mark prompt formulas', async function () {
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');

      const cells = {
        B2: 'hello',
        C1: '? "@B2" in russian',
      };
      const storageService = {
        getCellValue(sheetId, cellId) {
          return cells[cellId] || '';
        },
        getCellMeta(sheetId, cellId) {
          if (cellId === 'C1') return { ai: { resultMode: 'value' } };
          return null;
        },
        getCellState() {
          return 'resolved';
        },
        getCellDisplayValue() {
          return '';
        },
        resolveNamedCell() {
          return null;
        },
      };
      const formulaEngine = new FormulaEngine(
        storageService,
        {
          ask(userPrompt) {
            return userPrompt;
          },
        },
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        Object.keys(cells),
      );

      assert.strictEqual(
        formulaEngine.evaluateCell('sheet-1', 'C1', {}),
        '? "hello" in russian',
      );
    });

    it('records chained AI prompt dependencies even when upstream AI cells are pending', async function () {
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');

      const cells = {
        A1: '2',
        B1: "'шутка на тему @A1",
        C3: "'какого типа шутка @B1",
        B4: "'еще такого плана: @C3",
      };
      const states = {
        A1: 'resolved',
        B1: 'pending',
        C3: 'stale',
        B4: 'stale',
      };
      const storageService = {
        getCellValue(sheetId, cellId) {
          return cells[cellId] || '';
        },
        getCellState(sheetId, cellId) {
          return states[cellId] || '';
        },
        getCellDisplayValue() {
          return '';
        },
        resolveNamedCell() {
          return null;
        },
      };
      const createCollector = () => {
        const cells = [];
        return {
          addCell(sheetId, cellId) {
            cells.push({
              sheetId: String(sheetId || ''),
              cellId: String(cellId || '').toUpperCase(),
            });
          },
          addNamedRef() {},
          addChannel() {},
          addAttachment() {},
          snapshot() {
            return { cells };
          },
        };
      };
      const formulaEngine = new FormulaEngine(
        storageService,
        {
          ask() {
            throw new Error('unexpected ask');
          },
        },
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        Object.keys(cells),
      );

      const c3Collector = createCollector();
      const c3Value = formulaEngine.evaluateCell(
        'sheet-1',
        'C3',
        {},
        {
          dependencyCollector: c3Collector,
        },
      );
      assert.strictEqual(c3Value, '...');
      assert.deepStrictEqual(c3Collector.snapshot().cells, [
        { sheetId: 'sheet-1', cellId: 'B1' },
      ]);

      const b4Collector = createCollector();
      const b4Value = formulaEngine.evaluateCell(
        'sheet-1',
        'B4',
        {},
        {
          dependencyCollector: b4Collector,
        },
      );
      assert.strictEqual(b4Value, '...');
      assert.deepStrictEqual(b4Collector.snapshot().cells, [
        { sheetId: 'sheet-1', cellId: 'C3' },
      ]);
    });

    it('adds registered formulas to help automatically', async function () {
      const { HELP_SECTIONS } =
        await import('../imports/ui/help/helpContent.js');
      const { getRegisteredFormulaManifest } =
        await import('../imports/engine/formulas/index.js');
      const builtins = HELP_SECTIONS.find(
        (section) => section && section.title === 'Built-in formulas',
      );
      const manifest = getRegisteredFormulaManifest();

      assert.ok(builtins);
      assert.ok(Array.isArray(builtins.items));
      assert.ok(Array.isArray(manifest));
      assert.ok(manifest.some((item) => item.file === 'SUM.js'));
      assert.ok(manifest.some((item) => item.file === 'FILTER.js'));
      assert.ok(
        manifest.every((item) =>
          /^[0-9a-f]{8}$/.test(String(item.discoveryHash || '')),
        ),
      );
      assert.ok(
        builtins.items.some((item) =>
          String(item).includes('SUM(value1, value2, ...)'),
        ),
      );
      assert.ok(
        builtins.items.some((item) =>
          String(item).includes('VLOOKUP(lookupValue, table, columnIndex'),
        ),
      );
      assert.ok(
        builtins.items.some((item) =>
          String(item).includes(
            'XLOOKUP(lookupValue, lookupRange, returnRange',
          ),
        ),
      );
      assert.ok(
        builtins.items.some((item) =>
          String(item).includes('COUNTIF(range, criteria)'),
        ),
      );
      assert.ok(
        builtins.items.some((item) => String(item).includes('TODAY()')),
      );
      assert.ok(
        builtins.items.some((item) =>
          String(item).includes('DATEDIF(startDate, endDate, unit)'),
        ),
      );
      assert.ok(
        builtins.items.some((item) => String(item).includes('TRIM(value)')),
      );
      assert.ok(
        builtins.items.some((item) =>
          String(item).includes('FILTER(range, criteriaRange, criteria)'),
        ),
      );
      assert.ok(
        builtins.items.some((item) =>
          String(item).includes('VECSEARCH(region, value)'),
        ),
      );
      assert.ok(
        builtins.items.some((item) =>
          String(item).includes(
            'VECLOOKUPS(region, value, columnToReturn, [numberOfResults])',
          ),
        ),
      );
    });

    it('records dependencies and spill metadata for VECLOOKUPS', async function () {
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');
      const { setCachedTextEmbedding } =
        await import('../imports/engine/vector-search.js');

      const cells = {
        A1: 'basic',
        B1: 'Starter plan',
        A2: 'pro',
        B2: 'Professional plan',
        A3: 'enterprise',
        B3: 'Enterprise rollout',
        C1: '=VECLOOKUPS(A1:B3, "professional", 2, 2)',
      };
      const storageService = {
        caches: {},
        getCellValue(sheetId, cellId) {
          return cells[cellId] || '';
        },
        getCellState() {
          return 'resolved';
        },
        getGeneratedCellSource() {
          return '';
        },
        getCacheValue(key) {
          return this.caches[key];
        },
        setCacheValue(key, value) {
          this.caches[key] = value;
        },
        resolveNamedCell() {
          return null;
        },
      };
      const dependencyCollector = {
        cells: [],
        addCell(sheetId, cellId) {
          this.cells.push({
            sheetId: String(sheetId || ''),
            cellId: String(cellId || '').toUpperCase(),
          });
        },
        addNamedRef() {},
        addChannel() {},
        addAttachment() {},
        snapshot() {
          return { cells: this.cells.slice() };
        },
      };
      const formulaEngine = new FormulaEngine(
        storageService,
        {},
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        Object.keys(cells),
      );
      setCachedTextEmbedding(storageService, 'professional', 'query', [1, 0]);
      setCachedTextEmbedding(storageService, 'basic', 'passage', [0.1, 0.9]);
      setCachedTextEmbedding(storageService, 'Starter plan', 'passage', [0.2, 0.8]);
      setCachedTextEmbedding(storageService, 'pro', 'passage', [0.95, 0.05]);
      setCachedTextEmbedding(storageService, 'Professional plan', 'passage', [1, 0]);
      setCachedTextEmbedding(storageService, 'enterprise', 'passage', [0.5, 0.5]);
      setCachedTextEmbedding(storageService, 'Enterprise rollout', 'passage', [0.4, 0.6]);
      const runtimeMeta = {};

      const value = formulaEngine.evaluateCell('sheet-1', 'C1', {}, {
        dependencyCollector,
        runtimeMeta,
      });

      assert.strictEqual(value, 'Professional plan');
      assert.ok(Array.isArray(runtimeMeta.spillMatrix));
      assert.strictEqual(runtimeMeta.spillMatrix.length, 1);
      assert.ok(String(runtimeMeta.spillMatrix[0][0] || '').trim());
      assert.deepStrictEqual(dependencyCollector.snapshot().cells, [
        { sheetId: 'sheet-1', cellId: 'A1' },
        { sheetId: 'sheet-1', cellId: 'B1' },
        { sheetId: 'sheet-1', cellId: 'A2' },
        { sheetId: 'sheet-1', cellId: 'B2' },
        { sheetId: 'sheet-1', cellId: 'A3' },
        { sheetId: 'sheet-1', cellId: 'B3' },
      ]);
    });

    it('discovers file-based AI providers automatically', async function () {
      const { getRegisteredAIProviders, getRegisteredAIProviderManifest } =
        await import('../imports/api/settings/providers/index.js');

      const providers = getRegisteredAIProviders();
      const manifest = getRegisteredAIProviderManifest();

      assert.ok(Array.isArray(providers));
      assert.ok(Array.isArray(manifest));
      assert.ok(providers.some((item) => item.id === 'openai'));
      assert.ok(providers.some((item) => item.id === 'aws-bedrock'));
      assert.ok(providers.some((item) => item.id === 'corporate-ai-model'));
      assert.ok(providers.some((item) => item.id === 'ltx-video'));
      assert.ok(providers.some((item) => item.id === 'metacells-media-server'));
      assert.ok(providers.some((item) => item.id === 'lm-studio'));
      assert.ok(providers.some((item) => item.id === 'nvidia'));
      const nvidia = providers.find((item) => item && item.id === 'nvidia');
      assert.strictEqual(nvidia.type, 'nvidia');
      assert.ok(nvidia.fields.some((field) => field.key === 'apiKey'));
      assert.ok(manifest.some((item) => item.file === 'AWS_BEDROCK.js'));
      assert.ok(manifest.some((item) => item.file === 'CORPORATE_AI_MODEL.js'));
      assert.ok(manifest.some((item) => item.file === 'LTX_VIDEO.js'));
      assert.ok(manifest.some((item) => item.file === 'METACELLS_MEDIA_SERVER.js'));
      assert.ok(manifest.some((item) => item.file === 'LM_STUDIO.js'));
      assert.ok(manifest.some((item) => item.file === 'NVIDIA.js'));
      assert.ok(
        manifest.every((item) =>
          /^[0-9a-f]{8}$/.test(String(item.discoveryHash || '')),
        ),
      );
    });

    it('detects configured AI providers using auth requirements', async function () {
      const { providerLooksConfigured } =
        await import('../imports/api/settings/provider-status.js');
      const { getRegisteredAIProviders } =
        await import('../imports/api/settings/providers/index.js');

      const providers = getRegisteredAIProviders();
      const openai = providers.find((item) => item && item.id === 'openai');
      const ollama = providers.find((item) => item && item.id === 'ollama');

      assert.strictEqual(providerLooksConfigured(openai), false);
      assert.strictEqual(providerLooksConfigured(ollama), true);
      assert.strictEqual(
        providerLooksConfigured({
          ...openai,
          apiKey: 'sk-test',
        }),
        true,
      );
    });

    it('keeps saved AI provider test state only for the matching configuration', async function () {
      const { buildProviderTestSignature, providerHasMatchingTest } =
        await import('../imports/api/settings/provider-status.js');
      const settingsBefore = await invokeRpc('settings.get');
      const openaiBefore = settingsBefore.aiProviders.find(
        (item) => item && item.id === 'openai',
      );
      const testedProvider = {
        id: 'openai',
        name: openaiBefore?.name || 'OpenAI',
        type: openaiBefore?.type || 'openai',
        baseUrl: 'http://127.0.0.1:9100',
        model: 'gpt-4.1-mini',
        apiKey: 'test_openai_key',
        enabled: true,
      };
      const lastTestConfigSignature = buildProviderTestSignature(testedProvider);

      try {
        await invokeRpc('settings.upsertAIProvider', {
          ...testedProvider,
          lastTestAt: '2026-04-22T10:00:00.000Z',
          lastTestConfigSignature,
        });

        let settingsAfter = await invokeRpc('settings.get');
        let openaiAfter = settingsAfter.aiProviders.find(
          (item) => item && item.id === 'openai',
        );

        assert.strictEqual(providerHasMatchingTest(openaiAfter), true);
        assert.strictEqual(
          openaiAfter.lastTestConfigSignature,
          lastTestConfigSignature,
        );

        await invokeRpc('settings.upsertAIProvider', {
          ...testedProvider,
          baseUrl: 'http://127.0.0.1:9200',
        });

        settingsAfter = await invokeRpc('settings.get');
        openaiAfter = settingsAfter.aiProviders.find(
          (item) => item && item.id === 'openai',
        );

        assert.strictEqual(providerHasMatchingTest(openaiAfter), false);
        assert.strictEqual(openaiAfter.lastTestConfigSignature, '');
        assert.strictEqual(openaiAfter.lastTestAt, null);
      } finally {
        await invokeRpc('settings.upsertAIProvider', {
          id: 'openai',
          name: openaiBefore?.name || 'OpenAI',
          type: openaiBefore?.type || 'openai',
          baseUrl: openaiBefore?.baseUrl || 'https://api.openai.com/v1',
          model: openaiBefore?.model || 'gpt-4.1-mini',
          apiKey: openaiBefore?.apiKey || '',
          inferVideoParamsFromPrompt:
            openaiBefore?.inferVideoParamsFromPrompt === true,
          lastTestAt: openaiBefore?.lastTestAt || null,
          lastTestConfigSignature: String(
            openaiBefore?.lastTestConfigSignature || '',
          ),
          enabled: openaiBefore?.enabled !== false,
        });
      }
    });

    it('keeps LM Studio auto-detect provider tests valid after live model normalization', async function () {
      const { buildProviderTestSignature, providerHasMatchingTest } =
        await import('../imports/api/settings/provider-status.js');
      const testedProvider = {
        id: 'lm-studio',
        name: 'LM Studio',
        type: 'lm_studio',
        baseUrl: 'http://127.0.0.1:1234/v1',
        model: '',
        defaultModelId: '',
        apiKey: '',
        enabled: true,
      };
      const normalizedProvider = {
        ...testedProvider,
        model: 'qwen2-vl-7b-instruct',
        defaultModelId: 'qwen2-vl-7b-instruct',
        liveModelCatalog: {
          providerId: 'lm-studio',
          providerType: 'lm_studio',
          models: [
            {
              id: 'qwen2-vl-7b-instruct',
              capabilities: {
                text2text: true,
                image2text: true,
              },
            },
          ],
        },
        lastTestAt: '2026-04-25T00:00:00.000Z',
        lastTestConfigSignature: buildProviderTestSignature(testedProvider),
      };

      assert.strictEqual(providerHasMatchingTest(normalizedProvider), true);

      assert.strictEqual(
        providerHasMatchingTest({
          ...normalizedProvider,
          baseUrl: 'http://127.0.0.1:4321/v1',
        }),
        false,
      );
    });

    it('keeps LM Studio vision capability defaults from the live model catalog', async function () {
      const {
        AppSettings,
        DEFAULT_SETTINGS_ID,
      } = await import('../imports/api/settings/index.js');
      const settingsBefore = await invokeRpc('settings.get');
      const lmStudioBefore = settingsBefore.aiProviders.find(
        (item) => item && item.id === 'lm-studio',
      );
      const visionModelId = 'qwen2-vl-7b-instruct';

      try {
        await AppSettings.updateAsync(
          { _id: DEFAULT_SETTINGS_ID },
          {
            $set: {
              aiProviderModelCatalogs: {
                ...(settingsBefore.aiProviderModelCatalogs || {}),
                'lm-studio': {
                  providerId: 'lm-studio',
                  providerType: 'lm_studio',
                  baseUrl: 'http://127.0.0.1:1234/v1',
                  fetchedAt: '2026-04-25T00:00:00.000Z',
                  models: [
                    {
                      id: visionModelId,
                      name: visionModelId,
                      ownedBy: 'local',
                      inputModalities: ['text', 'image'],
                      outputModalities: ['text'],
                      supportedGenerationMethods: [],
                      capabilities: {
                        text2text: true,
                        image2text: true,
                        imageGeneration: false,
                        videoGeneration: false,
                        audioGeneration: false,
                      },
                    },
                  ],
                },
              },
            },
          },
        );
        await invokeRpc('settings.upsertAIProvider', {
          id: 'lm-studio',
          name: 'LM Studio',
          type: 'lm_studio',
          baseUrl: 'http://127.0.0.1:1234/v1',
          model: visionModelId,
          apiKey: '',
          enabled: true,
        });

        const savedDefaults = await invokeRpc('settings.updateDefaultAIProviders', {
          ...settingsBefore.defaultAIProviders,
          image2text: {
            providerId: 'lm-studio',
            modelId: visionModelId,
          },
        });

        assert.deepStrictEqual(savedDefaults.image2text, {
          providerId: 'lm-studio',
          modelId: visionModelId,
        });

        const settingsAfter = await invokeRpc('settings.get');
        assert.deepStrictEqual(settingsAfter.defaultAIProviders.image2text, {
          providerId: 'lm-studio',
          modelId: visionModelId,
        });
        const lmStudioAfter = settingsAfter.aiProviders.find(
          (item) => item && item.id === 'lm-studio',
        );
        assert.strictEqual(
          lmStudioAfter.capabilities.image2text.defaultModelId,
          visionModelId,
        );
      } finally {
        await AppSettings.updateAsync(
          { _id: DEFAULT_SETTINGS_ID },
          {
            $set: {
              aiProviderModelCatalogs: settingsBefore.aiProviderModelCatalogs || {},
              defaultAIProviders: settingsBefore.defaultAIProviders,
            },
          },
        );
        await invokeRpc('settings.upsertAIProvider', {
          id: 'lm-studio',
          name: lmStudioBefore?.name || 'LM Studio',
          type: lmStudioBefore?.type || 'lm_studio',
          baseUrl: lmStudioBefore?.baseUrl || 'http://127.0.0.1:1234/v1',
          model: lmStudioBefore?.model || '',
          apiKey: lmStudioBefore?.apiKey || '',
          inferVideoParamsFromPrompt:
            lmStudioBefore?.inferVideoParamsFromPrompt === true,
          lastTestAt: lmStudioBefore?.lastTestAt || null,
          lastTestConfigSignature: String(
            lmStudioBefore?.lastTestConfigSignature || '',
          ),
          enabled: lmStudioBefore?.enabled !== false,
        });
      }
    });

    it('stores workbook UI technical notifications separately from theme', async function () {
      const settingsBefore = await invokeRpc('settings.get');
      const previousWorkbookUi =
        settingsBefore && settingsBefore.workbookUi && typeof settingsBefore.workbookUi === 'object'
          ? { ...settingsBefore.workbookUi }
          : { theme: 'minimal', showTechnicalNotifications: false };

      try {
        const updated = await invokeRpc('settings.updateWorkbookUiSettings', {
          theme: 'dark',
          showTechnicalNotifications: true,
        });

        assert.strictEqual(updated.theme, 'dark');
        assert.strictEqual(updated.showTechnicalNotifications, true);

        const settingsAfter = await invokeRpc('settings.get');
        assert.strictEqual(settingsAfter.workbookUi.theme, 'dark');
        assert.strictEqual(
          settingsAfter.workbookUi.showTechnicalNotifications,
          true,
        );
      } finally {
        await invokeRpc('settings.updateWorkbookUiSettings', {
          theme: String(previousWorkbookUi.theme || 'minimal'),
          showTechnicalNotifications:
            previousWorkbookUi.showTechnicalNotifications === true,
        });
      }
    });

    it('tests local video generator providers via GET /status with bearer auth when configured', async function () {
      const originalFetch = global.fetch;
      const calls = [];

      global.fetch = async (url, options = {}) => {
        calls.push({
          url: String(url || ''),
          method: String(options.method || 'GET').toUpperCase(),
          headers: options.headers && typeof options.headers === 'object'
            ? { ...options.headers }
            : {},
        });
        return {
          ok: true,
          async text() {
            return '';
          },
        };
      };

      try {
        const result = await invokeRpc(
          'ai.testProviderConnection',
          'metacells_media_server',
          'http://127.0.0.1:8420',
          'ltx_test_token',
          null,
        );

        assert.deepStrictEqual(result, { ok: true });
        assert.strictEqual(calls.length, 1);
        assert.strictEqual(calls[0].url, 'http://127.0.0.1:8420/description');
        assert.strictEqual(calls[0].method, 'GET');
        assert.strictEqual(
          calls[0].headers.Authorization,
          'Bearer ltx_test_token',
        );
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('queues local image generator jobs through create, job, and file endpoints', async function () {
      const originalFetch = global.fetch;
      const settingsBefore = await invokeRpc('settings.get');
      const imageProviderBefore = settingsBefore.aiProviders.find(
        (item) => item && item.id === 'image-generator',
      );
      const calls = [];

      global.fetch = async (url, options = {}) => {
        const target = String(url || '');
        const method = String(options.method || 'GET').toUpperCase();
        const call = {
          url: target,
          method,
          body: typeof options.body === 'string' ? JSON.parse(options.body) : null,
        };
        calls.push(call);

        if (target === 'http://127.0.0.1:5500/create' && method === 'POST') {
          const webhookUrl = String(call.body?.webhook || '').trim();
          const webhookMatch = webhookUrl.match(/\/api\/providers\/image-generator\/webhook\/([^/?#]+)/i);
          const webhookToken = webhookMatch ? decodeURIComponent(webhookMatch[1]) : '';
          if (webhookToken) {
            const { acceptLocalImageGeneratorWebhook } = await import('../imports/api/ai/index.js');
            const boundary = '----MetaCellsTestBoundary';
            const pngBytes = Buffer.from([137, 80, 78, 71, 1, 2, 3, 4]);
            const multipartBody = Buffer.concat([
              Buffer.from(
                `--${boundary}\r\nContent-Disposition: form-data; name="jobId"\r\n\r\njob-123\r\n`,
                'utf8',
              ),
              Buffer.from(
                `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="job-123.png"\r\nContent-Type: image/png\r\n\r\n`,
                'utf8',
              ),
              pngBytes,
              Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
            ]);
            setTimeout(() => {
              acceptLocalImageGeneratorWebhook(webhookToken, {
                contentType: `multipart/form-data; boundary=${boundary}`,
                rawBody: multipartBody,
              }).catch(() => {});
            }, 0);
          }
          return {
            ok: true,
            async json() {
              return { jobId: 'job-123' };
            },
          };
        }

        if (target === 'http://127.0.0.1:5500/job/job-123' && method === 'GET') {
          const pollCount = calls.filter((entry) => entry.url === target).length;
          return {
            ok: true,
            async json() {
              return {
                jobId: 'job-123',
                status: pollCount >= 2 ? 'done' : 'processing',
                file: pollCount >= 2 ? 'data/job-123.png' : null,
                error: null,
              };
            },
          };
        }

        if (target === 'http://127.0.0.1:5500/file/job-123' && method === 'GET') {
          return {
            ok: true,
            async arrayBuffer() {
              return Uint8Array.from([137, 80, 78, 71, 1, 2, 3, 4]).buffer;
            },
          };
        }

        throw new Error(`Unexpected fetch: ${target}`);
      };

      try {
        await invokeRpc('settings.upsertAIProvider', {
          id: 'image-generator',
          name: 'Local Image Generator',
          type: 'image_generator',
          baseUrl: 'http://127.0.0.1:5500',
          model: 'comfyui-local',
          apiKey: '',
          enabled: true,
        });
        await invokeRpc('settings.updateDefaultAIProviders', {
          text2text: settingsBefore.defaultAIProviders.text2text,
          image2text: settingsBefore.defaultAIProviders.image2text,
          imageGeneration: {
            providerId: 'image-generator',
            modelId: 'comfyui-local',
          },
          videoGeneration: settingsBefore.defaultAIProviders.videoGeneration,
          audioGeneration: settingsBefore.defaultAIProviders.audioGeneration,
        });

        const result = await invokeRpc('ai.generateImageAttachment', 'storm over the harbor', {
          cacheKey: '',
          fileName: 'storm.png',
          queueMeta: null,
        });

        assert.ok(isTestAttachmentSource(result));
        const createCall = calls.find((entry) => entry.url === 'http://127.0.0.1:5500/create');
        assert.ok(createCall);
        assert.strictEqual(createCall.body.text, 'storm over the harbor');
        assert.strictEqual(createCall.body.width, 1024);
        assert.strictEqual(createCall.body.height, 1024);
        assert.ok(
          String(createCall.body.webhook || '').includes('/api/providers/image-generator/webhook/'),
        );
        assert.ok(
          !calls.some((entry) => entry.url === 'http://127.0.0.1:5500/job/job-123'),
        );
        assert.ok(
          !calls.some((entry) => entry.url === 'http://127.0.0.1:5500/file/job-123'),
        );
      } finally {
        global.fetch = originalFetch;
        await invokeRpc('settings.updateDefaultAIProviders', settingsBefore.defaultAIProviders);
        await invokeRpc('settings.upsertAIProvider', {
          id: 'image-generator',
          name: imageProviderBefore?.name || 'Local Image Generator',
          type: imageProviderBefore?.type || 'image_generator',
          baseUrl: imageProviderBefore?.baseUrl || 'http://127.0.0.1:5500',
          model: imageProviderBefore?.model || 'comfyui-local',
          apiKey: imageProviderBefore?.apiKey || '',
          enabled: imageProviderBefore?.enabled !== false,
        });
      }
    });

    it('queues local video generator jobs through generate, webhook, and download endpoints', async function () {
      const originalFetch = global.fetch;
      const settingsBefore = await invokeRpc('settings.get');
      const videoProviderBefore = settingsBefore.aiProviders.find(
        (item) => item && item.id === 'metacells-media-server',
      );
      const calls = [];
      let downloadAttempts = 0;
      const firstFrameBytes = Buffer.from([137, 80, 78, 71, 10, 20, 30, 40]);
      const { createBinaryArtifact } = await import('../imports/api/artifacts/index.js');
      const frameArtifact = await createBinaryArtifact({
        base64Data: firstFrameBytes.toString('base64'),
        mimeType: 'image/png',
        fileName: 'frame.png',
      });

      global.fetch = async (url, options = {}) => {
        const target = String(url || '');
        const method = String(options.method || 'GET').toUpperCase();
        const headers = options.headers && typeof options.headers === 'object'
          ? { ...options.headers }
          : {};
        const call = {
          url: target,
          method,
          headers,
          body: typeof options.body === 'string' ? JSON.parse(options.body) : null,
        };
        calls.push(call);

        if (target === 'http://127.0.0.1:8420/generate' && method === 'POST') {
          const webhookUrl = String(call.body?.webhook_url || '').trim();
          const webhookMatch = webhookUrl.match(/\/api\/providers\/metacells-media-server\/webhook\/([^/?#]+)/i);
          const webhookToken = webhookMatch ? decodeURIComponent(webhookMatch[1]) : '';
          if (webhookToken) {
            const { acceptLocalMetacellsMediaServerWebhook } = await import('../imports/api/ai/index.js');
            setTimeout(() => {
              acceptLocalMetacellsMediaServerWebhook(webhookToken, {
                body: {
                  job_id: 'job-video-123',
                  status: 'completed',
                  download_url: 'http://127.0.0.1:8420/jobs/job-video-123/download',
                },
              }).catch(() => {});
            }, 0);
          }
          return {
            ok: true,
            async json() {
              return {
                id: 'job-video-123',
                status: 'queued',
                model_id: 'ltx2_unified',
              };
            },
          };
        }

        if (target === 'http://127.0.0.1:8420/jobs/job-video-123/download' && method === 'GET') {
          downloadAttempts += 1;
          if (downloadAttempts === 1) {
            return {
              ok: true,
              status: 202,
              headers: {
                get(name) {
                  return String(name || '').toLowerCase() === 'content-type'
                    ? 'application/json'
                    : '';
                },
              },
              async text() {
                return JSON.stringify({
                  id: 'job-video-123',
                  status: 'processing',
                  message: 'Generation is not complete yet',
                });
              },
            };
          }
          return {
            ok: true,
            status: 200,
            headers: {
              get(name) {
                return String(name || '').toLowerCase() === 'content-type'
                  ? 'video/mp4'
                  : '';
              },
            },
            async arrayBuffer() {
              return Uint8Array.from([0, 0, 0, 24, 102, 116, 121, 112]).buffer;
            },
          };
        }

        throw new Error(`Unexpected fetch: ${target}`);
      };

      try {
        await invokeRpc('settings.upsertAIProvider', {
          id: 'metacells-media-server',
          name: 'MetaCells Media Server',
          type: 'metacells_media_server',
          baseUrl: 'http://127.0.0.1:8420',
          model: 'ltx2_unified',
          apiKey: 'ltx_test_token',
          enabled: true,
        });
        await invokeRpc('settings.updateDefaultAIProviders', {
          text2text: settingsBefore.defaultAIProviders.text2text,
          image2text: settingsBefore.defaultAIProviders.image2text,
          imageGeneration: settingsBefore.defaultAIProviders.imageGeneration,
          videoGeneration: {
            providerId: 'metacells-media-server',
            modelId: 'ltx2_unified',
          },
          audioGeneration: settingsBefore.defaultAIProviders.audioGeneration,
        });

        const result = await invokeRpc('ai.generateVideoAttachment', 'animate this frame into a slow cinematic push-in', {
          cacheKey: '',
          fileName: 'shot.mp4',
          queueMeta: null,
          referenceImage: {
            binaryArtifactId: String(frameArtifact?._id || ''),
            name: 'frame.png',
            type: 'image/png',
          },
          durationSeconds: 2,
        });

        assert.ok(isTestAttachmentSource(result));
        const createCall = calls.find((entry) => entry.url === 'http://127.0.0.1:8420/generate');
        assert.ok(createCall);
        assert.strictEqual(
          createCall.headers.Authorization,
          'Bearer ltx_test_token',
        );
        assert.strictEqual(
          createCall.body.prompt,
          'animate this frame into a slow cinematic push-in',
        );
        assert.strictEqual(createCall.body.model_id, 'ltx2_unified');
        assert.strictEqual(createCall.body.parameters.width, 768);
        assert.strictEqual(createCall.body.parameters.height, 512);
        assert.strictEqual(createCall.body.parameters.fps, 24);
        assert.strictEqual(createCall.body.parameters.num_frames, 49);
        assert.strictEqual(createCall.body.parameters.image_strength, 1);
        assert.ok(
          String(createCall.body.webhook_url || '').includes('/api/providers/metacells-media-server/webhook/'),
        );
        assert.strictEqual(
          createCall.body.first_frame_image.mime_type,
          'image/png',
        );
        assert.strictEqual(
          createCall.body.first_frame_image.filename,
          'frame.png',
        );
        assert.strictEqual(
          createCall.body.first_frame_image.data,
          firstFrameBytes.toString('base64'),
        );
        assert.ok(
          calls.some((entry) => entry.url === 'http://127.0.0.1:8420/jobs/job-video-123/download'),
        );
        assert.strictEqual(downloadAttempts, 2);
      } finally {
        global.fetch = originalFetch;
        await invokeRpc('settings.updateDefaultAIProviders', settingsBefore.defaultAIProviders);
        await invokeRpc('settings.upsertAIProvider', {
          id: 'metacells-media-server',
          name: videoProviderBefore?.name || 'MetaCells Media Server',
          type: videoProviderBefore?.type || 'metacells_media_server',
          baseUrl: videoProviderBefore?.baseUrl || 'http://127.0.0.1:8420',
          model: videoProviderBefore?.model || 'ltx2_unified',
          apiKey: videoProviderBefore?.apiKey || '',
          enabled: videoProviderBefore?.enabled !== false,
        });
      }
    });

    it('queues hosted LTX image-to-video when VIDEO has a reference image', async function () {
      const originalFetch = global.fetch;
      const settingsBefore = await invokeRpc('settings.get');
      const videoProviderBefore = settingsBefore.aiProviders.find(
        (item) => item && item.id === 'ltx-video',
      );
      const calls = [];
      const firstFrameBytes = Buffer.from([137, 80, 78, 71, 10, 20, 30, 40]);
      const { createBinaryArtifact } = await import('../imports/api/artifacts/index.js');
      const frameArtifact = await createBinaryArtifact({
        base64Data: firstFrameBytes.toString('base64'),
        mimeType: 'image/png',
        fileName: 'frame.png',
      });

      global.fetch = async (url, options = {}) => {
        const target = String(url || '');
        const method = String(options.method || 'GET').toUpperCase();
        const headers = options.headers && typeof options.headers === 'object'
          ? { ...options.headers }
          : {};
        const call = {
          url: target,
          method,
          headers,
          body: typeof options.body === 'string' ? JSON.parse(options.body) : null,
        };
        calls.push(call);

        if (target === 'https://api.ltx.video/v1/image-to-video' && method === 'POST') {
          return {
            ok: true,
            status: 200,
            headers: {
              get(name) {
                return String(name || '').toLowerCase() === 'content-type'
                  ? 'video/mp4'
                  : '';
              },
            },
            async arrayBuffer() {
              return Uint8Array.from([0, 0, 0, 24, 102, 116, 121, 112]).buffer;
            },
          };
        }

        throw new Error(`Unexpected fetch: ${target}`);
      };

      try {
        await invokeRpc('settings.upsertAIProvider', {
          id: 'ltx-video',
          name: 'LTX Video',
          type: 'ltx_video',
          baseUrl: 'https://api.ltx.video/v1',
          model: 'ltx-2-3-pro',
          apiKey: 'ltx_test_token',
          enabled: true,
        });
        await invokeRpc('settings.updateDefaultAIProviders', {
          text2text: settingsBefore.defaultAIProviders.text2text,
          image2text: settingsBefore.defaultAIProviders.image2text,
          imageGeneration: settingsBefore.defaultAIProviders.imageGeneration,
          videoGeneration: {
            providerId: 'ltx-video',
            modelId: 'ltx-2-3-pro',
          },
          audioGeneration: settingsBefore.defaultAIProviders.audioGeneration,
        });

        const result = await invokeRpc('ai.generateVideoAttachment', 'animate this frame into a slow cinematic push-in', {
          cacheKey: '',
          fileName: 'shot.mp4',
          queueMeta: null,
          referenceImage: {
            binaryArtifactId: String(frameArtifact?._id || ''),
            name: 'frame.png',
            type: 'image/png',
          },
          durationSeconds: 2,
        });

        assert.ok(isTestAttachmentSource(result));
        const createCall = calls.find(
          (entry) => entry.url === 'https://api.ltx.video/v1/image-to-video',
        );
        assert.ok(createCall);
        assert.strictEqual(createCall.headers.Authorization, 'Bearer ltx_test_token');
        assert.strictEqual(
          createCall.body.prompt,
          'animate this frame into a slow cinematic push-in',
        );
        assert.strictEqual(createCall.body.model, 'ltx-2-3-pro');
        assert.strictEqual(createCall.body.duration, 2);
        assert.strictEqual(createCall.body.resolution, '1920x1080');
        assert.strictEqual(createCall.body.fps, 24);
        assert.strictEqual(createCall.body.generate_audio, true);
        assert.strictEqual(
          createCall.body.image_uri,
          `data:image/png;base64,${firstFrameBytes.toString('base64')}`,
        );
        assert.ok(
          !calls.some((entry) => entry.url === 'https://api.ltx.video/v1/text-to-video'),
        );
      } finally {
        global.fetch = originalFetch;
        await invokeRpc('settings.updateDefaultAIProviders', settingsBefore.defaultAIProviders);
        await invokeRpc('settings.upsertAIProvider', {
          id: 'ltx-video',
          name: videoProviderBefore?.name || 'LTX Video',
          type: videoProviderBefore?.type || 'ltx_video',
          baseUrl: videoProviderBefore?.baseUrl || 'https://api.ltx.video/v1',
          model: videoProviderBefore?.model || 'ltx-2-3-pro',
          apiKey: videoProviderBefore?.apiKey || '',
          enabled: videoProviderBefore?.enabled !== false,
        });
      }
    });

    it('infers local video generator parameters from the prompt with the text provider when enabled', async function () {
      const originalFetch = global.fetch;
      const settingsBefore = await invokeRpc('settings.get');
      const videoProviderBefore = settingsBefore.aiProviders.find(
        (item) => item && item.id === 'metacells-media-server',
      );
      const openaiProviderBefore = settingsBefore.aiProviders.find(
        (item) => item && item.id === 'openai',
      );
      const calls = [];

      global.fetch = async (url, options = {}) => {
        const target = String(url || '');
        const method = String(options.method || 'GET').toUpperCase();
        const headers = options.headers && typeof options.headers === 'object'
          ? { ...options.headers }
          : {};
        const call = {
          url: target,
          method,
          headers,
          body: typeof options.body === 'string' ? JSON.parse(options.body) : null,
        };
        calls.push(call);

        if (target === 'http://127.0.0.1:8420/templates' && method === 'GET') {
          return {
            ok: true,
            status: 200,
            headers: {
              get(name) {
                return String(name || '').toLowerCase() === 'content-type'
                  ? 'application/json'
                  : '';
              },
            },
            async json() {
              return {
                templates: [
                  {
                    id: 'cinematic_push_in',
                    name: 'Cinematic push-in',
                    parameters: {
                      fps: 30,
                      guidance_scale: 4.5,
                    },
                  },
                ],
              };
            },
          };
        }

        if (target === 'http://127.0.0.1:9100/chat/completions' && method === 'POST') {
          return {
            ok: true,
            status: 200,
            async json() {
              return {
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        parameters: {
                          width: 960,
                          height: 576,
                          duration_seconds: 10,
                          fps: 24,
                          num_inference_steps: 15,
                          guidance_scale: 4.5,
                          seed: 123,
                        },
                      }),
                    },
                  },
                ],
              };
            },
          };
        }

        if (target === 'http://127.0.0.1:8420/generate' && method === 'POST') {
          const webhookUrl = String(call.body?.webhook_url || '').trim();
          const webhookMatch = webhookUrl.match(/\/api\/providers\/metacells-media-server\/webhook\/([^/?#]+)/i);
          const webhookToken = webhookMatch ? decodeURIComponent(webhookMatch[1]) : '';
          if (webhookToken) {
            const { acceptLocalMetacellsMediaServerWebhook } = await import('../imports/api/ai/index.js');
            setTimeout(() => {
              acceptLocalMetacellsMediaServerWebhook(webhookToken, {
                body: {
                  job_id: 'job-video-inferred',
                  status: 'completed',
                  download_url: 'http://127.0.0.1:8420/jobs/job-video-inferred/download',
                },
              }).catch(() => {});
            }, 0);
          }
          return {
            ok: true,
            status: 201,
            async json() {
              return {
                id: 'job-video-inferred',
                status: 'queued',
                model_id: 'ltx2_unified',
              };
            },
          };
        }

        if (target === 'http://127.0.0.1:8420/jobs/job-video-inferred/download' && method === 'GET') {
          return {
            ok: true,
            status: 200,
            headers: {
              get(name) {
                return String(name || '').toLowerCase() === 'content-type'
                  ? 'video/mp4'
                  : '';
              },
            },
            async arrayBuffer() {
              return Uint8Array.from([0, 0, 0, 24, 102, 116, 121, 112]).buffer;
            },
          };
        }

        throw new Error(`Unexpected fetch: ${target}`);
      };

      try {
        await invokeRpc('settings.upsertAIProvider', {
          id: 'openai',
          name: 'OpenAI',
          type: 'openai',
          baseUrl: 'http://127.0.0.1:9100',
          model: 'gpt-4.1-mini',
          apiKey: 'test_openai_key',
          enabled: true,
        });
        await invokeRpc('settings.upsertAIProvider', {
          id: 'metacells-media-server',
          name: 'MetaCells Media Server',
          type: 'metacells_media_server',
          baseUrl: 'http://127.0.0.1:8420',
          model: 'ltx2_unified',
          apiKey: 'ltx_test_token',
          inferVideoParamsFromPrompt: true,
          enabled: true,
        });
        await invokeRpc('settings.updateDefaultAIProviders', {
          text2text: {
            providerId: 'openai',
            modelId: 'gpt-4.1-mini',
          },
          image2text: settingsBefore.defaultAIProviders.image2text,
          imageGeneration: settingsBefore.defaultAIProviders.imageGeneration,
          videoGeneration: {
            providerId: 'metacells-media-server',
            modelId: 'ltx2_unified',
          },
          audioGeneration: settingsBefore.defaultAIProviders.audioGeneration,
        });

        const result = await invokeRpc(
          'ai.generateVideoAttachment',
          '10 sec video : a girl - dancing staying on the big blue wooden ball. she is dressing long yellow air dress and big red hat of wizard. camera focuses on her face, eyes. then camera moves back and we see the whole girl and ball. she starts to run over the ball and the jumps with right leg flying up',
          {
            cacheKey: '',
            fileName: 'fox.mp4',
            queueMeta: null,
          },
        );

        assert.ok(isTestAttachmentSource(result));
        const templateCall = calls.find((entry) => entry.url === 'http://127.0.0.1:8420/templates');
        const chatCall = calls.find((entry) => entry.url === 'http://127.0.0.1:9100/chat/completions');
        const createCall = calls.find((entry) => entry.url === 'http://127.0.0.1:8420/generate');
        assert.ok(templateCall);
        assert.ok(chatCall);
        assert.ok(createCall);
        assert.strictEqual(chatCall.headers.Authorization, 'Bearer test_openai_key');
        assert.strictEqual(createCall.headers.Authorization, 'Bearer ltx_test_token');
        assert.ok(
          String(chatCall.body?.messages?.[1]?.content || '').includes('/templates list'),
        );
        assert.ok(
          String(chatCall.body?.messages?.[1]?.content || '').includes('/generate parameters format'),
        );
        assert.ok(
          String(chatCall.body?.messages?.[1]?.content || '').includes('Prefer returning duration_seconds'),
        );
        assert.ok(
          String(chatCall.body?.messages?.[1]?.content || '').includes('10 sec video : a girl'),
        );
        assert.strictEqual(createCall.body.parameters.width, 960);
        assert.strictEqual(createCall.body.parameters.height, 576);
        assert.strictEqual(createCall.body.parameters.fps, 24);
        assert.strictEqual(createCall.body.parameters.num_frames, 241);
        assert.strictEqual(createCall.body.parameters.num_inference_steps, 15);
        assert.strictEqual(createCall.body.parameters.guidance_scale, 4.5);
        assert.strictEqual(createCall.body.parameters.seed, 123);
      } finally {
        global.fetch = originalFetch;
        await invokeRpc('settings.updateDefaultAIProviders', settingsBefore.defaultAIProviders);
        await invokeRpc('settings.upsertAIProvider', {
          id: 'openai',
          name: openaiProviderBefore?.name || 'OpenAI',
          type: openaiProviderBefore?.type || 'openai',
          baseUrl: openaiProviderBefore?.baseUrl || 'https://api.openai.com/v1',
          model: openaiProviderBefore?.model || 'gpt-4.1-mini',
          apiKey: openaiProviderBefore?.apiKey || '',
          enabled: openaiProviderBefore?.enabled !== false,
        });
        await invokeRpc('settings.upsertAIProvider', {
          id: 'metacells-media-server',
          name: videoProviderBefore?.name || 'MetaCells Media Server',
          type: videoProviderBefore?.type || 'metacells_media_server',
          baseUrl: videoProviderBefore?.baseUrl || 'http://127.0.0.1:8420',
          model: videoProviderBefore?.model || 'ltx2_unified',
          apiKey: videoProviderBefore?.apiKey || '',
          inferVideoParamsFromPrompt:
            videoProviderBefore?.inferVideoParamsFromPrompt === true,
          enabled: videoProviderBefore?.enabled !== false,
        });
      }
    });

    it('persists simple cell formats in workbook storage', async function () {
      const { WorkbookStorageAdapter } =
        await import('../imports/engine/workbook-storage-adapter.js');

      const storage = new WorkbookStorageAdapter({});
      storage.setCellSource('sheet-1', 'A1', '123');
      storage.setCellFormat('sheet-1', 'A1', 'currency_eur');
      storage.setCellPresentation('sheet-1', 'A1', {
        align: 'right',
        bold: true,
        italic: true,
      });

      assert.strictEqual(
        storage.getCellFormat('sheet-1', 'A1'),
        'currency_eur',
      );
      assert.strictEqual(
        storage.snapshot().sheets['sheet-1'].cells.A1.format,
        'currency_eur',
      );
      assert.strictEqual(
        storage.getCellPresentation('sheet-1', 'A1').align,
        'right',
      );
      assert.strictEqual(
        storage.getCellPresentation('sheet-1', 'A1').bold,
        true,
      );
      assert.strictEqual(
        storage.getCellPresentation('sheet-1', 'A1').italic,
        true,
      );

      storage.setCellSource('sheet-1', 'A1', '456');
      assert.strictEqual(
        storage.getCellFormat('sheet-1', 'A1'),
        'currency_eur',
      );
      assert.strictEqual(
        storage.getCellPresentation('sheet-1', 'A1').align,
        'right',
      );
    });

    it('discovers file-based channel connectors automatically', async function () {
      const {
        getRegisteredChannelConnectors,
        getRegisteredChannelConnectorManifest,
      } = await import('../imports/api/channels/connectors/index.js');

      const connectors = getRegisteredChannelConnectors();
      const manifest = getRegisteredChannelConnectorManifest();

      assert.ok(connectors.some((item) => item.id === 'imap-email'));
      assert.ok(connectors.some((item) => item.id === 'telegram'));
      assert.ok(connectors.some((item) => item.id === 'twitter'));
      assert.ok(manifest.some((item) => item.file === 'IMAP.js'));
      assert.ok(manifest.some((item) => item.file === 'TELEGRAM.js'));
      assert.ok(manifest.some((item) => item.file === 'TWITTER.js'));
      assert.ok(
        manifest.every((item) =>
          /^[0-9a-f]{8}$/.test(String(item.discoveryHash || '')),
        ),
      );
    });

    it('returns a readable error for invalid IMAP test settings', async function () {
      const { testImapConnection } =
        await import('../imports/api/channels/server/handlers/imap.js');

      await assert.rejects(
        () =>
          testImapConnection({
            host: '',
            username: '',
            password: '',
            mailbox: 'INBOX',
          }),
        /IMAP host is required/,
      );
    });

    it('returns a readable error for invalid Telegram test settings', async function () {
      const { testTelegramConnection } =
        await import('../imports/api/channels/server/handlers/telegram.js');

      await assert.rejects(
        () =>
          testTelegramConnection({
            token: '',
            chatId: '',
          }),
        /Telegram bot token is required/,
      );
    });

    it('returns a readable error for invalid Twitter/X test settings', async function () {
      const { testTwitterConnection } =
        await import('../imports/api/channels/server/handlers/twitter.js');

      await assert.rejects(
        () =>
          testTwitterConnection({
            accessToken: '',
            apiBaseUrl: 'https://api.x.com',
          }),
        /Twitter\/X access token is required/,
      );
    });

    it('instagram channel formulas use virtual source overrides for deferred confirm actions', async function () {
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');
      const { instagramChannelFormulaDefinitions } =
        await import('../imports/api/channels/extensions/instagram/formulas.js');

      const cells = {
        F6: '=CONFIRM("Publish this post?", @B20, INSTAGRAM_POST(@B20, "Launch day"))',
      };
      const storageService = {
        getCellValue(sheetId, cellId) {
          return cells[String(cellId || '').toUpperCase()] || '';
        },
        getGeneratedCellSource() {
          return '';
        },
        getCellMeta() {
          return null;
        },
        getCellFormat() {
          return '';
        },
        getCellState() {
          return 'resolved';
        },
        resolveNamedCell() {
          return null;
        },
      };
      const engine = new FormulaEngine(
        storageService,
        {
          getMode() {
            return 'auto';
          },
        },
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        ['F6', 'B20'],
      );
      const mentionDependencies = [];
      const channelDependencies = [];
      const runtimeMeta = {};
      engine.recordExplicitMentionDependenciesFromText = (sheetId, text) => {
        mentionDependencies.push({ sheetId, text });
      };
      engine.recordDependencyChannel = (options, connectorId) => {
        channelDependencies.push(connectorId);
      };
      engine.getRuntimeMeta = () => runtimeMeta;

      const instagramPostFormula = instagramChannelFormulaDefinitions.find(
        (definition) => String(definition && definition.name || '') === 'INSTAGRAM_POST',
      );
      assert.ok(instagramPostFormula);

      const result = instagramPostFormula.execute({
        args: ['', 'Launch day'],
        helpers: {
          firstScalar(value) {
            return value;
          },
        },
        engine,
        options: {
          virtualFormulaOverrides: {
            'sheet-1:F6': '=INSTAGRAM_POST(@B20, "Launch day")',
          },
        },
        sheetId: 'sheet-1',
        cellId: 'F6',
      });

      assert.strictEqual(result, '...');
      assert.deepStrictEqual(channelDependencies, ['instagram']);
      assert.deepStrictEqual(mentionDependencies, [
        { sheetId: 'sheet-1', text: '@B20' },
      ]);
      assert.strictEqual(
        runtimeMeta.channelFormulaInvocation.mediaRef,
        '@B20',
      );
      assert.strictEqual(
        runtimeMeta.channelFormulaInvocation.caption,
        'Launch day',
      );
    });

    it('confirm formula keeps media in the second argument and defers the third action', async function () {
      const confirmFormula = (await import('../imports/engine/formulas/CONFIRM.js')).default;
      const runtimeMeta = {};

      const result = confirmFormula.execute({
        args: [
          'Publish this post?',
          '__ATTACHMENT__:{"name":"poster.png","type":"image/png","pending":true}',
          '=INSTAGRAM_POST(@B20, "Launch day")',
        ],
        helpers: {
          firstScalar(value) {
            return value;
          },
        },
        engine: {
          getRuntimeMeta() {
            return runtimeMeta;
          },
        },
        options: {},
        sheetId: 'sheet-1',
        cellId: 'F6',
      });

      assert.strictEqual(result, false);
      assert.strictEqual(
        runtimeMeta.actionFormulaInvocation.media,
        '__ATTACHMENT__:{"name":"poster.png","type":"image/png","pending":true}',
      );
      assert.deepStrictEqual(runtimeMeta.actionFormulaInvocation.deferredAction, {
        source: 'INSTAGRAM_POST(@B20, "Launch day")',
        kind: 'channel',
        formulaName: 'INSTAGRAM_POST',
        preview: 'instagram post',
      });
    });

    it('instagram publishable attachment converts PNG workbook artifacts to JPEG derivatives', async function () {
      const { PNG } = await import('pngjs');
      const {
        Artifacts,
        createBinaryArtifact,
        getArtifactBinary,
      } = await import('../imports/api/artifacts/index.js');
      const {
        ensureInstagramPublishableAttachment,
      } = await import('../imports/api/channels/server/handlers/instagram.js');

      const image = new PNG({ width: 1, height: 1 });
      image.data[0] = 255;
      image.data[1] = 64;
      image.data[2] = 32;
      image.data[3] = 255;
      const pngBuffer = PNG.sync.write(image);
      const sourceArtifact = await createBinaryArtifact({
        base64Data: pngBuffer.toString('base64'),
        mimeType: 'image/png',
        fileName: 'poster.png',
      });
      let derivativeArtifactId = '';

      try {
        const publishable = await ensureInstagramPublishableAttachment(
          {
            name: 'poster.png',
            type: 'image/png',
            binaryArtifactId: String(sourceArtifact && sourceArtifact._id || ''),
            downloadUrl: `/artifacts/${String(sourceArtifact && sourceArtifact._id || '')}`,
            previewUrl: `/artifacts/${String(sourceArtifact && sourceArtifact._id || '')}`,
          },
          {
            publicBaseUrl: 'https://files.example.test',
          },
        );

        derivativeArtifactId = String(publishable && publishable.binaryArtifactId || '');
        assert.strictEqual(publishable.type, 'image/jpeg');
        assert.strictEqual(publishable.name, 'poster.jpg');
        assert.ok(derivativeArtifactId);
        assert.notStrictEqual(derivativeArtifactId, String(sourceArtifact && sourceArtifact._id || ''));
        assert.strictEqual(
          publishable.downloadUrl,
          `https://files.example.test/artifacts/${derivativeArtifactId}`,
        );

        const derivative = await getArtifactBinary(derivativeArtifactId);
        assert.ok(derivative);
        assert.strictEqual(derivative.mimeType, 'image/jpeg');
        assert.strictEqual(derivative.fileName, 'poster.jpg');
        assert.ok(Buffer.isBuffer(derivative.buffer));
        assert.ok(derivative.buffer.length > 0);
      } finally {
        if (derivativeArtifactId) {
          await Artifacts.removeAsync({ _id: derivativeArtifactId });
        }
        await Artifacts.removeAsync({ _id: String(sourceArtifact && sourceArtifact._id || '') });
      }
    });

    it('rejects Twitter/X attachments before calling the API', async function () {
      const { sendTwitterMessage } =
        await import('../imports/api/channels/server/handlers/twitter.js');

      await assert.rejects(
        () =>
          sendTwitterMessage({
            settings: {
              accessToken: 'token',
              apiBaseUrl: 'https://api.x.com',
            },
            attachments: [{ name: 'logo.png' }],
          }),
        /does not support attachments yet/,
      );
    });

    it('parses slash-send channel commands', async function () {
      const {
        buildChannelSendAttachmentsFromPreparedPrompt,
        buildChannelSendBodyFromPreparedPrompt,
        parseChannelSendCommand,
        stripChannelSendFileAndImagePlaceholders,
      } = await import('../imports/api/channels/commands.js');

      assert.deepStrictEqual(parseChannelSendCommand('/tg hello from sheet'), {
        label: 'tg',
        message: 'hello from sheet',
      });
      assert.deepStrictEqual(parseChannelSendCommand('/tg:send:message'), {
        label: 'tg',
        message: 'message',
      });
      assert.deepStrictEqual(parseChannelSendCommand('/tg:send:hello'), {
        label: 'tg',
        message: 'hello',
      });
      assert.deepStrictEqual(
        parseChannelSendCommand(
          '/sf:send:{"to":"zentelechia@gmail.com","subj":"Hi","body":"hello"}',
        ),
        {
          label: 'sf',
          message: '{"to":"zentelechia@gmail.com","subj":"Hi","body":"hello"}',
        },
      );
      assert.strictEqual(parseChannelSendCommand('plain text'), null);

      assert.strictEqual(
        buildChannelSendBodyFromPreparedPrompt({
          userPrompt: 'hello',
          userContent: [
            { type: 'text', text: 'hello <attached file: policy.txt>' },
            { type: 'text', text: 'Attached file: policy.txt\n\nPolicy body' },
          ],
        }),
        'hello <attached file: policy.txt>\n\nAttached file: policy.txt\n\nPolicy body',
      );
      assert.strictEqual(
        buildChannelSendBodyFromPreparedPrompt({
          userPrompt: '<attached image: logo.png> okok',
        }),
        'okok',
      );
      assert.strictEqual(
        stripChannelSendFileAndImagePlaceholders(
          '<attached file: policy.txt> hello',
        ),
        'hello',
      );
      assert.deepStrictEqual(
        buildChannelSendAttachmentsFromPreparedPrompt({
          imageAttachments: [
            {
              name: 'logo.png',
              type: 'image/png',
              downloadUrl: '/artifacts/logo',
            },
          ],
          textAttachments: [
            {
              name: 'policy.pdf',
              type: 'application/pdf',
              downloadUrl: '/artifacts/policy',
            },
          ],
        }),
        [
          {
            name: 'logo.png',
            type: 'image/png',
            binaryArtifactId: '',
            downloadUrl: '/artifacts/logo',
          },
          {
            name: 'policy.pdf',
            type: 'application/pdf',
            binaryArtifactId: '',
            downloadUrl: '/artifacts/policy',
          },
        ],
      );
    });

    it('collects and injects channel mentions into AI prompts', async function () {
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');
      const { formatChannelEventForPrompt } =
        await import('../imports/api/channels/mentioning.js');

      const storageService = {
        getCellValue() {
          return '';
        },
        getCellState() {
          return 'resolved';
        },
        resolveNamedCell() {
          return null;
        },
      };
      const formulaEngine = new FormulaEngine(
        storageService,
        {},
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        ['A1'],
      );

      const dependencies = formulaEngine.collectAIPromptDependencies(
        'sheet-1',
        'summarize /sf in one sentence',
      );
      assert.ok(
        dependencies.some(
          (item) => item && item.kind === 'channel' && item.label === 'sf',
        ),
      );
      assert.strictEqual(
        formulaEngine.arePromptDependenciesResolved(
          'sheet-1',
          'summarize /sf',
          { channelPayloads: {} },
        ),
        false,
      );

      const prepared = formulaEngine.prepareAIPrompt(
        'sheet-1',
        'summarize /sf in one sentence',
        {},
        {
          channelPayloads: {
            sf: {
              label: 'sf',
              event: 'message.new',
              subject: 'New task',
              from: ['boss@example.com'],
              text: 'Please prepare the weekly summary.',
            },
          },
        },
      );

      assert.match(prepared.userPrompt, /Event: message\.new/);
      assert.match(prepared.userPrompt, /Subject: New task/);
      assert.match(prepared.userPrompt, /Please prepare the weekly summary\./);

      const withoutAttachments = formatChannelEventForPrompt(
        {
          label: 'sf',
          subject: 'New task',
          text: 'Please prepare the weekly summary.',
          attachments: [{ name: 'invoice.pdf', content: 'invoice body' }],
        },
        { includeAttachments: false },
      );
      assert.doesNotMatch(withoutAttachments, /Attachments:/);

      const withAttachments = formatChannelEventForPrompt(
        {
          label: 'sf',
          subject: 'New task',
          text: 'Please prepare the weekly summary.',
          attachments: [{ name: 'invoice.pdf', content: 'invoice body' }],
        },
        { includeAttachments: true },
      );
      assert.match(withAttachments, /Attachments:/);
    });

    it('sends file mentions as attached text content while preserving prompt text', async function () {
      const { buildChannelSendBodyFromPreparedPrompt } =
        await import('../imports/api/channels/commands.js');
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');

      const storageService = {
        getCellValue(sheetId, cellId) {
          if (cellId === 'A1') {
            return '__ATTACHMENT__:{"name":"policy.txt","type":"text/plain","content":"Policy body"}';
          }
          return '';
        },
        getCellState() {
          return 'resolved';
        },
        getCellDisplayValue() {
          return '';
        },
        resolveNamedCell(name) {
          if (name === 'file') return { sheetId: 'sheet-1', cellId: 'A1' };
          return null;
        },
      };
      const formulaEngine = new FormulaEngine(
        storageService,
        {},
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        ['A1', 'B1'],
      );

      const prepared = formulaEngine.prepareAIPrompt(
        'sheet-1',
        'summarize @file briefly',
        {},
        { channelPayloads: {} },
      );

      assert.strictEqual(
        prepared.userPrompt,
        'summarize <attached file: policy.txt> briefly',
      );
      assert.ok(Array.isArray(prepared.userContent));
      assert.deepStrictEqual(prepared.userContent[0], {
        type: 'text',
        text: 'summarize <attached file: policy.txt> briefly',
      });
      assert.deepStrictEqual(prepared.userContent[1], {
        type: 'text',
        text: 'Attached file: policy.txt\n\nPolicy body',
      });
      assert.deepStrictEqual(prepared.textAttachments, [
        {
          sheetId: 'sheet-1',
          cellId: 'A1',
          name: 'policy.txt',
          type: 'text/plain',
          binaryArtifactId: '',
          url: '',
          downloadUrl: '',
          previewUrl: '',
          content: 'Policy body',
        },
      ]);
      assert.strictEqual(
        buildChannelSendBodyFromPreparedPrompt(prepared),
        'summarize <attached file: policy.txt> briefly\n\nAttached file: policy.txt\n\nPolicy body',
      );
    });

    it('sends DRIVE_FILE mentions as attached text content while preserving prompt text', async function () {
      const { buildChannelSendBodyFromPreparedPrompt } =
        await import('../imports/api/channels/commands.js');
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');

      const computedAttachment =
        '__ATTACHMENT__:{"name":"policy.txt","type":"text/plain","content":"Policy body","binaryArtifactId":"bin-drive","contentArtifactId":"txt-drive"}';
      const storageService = {
        getCellValue(sheetId, cellId) {
          if (cellId === 'A1') {
            return '=DRIVE_FILE("file-123")';
          }
          return '';
        },
        getCellComputedValue(sheetId, cellId) {
          if (cellId === 'A1') return computedAttachment;
          return '';
        },
        getCellState() {
          return 'resolved';
        },
        getCellDisplayValue(sheetId, cellId) {
          if (cellId === 'A1') return 'policy.txt';
          return '';
        },
        resolveNamedCell(name) {
          if (name === 'drive_file') return { sheetId: 'sheet-1', cellId: 'A1' };
          return null;
        },
      };
      const formulaEngine = new FormulaEngine(
        storageService,
        {},
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        ['A1', 'B1'],
      );

      const prepared = formulaEngine.prepareAIPrompt(
        'sheet-1',
        'summarize @drive_file briefly',
        {},
        { channelPayloads: {} },
      );

      assert.strictEqual(
        prepared.userPrompt,
        'summarize <attached file: policy.txt> briefly',
      );
      assert.deepStrictEqual(prepared.userContent[1], {
        type: 'text',
        text: 'Attached file: policy.txt\n\nPolicy body',
      });
      assert.deepStrictEqual(prepared.textAttachments, [
        {
          sheetId: 'sheet-1',
          cellId: 'A1',
          name: 'policy.txt',
          type: 'text/plain',
          binaryArtifactId: 'bin-drive',
          url: '',
          downloadUrl: '',
          previewUrl: '',
          content: 'Policy body',
        },
      ]);
      assert.strictEqual(
        buildChannelSendBodyFromPreparedPrompt(prepared),
        'summarize <attached file: policy.txt> briefly\n\nAttached file: policy.txt\n\nPolicy body',
      );
    });

    it('hydrates attachment mentions from content artifacts when inline content is externalized', async function () {
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');

      const storageService = {
        getCellValue(sheetId, cellId) {
          if (cellId === 'A1') {
            return '__ATTACHMENT__:{"name":"policy.pdf","type":"application/pdf","content":"[Attached file: policy.pdf]","contentArtifactId":"txt-artifact"}';
          }
          if (cellId === 'B1') {
            return '=A1';
          }
          return '';
        },
        getCellComputedValue() {
          return '';
        },
        getCellState() {
          return 'resolved';
        },
        getCellDisplayValue(sheetId, cellId) {
          if (cellId === 'A1') return 'policy.pdf';
          return '';
        },
        resolveNamedCell() {
          return null;
        },
      };
      const formulaEngine = new FormulaEngine(
        storageService,
        {},
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        ['A1', 'B1'],
      );
      formulaEngine.resolveAttachmentArtifactText = function (artifactId) {
        return artifactId === 'txt-artifact' ? 'Policy body' : '';
      };

      assert.strictEqual(
        formulaEngine.evaluateCell('sheet-1', 'A1', {}),
        'Policy body',
      );
    });

    it('strips attached image placeholders from AI text parts while preserving image content parts', async function () {
      const { AIService } =
        await import('../imports/ui/metacell/runtime/ai-service.js');
      const { aiMethods } =
        await import('../imports/engine/formula-engine/ai-methods.js');

      const cleanedPrompt = aiMethods.stripAIPromptImagePlaceholders(
        'how many people on <attached image: team.jpg> - return a number only',
      );
      assert.strictEqual(
        cleanedPrompt,
        'how many people in this image - return a number only',
      );

      const aiService = new AIService({
        getCacheValue() {
          return undefined;
        },
        setCacheValue() {},
      });
      assert.deepStrictEqual(
        aiService.buildUserMessageContent('', [
          { type: 'text', text: cleanedPrompt },
          {
            type: 'image_url',
            image_url: { url: 'data:image/jpeg;base64,abc' },
          },
        ]),
        [
          {
            type: 'text',
            text: 'how many people in this image - return a number only',
          },
          {
            type: 'image_url',
            image_url: { url: 'data:image/jpeg;base64,abc' },
          },
        ],
      );
    });

    it('parses list and table AI prompts without channel shortcuts', async function () {
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');

      const storageService = {
        getCellValue() {
          return '';
        },
        getCellState() {
          return 'resolved';
        },
        resolveNamedCell() {
          return null;
        },
      };
      const formulaEngine = new FormulaEngine(
        storageService,
        {},
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        ['A1'],
      );

      const listSpec = formulaEngine.parseListShortcutSpec(
        '/sf any payment requests?',
      );
      assert.deepStrictEqual(listSpec, {
        prompt: '/sf any payment requests?',
        includeAttachments: false,
        days: 1,
        placeholder: '',
      });

      const listAttachmentSpec = formulaEngine.parseListShortcutSpec(
        '+7 /sf any payment requests?',
      );
      assert.deepStrictEqual(listAttachmentSpec, {
        prompt: '/sf any payment requests?',
        includeAttachments: true,
        days: 7,
        placeholder: '',
      });

      assert.deepStrictEqual(
        formulaEngine.parseTablePromptSpec('compare @idea;4;6'),
        {
          prompt: 'compare @idea',
          cols: 4,
          rows: 6,
          placeholder: '',
        },
      );
    });

    it('builds default settings from discovered AI providers', async function () {
      const {
        DEFAULT_AI_PROVIDERS,
        DEFAULT_SETTINGS_ID,
        ensureDefaultSettings,
        AppSettings,
      } = await import('../imports/api/settings/index.js');

      await AppSettings.removeAsync({ _id: DEFAULT_SETTINGS_ID });
      const settings = await ensureDefaultSettings();

      try {
        assert.strictEqual(settings._id, DEFAULT_SETTINGS_ID);
        assert.strictEqual(
          settings.aiProviders.length,
          DEFAULT_AI_PROVIDERS.length,
        );
        assert.ok(settings.aiProviders.some((item) => item.id === 'openai'));
        assert.ok(settings.aiProviders.some((item) => item.id === 'aws-bedrock'));
        assert.ok(settings.aiProviders.some((item) => item.id === 'lm-studio'));
      } finally {
        await AppSettings.removeAsync({ _id: DEFAULT_SETTINGS_ID });
        await ensureDefaultSettings();
      }
    });

    it('removes a communication channel instance by id', async function () {
      const {
        DEFAULT_SETTINGS_ID,
        ensureDefaultSettings,
        AppSettings,
      } = await import('../imports/api/settings/index.js');

      await ensureDefaultSettings();
      const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
      const originalChannels = structuredClone(
        Array.isArray(current && current.communicationChannels)
          ? current.communicationChannels
          : [],
      );

      try {
        await invokeRpc('settings.addCommunicationChannel', 'google-drive');
        const afterAdd = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
        const nextChannels = Array.isArray(afterAdd && afterAdd.communicationChannels)
          ? afterAdd.communicationChannels
          : [];
        const addedChannel = nextChannels.find(
          (channel) =>
            channel &&
            String(channel.connectorId || '') === 'google-drive' &&
            !originalChannels.some((item) => item && item.id === channel.id),
        );

        assert.ok(addedChannel, 'expected a google-drive channel to be added');

        await invokeRpc(
          'settings.removeCommunicationChannel',
          String(addedChannel.id || ''),
        );

        const afterRemove = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
        const removedChannels = Array.isArray(afterRemove && afterRemove.communicationChannels)
          ? afterRemove.communicationChannels
          : [];
        assert.ok(
          !removedChannels.some(
            (channel) => channel && String(channel.id || '') === String(addedChannel.id || ''),
          ),
          'expected the added channel to be removed',
        );
      } finally {
        await AppSettings.updateAsync(
          { _id: DEFAULT_SETTINGS_ID },
          {
            $set: {
              communicationChannels: originalChannels,
              updatedAt: new Date(),
            },
          },
        );
      }
    });

    it('builds OpenAI responses input for multimodal messages and extracts output text', async function () {
      const { buildOpenAIResponsesInput, extractOpenAIResponsesText } =
        await import('../imports/api/ai/index.js');

      assert.deepStrictEqual(
        buildOpenAIResponsesInput([
          {
            role: 'user',
            content: [
              { type: 'text', text: 'What do you see in this image?' },
              {
                type: 'image_url',
                image_url: { url: 'data:image/png;base64,abc' },
              },
            ],
          },
        ]),
        [
          {
            role: 'user',
            content: [
              {
                type: 'input_text',
                text: 'What do you see in this image?',
              },
              {
                type: 'input_image',
                image_url: 'data:image/png;base64,abc',
              },
            ],
          },
        ],
      );

      assert.strictEqual(
        extractOpenAIResponsesText({
          output: [
            {
              content: [
                { type: 'output_text', text: '1' },
                { type: 'ignored', text: 'x' },
              ],
            },
          ],
        }),
        '1',
      );
    });

    it('saves workbook cell content in ', async function () {
      const { Sheets } = await import('../imports/api/sheets/index.js');
      const { decodeWorkbookDocument } =
        await import('../imports/api/sheets/workbook-codec.js');

      const sheetId = await invokeRpc('sheets.create', 'Test Save Workbook');

      try {
        const workbook = {
          version: 1,
          tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
          activeTabId: 'sheet-1',
          aiMode: 'auto',
          namedCells: {},
          sheets: {
            'sheet-1': {
              cells: {
                A1: {
                  source: 'hello world',
                  sourceType: 'raw',
                  value: 'hello world',
                  state: 'resolved',
                  generatedBy: '',
                  version: 1,
                },
              },
              columnWidths: {},
              rowHeights: {},
              reportContent: '',
            },
          },
          caches: {},
          globals: {},
        };

        await invokeRpc('sheets.saveWorkbook', 
          sheetId,
          workbook,
        );

        const saved = await Sheets.findOneAsync(sheetId);
        assert.ok(saved);
        assert.strictEqual(typeof saved.storage, 'undefined');

        const decodedWorkbook = decodeWorkbookDocument(saved.workbook || {});
        assert.strictEqual(
          decodedWorkbook.sheets['sheet-1'].cells.A1.source,
          'hello world',
        );
        assert.strictEqual(
          decodedWorkbook.sheets['sheet-1'].cells.A1.value,
          'hello world',
        );
      } finally {
        await Sheets.removeAsync({ _id: sheetId });
      }
    });

    it('computes and persists formula cell values', async function () {
      const { Sheets } = await import('../imports/api/sheets/index.js');
      const { decodeWorkbookDocument } =
        await import('../imports/api/sheets/workbook-codec.js');

      const sheetId = await invokeRpc('sheets.create', 'Test Compute Workbook');

      try {
        const workbook = {
          version: 1,
          tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
          activeTabId: 'sheet-1',
          aiMode: 'auto',
          namedCells: {},
          sheets: {
            'sheet-1': {
              cells: {
                A1: {
                  source: 'alpha',
                  sourceType: 'raw',
                  value: 'alpha',
                  state: 'resolved',
                  generatedBy: '',
                  version: 1,
                },
                B1: {
                  source: '=A1',
                  sourceType: 'formula',
                  value: '',
                  state: 'stale',
                  generatedBy: '',
                  version: 1,
                },
              },
              columnWidths: {},
              rowHeights: {},
              reportContent: '',
            },
          },
          caches: {},
          globals: {},
        };

        await invokeRpc('sheets.saveWorkbook', 
          sheetId,
          workbook,
        );
        const result = await invokeRpc('sheets.computeGrid', sheetId, 'sheet-1', {});

        assert.strictEqual(result.values.B1, 'alpha');

        const saved = await Sheets.findOneAsync(sheetId);
        const decodedWorkbook = decodeWorkbookDocument(saved.workbook || {});
        assert.strictEqual(
          decodedWorkbook.sheets['sheet-1'].cells.B1.value,
          'alpha',
        );
        assert.strictEqual(
          decodedWorkbook.sheets['sheet-1'].cells.B1.state,
          'resolved',
        );
      } finally {
        await Sheets.removeAsync({ _id: sheetId });
      }
    });

    it('creates a precomputed formula test workbook', async function () {
      const { Sheets } = await import('../imports/api/sheets/index.js');
      const { decodeWorkbookDocument } =
        await import('../imports/api/sheets/workbook-codec.js');

      const sheetId = await invokeRpc('sheets.createFormulaTestWorkbook');

      try {
        const saved = await Sheets.findOneAsync(sheetId);
        assert.ok(saved);
        assert.strictEqual(saved.name, 'Formula Test Bench');

        const workbook = decodeWorkbookDocument(saved.workbook || {});
        assert.strictEqual(workbook.tabs.length, 3);
        assert.strictEqual(workbook.activeTabId, 'sheet-1');
        assert.deepStrictEqual(workbook.namedCells.base_value, {
          sheetId: 'sheet-1',
          cellId: 'J2',
        });
        assert.deepStrictEqual(workbook.namedCells.edit_value, {
          sheetId: 'sheet-1',
          cellId: 'J10',
        });
        assert.deepStrictEqual(workbook.namedCells.idea, {
          sheetId: 'sheet-3',
          cellId: 'J2',
        });
        assert.deepStrictEqual(workbook.namedCells.plans, {
          sheetId: 'sheet-2',
          startCellId: 'A2',
          endCellId: 'C4',
        });

        assert.strictEqual(workbook.sheets['sheet-1'].cells.B5.value, '30');
        assert.strictEqual(workbook.sheets['sheet-1'].cells.D5.value, 'PASS');
        assert.strictEqual(workbook.sheets['sheet-1'].cells.B18.value, '20');
        assert.strictEqual(workbook.sheets['sheet-1'].cells.D18.value, 'PASS');
        assert.strictEqual(
          workbook.sheets['sheet-1'].cells.B21.value,
          'pro,20,growth',
        );
        assert.strictEqual(workbook.sheets['sheet-1'].cells.D21.value, 'PASS');
        assert.strictEqual(workbook.sheets['sheet-1'].cells.B27.value, '10');
        assert.strictEqual(workbook.sheets['sheet-1'].cells.D27.value, 'PASS');
        assert.strictEqual(workbook.sheets['sheet-1'].cells.J10.source, '55');
        assert.strictEqual(workbook.sheets['sheet-1'].cells.B29.value, '55');
        assert.strictEqual(workbook.sheets['sheet-1'].cells.D29.value, 'PASS');
        assert.strictEqual(workbook.sheets['sheet-1'].cells.B30.value, '11');
        assert.strictEqual(workbook.sheets['sheet-1'].cells.D30.value, 'PASS');
        assert.strictEqual(
          workbook.sheets['sheet-3'].cells.A2.source,
          "'@idea: write a one-line value proposition",
        );
        assert.strictEqual(
          workbook.sheets['sheet-3'].cells.A3.source,
          '>5 target customer segments for @idea, one per row',
        );
        assert.strictEqual(
          workbook.sheets['sheet-3'].cells.A4.source,
          '# summarize @website in 3 bullets',
        );
        assert.strictEqual(
          workbook.sheets['sheet-3'].cells.J2.source,
          'AI spreadsheet copilot for finance teams',
        );
      } finally {
        await Sheets.removeAsync({ _id: sheetId });
      }
    });

    it('creates an AI startup financial model workbook', async function () {
      const { Sheets } = await import('../imports/api/sheets/index.js');
      const { decodeWorkbookDocument } =
        await import('../imports/api/sheets/workbook-codec.js');

      const sheetId = await invokeRpc('sheets.createFinancialModelWorkbook');

      try {
        const saved = await Sheets.findOneAsync(sheetId);
        assert.ok(saved);
        assert.strictEqual(saved.name, 'AI Startup Financial Model');

        const workbook = decodeWorkbookDocument(saved.workbook || {});
        assert.strictEqual(workbook.tabs.length, 3);
        assert.strictEqual(workbook.activeTabId, 'sheet-2');
        assert.deepStrictEqual(workbook.namedCells.price_per_customer, {
          sheetId: 'sheet-1',
          cellId: 'B2',
        });
        assert.deepStrictEqual(workbook.namedCells.current_mrr, {
          sheetId: 'sheet-2',
          cellId: 'G3',
        });
        assert.deepStrictEqual(workbook.namedCells.current_cash, {
          sheetId: 'sheet-2',
          cellId: 'G6',
        });

        assert.strictEqual(workbook.sheets['sheet-2'].cells.B2.value, '12');
        assert.strictEqual(workbook.sheets['sheet-2'].cells.B3.value, '5988');
        assert.strictEqual(workbook.sheets['sheet-2'].cells.B7.value, '71856');
        assert.strictEqual(workbook.sheets['sheet-2'].cells.B10.value, 'Alive');
        assert.strictEqual(
          workbook.sheets['sheet-3'].cells.A2.source,
          "'Write a one-line investor update for @company_idea with MRR @current_mrr and cash @current_cash",
        );
        assert.strictEqual(
          workbook.sheets['sheet-3'].cells.A3.source,
          '>5 reasons why @icp would buy @company_idea at @price_per_customer per month',
        );
        assert.strictEqual(
          workbook.sheets['sheet-3'].cells.J2.source,
          'AI copilot for RevOps teams',
        );
      } finally {
        await Sheets.removeAsync({ _id: sheetId });
      }
    });

    it('persists dependency graph edges for cells, named refs, channels, and attachments', async function () {
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');
      const { WorkbookStorageAdapter } =
        await import('../imports/engine/workbook-storage-adapter.js');
      const { StorageService } =
        await import('../imports/engine/storage-service.js');

      const workbook = {
        version: 1,
        tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        activeTabId: 'sheet-1',
        aiMode: 'auto',
        namedCells: {
          file: { sheetId: 'sheet-1', cellId: 'A1' },
        },
        sheets: {
          'sheet-1': {
            cells: {
              A1: {
                source:
                  '__ATTACHMENT__:{"name":"policy.txt","type":"text/plain","content":"Policy body"}',
                sourceType: 'raw',
                value:
                  '__ATTACHMENT__:{"name":"policy.txt","type":"text/plain","content":"Policy body"}',
                state: 'resolved',
                error: '',
                generatedBy: '',
                version: 1,
              },
              B1: {
                source: 'summarize @file for /sf',
                sourceType: 'formula',
                value: '',
                state: 'stale',
                error: '',
                generatedBy: '',
                version: 1,
                meta: { ai: { resultMode: 'value' } },
              },
            },
            columnWidths: {},
            rowHeights: {},
            reportContent: '',
          },
        },
        caches: {},
        globals: {},
      };

      const adapter = new WorkbookStorageAdapter(workbook);
      const storageService = new StorageService(adapter);
      const formulaEngine = new FormulaEngine(
        storageService,
        {
          ask() {
            return 'summary';
          },
        },
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        ['A1', 'B1'],
      );
      const dependencyCollector = {
        cells: [],
        namedRefs: [],
        channelLabels: [],
        attachments: [],
        addCell(sheetId, cellId) {
          if (
            !this.cells.some(
              (item) => item.sheetId === sheetId && item.cellId === cellId,
            )
          ) {
            this.cells.push({ sheetId, cellId });
          }
        },
        addNamedRef(name) {
          if (this.namedRefs.indexOf(name) === -1) this.namedRefs.push(name);
        },
        addChannel(label) {
          if (this.channelLabels.indexOf(label) === -1)
            this.channelLabels.push(label);
        },
        addAttachment(sheetId, cellId) {
          if (
            !this.attachments.some(
              (item) => item.sheetId === sheetId && item.cellId === cellId,
            )
          ) {
            this.attachments.push({ sheetId, cellId });
          }
        },
      };

      formulaEngine.evaluateCell(
        'sheet-1',
        'B1',
        {},
        {
          channelPayloads: {
            sf: {
              label: 'sf',
              event: 'message.new',
              subject: 'Policy review',
              text: 'Please summarize the latest policy',
            },
          },
          dependencyCollector,
        },
      );
      storageService.setCellDependencies('sheet-1', 'B1', dependencyCollector);

      const graph = storageService.getDependencyGraph().byCell || {};
      const entry = graph['sheet-1:B1'];

      assert.ok(entry);
      assert.deepStrictEqual(entry.namedRefs, ['file']);
      assert.deepStrictEqual(entry.channelLabels, ['sf']);
      assert.ok(
        entry.cells.some(
          (item) => item.sheetId === 'sheet-1' && item.cellId === 'A1',
        ),
      );
      assert.ok(
        entry.attachments.some(
          (item) => item.sheetId === 'sheet-1' && item.cellId === 'A1',
        ),
      );
    });

    it('clears reverse dependency graph entries when deleting a source cell', async function () {
      const { WorkbookStorageAdapter, createEmptyWorkbook } =
        await import('../imports/engine/workbook-storage-adapter.js');

      const adapter = new WorkbookStorageAdapter(createEmptyWorkbook());
      adapter.setTabs([{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }]);
      adapter.setActiveTabId('sheet-1');
      adapter.setCellSource('sheet-1', 'A1', 'seed');
      adapter.setCellSource('sheet-1', 'B1', '=A1');
      adapter.setCellDependencies('sheet-1', 'B1', {
        cells: [{ sheetId: 'sheet-1', cellId: 'A1' }],
        namedRefs: [],
        channelLabels: [],
        attachments: [],
      });

      let graph = adapter.getDependencyGraph();
      assert.deepStrictEqual(graph.dependentsByCell['sheet-1:A1'], [
        'sheet-1:B1',
      ]);

      adapter.setCellSource('sheet-1', 'B1', '');
      graph = adapter.getDependencyGraph();

      assert.strictEqual(graph.byCell['sheet-1:B1'], undefined);
      assert.strictEqual(graph.dependentsByCell['sheet-1:A1'], undefined);
      assert.strictEqual(adapter.getCellSource('sheet-1', 'B1'), '');
    });

    it('drops empty dependency entries instead of storing no-op byCell records', async function () {
      const { WorkbookStorageAdapter, createEmptyWorkbook } =
        await import('../imports/engine/workbook-storage-adapter.js');

      const adapter = new WorkbookStorageAdapter(createEmptyWorkbook());
      adapter.setTabs([{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }]);
      adapter.setActiveTabId('sheet-1');
      adapter.setCellSource('sheet-1', 'B1', '=1+1');

      adapter.setCellDependencies('sheet-1', 'B1', {
        cells: [],
        namedRefs: [],
        channelLabels: [],
        attachments: [],
      });

      const graph = adapter.getDependencyGraph();
      assert.strictEqual(graph.byCell['sheet-1:B1'], undefined);
      assert.deepStrictEqual(adapter.getCellDependencies('sheet-1', 'B1'), {
        cells: [],
        namedRefs: [],
        channelLabels: [],
        attachments: [],
      });
    });

    it('persists #REF! and hint for missing sheet dependencies', async function () {
      const { Sheets } = await import('../imports/api/sheets/index.js');
      const { computeSheetSnapshot } =
        await import('../imports/api/sheets/server/compute.js');
      const { decodeWorkbookDocument } =
        await import('../imports/api/sheets/workbook-codec.js');

      const sheetId = await invokeRpc('sheets.create', 'Test Missing Sheet Ref');

      try {
        const workbook = {
          version: 1,
          tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
          activeTabId: 'sheet-1',
          aiMode: 'auto',
          namedCells: {},
          sheets: {
            'sheet-1': {
              cells: {
                A1: {
                  source: "=@'delete test'!D14",
                  sourceType: 'formula',
                  value: '',
                  state: 'stale',
                  error: '',
                  generatedBy: '',
                  version: 1,
                },
              },
              columnWidths: {},
              rowHeights: {},
              reportContent: '',
            },
          },
          caches: {},
          globals: {},
        };

        let persistedWorkbook = workbook;
        const result = await computeSheetSnapshot({
          sheetDocumentId: sheetId,
          workbookData: workbook,
          activeSheetId: 'sheet-1',
          persistWorkbook: async (nextWorkbook) => {
            persistedWorkbook = nextWorkbook;
          },
        });

        assert.strictEqual(result.values.A1, '#REF!');

        const decodedWorkbook = decodeWorkbookDocument(persistedWorkbook);
        const cell = decodedWorkbook.sheets['sheet-1'].cells.A1;
        assert.strictEqual(cell.value, '#REF!');
        assert.strictEqual(cell.state, 'error');
        assert.match(String(cell.error || ''), /Unknown sheet: delete test/);
      } finally {
        await Sheets.removeAsync({ _id: sheetId });
      }
    });

    it('surfaces AI provider errors with returned error text', async function () {
      const { AIService } =
        await import('../imports/ui/metacell/runtime/ai-service.js');

      const storage = {
        getAIMode() {
          return 'auto';
        },
        getCacheValue() {
          return undefined;
        },
        setCacheValue() {},
      };

      const service = new AIService(storage, () => {}, {
        sheetDocumentId: 'sheet-doc',
        getActiveSheetId: () => 'sheet-1',
      });

      service.requestChat = () => Promise.reject(new Error('model is wrong'));
      service.enrichPromptWithFetchedUrls = (prompt) => Promise.resolve(prompt);

      service.requestAsk('hello', 'AI_CACHE:\n---\nhello', false, '', null);
      await tick();

      assert.strictEqual(
        service.cache['AI_CACHE:\n---\nhello'],
        '#AI_ERROR: model is wrong',
      );
    });

    it('fetches URL markdown and injects it into AI prompts before request', async function () {
      const { AIService } =
        await import('../imports/ui/metacell/runtime/ai-service.js');

      const storage = {
        getAIMode() {
          return 'auto';
        },
        getCacheValue() {
          return undefined;
        },
        setCacheValue() {},
      };

      const service = new AIService(storage, () => {}, {
        sheetDocumentId: 'sheet-doc',
        getActiveSheetId: () => 'sheet-1',
      });

      let capturedMessages = null;
      service.fetchUrlAsMarkdown = (url) => {
        assert.strictEqual(url, 'https://metacells.dev');
        return Promise.resolve('# MetaCells\n\nAI spreadsheet runtime');
      };
      service.requestChat = (messages) => {
        capturedMessages = messages;
        return Promise.resolve('ok');
      };

      service.requestAsk(
        'summarize https://metacells.dev',
        'AI_CACHE:\n---\nsummarize https://metacells.dev',
        false,
        '',
        null,
      );
      await tick();

      assert.ok(Array.isArray(capturedMessages));
      assert.strictEqual(capturedMessages.length, 1);
      assert.strictEqual(capturedMessages[0].role, 'user');
      assert.ok(
        String(capturedMessages[0].content || '').includes('summarize'),
      );
      assert.ok(
        String(capturedMessages[0].content || '').includes('<CONTENT START>'),
      );
      assert.ok(
        String(capturedMessages[0].content || '').includes(
          '# MetaCells\n\nAI spreadsheet runtime',
        ),
      );
      assert.ok(
        !String(capturedMessages[0].content || '').includes(
          'https://metacells.dev',
        ),
      );
    });

    it('dedupes and caches table AI requests for identical prompts', async function () {
      const { AIService } =
        await import('../imports/ui/metacell/runtime/ai-service.js');

      const cache = Object.create(null);
      const storage = {
        getAIMode() {
          return 'auto';
        },
        getCacheValue(key) {
          return cache[key];
        },
        setCacheValue(key, value) {
          cache[key] = value;
        },
      };

      const service = new AIService(storage, () => {}, {
        sheetDocumentId: 'sheet-doc',
        getActiveSheetId: () => 'sheet-1',
      });

      let requestCount = 0;
      service.requestChat = () => {
        requestCount += 1;
        return Promise.resolve(
          '| Name | GDP |\n| --- | --- |\n| Japan | 4.3 |',
        );
      };
      service.enrichPromptWithFetchedUrls = (prompt) => Promise.resolve(prompt);

      const first = service.askTable(
        'top states in ASIA and their metrics: name',
        1,
        5,
        {},
      );
      const second = service.askTable(
        'top states in ASIA and their metrics: name',
        1,
        5,
        {},
      );

      const [firstMatrix, secondMatrix] = await Promise.all([first, second]);
      assert.strictEqual(requestCount, 1);
      assert.deepStrictEqual(firstMatrix, [['Name'], ['Japan']]);
      assert.deepStrictEqual(secondMatrix, [['Name'], ['Japan']]);

      const thirdMatrix = await service.askTable(
        'top states in ASIA and their metrics: name',
        1,
        5,
        {},
      );
      assert.strictEqual(requestCount, 1);
      assert.deepStrictEqual(thirdMatrix, [['Name'], ['Japan']]);
    });

    it('runs table onResult before invalidate so spill data is ready for rerender', async function () {
      const { AIService } =
        await import('../imports/ui/metacell/runtime/ai-service.js');

      const events = [];
      const storage = {
        getAIMode() {
          return 'auto';
        },
        getCacheValue() {
          return undefined;
        },
        setCacheValue() {},
      };

      const service = new AIService(
        storage,
        () => {
          events.push('invalidate');
        },
        {
          sheetDocumentId: 'sheet-doc',
          getActiveSheetId: () => 'sheet-1',
        },
      );

      service.requestChat = () =>
        Promise.resolve('| Name | GDP |\n| --- | --- |\n| Japan | 4.3 |');
      service.enrichPromptWithFetchedUrls = (prompt) => Promise.resolve(prompt);

      const matrix = await service.askTable('top states in ASIA', 2, 5, {
        onResult(value) {
          events.push('result');
          assert.deepStrictEqual(value, [
            ['Name', 'GDP'],
            ['Japan', '4.3'],
          ]);
        },
      });

      assert.deepStrictEqual(matrix, [
        ['Name', 'GDP'],
        ['Japan', '4.3'],
      ]);
      assert.deepStrictEqual(events, ['result', 'invalidate']);
    });

    it('ignores stale list spill results after the source formula changes', async function () {
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');
      const { WorkbookStorageAdapter } =
        await import('../imports/engine/workbook-storage-adapter.js');
      const { StorageService } =
        await import('../imports/engine/storage-service.js');

      const workbook = {
        tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        activeTabId: 'sheet-1',
        sheets: {
          'sheet-1': {
            cells: {
              A1: {
                source: 'facts about @B2',
                sourceType: 'formula',
                value: '...',
                displayValue: '...',
                state: 'pending',
                error: '',
                generatedBy: '',
                version: 1,
                meta: { ai: { resultMode: 'list' } },
              },
              B2: {
                source: 'duda',
                sourceType: 'raw',
                value: 'duda',
                displayValue: 'duda',
                state: 'resolved',
                error: '',
                generatedBy: '',
                version: 1,
              },
            },
            columnWidths: {},
            rowHeights: {},
            reportContent: '',
          },
        },
      };

      const adapter = new WorkbookStorageAdapter(workbook);
      const storageService = new StorageService(adapter);
      let pendingOnResult = null;
      const aiService = {
        list(prompt, count, onResult) {
          pendingOnResult = onResult;
          return '...';
        },
        getMode() {
          return 'auto';
        },
      };
      const engine = new FormulaEngine(
        storageService,
        aiService,
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        ['A1', 'B2'],
      );

      const first = engine.evaluateCell('sheet-1', 'A1', {});
      assert.strictEqual(first, '...');
      assert.ok(typeof pendingOnResult === 'function');

      storageService.setCellValue('sheet-1', 'A1', '>facts about @B2 updated');
      pendingOnResult(['old fact 1', 'old fact 2']);

      assert.strictEqual(storageService.getCellValue('sheet-1', 'A2'), '');
      assert.strictEqual(storageService.getCellValue('sheet-1', 'A3'), '');
    });

    it('recomputes chained named references across sheets', async function () {
      const { Sheets } = await import('../imports/api/sheets/index.js');
      const { decodeWorkbookDocument } =
        await import('../imports/api/sheets/workbook-codec.js');

      const sheetId = await invokeRpc('sheets.create', 'Test Cross Sheet Named Refs');

      try {
        const workbook = {
          version: 1,
          tabs: [
            { id: 'sheet-1', name: 'Sheet 1', type: 'sheet' },
            { id: 'sheet-2', name: 'Sheet 2', type: 'sheet' },
          ],
          activeTabId: 'sheet-1',
          aiMode: 'auto',
          namedCells: {
            sum_cell: { sheetId: 'sheet-1', cellId: 'B1' },
            ref_sum_cell: { sheetId: 'sheet-2', cellId: 'A1' },
          },
          sheets: {
            'sheet-1': {
              cells: {
                A1: {
                  source: '10',
                  sourceType: 'raw',
                  value: '10',
                  state: 'resolved',
                  generatedBy: '',
                  version: 1,
                },
                A2: {
                  source: '20',
                  sourceType: 'raw',
                  value: '20',
                  state: 'resolved',
                  generatedBy: '',
                  version: 1,
                },
                A3: {
                  source: '30',
                  sourceType: 'raw',
                  value: '30',
                  state: 'resolved',
                  generatedBy: '',
                  version: 1,
                },
                B1: {
                  source: '=SUM(@A1:A3)',
                  sourceType: 'formula',
                  value: '',
                  state: 'stale',
                  generatedBy: '',
                  version: 1,
                },
                C1: {
                  source: '=@ref_sum_cell',
                  sourceType: 'formula',
                  value: '',
                  state: 'stale',
                  generatedBy: '',
                  version: 1,
                },
              },
              columnWidths: {},
              rowHeights: {},
              reportContent: '',
            },
            'sheet-2': {
              cells: {
                A1: {
                  source: '=@sum_cell',
                  sourceType: 'formula',
                  value: '',
                  state: 'stale',
                  generatedBy: '',
                  version: 1,
                },
              },
              columnWidths: {},
              rowHeights: {},
              reportContent: '',
            },
          },
          caches: {},
          globals: {},
        };

        await invokeRpc('sheets.saveWorkbook', 
          sheetId,
          workbook,
        );
        let result = await invokeRpc('sheets.computeGrid', sheetId, 'sheet-1', {});
        assert.strictEqual(result.values.B1, 60);
        assert.strictEqual(result.values.C1, 60);

        await invokeRpc('sheets.saveWorkbook', 
          sheetId,
          {
            ...workbook,
            sheets: {
              ...workbook.sheets,
              'sheet-1': {
                ...workbook.sheets['sheet-1'],
                cells: {
                  ...workbook.sheets['sheet-1'].cells,
                  A3: {
                    source: '40',
                    sourceType: 'raw',
                    value: '40',
                    state: 'resolved',
                    generatedBy: '',
                    version: 2,
                  },
                },
              },
            },
          },
        );

        result = await invokeRpc('sheets.computeGrid', sheetId, 'sheet-1', {});
        assert.strictEqual(result.values.B1, 70);
        assert.strictEqual(result.values.C1, 70);

        const saved = await Sheets.findOneAsync(sheetId);
        const decodedWorkbook = decodeWorkbookDocument(saved.workbook || {});
        assert.strictEqual(
          decodedWorkbook.sheets['sheet-1'].cells.C1.value,
          '70',
        );
        assert.strictEqual(
          decodedWorkbook.sheets['sheet-2'].cells.A1.value,
          '70',
        );
      } finally {
        await Sheets.removeAsync({ _id: sheetId });
      }
    });

    it('walks affected downstream cells from the persisted dependency graph', async function () {
      const { collectAffectedCellKeysFromSignals } =
        await import('../imports/api/sheets/server/compute.js');

      const workbook = {
        version: 1,
        tabs: [
          { id: 'sheet-1', name: 'Sheet 1', type: 'sheet' },
          { id: 'sheet-2', name: 'Sheet 2', type: 'sheet' },
        ],
        activeTabId: 'sheet-1',
        aiMode: 'auto',
        namedCells: {},
        sheets: {
          'sheet-1': {
            cells: {},
            columnWidths: {},
            rowHeights: {},
            reportContent: '',
          },
          'sheet-2': {
            cells: {},
            columnWidths: {},
            rowHeights: {},
            reportContent: '',
          },
        },
        dependencyGraph: {
          byCell: {
            'sheet-1:B1': {
              cells: [{ sheetId: 'sheet-1', cellId: 'A1' }],
              namedRefs: [],
              channelLabels: [],
              attachments: [],
            },
            'sheet-2:C1': {
              cells: [{ sheetId: 'sheet-1', cellId: 'B1' }],
              namedRefs: [],
              channelLabels: [],
              attachments: [],
            },
          },
          meta: {
            authoritative: true,
          },
        },
        caches: {},
        globals: {},
      };

      const affected = collectAffectedCellKeysFromSignals(workbook, [
        { kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' },
      ]);

      assert.ok(affected);
      assert.strictEqual(affected['sheet-1:A1'], true);
      assert.strictEqual(affected['sheet-1:B1'], true);
      assert.strictEqual(affected['sheet-2:C1'], true);
    });

    it('relinks named cells when rows and columns are inserted or deleted', async function () {
      const { remapNamedCellsForStructureEdit } =
        await import('../imports/ui/metacell/runtime/structure-runtime.js');

      const parseCellId = (cellId) => {
        const match = /^([A-Za-z]+)([0-9]+)$/.exec(
          String(cellId || '').toUpperCase(),
        );
        if (!match) return null;
        let col = 0;
        for (let i = 0; i < match[1].length; i += 1) {
          col = col * 26 + (match[1].charCodeAt(i) - 64);
        }
        return {
          col,
          row: parseInt(match[2], 10),
        };
      };
      const formatCellId = (col, row) => {
        let n = Number(col) || 0;
        let label = '';
        while (n > 0) {
          const rem = (n - 1) % 26;
          label = String.fromCharCode(65 + rem) + label;
          n = Math.floor((n - 1) / 26);
        }
        return label + String(row);
      };
      const helpers = { parseCellId, formatCellId };
      const namedCells = {
        idea: { sheetId: 'sheet-1', cellId: 'J7' },
        plans: { sheetId: 'sheet-1', startCellId: 'B2', endCellId: 'D4' },
      };

      const insertRow = remapNamedCellsForStructureEdit(
        namedCells,
        'row',
        3,
        1,
        'insert',
        helpers,
      );
      assert.deepStrictEqual(insertRow.idea, {
        sheetId: 'sheet-1',
        cellId: 'J8',
      });
      assert.deepStrictEqual(insertRow.plans, {
        sheetId: 'sheet-1',
        startCellId: 'B2',
        endCellId: 'D5',
      });

      const deleteRow = remapNamedCellsForStructureEdit(
        namedCells,
        'row',
        3,
        1,
        'delete',
        helpers,
      );
      assert.deepStrictEqual(deleteRow.idea, {
        sheetId: 'sheet-1',
        cellId: 'J6',
      });
      assert.deepStrictEqual(deleteRow.plans, {
        sheetId: 'sheet-1',
        startCellId: 'B2',
        endCellId: 'D3',
      });

      const insertCol = remapNamedCellsForStructureEdit(
        namedCells,
        'col',
        4,
        1,
        'insert',
        helpers,
      );
      assert.deepStrictEqual(insertCol.idea, {
        sheetId: 'sheet-1',
        cellId: 'K7',
      });
      assert.deepStrictEqual(insertCol.plans, {
        sheetId: 'sheet-1',
        startCellId: 'B2',
        endCellId: 'E4',
      });

      const deleteCol = remapNamedCellsForStructureEdit(
        namedCells,
        'col',
        3,
        1,
        'delete',
        helpers,
      );
      assert.deepStrictEqual(deleteCol.idea, {
        sheetId: 'sheet-1',
        cellId: 'I7',
      });
      assert.deepStrictEqual(deleteCol.plans, {
        sheetId: 'sheet-1',
        startCellId: 'B2',
        endCellId: 'C4',
      });
    });

    it('marks only downstream dependent formulas stale during incremental invalidation', async function () {
      const { invalidateWorkbookDependencies } =
        await import('../imports/api/sheets/server/compute.js');
      const { decodeWorkbookDocument } =
        await import('../imports/api/sheets/workbook-codec.js');

      const workbook = {
        version: 1,
        tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        activeTabId: 'sheet-1',
        aiMode: 'auto',
        namedCells: {},
        sheets: {
          'sheet-1': {
            cells: {
              A1: {
                source: '20',
                sourceType: 'raw',
                value: '20',
                state: 'resolved',
                generatedBy: '',
                version: 2,
              },
              B1: {
                source: '=A1',
                sourceType: 'formula',
                value: '10',
                state: 'resolved',
                error: '',
                generatedBy: '',
                version: 1,
              },
              C1: {
                source: '=B1',
                sourceType: 'formula',
                value: '10',
                state: 'resolved',
                error: '',
                generatedBy: '',
                version: 1,
              },
              D1: {
                source: '=99',
                sourceType: 'formula',
                value: '99',
                state: 'resolved',
                error: '',
                generatedBy: '',
                version: 1,
              },
            },
            columnWidths: {},
            rowHeights: {},
            reportContent: '',
          },
        },
        dependencyGraph: {
          byCell: {
            'sheet-1:B1': {
              cells: [{ sheetId: 'sheet-1', cellId: 'A1' }],
              namedRefs: [],
              channelLabels: [],
              attachments: [],
            },
            'sheet-1:C1': {
              cells: [{ sheetId: 'sheet-1', cellId: 'B1' }],
              namedRefs: [],
              channelLabels: [],
              attachments: [],
            },
          },
          meta: {
            authoritative: true,
          },
        },
        caches: {},
        globals: {},
      };

      const invalidated = decodeWorkbookDocument(
        invalidateWorkbookDependencies(workbook, [
          { kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' },
        ]),
      );

      assert.strictEqual(
        invalidated.sheets['sheet-1'].cells.A1.state,
        'resolved',
      );
      assert.strictEqual(invalidated.sheets['sheet-1'].cells.A1.value, '20');
      assert.strictEqual(invalidated.sheets['sheet-1'].cells.B1.state, 'stale');
      assert.strictEqual(invalidated.sheets['sheet-1'].cells.C1.state, 'stale');
      assert.strictEqual(
        invalidated.sheets['sheet-1'].cells.D1.state,
        'resolved',
      );
    });

    it('marks all AI formula shapes stale when dependencies change', async function () {
      const { invalidateWorkbookDependencies } =
        await import('../imports/api/sheets/server/compute.js');
      const { decodeWorkbookDocument } =
        await import('../imports/api/sheets/workbook-codec.js');

      const workbook = {
        version: 1,
        tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        activeTabId: 'sheet-1',
        aiMode: 'auto',
        namedCells: {},
        sheets: {
          'sheet-1': {
            cells: {
              A1: {
                source: 'sum @B1',
                sourceType: 'formula',
                value: 'cached ask',
                state: 'resolved',
                error: '',
                generatedBy: '',
                version: 1,
                meta: { ai: { resultMode: 'value' } },
              },
              A2: {
                source: 'items from @B1',
                sourceType: 'formula',
                value: 'cached list item',
                state: 'resolved',
                error: '',
                generatedBy: '',
                version: 1,
                meta: { ai: { resultMode: 'list' } },
              },
              A3: {
                source: 'table from @B1;2;2',
                sourceType: 'formula',
                value: '#',
                state: 'resolved',
                error: '',
                generatedBy: '',
                version: 1,
                meta: { ai: { resultMode: 'table' } },
              },
              A4: {
                source: '=askAI("explain @B1")',
                sourceType: 'formula',
                value: 'cached inline ask',
                state: 'resolved',
                error: '',
                generatedBy: '',
                version: 1,
              },
              A5: {
                source: '=listAI("ideas from @B1", 3)',
                sourceType: 'formula',
                value: 'cached inline list',
                state: 'resolved',
                error: '',
                generatedBy: '',
                version: 1,
              },
              B1: {
                source: '9',
                sourceType: 'raw',
                value: '9',
                state: 'resolved',
                error: '',
                generatedBy: '',
                version: 2,
              },
            },
            columnWidths: {},
            rowHeights: {},
            reportContent: '',
          },
        },
        dependencyGraph: {
          byCell: {
            'sheet-1:A1': {
              cells: [{ sheetId: 'sheet-1', cellId: 'B1' }],
              namedRefs: [],
              channelLabels: [],
              attachments: [],
            },
            'sheet-1:A2': {
              cells: [{ sheetId: 'sheet-1', cellId: 'B1' }],
              namedRefs: [],
              channelLabels: [],
              attachments: [],
            },
            'sheet-1:A3': {
              cells: [{ sheetId: 'sheet-1', cellId: 'B1' }],
              namedRefs: [],
              channelLabels: [],
              attachments: [],
            },
            'sheet-1:A4': {
              cells: [{ sheetId: 'sheet-1', cellId: 'B1' }],
              namedRefs: [],
              channelLabels: [],
              attachments: [],
            },
            'sheet-1:A5': {
              cells: [{ sheetId: 'sheet-1', cellId: 'B1' }],
              namedRefs: [],
              channelLabels: [],
              attachments: [],
            },
          },
          dependentsByCell: {
            'sheet-1:B1': [
              'sheet-1:A1',
              'sheet-1:A2',
              'sheet-1:A3',
              'sheet-1:A4',
              'sheet-1:A5',
            ],
          },
          dependentsByNamedRef: {},
          dependentsByChannel: {},
          dependentsByAttachment: {},
          meta: {
            authoritative: true,
          },
        },
        caches: {},
        globals: {},
      };

      const invalidated = decodeWorkbookDocument(
        invalidateWorkbookDependencies(workbook, [
          { kind: 'cell', sheetId: 'sheet-1', cellId: 'B1' },
        ]),
      );

      assert.strictEqual(invalidated.sheets['sheet-1'].cells.A1.state, 'stale');
      assert.strictEqual(invalidated.sheets['sheet-1'].cells.A2.state, 'stale');
      assert.strictEqual(invalidated.sheets['sheet-1'].cells.A3.state, 'stale');
      assert.strictEqual(invalidated.sheets['sheet-1'].cells.A4.state, 'stale');
      assert.strictEqual(invalidated.sheets['sheet-1'].cells.A5.state, 'stale');
      assert.strictEqual(
        invalidated.sheets['sheet-1'].cells.B1.state,
        'resolved',
      );
    });

    it('reinvalidates quoted prompt cells when a referenced value changes', async function () {
      const { computeSheetSnapshot } =
        await import('../imports/api/sheets/server/compute.js');

      const workbook = {
        version: 1,
        tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        activeTabId: 'sheet-1',
        aiMode: 'auto',
        namedCells: {},
        sheets: {
          'sheet-1': {
            cells: {
              A8: {
                source: '5+5+@B8+3',
                sourceType: 'formula',
                value: 'previous ai output',
                state: 'resolved',
                error: '',
                generatedBy: '',
                sourceVersion: 1,
                computedVersion: 1,
                dependencyVersion: 1,
                dependencySignature:
                  '{"cells":[{"sheetId":"sheet-1","cellId":"B8","sourceVersion":1,"computedVersion":1,"dependencyVersion":1}],"namedRefs":[],"channelLabels":[],"attachments":[]}',
                version: 1,
                meta: { ai: { resultMode: 'value' } },
              },
              B8: {
                source: '7',
                sourceType: 'raw',
                value: '7',
                state: 'resolved',
                error: '',
                generatedBy: '',
                sourceVersion: 2,
                computedVersion: 2,
                dependencyVersion: 2,
                version: 2,
              },
            },
            columnWidths: {},
            rowHeights: {},
            reportContent: '',
          },
        },
        dependencyGraph: {
          byCell: {
            'sheet-1:A8': {
              cells: [{ sheetId: 'sheet-1', cellId: 'B8' }],
              namedRefs: [],
              channelLabels: [],
              attachments: [],
            },
          },
          dependentsByCell: {
            'sheet-1:B8': ['sheet-1:A8'],
          },
          dependentsByNamedRef: {},
          dependentsByChannel: {},
          dependentsByAttachment: {},
          meta: {
            authoritative: true,
          },
        },
        caches: {},
        globals: {},
      };

      const result = await computeSheetSnapshot({
        sheetDocumentId: 'quoted-prompt-test',
        workbookData: workbook,
        activeSheetId: 'sheet-1',
        changedSignals: [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'B8' }],
      });

      assert.strictEqual(result.valuesBySheet['sheet-1'].A8, '...');
      assert.strictEqual(
        result.workbook.sheets['sheet-1'].cells.A8.state,
        'pending',
      );
    });

    it('recomputes quoted prompt dependents from a client workbook snapshot change', async function () {
      const { Sheets } = await import('../imports/api/sheets/index.js');
      const { decodeWorkbookDocument } =
        await import('../imports/api/sheets/workbook-codec.js');

      const sheetId = await invokeRpc('sheets.create', 'Quoted Prompt Snapshot Recompute');

      try {
        const persistedWorkbook = {
          version: 1,
          tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
          activeTabId: 'sheet-1',
          aiMode: 'auto',
          namedCells: {},
          sheets: {
            'sheet-1': {
              cells: {
                B4: {
                  source: '5+5+@C4',
                  sourceType: 'formula',
                  value: 'previous ai output',
                  state: 'resolved',
                  error: '',
                  generatedBy: '',
                  sourceVersion: 1,
                  computedVersion: 1,
                  dependencyVersion: 1,
                  dependencySignature:
                    '{"cells":[{"sheetId":"sheet-1","cellId":"C4","sourceVersion":1,"computedVersion":1,"dependencyVersion":1}],"namedRefs":[],"channelLabels":[],"attachments":[]}',
                  version: 1,
                  meta: { ai: { resultMode: 'value' } },
                },
                C4: {
                  source: '2',
                  sourceType: 'raw',
                  value: '2',
                  state: 'resolved',
                  error: '',
                  generatedBy: '',
                  sourceVersion: 1,
                  computedVersion: 1,
                  dependencyVersion: 1,
                  version: 1,
                },
              },
              columnWidths: {},
              rowHeights: {},
              reportContent: '',
            },
          },
          dependencyGraph: {
            byCell: {
              'sheet-1:B4': {
                cells: [{ sheetId: 'sheet-1', cellId: 'C4' }],
                namedRefs: [],
                channelLabels: [],
                attachments: [],
              },
            },
            dependentsByCell: {
              'sheet-1:C4': ['sheet-1:B4'],
            },
            dependentsByNamedRef: {},
            dependentsByChannel: {},
            dependentsByAttachment: {},
            meta: {
              authoritative: true,
            },
          },
          caches: {},
          globals: {},
        };

        await invokeRpc('sheets.saveWorkbook', 
          sheetId,
          persistedWorkbook,
        );

        const clientWorkbookSnapshot = {
          ...persistedWorkbook,
          sheets: {
            'sheet-1': {
              ...persistedWorkbook.sheets['sheet-1'],
              cells: {
                ...persistedWorkbook.sheets['sheet-1'].cells,
                C4: {
                  ...persistedWorkbook.sheets['sheet-1'].cells.C4,
                  source: '3',
                  value: '3',
                  sourceVersion: 2,
                  computedVersion: 2,
                  dependencyVersion: 2,
                  version: 2,
                },
              },
            },
          },
        };

        const result = await invokeRpc(
          'sheets.computeGrid',
          sheetId,
          'sheet-1',
          {
            workbookSnapshot: clientWorkbookSnapshot,
          },
        );

        const saved = await Sheets.findOneAsync(sheetId);
        const decodedWorkbook = decodeWorkbookDocument(saved.workbook || {});
        assert.strictEqual(result.values.B4, '...');
        assert.strictEqual(
          decodedWorkbook.sheets['sheet-1'].cells.C4.value,
          '3',
        );
        assert.strictEqual(
          decodedWorkbook.sheets['sheet-1'].cells.B4.state,
          'pending',
        );
      } finally {
        await Sheets.removeAsync({ _id: sheetId });
      }
    });

    it('repairs workbook dependency graphs explicitly and marks them authoritative', async function () {
      const { Sheets } = await import('../imports/api/sheets/index.js');
      const { decodeWorkbookDocument } =
        await import('../imports/api/sheets/workbook-codec.js');
      const sheetId = await invokeRpc('sheets.create', 'Dependency Repair Test');

      try {
        const workbook = {
          version: 1,
          tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
          activeTabId: 'sheet-1',
          aiMode: 'auto',
          namedCells: {},
          sheets: {
            'sheet-1': {
              cells: {
                A1: {
                  source: '10',
                  sourceType: 'raw',
                  value: '10',
                  state: 'resolved',
                  generatedBy: '',
                  version: 1,
                },
                B1: {
                  source: '=A1',
                  sourceType: 'formula',
                  value: '',
                  state: 'stale',
                  generatedBy: '',
                  version: 1,
                },
              },
              columnWidths: {},
              rowHeights: {},
              reportContent: '',
            },
          },
          dependencyGraph: {
            byCell: {},
            meta: { authoritative: false },
          },
          caches: {},
          globals: {},
        };

        await Sheets.updateAsync(
          { _id: sheetId },
          {
            $set: {
              workbook,
              updatedAt: new Date(),
            },
            $unset: { storage: '' },
          },
        );

        await invokeRpc('sheets.rebuildDependencyGraph', sheetId);

        const saved = await Sheets.findOneAsync(sheetId);
        const decoded = decodeWorkbookDocument(saved.workbook || {});
        assert.strictEqual(decoded.dependencyGraph.meta.authoritative, true);
        assert.deepStrictEqual(
          decoded.dependencyGraph.byCell['sheet-1:B1'].cells,
          [{ sheetId: 'sheet-1', cellId: 'A1' }],
        );
        assert.deepStrictEqual(
          decoded.dependencyGraph.dependentsByCell['sheet-1:A1'],
          ['sheet-1:B1'],
        );
      } finally {
        await Sheets.removeAsync({ _id: sheetId });
      }
    });

    it('rebuilds workbook dependency graphs without executing async AI or media formulas', async function () {
      const { rebuildWorkbookDependencyGraph } = await import(
        '../imports/api/sheets/server/compute.js'
      );

      const rebuilt = rebuildWorkbookDependencyGraph({
        version: 1,
        tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        activeTabId: 'sheet-1',
        aiMode: 'auto',
        namedCells: {},
        sheets: {
          'sheet-1': {
            cells: {
              A1: {
                source: 'hello',
                value: 'hello',
                displayValue: 'hello',
                state: 'resolved',
              },
              B1: {
                source: 'summarize @A1',
                meta: { ai: { resultMode: 'table' } },
              },
              C1: {
                source: '=IMAGE(@A1)',
              },
              D1: {
                source: '=1+1',
              },
            },
            columnWidths: {},
            rowHeights: {},
            reportContent: '',
          },
        },
        caches: {},
        globals: {},
      });

      const graph =
        rebuilt &&
        rebuilt.dependencyGraph &&
        rebuilt.dependencyGraph.byCell &&
        typeof rebuilt.dependencyGraph.byCell === 'object'
          ? rebuilt.dependencyGraph.byCell
          : {};
      assert.deepStrictEqual(graph['sheet-1:B1'].cells, [
        { sheetId: 'sheet-1', cellId: 'A1' },
      ]);
      assert.deepStrictEqual(graph['sheet-1:C1'].cells, [
        { sheetId: 'sheet-1', cellId: 'A1' },
      ]);
      assert.strictEqual(graph['sheet-1:D1'], undefined);
    });

    it('detects channel mentions inside workbook formulas', async function () {
      const { workbookMentionsChannel } =
        await import('../imports/api/sheets/index.js');

      const workbook = {
        version: 1,
        tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        activeTabId: 'sheet-1',
        aiMode: 'auto',
        namedCells: {},
        sheets: {
          'sheet-1': {
            cells: {
              A1: {
                source: 'summarize /sf in one sentence',
                sourceType: 'formula',
                value: '',
                state: 'stale',
                generatedBy: '',
                version: 1,
                meta: { ai: { resultMode: 'list' } },
              },
              A2: {
                source: 'plain text',
                sourceType: 'raw',
                value: 'plain text',
                state: 'resolved',
                generatedBy: '',
                version: 1,
              },
            },
            columnWidths: {},
            rowHeights: {},
            reportContent: '',
          },
        },
        caches: {},
        globals: {},
      };

      assert.strictEqual(workbookMentionsChannel(workbook, 'sf'), true);
      assert.strictEqual(workbookMentionsChannel(workbook, 'other'), false);
    });

    it('runs durable jobs through the Postgres-backed worker', async function () {
      const { Jobs, registerJobHandler, enqueueDurableJobAndWait } =
        await import('../imports/api/jobs/index.js');
      registerJobHandler('test.echo', {
        description: 'Test echo job',
        concurrency: 1,
        retryPolicy: {
          maxAttempts: 1,
          retryDelayMs: 250,
        },
        timeoutMs: 5000,
        leaseTimeoutMs: 5000,
        heartbeatIntervalMs: 1000,
        payloadSchema: {
          value: String,
        },
        payloadSchemaDescription: 'Echo payload with a string value',
        idempotencyStrategy: 'dedupeKey equals the test payload string',
        run: async (job) =>
          String(
            job && job.payload && job.payload.value ? job.payload.value : '',
          ),
      });

      try {
        const result = await enqueueDurableJobAndWait(
          {
            type: 'test.echo',
            payload: { value: 'hello jobs' },
            dedupeKey: 'test.echo:hello-jobs',
          },
          { timeoutMs: 10_000 },
        );

        assert.strictEqual(result, 'hello jobs');
        const persisted = await Jobs.findOneAsync({
          type: 'test.echo',
          dedupeKey: 'test.echo:hello-jobs',
        });
        assert.ok(persisted);
        assert.strictEqual(persisted.status, 'completed');
      } finally {
        await Jobs.removeAsync({ type: 'test.echo' });
      }
    });

    it('routes the named jobs delivery contract through the inline backend selector', async function () {
      const previousBackend = process.env.METACELLS_JOBS_BACKEND;
      process.env.METACELLS_JOBS_BACKEND = 'inline';

      try {
        const {
          enqueueJobToExecutionBackend,
          getJobsBackendKind,
          startJobsExecutionBackend,
        } = await import('../imports/api/jobs/backend/index.js');

        const deliveries = [];
        await startJobsExecutionBackend({
          listTypes: () => ['test.inline'],
          onDelivery: async (delivery) => {
            deliveries.push({
              type: delivery.type,
              jobId: delivery.jobId,
              hasAck: typeof delivery.ack === 'function',
              hasRetry: typeof delivery.retry === 'function',
              hasFail: typeof delivery.fail === 'function',
              hasHeartbeat: typeof delivery.heartbeat === 'function',
            });
            delivery.heartbeat();
            delivery.ack();
          },
        });

        const accepted = await enqueueJobToExecutionBackend({
          type: 'test.inline',
          jobId: 'inline-job-1',
          payload: { value: 'hello inline backend' },
        });

        assert.strictEqual(getJobsBackendKind(), 'inline');
        assert.strictEqual(accepted, true);

        await tick();
        await tick();

        assert.deepStrictEqual(deliveries, [
          {
            type: 'test.inline',
            jobId: 'inline-job-1',
            hasAck: true,
            hasRetry: true,
            hasFail: true,
            hasHeartbeat: true,
          },
        ]);
      } finally {
        if (previousBackend === undefined) {
          delete process.env.METACELLS_JOBS_BACKEND;
        } else {
          process.env.METACELLS_JOBS_BACKEND = previousBackend;
        }
      }
    });

    it('retries delivery through the inline backend contract before acking', async function () {
      const previousBackend = process.env.METACELLS_JOBS_BACKEND;
      process.env.METACELLS_JOBS_BACKEND = 'inline';

      try {
        const {
          enqueueJobToExecutionBackend,
          ensureJobsExecutionBackendType,
        } = await import('../imports/api/jobs/backend/index.js');

        const attempts = [];
        await ensureJobsExecutionBackendType('test.inline.retry', {
          onDelivery: async (delivery) => {
            attempts.push(String(delivery.jobId || ''));
            if (attempts.length === 1) {
              delivery.retry(1);
              return;
            }
            delivery.ack();
          },
        });

        const accepted = await enqueueJobToExecutionBackend({
          type: 'test.inline.retry',
          jobId: 'inline-retry-job-1',
          payload: { value: 'retry me once' },
        });

        assert.strictEqual(accepted, true);

        await tick();
        await tick();
        await tick();

        assert.deepStrictEqual(attempts, [
          'inline-retry-job-1',
          'inline-retry-job-1',
        ]);
      } finally {
        if (previousBackend === undefined) {
          delete process.env.METACELLS_JOBS_BACKEND;
        } else {
          process.env.METACELLS_JOBS_BACKEND = previousBackend;
        }
      }
    });

    it('exposes portable backend capabilities, selectors, and cancel updates across inline and jetstream', async function () {
      const {
        validateJobsBackendImplementation,
      } = await import('../imports/api/jobs/backend/contract.js');
      const inlineBackend = await import('../imports/api/jobs/backend/inline.js');
      const jetstreamBackend = await import('../imports/api/jobs/backend/jetstream.js');

      const backends = [
        ['inline', inlineBackend],
        ['jetstream', jetstreamBackend],
      ];

      backends.forEach(([name, implementation]) => {
        validateJobsBackendImplementation(name, implementation);
        const capabilities = implementation.getJobsBackendCapabilities();
        assert.strictEqual(capabilities.kind, name);
        assert.strictEqual(typeof capabilities.durable, 'boolean');
        assert.strictEqual(typeof capabilities.delayedDelivery, 'boolean');
        assert.strictEqual(typeof capabilities.claims, 'boolean');
        assert.strictEqual(typeof capabilities.heartbeats, 'boolean');
        assert.strictEqual(typeof capabilities.needsLocalDrainWakeup, 'boolean');

        const selector = implementation.getActiveJobsSelector(new Date('2026-04-11T10:00:00.000Z'));
        assert.ok(selector && typeof selector === 'object');

        const modifier = implementation.buildJobCancellationUpdate(
          new Date('2026-04-11T10:00:00.000Z'),
          'test cancel',
        );
        assert.ok(modifier && typeof modifier === 'object');
        assert.strictEqual(modifier.$set.status, 'cancelled');
        assert.strictEqual(modifier.$set.lastError, 'test cancel');
      });
    });

    it('defers inline delivery until notBeforeAt from the enqueue contract', async function () {
      const previousBackend = process.env.METACELLS_JOBS_BACKEND;
      process.env.METACELLS_JOBS_BACKEND = 'inline';

      try {
        const {
          enqueueJobToExecutionBackend,
          ensureJobsExecutionBackendType,
        } = await import('../imports/api/jobs/backend/index.js');

        const attempts = [];
        await ensureJobsExecutionBackendType('test.inline.defer', {
          onDelivery: async (delivery) => {
            attempts.push(String(delivery.jobId || ''));
            delivery.ack();
          },
        });

        const accepted = await enqueueJobToExecutionBackend({
          type: 'test.inline.defer',
          jobId: 'inline-deferred-job-1',
          notBeforeAt: new Date(Date.now() + 40),
        });

        assert.strictEqual(accepted, true);

        await tick();
        assert.deepStrictEqual(attempts, []);
        await new Promise((resolve) => setTimeout(resolve, 60));
        await tick();

        assert.deepStrictEqual(attempts, ['inline-deferred-job-1']);
      } finally {
        if (previousBackend === undefined) {
          delete process.env.METACELLS_JOBS_BACKEND;
        } else {
          process.env.METACELLS_JOBS_BACKEND = previousBackend;
        }
      }
    });

    it('falls back to inline accepted AI execution when jetstream enqueue is refused', async function () {
      this.timeout(5000);
      const previousBackend = process.env.METACELLS_JOBS_BACKEND;
      const previousNatsUrl = process.env.METACELLS_NATS_URL;
      const previousLegacyNatsUrl = process.env.NATS_URL;
      process.env.METACELLS_JOBS_BACKEND = 'jetstream';
      process.env.METACELLS_NATS_URL = 'nats://127.0.0.1:1';
      process.env.NATS_URL = 'nats://127.0.0.1:1';

      try {
        const { enqueueAIChatRequestAccepted } = await import(
          '../imports/api/ai/index.js'
        );

        const accepted = await enqueueAIChatRequestAccepted(
          [{ role: 'user', content: 'hello fallback' }],
          {
            sheetDocumentId: '',
            activeSheetId: 'sheet-1',
            sourceCellId: 'A1',
            formulaKind: 'ask',
            triggeredBy: 'auto',
          },
        );

        assert.strictEqual(accepted.accepted, true);
        assert.ok(
          String(accepted.jobId || '').startsWith('accepted-fallback-'),
        );
      } finally {
        if (previousBackend === undefined) {
          delete process.env.METACELLS_JOBS_BACKEND;
        } else {
          process.env.METACELLS_JOBS_BACKEND = previousBackend;
        }
        if (previousNatsUrl === undefined) {
          delete process.env.METACELLS_NATS_URL;
        } else {
          process.env.METACELLS_NATS_URL = previousNatsUrl;
        }
        if (previousLegacyNatsUrl === undefined) {
          delete process.env.NATS_URL;
        } else {
          process.env.NATS_URL = previousLegacyNatsUrl;
        }
      }
    });

    it('retains persisted workbook cache/runtime state when client snapshot lags', async function () {
      const { Sheets } = await import('../imports/api/sheets/index.js');
      const { decodeWorkbookDocument } =
        await import('../imports/api/sheets/workbook-codec.js');
      const sheetId = await invokeRpc('sheets.create', 'Test Persisted Cache Merge');

      try {
        const persistedWorkbook = {
          version: 1,
          tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
          activeTabId: 'sheet-1',
          aiMode: 'auto',
          namedCells: {},
          sheets: {
            'sheet-1': {
              cells: {
                A1: {
                  source: '3+4',
                  sourceType: 'formula',
                  value: '7',
                  state: 'resolved',
                  error: '',
                  generatedBy: '',
                  version: 1,
                  meta: { ai: { resultMode: 'value' } },
                },
              },
              columnWidths: {},
              rowHeights: {},
              reportContent: '',
            },
          },
          dependencyGraph: { byCell: {} },
          caches: {
            'AI_CACHE:\n---\n3+4': '7',
          },
          globals: {},
        };

        await Sheets.updateAsync(
          { _id: sheetId },
          {
            $set: {
              workbook: persistedWorkbook,
              updatedAt: new Date(),
            },
            $unset: {
              storage: '',
            },
          },
        );

        const laggingClientSnapshot = {
          ...persistedWorkbook,
          sheets: {
            'sheet-1': {
              ...persistedWorkbook.sheets['sheet-1'],
              cells: {
                A1: {
                  ...persistedWorkbook.sheets['sheet-1'].cells.A1,
                  value: '',
                  state: 'stale',
                },
              },
            },
          },
          caches: {},
        };

        const result = await invokeRpc(
          'sheets.computeGrid',
          sheetId,
          'sheet-1',
          { workbookSnapshot: laggingClientSnapshot },
        );

        assert.strictEqual(result.values.A1, '...');
        assert.strictEqual(
          result.runtimePatchBySheet['sheet-1'].A1.state,
          'pending',
        );
        const saved = await Sheets.findOneAsync(sheetId);
        const decodedWorkbook = decodeWorkbookDocument(saved.workbook || {});
        assert.strictEqual(decodedWorkbook.caches['AI_CACHE:\n---\n3+4'], '7');
      } finally {
        await Sheets.removeAsync({ _id: sheetId });
      }
    });

    it('preserves persisted AI result when a lagging client workbook is saved', async function () {
      const { Sheets } = await import('../imports/api/sheets/index.js');
      const { decodeWorkbookDocument } =
        await import('../imports/api/sheets/workbook-codec.js');
      const sheetId = await invokeRpc('sheets.create', 'Test Save Merge');

      try {
        const persistedWorkbook = {
          version: 1,
          tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
          activeTabId: 'sheet-1',
          aiMode: 'auto',
          namedCells: {},
          sheets: {
            'sheet-1': {
              cells: {
                A1: {
                  source: '4+4',
                  sourceType: 'formula',
                  value: '8',
                  state: 'resolved',
                  error: '',
                  generatedBy: '',
                  version: 1,
                  meta: { ai: { resultMode: 'value' } },
                },
              },
              columnWidths: {},
              rowHeights: {},
              reportContent: '',
            },
          },
          dependencyGraph: {
            byCell: {
              'sheet-1:A1': {
                cells: [],
                namedRefs: [],
                channelLabels: [],
                attachments: [],
              },
            },
          },
          caches: {
            'AI_CACHE:\n---\n4+4': '8',
          },
          globals: {},
        };

        await Sheets.updateAsync(
          { _id: sheetId },
          {
            $set: {
              workbook: persistedWorkbook,
              updatedAt: new Date(),
            },
            $unset: { storage: '' },
          },
        );

        const laggingClientWorkbook = {
          ...persistedWorkbook,
          sheets: {
            'sheet-1': {
              ...persistedWorkbook.sheets['sheet-1'],
              cells: {
                A1: {
                  ...persistedWorkbook.sheets['sheet-1'].cells.A1,
                  value: '',
                  state: 'stale',
                },
              },
            },
          },
          caches: {},
        };

        await invokeRpc('sheets.saveWorkbook', 
          sheetId,
          laggingClientWorkbook,
        );

        const saved = await Sheets.findOneAsync(sheetId);
        const decodedRuntime = decodeWorkbookDocument(saved.runtimeWorkbook || {});
        assert.strictEqual(decodedRuntime.sheets['sheet-1'].cells.A1.value, '8');
        assert.strictEqual(
          decodedRuntime.sheets['sheet-1'].cells.A1.state,
          'resolved',
        );
        assert.strictEqual(decodedRuntime.caches['AI_CACHE:\n---\n4+4'], '8');
      } finally {
        await Sheets.removeAsync({ _id: sheetId });
      }
    });

    it('drops stale generated spill cells when a lagging client workbook is saved', async function () {
      const { Sheets } = await import('../imports/api/sheets/index.js');
      const { decodeWorkbookDocument } =
        await import('../imports/api/sheets/workbook-codec.js');
      const sheetId = await invokeRpc('sheets.create', 'Test Generated Spill Merge');

      try {
        const persistedWorkbook = {
          version: 1,
          tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
          activeTabId: 'sheet-1',
          aiMode: 'auto',
          namedCells: {},
          sheets: {
            'sheet-1': {
              cells: {
                B4: {
                  source: '2 /sf any invoices to pay',
                  sourceType: 'formula',
                  value: '2 /sf any invoices to pay',
                  state: 'resolved',
                  error: '',
                  generatedBy: '',
                  version: 1,
                  meta: { ai: { resultMode: 'table' } },
                },
                B5: {
                  source: 'Invoice A',
                  sourceType: 'raw',
                  value: 'Invoice A',
                  state: 'resolved',
                  error: '',
                  generatedBy: 'B4',
                  version: 1,
                },
              },
              columnWidths: {},
              rowHeights: {},
              reportContent: '',
            },
          },
          dependencyGraph: {
            byCell: {
              'sheet-1:B4': {
                cells: [],
                namedRefs: [],
                channelLabels: ['sf'],
                attachments: [],
              },
            },
          },
          caches: {},
          globals: {},
        };

        await Sheets.updateAsync(
          { _id: sheetId },
          {
            $set: {
              workbook: persistedWorkbook,
              updatedAt: new Date(),
            },
            $unset: { storage: '' },
          },
        );

        const laggingClientWorkbook = {
          ...persistedWorkbook,
          sheets: {
            'sheet-1': {
              ...persistedWorkbook.sheets['sheet-1'],
              cells: {
                B4: {
                  ...persistedWorkbook.sheets['sheet-1'].cells.B4,
                },
              },
            },
          },
        };

        await invokeRpc('sheets.saveWorkbook', 
          sheetId,
          laggingClientWorkbook,
        );

        const saved = await Sheets.findOneAsync(sheetId);
        const decodedWorkbook = decodeWorkbookDocument(saved.workbook || {});
        const decodedRuntime = decodeWorkbookDocument(saved.runtimeWorkbook || {});
        assert.strictEqual(
          decodedWorkbook.sheets['sheet-1'].cells.B5,
          undefined,
        );
        assert.strictEqual(
          decodedRuntime.sheets['sheet-1'].cells.B5,
          undefined,
        );
      } finally {
        await Sheets.removeAsync({ _id: sheetId });
      }
    });

    const makeShiftHelper = async () => {
      const { SpreadsheetApp } = await import(
        '../imports/ui/metacell/runtime/index.js'
      );
      const columnLabelToIndex = (label) => {
        let result = 0;
        for (let i = 0; i < label.length; i++) {
          result = result * 26 + (label.charCodeAt(i) - 64);
        }
        return result;
      };
      const columnIndexToLabel = (index) => {
        let n = Math.max(1, index);
        let label = '';
        while (n > 0) {
          const rem = (n - 1) % 26;
          label = String.fromCharCode(65 + rem) + label;
          n = Math.floor((n - 1) / 26);
        }
        return label;
      };
      return {
        parseCellId(cellId) {
          const match = /^\$?([A-Za-z]+)\$?([0-9]+)$/.exec(
            String(cellId || ''),
          );
          if (!match) return null;
          return {
            col: columnLabelToIndex(match[1].toUpperCase()),
            row: parseInt(match[2], 10),
          };
        },
        columnIndexToLabel,
        shiftFormulaReferences: SpreadsheetApp.prototype.shiftFormulaReferences,
      };
    };

    it('shiftFormulaReferences adjusts relative references normally', async function () {
      const helper = await makeShiftHelper();

      assert.strictEqual(helper.shiftFormulaReferences('=B1', 1, 1), '=C2');
      assert.strictEqual(
        helper.shiftFormulaReferences('=B1+C2', 1, 0),
        '=B2+C3',
      );
      assert.strictEqual(
        helper.shiftFormulaReferences('=A1:B3', 0, 1),
        '=B1:C3',
      );
    });

    it('shiftFormulaReferences respects $ absolute column reference', async function () {
      const helper = await makeShiftHelper();

      assert.strictEqual(
        helper.shiftFormulaReferences('=$B1', 1, 1),
        '=$B2',
      );
      assert.strictEqual(
        helper.shiftFormulaReferences('=$B1', 0, 3),
        '=$B1',
      );
      assert.strictEqual(
        helper.shiftFormulaReferences('=$B1:$D3', 1, 1),
        '=$B2:$D4',
      );
    });

    it('shiftFormulaReferences respects $ absolute row reference', async function () {
      const helper = await makeShiftHelper();

      assert.strictEqual(
        helper.shiftFormulaReferences('=B$1', 1, 1),
        '=C$1',
      );
      assert.strictEqual(
        helper.shiftFormulaReferences('=B$1', 5, 0),
        '=B$1',
      );
      assert.strictEqual(
        helper.shiftFormulaReferences('=B$1:D$3', 2, 1),
        '=C$1:E$3',
      );
    });

    it('shiftFormulaReferences respects fully absolute $col$row reference', async function () {
      const helper = await makeShiftHelper();

      assert.strictEqual(
        helper.shiftFormulaReferences('=$B$1', 3, 3),
        '=$B$1',
      );
      assert.strictEqual(
        helper.shiftFormulaReferences('=$B$1+C2', 1, 1),
        '=$B$1+D3',
      );
      assert.strictEqual(
        helper.shiftFormulaReferences('=$A$1:$B$3', 5, 5),
        '=$A$1:$B$3',
      );
    });

    it('evaluates formulas with $ absolute references correctly', async function () {
      const { FormulaEngine } =
        await import('../imports/engine/formula-engine.js');

      const cells = {
        A1: '10',
        B1: '=$A$1+5',
        C1: '=$A1',
        D1: '=A$1',
      };
      const storageService = {
        getCellValue(sheetId, cellId) {
          return cells[cellId] || '';
        },
        getCellState() {
          return 'resolved';
        },
        resolveNamedCell() {
          return null;
        },
      };
      const formulaEngine = new FormulaEngine(
        storageService,
        {},
        () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        Object.keys(cells),
      );

      assert.strictEqual(formulaEngine.evaluateCell('sheet-1', 'B1', {}), 15);
      assert.strictEqual(formulaEngine.evaluateCell('sheet-1', 'C1', {}), '10');
      assert.strictEqual(formulaEngine.evaluateCell('sheet-1', 'D1', {}), '10');
    });
  }
});

registerWorkbookSpecTests();

describe('app auth and artifact storage seams', function () {
  const originalAuthSecret = process.env.METACELLS_AUTH_SECRET;
  const originalGoogleClientId = process.env.METACELLS_GOOGLE_CLIENT_ID;
  const originalGoogleClientSecret = process.env.METACELLS_GOOGLE_CLIENT_SECRET;
  const originalMetaAppId = process.env.METACELLS_META_APP_ID;
  const originalMetaAppSecret = process.env.METACELLS_META_APP_SECRET;
  const originalLinkedInClientId = process.env.METACELLS_LINKEDIN_CLIENT_ID;
  const originalLinkedInClientSecret = process.env.METACELLS_LINKEDIN_CLIENT_SECRET;
  const originalXClientId = process.env.METACELLS_X_CLIENT_ID;
  const originalXClientSecret = process.env.METACELLS_X_CLIENT_SECRET;
  const originalRedditClientId = process.env.METACELLS_REDDIT_CLIENT_ID;
  const originalRedditClientSecret = process.env.METACELLS_REDDIT_CLIENT_SECRET;
  const originalPublicAppUrl = process.env.METACELLS_PUBLIC_APP_URL;

  beforeEach(function () {
    process.env.METACELLS_AUTH_SECRET = 'test-auth-secret-for-metacells';
    process.env.METACELLS_GOOGLE_CLIENT_ID = 'google-client-id';
    process.env.METACELLS_GOOGLE_CLIENT_SECRET = 'google-client-secret';
    process.env.METACELLS_META_APP_ID = 'meta-app-id';
    process.env.METACELLS_META_APP_SECRET = 'meta-app-secret';
    process.env.METACELLS_LINKEDIN_CLIENT_ID = 'linkedin-client-id';
    process.env.METACELLS_LINKEDIN_CLIENT_SECRET = 'linkedin-client-secret';
    process.env.METACELLS_X_CLIENT_ID = 'x-client-id';
    process.env.METACELLS_X_CLIENT_SECRET = 'x-client-secret';
    process.env.METACELLS_REDDIT_CLIENT_ID = 'reddit-client-id';
    process.env.METACELLS_REDDIT_CLIENT_SECRET = 'reddit-client-secret';
    process.env.METACELLS_PUBLIC_APP_URL = 'https://app.metacells.test';
  });

  afterEach(function () {
    if (typeof originalAuthSecret === 'undefined') {
      delete process.env.METACELLS_AUTH_SECRET;
    } else {
      process.env.METACELLS_AUTH_SECRET = originalAuthSecret;
    }
    if (typeof originalGoogleClientId === 'undefined') {
      delete process.env.METACELLS_GOOGLE_CLIENT_ID;
    } else {
      process.env.METACELLS_GOOGLE_CLIENT_ID = originalGoogleClientId;
    }
    if (typeof originalGoogleClientSecret === 'undefined') {
      delete process.env.METACELLS_GOOGLE_CLIENT_SECRET;
    } else {
      process.env.METACELLS_GOOGLE_CLIENT_SECRET = originalGoogleClientSecret;
    }
    if (typeof originalMetaAppId === 'undefined') {
      delete process.env.METACELLS_META_APP_ID;
    } else {
      process.env.METACELLS_META_APP_ID = originalMetaAppId;
    }
    if (typeof originalMetaAppSecret === 'undefined') {
      delete process.env.METACELLS_META_APP_SECRET;
    } else {
      process.env.METACELLS_META_APP_SECRET = originalMetaAppSecret;
    }
    if (typeof originalLinkedInClientId === 'undefined') {
      delete process.env.METACELLS_LINKEDIN_CLIENT_ID;
    } else {
      process.env.METACELLS_LINKEDIN_CLIENT_ID = originalLinkedInClientId;
    }
    if (typeof originalLinkedInClientSecret === 'undefined') {
      delete process.env.METACELLS_LINKEDIN_CLIENT_SECRET;
    } else {
      process.env.METACELLS_LINKEDIN_CLIENT_SECRET = originalLinkedInClientSecret;
    }
    if (typeof originalXClientId === 'undefined') {
      delete process.env.METACELLS_X_CLIENT_ID;
    } else {
      process.env.METACELLS_X_CLIENT_ID = originalXClientId;
    }
    if (typeof originalXClientSecret === 'undefined') {
      delete process.env.METACELLS_X_CLIENT_SECRET;
    } else {
      process.env.METACELLS_X_CLIENT_SECRET = originalXClientSecret;
    }
    if (typeof originalRedditClientId === 'undefined') {
      delete process.env.METACELLS_REDDIT_CLIENT_ID;
    } else {
      process.env.METACELLS_REDDIT_CLIENT_ID = originalRedditClientId;
    }
    if (typeof originalRedditClientSecret === 'undefined') {
      delete process.env.METACELLS_REDDIT_CLIENT_SECRET;
    } else {
      process.env.METACELLS_REDDIT_CLIENT_SECRET = originalRedditClientSecret;
    }
    if (typeof originalPublicAppUrl === 'undefined') {
      delete process.env.METACELLS_PUBLIC_APP_URL;
    } else {
      process.env.METACELLS_PUBLIC_APP_URL = originalPublicAppUrl;
    }
  });

  it('issues signed app access tokens without server-side session state', async function () {
    const { issueAccessToken, verifyAccessToken } = await import(
      '../imports/api/auth/index.js'
    );

    const token = issueAccessToken({
      id: 'google:123',
      email: 'person@example.com',
      name: 'Example Person',
      role: 'user',
    });
    const payload = verifyAccessToken(token);

    assert.strictEqual(payload.type, 'access');
    assert.strictEqual(payload.sub, 'google:123');
    assert.strictEqual(payload.email, 'person@example.com');
    assert.strictEqual(payload.role, 'user');
    assert.ok(Number(payload.exp) > Number(payload.iat));
  });

  it('uses app Google OAuth client credentials for Drive formulas when the channel omits them', async function () {
    const {
      AppSettings,
      DEFAULT_SETTINGS_ID,
      ensureDefaultSettings,
    } = await import('../imports/api/settings/index.js');
    const { resolveChannelFormulaInvocation } = await import(
      '../imports/api/channels/formula-runtime.js'
    );

    await ensureDefaultSettings();
    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    const originalChannels = structuredClone(
      Array.isArray(current && current.communicationChannels)
        ? current.communicationChannels
        : [],
    );
    const channelId = 'google-drive-env-fallback-test';
    const label = 'drive-env-fallback-test';
    const fetchCalls = [];
    const originalFetch = global.fetch;

    global.fetch = async (url, options = {}) => {
      const href = String(url || '');
      fetchCalls.push({
        url: href,
        method: String(options.method || 'GET'),
        body: String(options.body || ''),
      });
      if (href === 'https://oauth2.googleapis.com/token') {
        const params = new URLSearchParams(String(options.body || ''));
        assert.strictEqual(params.get('client_id'), 'google-client-id');
        assert.strictEqual(params.get('client_secret'), 'google-client-secret');
        assert.strictEqual(params.get('refresh_token'), 'drive-refresh-token');
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          async text() {
            return JSON.stringify({
              access_token: 'drive-access-token',
              expires_in: 3600,
            });
          },
        };
      }
      if (href.startsWith('https://www.googleapis.com/drive/v3/files?')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          async text() {
            return JSON.stringify({
              files: [
                {
                  id: 'file-1',
                  name: 'Quarterly Report',
                  mimeType: 'application/pdf',
                  webViewLink: 'https://example.com/file-1',
                },
              ],
            });
          },
        };
      }
      throw new Error(`Unexpected fetch URL in test: ${href}`);
    };

    try {
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels.concat([
              {
                id: channelId,
                connectorId: 'google-drive',
                type: 'google-drive',
                label,
                enabled: true,
                status: 'connected',
                authState: 'connected',
                settings: {
                  oauthRefreshToken: 'drive-refresh-token',
                  oauthClientId: '',
                  oauthClientSecret: '',
                  limit: 20,
                  apiBaseUrl: 'https://www.googleapis.com/drive/v3',
                  uploadBaseUrl: 'https://www.googleapis.com/upload/drive/v3',
                },
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]),
            updatedAt: new Date(),
          },
        },
      );

      const result = await resolveChannelFormulaInvocation({
        connectorId: 'google-drive',
        kind: 'search',
        query: 'quarterly',
        channelLabel: label,
      });

      assert.strictEqual(result.state, 'resolved');
      assert.strictEqual(result.error, '');
      assert.strictEqual(result.displayValue, 'Found 1 Google Drive file');
      assert.deepStrictEqual(result.spillMatrix, [
        ['id', 'name', 'mimeType', 'url'],
        ['file-1', 'Quarterly Report', 'application/pdf', 'https://example.com/file-1'],
      ]);
      assert.ok(
        fetchCalls.some((call) => call.url === 'https://oauth2.googleapis.com/token'),
      );
    } finally {
      global.fetch = originalFetch;
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels,
            updatedAt: new Date(),
          },
        },
      );
    }
  });

  it('uses shared oauth grants for Drive formulas when the channel no longer stores tokens', async function () {
    const {
      AppSettings,
      DEFAULT_SETTINGS_ID,
      ensureDefaultSettings,
    } = await import('../imports/api/settings/index.js');
    const {
      OauthAccounts,
      OauthGrants,
    } = await import('../imports/api/oauth/index.js');
    const { resolveChannelFormulaInvocation } = await import(
      '../imports/api/channels/formula-runtime.js'
    );

    await ensureDefaultSettings();
    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    const originalChannels = structuredClone(
      Array.isArray(current && current.communicationChannels)
        ? current.communicationChannels
        : [],
    );
    const channelId = 'google-drive-oauth-store-test';
    const accountId = 'oauth-account-google-drive-test';
    const grantId = 'oauth-grant-google-drive-test';
    const originalFetch = global.fetch;
    const fetchCalls = [];

    global.fetch = async (url, options = {}) => {
      const href = String(url || '');
      fetchCalls.push({
        url: href,
        method: String(options.method || 'GET'),
        body: String(options.body || ''),
      });
      if (href === 'https://oauth2.googleapis.com/token') {
        const params = new URLSearchParams(String(options.body || ''));
        assert.strictEqual(params.get('client_id'), 'google-client-id');
        assert.strictEqual(params.get('client_secret'), 'google-client-secret');
        assert.strictEqual(params.get('refresh_token'), 'grant-refresh-token');
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          async text() {
            return JSON.stringify({
              access_token: 'grant-access-token',
              expires_in: 3600,
            });
          },
        };
      }
      if (href.startsWith('https://www.googleapis.com/drive/v3/files?')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          async text() {
            return JSON.stringify({
              files: [
                {
                  id: 'file-9',
                  name: 'Grant Scoped File',
                  mimeType: 'application/pdf',
                  webViewLink: 'https://example.com/file-9',
                },
              ],
            });
          },
        };
      }
      throw new Error(`Unexpected fetch URL in test: ${href}`);
    };

    try {
      await OauthAccounts.removeAsync({ _id: accountId });
      await OauthGrants.removeAsync({ _id: grantId });

      await OauthAccounts.insertAsync({
        _id: accountId,
        provider: 'google',
        providerAccountId: 'permission-1',
        email: 'grant-user@example.com',
        displayName: 'Grant User',
        status: 'active',
      });
      await OauthGrants.insertAsync({
        _id: grantId,
        provider: 'google',
        accountId,
        clientKey: 'google-client-id',
        resourceType: 'channel-connector',
        resourceId: 'google-drive',
        grantedScopes: [
          'https://www.googleapis.com/auth/drive.readonly',
          'https://www.googleapis.com/auth/drive.file',
        ],
        requiredScopes: [
          'https://www.googleapis.com/auth/drive.readonly',
          'https://www.googleapis.com/auth/drive.file',
        ],
        scopeFingerprint:
          'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly',
        refreshToken: 'grant-refresh-token',
        accessToken: '',
        expiresAt: '',
        status: 'active',
        revokedAt: null,
      });

      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels.concat([
              {
                id: channelId,
                connectorId: 'google-drive',
                type: 'google-drive',
                label: 'drive-grant-test',
                enabled: true,
                status: 'connected',
                authState: 'connected',
                oauthProvider: 'google',
                oauthAccountId: accountId,
                oauthGrantId: grantId,
                settings: {
                  folderId: '',
                  workspaceFolderName: '',
                  autoCreateWorkspaceFolder: true,
                  oauthScopes:
                    'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file',
                  limit: 20,
                  apiBaseUrl: 'https://www.googleapis.com/drive/v3',
                  uploadBaseUrl: 'https://www.googleapis.com/upload/drive/v3',
                },
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]),
            updatedAt: new Date(),
          },
        },
      );

      const result = await resolveChannelFormulaInvocation({
        connectorId: 'google-drive',
        kind: 'search',
        query: 'grant',
        channelLabel: 'drive-grant-test',
      });

      assert.strictEqual(result.state, 'resolved');
      assert.strictEqual(result.error, '');
      assert.strictEqual(result.displayValue, 'Found 1 Google Drive file');
      assert.deepStrictEqual(result.spillMatrix, [
        ['id', 'name', 'mimeType', 'url'],
        ['file-9', 'Grant Scoped File', 'application/pdf', 'https://example.com/file-9'],
      ]);

      const updatedGrant = await OauthGrants.findOneAsync(grantId);
      assert.strictEqual(String(updatedGrant.accessToken || ''), 'grant-access-token');
      assert.ok(
        fetchCalls.some((call) => call.url === 'https://oauth2.googleapis.com/token'),
      );
    } finally {
      global.fetch = originalFetch;
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels,
            updatedAt: new Date(),
          },
        },
      );
      await OauthGrants.removeAsync({ _id: grantId });
      await OauthAccounts.removeAsync({ _id: accountId });
    }
  });

  it('prefers a connected oauth-backed Drive channel over an earlier enabled draft channel', async function () {
    const {
      AppSettings,
      DEFAULT_SETTINGS_ID,
      ensureDefaultSettings,
    } = await import('../imports/api/settings/index.js');
    const {
      OauthAccounts,
      OauthGrants,
    } = await import('../imports/api/oauth/index.js');
    const { resolveChannelFormulaInvocation } = await import(
      '../imports/api/channels/formula-runtime.js'
    );

    await ensureDefaultSettings();
    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    const originalChannels = structuredClone(
      Array.isArray(current && current.communicationChannels)
        ? current.communicationChannels
        : [],
    );
    const accountId = 'oauth-account-google-drive-priority-test';
    const grantId = 'oauth-grant-google-drive-priority-test';
    const originalFetch = global.fetch;
    const fetchCalls = [];

    global.fetch = async (url, options = {}) => {
      const href = String(url || '');
      fetchCalls.push(href);
      if (href === 'https://oauth2.googleapis.com/token') {
        const params = new URLSearchParams(String(options.body || ''));
        assert.strictEqual(params.get('refresh_token'), 'priority-refresh-token');
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          async text() {
            return JSON.stringify({
              access_token: 'priority-access-token',
              expires_in: 3600,
            });
          },
        };
      }
      if (href.startsWith('https://www.googleapis.com/drive/v3/files?')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          async text() {
            return JSON.stringify({
              files: [
                {
                  id: 'file-priority-1',
                  name: 'Priority File',
                  mimeType: 'application/pdf',
                  webViewLink: 'https://example.com/file-priority-1',
                },
              ],
            });
          },
        };
      }
      throw new Error(`Unexpected fetch URL in Drive priority test: ${href}`);
    };

    try {
      await OauthAccounts.removeAsync({ _id: accountId });
      await OauthGrants.removeAsync({ _id: grantId });

      await OauthAccounts.insertAsync({
        _id: accountId,
        provider: 'google',
        providerAccountId: 'permission-priority',
        email: 'priority-user@example.com',
        displayName: 'Priority User',
        status: 'active',
      });
      await OauthGrants.insertAsync({
        _id: grantId,
        provider: 'google',
        accountId,
        clientKey: 'google-client-id',
        resourceType: 'channel-connector',
        resourceId: 'google-drive',
        grantedScopes: [
          'https://www.googleapis.com/auth/drive.readonly',
          'https://www.googleapis.com/auth/drive.file',
        ],
        requiredScopes: [
          'https://www.googleapis.com/auth/drive.readonly',
          'https://www.googleapis.com/auth/drive.file',
        ],
        scopeFingerprint:
          'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly',
        refreshToken: 'priority-refresh-token',
        accessToken: '',
        expiresAt: '',
        status: 'active',
        revokedAt: null,
      });

      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels.concat([
              {
                id: 'google-drive-draft-priority-test',
                connectorId: 'google-drive',
                type: 'google-drive',
                label: 'google_drive',
                enabled: true,
                status: 'draft',
                authState: 'pending-config',
                settings: {
                  folderId: '',
                  workspaceFolderName: '',
                  autoCreateWorkspaceFolder: true,
                  oauthScopes:
                    'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file',
                  limit: 20,
                  apiBaseUrl: 'https://www.googleapis.com/drive/v3',
                  uploadBaseUrl: 'https://www.googleapis.com/upload/drive/v3',
                },
                createdAt: new Date(),
                updatedAt: new Date(),
              },
              {
                id: 'google-drive-connected-priority-test',
                connectorId: 'google-drive',
                type: 'google-drive',
                label: 'priority-drive',
                enabled: true,
                status: 'connected',
                authState: 'connected',
                oauthProvider: 'google',
                oauthAccountId: accountId,
                oauthGrantId: grantId,
                settings: {
                  folderId: '',
                  workspaceFolderName: '',
                  autoCreateWorkspaceFolder: true,
                  oauthScopes:
                    'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file',
                  limit: 20,
                  apiBaseUrl: 'https://www.googleapis.com/drive/v3',
                  uploadBaseUrl: 'https://www.googleapis.com/upload/drive/v3',
                },
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]),
            updatedAt: new Date(),
          },
        },
      );

      const result = await resolveChannelFormulaInvocation({
        connectorId: 'google-drive',
        kind: 'search',
        query: 'priority',
      });

      assert.strictEqual(result.state, 'resolved');
      assert.strictEqual(result.error, '');
      assert.strictEqual(result.displayValue, 'Found 1 Google Drive file');
      assert.deepStrictEqual(result.spillMatrix, [
        ['id', 'name', 'mimeType', 'url'],
        ['file-priority-1', 'Priority File', 'application/pdf', 'https://example.com/file-priority-1'],
      ]);
      assert.ok(
        fetchCalls.some((href) => href === 'https://oauth2.googleapis.com/token'),
      );
    } finally {
      global.fetch = originalFetch;
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels,
            updatedAt: new Date(),
          },
        },
      );
      await OauthGrants.removeAsync({ _id: grantId });
      await OauthAccounts.removeAsync({ _id: accountId });
    }
  });

  it('recovers a google drive oauth grant link from grant metadata when the channel lost oauthGrantId', async function () {
    const {
      AppSettings,
      DEFAULT_SETTINGS_ID,
      ensureDefaultSettings,
    } = await import('../imports/api/settings/index.js');
    const {
      OauthAccounts,
      OauthGrants,
    } = await import('../imports/api/oauth/index.js');
    const { resolveChannelFormulaInvocation } = await import(
      '../imports/api/channels/formula-runtime.js'
    );

    await ensureDefaultSettings();
    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    const originalChannels = structuredClone(
      Array.isArray(current && current.communicationChannels)
        ? current.communicationChannels
        : [],
    );
    const channelId = 'google-drive-recover-grant-test';
    const accountId = 'oauth-account-google-drive-recover-test';
    const grantId = 'oauth-grant-google-drive-recover-test';
    const originalFetch = global.fetch;

    global.fetch = async (url, options = {}) => {
      const href = String(url || '');
      if (href === 'https://oauth2.googleapis.com/token') {
        const params = new URLSearchParams(String(options.body || ''));
        assert.strictEqual(params.get('refresh_token'), 'recover-refresh-token');
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          async text() {
            return JSON.stringify({
              access_token: 'recover-access-token',
              expires_in: 3600,
            });
          },
        };
      }
      if (href.startsWith('https://www.googleapis.com/drive/v3/files?')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          async text() {
            return JSON.stringify({
              files: [
                {
                  id: 'file-recover-1',
                  name: 'Recovered File',
                  mimeType: 'application/pdf',
                  webViewLink: 'https://example.com/file-recover-1',
                },
              ],
            });
          },
        };
      }
      throw new Error(`Unexpected fetch URL in Drive recovery test: ${href}`);
    };

    try {
      await OauthAccounts.removeAsync({ _id: accountId });
      await OauthGrants.removeAsync({ _id: grantId });

      await OauthAccounts.insertAsync({
        _id: accountId,
        provider: 'google',
        providerAccountId: 'permission-recover',
        email: 'recover-user@example.com',
        displayName: 'Recover User',
        status: 'active',
      });
      await OauthGrants.insertAsync({
        _id: grantId,
        provider: 'google',
        accountId,
        clientKey: 'google-client-id',
        resourceType: 'channel-connector',
        resourceId: 'google-drive',
        grantedScopes: [
          'https://www.googleapis.com/auth/drive.readonly',
          'https://www.googleapis.com/auth/drive.file',
        ],
        requiredScopes: [
          'https://www.googleapis.com/auth/drive.readonly',
          'https://www.googleapis.com/auth/drive.file',
        ],
        scopeFingerprint:
          'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly',
        refreshToken: 'recover-refresh-token',
        accessToken: '',
        expiresAt: '',
        status: 'active',
        revokedAt: null,
        metadata: {
          connectorId: 'google-drive',
          channelId,
        },
      });

      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels.concat([
              {
                id: channelId,
                connectorId: 'google-drive',
                type: 'google-drive',
                label: 'drive',
                enabled: true,
                status: 'oauth-in-progress',
                authState: 'oauth-in-progress',
                oauthProvider: '',
                oauthAccountId: '',
                oauthGrantId: '',
                settings: {
                  folderId: '',
                  workspaceFolderName: '',
                  autoCreateWorkspaceFolder: true,
                  oauthScopes:
                    'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file',
                  limit: 20,
                  apiBaseUrl: 'https://www.googleapis.com/drive/v3',
                  uploadBaseUrl: 'https://www.googleapis.com/upload/drive/v3',
                },
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]),
            updatedAt: new Date(),
          },
        },
      );

      const result = await resolveChannelFormulaInvocation({
        connectorId: 'google-drive',
        kind: 'search',
        query: 'recover',
      });

      assert.strictEqual(result.state, 'resolved');
      assert.strictEqual(result.error, '');
      assert.strictEqual(result.displayValue, 'Found 1 Google Drive file');
      assert.deepStrictEqual(result.spillMatrix, [
        ['id', 'name', 'mimeType', 'url'],
        ['file-recover-1', 'Recovered File', 'application/pdf', 'https://example.com/file-recover-1'],
      ]);

      const updatedSettings = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
      const recoveredChannel = (updatedSettings.communicationChannels || []).find(
        (item) => String(item && item.id) === channelId,
      );
      assert.strictEqual(String(recoveredChannel.oauthProvider || ''), 'google');
      assert.strictEqual(String(recoveredChannel.oauthAccountId || ''), accountId);
      assert.strictEqual(String(recoveredChannel.oauthGrantId || ''), grantId);
      assert.strictEqual(String(recoveredChannel.authState || ''), 'connected');
    } finally {
      global.fetch = originalFetch;
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels,
            updatedAt: new Date(),
          },
        },
      );
      await OauthGrants.removeAsync({ _id: grantId });
      await OauthAccounts.removeAsync({ _id: accountId });
    }
  });

  it('rehydrates DRIVE_SEARCH spill cells before reusing a cached search result', async function () {
    const {
      AppSettings,
      DEFAULT_SETTINGS_ID,
      ensureDefaultSettings,
    } = await import('../imports/api/settings/index.js');
    const { computeSheetSnapshot } = await import(
      '../imports/api/sheets/server/compute.js'
    );

    await ensureDefaultSettings();
    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    const originalChannels = structuredClone(
      Array.isArray(current && current.communicationChannels)
        ? current.communicationChannels
        : [],
    );
    const originalFetch = global.fetch;

    global.fetch = async (url) => {
      const href = String(url || '');
      if (href.startsWith('https://www.googleapis.com/drive/v3/files?')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          async text() {
            return JSON.stringify({
              files: [
                {
                  id: 'file-spill-1',
                  name: 'Spill File',
                  mimeType: 'application/pdf',
                  webViewLink: 'https://example.com/file-spill-1',
                },
              ],
            });
          },
        };
      }
      throw new Error(`Unexpected fetch URL in DRIVE_SEARCH spill rehydration test: ${href}`);
    };

    try {
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels.concat([
              {
                id: 'google-drive-spill-rehydrate-test',
                connectorId: 'google-drive',
                type: 'google-drive',
                label: 'drive',
                enabled: true,
                status: 'connected',
                authState: 'connected',
                settings: {
                  accessToken: 'drive-access-token',
                  folderId: '',
                  workspaceFolderName: '',
                  autoCreateWorkspaceFolder: true,
                  oauthScopes:
                    'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file',
                  limit: 20,
                  apiBaseUrl: 'https://www.googleapis.com/drive/v3',
                  uploadBaseUrl: 'https://www.googleapis.com/upload/drive/v3',
                },
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]),
            updatedAt: new Date(),
          },
        },
      );

      const result = await computeSheetSnapshot({
        sheetDocumentId: 'sheet-doc-drive-search-spill-rehydrate',
        workbookData: {
          version: 1,
          tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
          activeTabId: 'sheet-1',
          aiMode: 'auto',
          namedCells: {},
          sheets: {
            'sheet-1': {
              cells: {
                D20: {
                  source: '=DRIVE_SEARCH("venture")',
                  sourceType: 'formula',
                  value: 'file-spill-1',
                  displayValue: 'Found 1 Google Drive file',
                  state: 'resolved',
                  error: '',
                  generatedBy: '',
                  sourceVersion: 1,
                  computedVersion: 1,
                  dependencyVersion: 1,
                  dependencySignature:
                    '{"cells":[],"namedRefs":[],"channelLabels":[{"label":"google-drive","eventId":""}],"attachments":[]}',
                  version: 1,
                },
              },
              columnWidths: {},
              rowHeights: {},
              reportContent: '',
            },
          },
          caches: {},
          globals: {},
          dependencyGraph: {
            byCell: {},
            dependentsByCell: {},
            authoritative: true,
            revision: 1,
            updatedAt: new Date().toISOString(),
            reason: 'test',
          },
        },
        activeSheetId: 'sheet-1',
        waitForPendingAI: false,
      });

      const cells = result.workbook.sheets['sheet-1'].cells;
      assert.strictEqual(cells.D20.value, 'file-spill-1');
      assert.strictEqual(cells.D20.displayValue, 'Found 1 Google Drive file');
      assert.strictEqual(cells.D21.generatedBy, 'D20');
      assert.strictEqual(cells.D21.value, 'id');
      assert.strictEqual(cells.D22.generatedBy, 'D20');
      assert.strictEqual(cells.D22.value, 'file-spill-1');
      assert.strictEqual(cells.E22.generatedBy, 'D20');
      assert.strictEqual(cells.E22.value, 'Spill File');
    } finally {
      global.fetch = originalFetch;
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels,
            updatedAt: new Date(),
          },
        },
      );
    }
  });

  it('skips unrelated DRIVE_SEARCH spill rehydration during targeted recompute', async function () {
    const { computeSheetSnapshot } = await import(
      '../imports/api/sheets/server/compute.js'
    );

    const originalFetch = global.fetch;
    let fetchCount = 0;
    global.fetch = async (url) => {
      fetchCount += 1;
      throw new Error(
        `Unexpected fetch URL in targeted DRIVE_SEARCH spill rehydration test: ${String(url || '')}`
      );
    };

    try {
      const result = await computeSheetSnapshot({
        sheetDocumentId: 'sheet-doc-drive-search-targeted-recompute',
        workbookData: {
          version: 1,
          tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
          activeTabId: 'sheet-1',
          aiMode: 'auto',
          namedCells: {},
          sheets: {
            'sheet-1': {
              cells: {
                A1: {
                  source: '1',
                  sourceType: 'value',
                  value: '1',
                  displayValue: '1',
                  state: 'resolved',
                  error: '',
                  generatedBy: '',
                  sourceVersion: 1,
                  computedVersion: 1,
                  dependencyVersion: 1,
                  dependencySignature:
                    '{"cells":[],"namedRefs":[],"channelLabels":[],"attachments":[]}',
                  version: 1,
                },
                D20: {
                  source: '=DRIVE_SEARCH("venture")',
                  sourceType: 'formula',
                  value: 'file-spill-1',
                  displayValue: 'Found 1 Google Drive file',
                  state: 'resolved',
                  error: '',
                  generatedBy: '',
                  sourceVersion: 1,
                  computedVersion: 1,
                  dependencyVersion: 1,
                  dependencySignature:
                    '{"cells":[],"namedRefs":[],"channelLabels":[{"label":"google-drive","eventId":""}],"attachments":[]}',
                  version: 1,
                },
              },
              columnWidths: {},
              rowHeights: {},
              reportContent: '',
            },
          },
          caches: {},
          globals: {},
          dependencyGraph: {
            byCell: {},
            dependentsByCell: {},
            authoritative: true,
            revision: 1,
            updatedAt: new Date().toISOString(),
            reason: 'test',
          },
        },
        activeSheetId: 'sheet-1',
        waitForPendingAI: false,
        changedSignals: [{ kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' }],
        explicitTargetCellMap: { 'sheet-1': { A1: true } },
      });

      const cells = result.workbook.sheets['sheet-1'].cells;
      assert.strictEqual(fetchCount, 0);
      assert.strictEqual(cells.D20.value, 'file-spill-1');
      assert.strictEqual(cells.D21, undefined);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('starts Drive OAuth with app Google credentials and the shared app callback URL', async function () {
    const {
      AppSettings,
      DEFAULT_SETTINGS_ID,
      ensureDefaultSettings,
    } = await import('../imports/api/settings/index.js');
    const { default: googleDriveHandler } = await import(
      '../imports/api/channels/server/handlers/googledrive.js'
    );

    await ensureDefaultSettings();
    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    const originalChannels = structuredClone(
      Array.isArray(current && current.communicationChannels)
        ? current.communicationChannels
        : [],
    );
    const channelId = 'google-drive-oauth-connect-test';

    try {
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels.concat([
              {
                id: channelId,
                connectorId: 'google-drive',
                type: 'google-drive',
                label: 'drive-connect-test',
                enabled: true,
                status: 'draft',
                authState: 'pending-config',
                settings: {
                  oauthClientId: '',
                  oauthClientSecret: '',
                  oauthScopes:
                    'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file',
                  folderId: '',
                  workspaceFolderName: '',
                  autoCreateWorkspaceFolder: true,
                  limit: 20,
                  apiBaseUrl: 'https://www.googleapis.com/drive/v3',
                  uploadBaseUrl: 'https://www.googleapis.com/upload/drive/v3',
                },
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]),
            updatedAt: new Date(),
          },
        },
      );

      const result = await googleDriveHandler.getConnectUrl({
        channelId,
        label: 'drive-connect-test',
        enabled: true,
        settings: {
          oauthScopes:
            'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file',
        },
        clientType: 'web',
        returnTo: '/settings?tab=channels',
      });

      assert.strictEqual(result.ok, true);
      assert.ok(result.authUrl, 'expected authUrl in Drive OAuth response');
      assert.strictEqual(result.url, result.authUrl);

      const authUrl = new URL(result.authUrl);
      assert.strictEqual(authUrl.origin + authUrl.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
      assert.strictEqual(authUrl.searchParams.get('client_id'), 'google-client-id');
      assert.strictEqual(
        authUrl.searchParams.get('redirect_uri'),
        'https://app.metacells.test/channels/googledrive/oauth/callback',
      );
      assert.strictEqual(authUrl.searchParams.get('response_type'), 'code');
      assert.strictEqual(authUrl.searchParams.get('access_type'), 'offline');
      assert.strictEqual(authUrl.searchParams.get('prompt'), 'consent');
      assert.strictEqual(authUrl.searchParams.get('include_granted_scopes'), 'true');
      assert.strictEqual(
        authUrl.searchParams.get('scope'),
        'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file',
      );
    } finally {
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels,
            updatedAt: new Date(),
          },
        },
      );
    }
  });

  it('starts Instagram OAuth with shared Meta app credentials and the shared app callback URL', async function () {
    const {
      AppSettings,
      DEFAULT_SETTINGS_ID,
      ensureDefaultSettings,
    } = await import('../imports/api/settings/index.js');
    const { default: instagramHandler } = await import(
      '../imports/api/channels/server/handlers/instagram.js'
    );
    const { default: instagramConnector } = await import(
      '../imports/api/channels/connectors/INSTAGRAM.js'
    );

    await ensureDefaultSettings();
    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    const originalChannels = structuredClone(
      Array.isArray(current && current.communicationChannels)
        ? current.communicationChannels
        : [],
    );
    const channelId = 'instagram-oauth-connect-test';

    try {
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels.concat([
              {
                id: channelId,
                connectorId: 'instagram',
                type: 'instagram',
                label: 'instagram-connect-test',
                enabled: true,
                status: 'draft',
                authState: 'pending-config',
                settings: {
                  oauthScopes:
                    'instagram_business_basic,instagram_business_content_publish',
                  apiBaseUrl: 'https://graph.instagram.com/v23.0',
                },
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]),
            updatedAt: new Date(),
          },
        },
      );

      const result = await instagramHandler.getConnectUrl({
        channelId,
        label: 'instagram-connect-test',
        enabled: true,
        settings: {
          oauthScopes:
            'instagram_business_basic,instagram_business_content_publish',
        },
        clientType: 'web',
        returnTo: '/settings?tab=channels',
      });

      assert.strictEqual(result.ok, true);
      assert.ok(result.authUrl, 'expected authUrl in Instagram OAuth response');

      const authUrl = new URL(result.authUrl);
      assert.strictEqual(
        authUrl.origin + authUrl.pathname,
        'https://www.instagram.com/oauth/authorize',
      );
      assert.strictEqual(authUrl.searchParams.get('client_id'), 'meta-app-id');
      assert.strictEqual(
        authUrl.searchParams.get('redirect_uri'),
        'https://app.metacells.test/channels/instagram/oauth/callback',
      );
      assert.strictEqual(authUrl.searchParams.get('response_type'), 'code');
      assert.strictEqual(
        authUrl.searchParams.get('scope'),
        'instagram_business_basic,instagram_business_content_publish',
      );
      assert.ok(
        !instagramConnector.settingsFields.some((field) => field.key === 'instagramAppId'),
      );
      assert.ok(
        !instagramConnector.settingsFields.some((field) => field.key === 'instagramAppSecret'),
      );
    } finally {
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels,
            updatedAt: new Date(),
          },
        },
      );
    }
  });

  it('resolves required install channels for a user-scoped mobile setup flow', async function () {
    const {
      AppSettings,
      buildSettingsDocumentId,
      ensureSettingsForUser,
    } = await import('../imports/api/settings/index.js');
    const { invokeMethodWithContext } = await import('../lib/rpc.js');

    const userId = `mobile-install-channel-${Date.now()}`;
    const settingsId = buildSettingsDocumentId(userId);
    const context = { userId, user: { id: userId } };

    await AppSettings.removeAsync({ _id: settingsId });
    await ensureSettingsForUser(userId);

    try {
      const firstResult = await invokeMethodWithContext(
        context,
        'hub.resolveInstallRequiredChannels',
        {
          requiredChannelPackages: [
            {
              blueprintId: 'instagram-business',
              connectorId: 'instagram',
              label: 'Instagram',
              oauth: true,
              authKind: 'oauth',
            },
          ],
        },
      );

      assert.strictEqual(firstResult.ok, true);
      assert.strictEqual(firstResult.dependenciesReady, false);
      assert.ok(Array.isArray(firstResult.requiredChannels));
      assert.strictEqual(firstResult.requiredChannels.length, 1);
      assert.strictEqual(firstResult.requiredChannels[0].connectorId, 'instagram');
      assert.strictEqual(firstResult.requiredChannels[0].status, 'needs-oauth');
      assert.ok(String(firstResult.requiredChannels[0].channelId || '').trim());

      const current = await AppSettings.findOneAsync(settingsId);
      const channels = Array.isArray(current && current.communicationChannels)
        ? structuredClone(current.communicationChannels)
        : [];
      const instagramChannelIndex = channels.findIndex(
        (entry) => entry && String(entry.connectorId || '') === 'instagram',
      );
      assert.ok(instagramChannelIndex >= 0, 'expected instagram channel to be activated');
      channels[instagramChannelIndex] = {
        ...channels[instagramChannelIndex],
        enabled: true,
        status: 'connected',
        authState: 'connected',
        oauthGrantId: 'oauth-grant-mobile-install-test',
        accountLabel: 'mobile_install_user',
      };
      await AppSettings.updateAsync(
        { _id: settingsId },
        {
          $set: {
            communicationChannels: channels,
            updatedAt: new Date(),
          },
        },
      );

      const secondResult = await invokeMethodWithContext(
        context,
        'hub.resolveInstallRequiredChannels',
        {
          requiredChannelPackages: [
            {
              blueprintId: 'instagram-business',
              connectorId: 'instagram',
              label: 'Instagram',
              oauth: true,
              authKind: 'oauth',
            },
          ],
        },
      );

      assert.strictEqual(secondResult.ok, true);
      assert.strictEqual(secondResult.dependenciesReady, true);
      assert.strictEqual(secondResult.requiredChannels[0].status, 'ready');
      assert.strictEqual(
        String(secondResult.requiredChannels[0].accountLabel || ''),
        'mobile_install_user',
      );
    } finally {
      await AppSettings.removeAsync({ _id: settingsId });
    }
  });

  it('starts Facebook OAuth with shared Meta app credentials and the shared app callback URL', async function () {
    const {
      AppSettings,
      DEFAULT_SETTINGS_ID,
      ensureDefaultSettings,
    } = await import('../imports/api/settings/index.js');
    const { default: facebookHandler } = await import(
      '../imports/api/channels/server/handlers/facebook.js'
    );
    const { default: facebookConnector } = await import(
      '../imports/api/channels/connectors/FACEBOOK.js'
    );

    await ensureDefaultSettings();
    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    const originalChannels = structuredClone(
      Array.isArray(current && current.communicationChannels)
        ? current.communicationChannels
        : [],
    );
    const channelId = 'facebook-oauth-connect-test';

    try {
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels.concat([
              {
                id: channelId,
                connectorId: 'facebook',
                type: 'facebook',
                label: 'facebook-connect-test',
                enabled: true,
                status: 'draft',
                authState: 'pending-config',
                settings: {
                  pageId: 'page-123',
                  oauthScopes: 'pages_show_list pages_manage_posts pages_read_engagement',
                  apiBaseUrl: 'https://graph.facebook.com/v23.0',
                },
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]),
            updatedAt: new Date(),
          },
        },
      );

      const result = await facebookHandler.getConnectUrl({
        channelId,
        label: 'facebook-connect-test',
        enabled: true,
        settings: {
          pageId: 'page-123',
          oauthScopes: 'pages_show_list pages_manage_posts pages_read_engagement',
        },
        clientType: 'web',
        returnTo: '/settings?tab=channels',
      });

      assert.strictEqual(result.ok, true);
      assert.ok(result.authUrl, 'expected authUrl in Facebook OAuth response');

      const authUrl = new URL(result.authUrl);
      assert.strictEqual(
        authUrl.origin + authUrl.pathname,
        'https://www.facebook.com/v23.0/dialog/oauth',
      );
      assert.strictEqual(authUrl.searchParams.get('client_id'), 'meta-app-id');
      assert.strictEqual(
        authUrl.searchParams.get('redirect_uri'),
        'https://app.metacells.test/channels/facebook/oauth/callback',
      );
      assert.strictEqual(authUrl.searchParams.get('response_type'), 'code');
      assert.strictEqual(
        authUrl.searchParams.get('scope'),
        'pages_show_list,pages_manage_posts,pages_read_engagement',
      );
      assert.strictEqual(authUrl.searchParams.get('auth_type'), 'rerequest');
      assert.ok(
        facebookConnector.providerFeatures &&
          facebookConnector.providerFeatures.supportsInteractiveOAuth,
      );
    } finally {
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels,
            updatedAt: new Date(),
          },
        },
      );
    }
  });

  it('starts LinkedIn OAuth with shared app credentials and the shared app callback URL', async function () {
    const {
      AppSettings,
      DEFAULT_SETTINGS_ID,
      ensureDefaultSettings,
    } = await import('../imports/api/settings/index.js');
    const { default: linkedInHandler } = await import(
      '../imports/api/channels/server/handlers/linkedin.js'
    );
    const { default: linkedInConnector } = await import(
      '../imports/api/channels/connectors/LINKEDIN.js'
    );

    await ensureDefaultSettings();
    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    const originalChannels = structuredClone(
      Array.isArray(current && current.communicationChannels)
        ? current.communicationChannels
        : [],
    );
    const channelId = 'linkedin-oauth-connect-test';

    try {
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels.concat([
              {
                id: channelId,
                connectorId: 'linkedin',
                type: 'linkedin',
                label: 'linkedin-connect-test',
                enabled: true,
                status: 'draft',
                authState: 'pending-config',
                settings: {
                  oauthScopes: 'openid profile w_member_social',
                  apiBaseUrl: 'https://api.linkedin.com',
                },
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]),
            updatedAt: new Date(),
          },
        },
      );

      const result = await linkedInHandler.getConnectUrl({
        channelId,
        label: 'linkedin-connect-test',
        enabled: true,
        settings: {
          oauthScopes: 'openid profile w_member_social',
        },
        clientType: 'web',
        returnTo: '/settings?tab=channels',
      });

      assert.strictEqual(result.ok, true);
      assert.ok(result.authUrl, 'expected authUrl in LinkedIn OAuth response');

      const authUrl = new URL(result.authUrl);
      assert.strictEqual(
        authUrl.origin + authUrl.pathname,
        'https://www.linkedin.com/oauth/v2/authorization',
      );
      assert.strictEqual(authUrl.searchParams.get('client_id'), 'linkedin-client-id');
      assert.strictEqual(
        authUrl.searchParams.get('redirect_uri'),
        'https://app.metacells.test/channels/linkedin/oauth/callback',
      );
      assert.strictEqual(authUrl.searchParams.get('response_type'), 'code');
      assert.strictEqual(
        authUrl.searchParams.get('scope'),
        [
          'openid',
          'profile',
          'email',
          'r_basicprofile',
          'w_member_social',
          'r_organization_social',
          'rw_organization_admin',
          'r_organization_admin',
          'w_organization_social',
          'r_ads',
          'r_ads_reporting',
          'rw_ads',
          'r_1st_connections_size',
        ].join(' '),
      );
      assert.strictEqual(authUrl.searchParams.get('enable_extended_login'), 'true');
      assert.ok(
        linkedInConnector.providerFeatures &&
          linkedInConnector.providerFeatures.supportsInteractiveOAuth,
      );
    } finally {
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels,
            updatedAt: new Date(),
          },
        },
      );
    }
  });

  it('publishes LinkedIn image posts by uploading media before creating UGC content', async function () {
    const { sendLinkedInMessage } = await import(
      '../imports/api/channels/server/handlers/linkedin.js'
    );
    const originalFetch = global.fetch;
    const fetchCalls = [];

    global.fetch = async (url, options = {}) => {
      const href = String(url || '');
      const method = String(options.method || 'GET');
      fetchCalls.push({
        url: href,
        method,
        headers: options.headers || {},
        body: options.body,
      });

      if (href === 'https://api.linkedin.com/v2/assets?action=registerUpload') {
        const body = JSON.parse(String(options.body || '{}'));
        assert.deepStrictEqual(body.registerUploadRequest.recipes, [
          'urn:li:digitalmediaRecipe:feedshare-image',
        ]);
        assert.strictEqual(body.registerUploadRequest.owner, 'urn:li:person:test-member');
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          async text() {
            return JSON.stringify({
              value: {
                asset: 'urn:li:digitalmediaAsset:test-image',
                uploadMechanism: {
                  'com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest': {
                    uploadUrl: 'https://www.linkedin.com/dms-uploads/test-image',
                  },
                },
              },
            });
          },
        };
      }

      if (href === 'https://cdn.example.test/post.jpg') {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: new Headers({
            'content-type': 'image/jpeg',
            'content-length': '4',
          }),
          async arrayBuffer() {
            return Uint8Array.from([1, 2, 3, 4]).buffer;
          },
        };
      }

      if (href === 'https://www.linkedin.com/dms-uploads/test-image') {
        assert.strictEqual(method, 'PUT');
        assert.strictEqual(options.headers.Authorization, 'Bearer linkedin-access-token');
        assert.strictEqual(options.headers['Content-Type'], 'image/jpeg');
        assert.ok(Buffer.isBuffer(options.body));
        assert.strictEqual(options.body.length, 4);
        return {
          ok: true,
          status: 201,
          statusText: 'Created',
          async text() {
            return '';
          },
        };
      }

      if (href === 'https://api.linkedin.com/v2/ugcPosts') {
        const body = JSON.parse(String(options.body || '{}'));
        assert.strictEqual(body.author, 'urn:li:person:test-member');
        const content = body.specificContent['com.linkedin.ugc.ShareContent'];
        assert.strictEqual(content.shareMediaCategory, 'IMAGE');
        assert.strictEqual(content.media[0].media, 'urn:li:digitalmediaAsset:test-image');
        assert.strictEqual(content.shareCommentary.text, 'Launch update');
        return {
          ok: true,
          status: 201,
          statusText: 'Created',
          async text() {
            return JSON.stringify({ id: 'ugc-post-id' });
          },
        };
      }

      throw new Error(`Unexpected fetch URL in LinkedIn media test: ${href}`);
    };

    try {
      const result = await sendLinkedInMessage({
        settings: {
          accessToken: 'linkedin-access-token',
          authorUrn: 'urn:li:person:test-member',
          apiBaseUrl: 'https://api.linkedin.com',
        },
        body: 'Launch update',
        imageUrl: 'https://cdn.example.test/post.jpg',
      });

      assert.strictEqual(result.ok, true);
      assert.strictEqual(result.postId, 'ugc-post-id');
      assert.strictEqual(result.mediaAsset, 'urn:li:digitalmediaAsset:test-image');
      assert.ok(
        fetchCalls.some(
          (call) => call.url === 'https://api.linkedin.com/v2/assets?action=registerUpload',
        ),
      );
      assert.ok(
        fetchCalls.some((call) => call.url === 'https://www.linkedin.com/dms-uploads/test-image'),
      );
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('starts X OAuth with PKCE, shared app credentials, and the shared app callback URL', async function () {
    const {
      AppSettings,
      DEFAULT_SETTINGS_ID,
      ensureDefaultSettings,
    } = await import('../imports/api/settings/index.js');
    const { default: twitterHandler } = await import(
      '../imports/api/channels/server/handlers/twitter.js'
    );
    const { default: twitterConnector } = await import(
      '../imports/api/channels/connectors/TWITTER.js'
    );

    await ensureDefaultSettings();
    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    const originalChannels = structuredClone(
      Array.isArray(current && current.communicationChannels)
        ? current.communicationChannels
        : [],
    );
    const channelId = 'twitter-oauth-connect-test';

    try {
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels.concat([
              {
                id: channelId,
                connectorId: 'twitter',
                type: 'twitter',
                label: 'twitter-connect-test',
                enabled: true,
                status: 'draft',
                authState: 'pending-config',
                settings: {
                  oauthScopes: 'tweet.read tweet.write users.read offline.access',
                  apiBaseUrl: 'https://api.x.com',
                },
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]),
            updatedAt: new Date(),
          },
        },
      );

      const result = await twitterHandler.getConnectUrl({
        channelId,
        label: 'twitter-connect-test',
        enabled: true,
        settings: {
          oauthScopes: 'tweet.read tweet.write users.read offline.access',
        },
        clientType: 'web',
        returnTo: '/settings?tab=channels',
      });

      assert.strictEqual(result.ok, true);
      assert.ok(result.authUrl, 'expected authUrl in X OAuth response');

      const authUrl = new URL(result.authUrl);
      assert.strictEqual(authUrl.origin + authUrl.pathname, 'https://x.com/i/oauth2/authorize');
      assert.strictEqual(authUrl.searchParams.get('client_id'), 'x-client-id');
      assert.strictEqual(
        authUrl.searchParams.get('redirect_uri'),
        'https://app.metacells.test/channels/twitter/oauth/callback',
      );
      assert.strictEqual(authUrl.searchParams.get('response_type'), 'code');
      assert.strictEqual(
        authUrl.searchParams.get('scope'),
        'tweet.read tweet.write users.read offline.access',
      );
      assert.strictEqual(authUrl.searchParams.get('code_challenge_method'), 'S256');
      assert.ok(String(authUrl.searchParams.get('code_challenge') || '').length > 10);
      assert.ok(
        twitterConnector.providerFeatures &&
          twitterConnector.providerFeatures.supportsInteractiveOAuth,
      );
    } finally {
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels,
            updatedAt: new Date(),
          },
        },
      );
    }
  });

  it('starts Reddit OAuth with shared app credentials and the shared app callback URL', async function () {
    const {
      AppSettings,
      DEFAULT_SETTINGS_ID,
      ensureDefaultSettings,
    } = await import('../imports/api/settings/index.js');
    const { default: redditHandler } = await import(
      '../imports/api/channels/server/handlers/reddit.js'
    );
    const { default: redditConnector } = await import(
      '../imports/api/channels/connectors/REDDIT.js'
    );

    await ensureDefaultSettings();
    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    const originalChannels = structuredClone(
      Array.isArray(current && current.communicationChannels)
        ? current.communicationChannels
        : [],
    );
    const channelId = 'reddit-oauth-connect-test';

    try {
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels.concat([
              {
                id: channelId,
                connectorId: 'reddit',
                type: 'reddit',
                label: 'reddit-connect-test',
                enabled: true,
                status: 'draft',
                authState: 'pending-config',
                settings: {
                  oauthScopes: 'identity submit',
                  defaultSubreddit: 'metacells',
                  apiBaseUrl: 'https://oauth.reddit.com',
                },
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]),
            updatedAt: new Date(),
          },
        },
      );

      const result = await redditHandler.getConnectUrl({
        channelId,
        label: 'reddit-connect-test',
        enabled: true,
        settings: {
          oauthScopes: 'identity submit',
          defaultSubreddit: 'metacells',
        },
        clientType: 'web',
        returnTo: '/settings?tab=channels',
      });

      assert.strictEqual(result.ok, true);
      assert.ok(result.authUrl, 'expected authUrl in Reddit OAuth response');

      const authUrl = new URL(result.authUrl);
      assert.strictEqual(
        authUrl.origin + authUrl.pathname,
        'https://www.reddit.com/api/v1/authorize',
      );
      assert.strictEqual(authUrl.searchParams.get('client_id'), 'reddit-client-id');
      assert.strictEqual(
        authUrl.searchParams.get('redirect_uri'),
        'https://app.metacells.test/channels/reddit/oauth/callback',
      );
      assert.strictEqual(authUrl.searchParams.get('response_type'), 'code');
      assert.strictEqual(authUrl.searchParams.get('duration'), 'permanent');
      assert.strictEqual(authUrl.searchParams.get('scope'), 'identity submit');
      assert.ok(
        redditConnector.providerFeatures &&
          redditConnector.providerFeatures.supportsInteractiveOAuth,
      );
    } finally {
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels,
            updatedAt: new Date(),
          },
        },
      );
    }
  });

  it('migrates Gmail OAuth tokens into shared grants and clears legacy channel secrets', async function () {
    const {
      AppSettings,
      DEFAULT_SETTINGS_ID,
      ensureDefaultSettings,
    } = await import('../imports/api/settings/index.js');
    const {
      OauthAccounts,
      OauthGrants,
    } = await import('../imports/api/oauth/index.js');
    const { buildEmailAuth } = await import(
      '../imports/api/channels/server/handlers/imap.js'
    );
    const { default: gmailConnector } = await import(
      '../imports/api/channels/connectors/GMAIL.js'
    );

    await ensureDefaultSettings();
    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    const originalChannels = structuredClone(
      Array.isArray(current && current.communicationChannels)
        ? current.communicationChannels
        : [],
    );
    const channelId = 'gmail-oauth-store-migration-test';
    const originalFetch = global.fetch;
    const fetchCalls = [];

    global.fetch = async (url, options = {}) => {
      const href = String(url || '');
      fetchCalls.push({
        url: href,
        method: String(options.method || 'GET'),
        body: String(options.body || ''),
      });
      if (href === 'https://oauth2.googleapis.com/token') {
        const params = new URLSearchParams(String(options.body || ''));
        assert.strictEqual(params.get('client_id'), 'google-client-id');
        assert.strictEqual(params.get('client_secret'), 'google-client-secret');
        assert.strictEqual(params.get('refresh_token'), 'gmail-legacy-refresh-token');
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          async text() {
            return JSON.stringify({
              access_token: 'gmail-grant-access-token',
              expires_in: 3600,
            });
          },
        };
      }
      throw new Error(`Unexpected fetch URL in Gmail OAuth test: ${href}`);
    };

    try {
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels.concat([
              {
                id: channelId,
                connectorId: 'gmail',
                type: 'gmail',
                label: 'gmail-grant-test',
                enabled: true,
                status: 'connected',
                authState: 'connected',
                settings: {
                  host: 'imap.gmail.com',
                  port: 993,
                  secure: true,
                  username: 'grant-user@gmail.com',
                  useOAuth: true,
                  oauthClientId: '',
                  oauthClientSecret: '',
                  oauthRefreshToken: 'gmail-legacy-refresh-token',
                  oauthAccessToken: 'gmail-legacy-access-token',
                  password: '',
                  mailbox: 'INBOX',
                  smtpHost: 'smtp.gmail.com',
                  smtpPort: 465,
                  smtpSecure: true,
                  smtpUsername: 'grant-user@gmail.com',
                  smtpPassword: '',
                  from: 'grant-user@gmail.com',
                },
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]),
            updatedAt: new Date(),
          },
        },
      );

      const appSettings = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
      const channel = (appSettings.communicationChannels || []).find(
        (item) => String(item && item.id) === channelId,
      );
      const authBundle = await buildEmailAuth(
        channel.settings,
        'grant-user@gmail.com',
        channel,
      );

      assert.strictEqual(authBundle.mode, 'oauth');
      assert.strictEqual(authBundle.auth.user, 'grant-user@gmail.com');
      assert.strictEqual(authBundle.auth.accessToken, 'gmail-grant-access-token');
      assert.strictEqual(authBundle.smtpAuth.clientId, 'google-client-id');
      assert.strictEqual(authBundle.smtpAuth.clientSecret, 'google-client-secret');
      assert.strictEqual(authBundle.smtpAuth.refreshToken, 'gmail-legacy-refresh-token');
      assert.ok(
        fetchCalls.some((call) => call.url === 'https://oauth2.googleapis.com/token'),
      );
      assert.ok(
        !gmailConnector.settingsFields.some((field) => field.key === 'oauthClientId'),
      );
      assert.ok(
        !gmailConnector.settingsFields.some((field) => field.key === 'oauthClientSecret'),
      );
      assert.ok(
        !gmailConnector.settingsFields.some((field) => field.key === 'oauthAccessToken'),
      );

      const updatedSettings = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
      const migratedChannel = (updatedSettings.communicationChannels || []).find(
        (item) => String(item && item.id) === channelId,
      );
      assert.strictEqual(String(migratedChannel.oauthProvider || ''), 'google');
      assert.ok(String(migratedChannel.oauthAccountId || '').length > 0);
      assert.ok(String(migratedChannel.oauthGrantId || '').length > 0);
      assert.strictEqual(String(migratedChannel.settings.oauthClientId || ''), '');
      assert.strictEqual(String(migratedChannel.settings.oauthClientSecret || ''), '');
      assert.strictEqual(String(migratedChannel.settings.oauthRefreshToken || ''), '');
      assert.strictEqual(String(migratedChannel.settings.oauthAccessToken || ''), '');

      const grant = await OauthGrants.findOneAsync(migratedChannel.oauthGrantId);
      assert.ok(grant);
      assert.strictEqual(String(grant.provider || ''), 'google');
      assert.strictEqual(String(grant.clientKey || ''), 'google-client-id');
      assert.strictEqual(String(grant.refreshToken || ''), 'gmail-legacy-refresh-token');
      assert.strictEqual(String(grant.accessToken || ''), 'gmail-grant-access-token');
    } finally {
      global.fetch = originalFetch;
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels,
            updatedAt: new Date(),
          },
        },
      );
      await OauthGrants.removeAsync({
        resourceType: 'channel-connector',
        resourceId: 'gmail',
        'metadata.channelId': channelId,
      });
      await OauthAccounts.removeAsync({
        provider: 'google',
        'metadata.channelId': channelId,
      });
    }
  });

  it('uses shared oauth grants for Instagram search when the channel no longer stores tokens', async function () {
    const {
      AppSettings,
      DEFAULT_SETTINGS_ID,
      ensureDefaultSettings,
    } = await import('../imports/api/settings/index.js');
    const {
      OauthAccounts,
      OauthGrants,
    } = await import('../imports/api/oauth/index.js');
    const { searchInstagramChannel } = await import(
      '../imports/api/channels/server/handlers/instagram.js'
    );

    await ensureDefaultSettings();
    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    const originalChannels = structuredClone(
      Array.isArray(current && current.communicationChannels)
        ? current.communicationChannels
        : [],
    );
    const channelId = 'instagram-oauth-store-test';
    const accountId = 'oauth-account-instagram-test';
    const grantId = 'oauth-grant-instagram-test';
    const originalFetch = global.fetch;
    const fetchCalls = [];

    global.fetch = async (url, options = {}) => {
      const href = String(url || '');
      fetchCalls.push({
        url: href,
        method: String(options.method || 'GET'),
      });
      if (href.startsWith('https://graph.instagram.com/v23.0/ig-user-1/media?')) {
        const requestUrl = new URL(href);
        assert.strictEqual(
          requestUrl.searchParams.get('access_token'),
          'instagram-grant-access-token',
        );
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          async text() {
            return JSON.stringify({
              data: [
                {
                  id: 'ig-media-1',
                  caption: 'Grant backed Instagram post',
                  media_type: 'IMAGE',
                  media_product_type: 'FEED',
                  media_url: 'https://example.com/ig-media-1.jpg',
                  permalink: 'https://instagram.com/p/ig-media-1',
                  timestamp: '2026-01-01T00:00:00Z',
                  comments_count: 3,
                  like_count: 7,
                  username: 'grant_ig_user',
                },
              ],
            });
          },
        };
      }
      throw new Error(`Unexpected fetch URL in Instagram OAuth test: ${href}`);
    };

    try {
      await OauthAccounts.removeAsync({ _id: accountId });
      await OauthGrants.removeAsync({ _id: grantId });

      await OauthAccounts.insertAsync({
        _id: accountId,
        provider: 'instagram',
        providerAccountId: 'ig-user-1',
        displayName: 'grant_ig_user',
        status: 'active',
      });
      await OauthGrants.insertAsync({
        _id: grantId,
        provider: 'instagram',
        accountId,
        clientKey: 'instagram-app-id',
        resourceType: 'channel-connector',
        resourceId: 'instagram',
        grantedScopes: ['instagram_business_basic'],
        requiredScopes: ['instagram_business_basic'],
        scopeFingerprint: 'instagram_business_basic',
        accessToken: 'instagram-grant-access-token',
        expiresAt: '',
        status: 'active',
        revokedAt: null,
      });

      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels.concat([
              {
                id: channelId,
                connectorId: 'instagram',
                type: 'instagram',
                label: 'instagram-grant-test',
                enabled: true,
                status: 'connected',
                authState: 'connected',
                oauthProvider: 'instagram',
                oauthAccountId: accountId,
                oauthGrantId: grantId,
                settings: {
                  instagramUserId: 'ig-user-1',
                  connectedUsername: 'grant_ig_user',
                  apiBaseUrl: 'https://graph.instagram.com/v23.0',
                  mediaLimit: 10,
                  commentsLimit: 25,
                  commentTextLimit: 2000,
                  pollLookbackDays: 14,
                  defaultCaption: '',
                  defaultImageUrl: '',
                  defaultVideoUrl: '',
                  defaultPublishKind: 'image',
                },
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]),
            updatedAt: new Date(),
          },
        },
      );

      const appSettings = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
      const channel = (appSettings.communicationChannels || []).find(
        (item) => String(item && item.id) === channelId,
      );
      const result = await searchInstagramChannel({
        channel,
        settings: channel.settings,
        query: 'grant backed',
        options: { limit: 10, includeComments: false },
      });

      assert.strictEqual(result.ok, true);
      assert.strictEqual(result.total, 1);
      assert.strictEqual(result.items[0].id, 'ig-media-1');
      assert.strictEqual(result.items[0].title, 'Grant backed Instagram post');
      assert.ok(
        fetchCalls.some((call) =>
          call.url.startsWith('https://graph.instagram.com/v23.0/ig-user-1/media?'),
        ),
      );

      const updatedGrant = await OauthGrants.findOneAsync(grantId);
      assert.strictEqual(String(updatedGrant.accessToken || ''), 'instagram-grant-access-token');
      assert.strictEqual(String(updatedGrant.status || ''), 'active');
    } finally {
      global.fetch = originalFetch;
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels,
            updatedAt: new Date(),
          },
        },
      );
      await OauthGrants.removeAsync({ _id: grantId });
      await OauthAccounts.removeAsync({ _id: accountId });
    }
  });

  it('migrates GitHub access tokens into shared grants and clears legacy channel secrets', async function () {
    const {
      AppSettings,
      DEFAULT_SETTINGS_ID,
      ensureDefaultSettings,
    } = await import('../imports/api/settings/index.js');
    const {
      OauthAccounts,
      OauthGrants,
    } = await import('../imports/api/oauth/index.js');
    const { testGitHubConnection } = await import(
      '../imports/api/channels/server/handlers/github.js'
    );

    await ensureDefaultSettings();
    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    const originalChannels = structuredClone(
      Array.isArray(current && current.communicationChannels)
        ? current.communicationChannels
        : [],
    );
    const channelId = 'github-oauth-store-migration-test';
    const originalFetch = global.fetch;
    const fetchCalls = [];

    global.fetch = async (url, options = {}) => {
      const href = String(url || '');
      fetchCalls.push({
        url: href,
        auth: String((options.headers && options.headers.Authorization) || ''),
      });
      if (href === 'https://api.github.com/repos/metacells/app') {
        assert.strictEqual(
          String((options.headers && options.headers.Authorization) || ''),
          'Bearer github-legacy-access-token',
        );
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          async text() {
            return JSON.stringify({
              full_name: 'metacells/app',
            });
          },
        };
      }
      throw new Error(`Unexpected fetch URL in GitHub OAuth test: ${href}`);
    };

    try {
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels.concat([
              {
                id: channelId,
                connectorId: 'github',
                type: 'github',
                label: 'gh-grant-test',
                enabled: true,
                status: 'connected',
                authState: 'connected',
                settings: {
                  accessToken: 'github-legacy-access-token',
                  owner: 'metacells',
                  repo: 'app',
                  defaultBranch: 'main',
                  localRepoPath: '',
                  apiBaseUrl: 'https://api.github.com',
                },
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]),
            updatedAt: new Date(),
          },
        },
      );

      const appSettings = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
      const channel = (appSettings.communicationChannels || []).find(
        (item) => String(item && item.id) === channelId,
      );
      const result = await testGitHubConnection(channel.settings, channel);

      assert.strictEqual(result.ok, true);
      assert.ok(fetchCalls.some((call) => call.url === 'https://api.github.com/repos/metacells/app'));

      const updatedSettings = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
      const migratedChannel = (updatedSettings.communicationChannels || []).find(
        (item) => String(item && item.id) === channelId,
      );
      assert.strictEqual(String(migratedChannel.oauthProvider || ''), 'github');
      assert.ok(String(migratedChannel.oauthAccountId || '').length > 0);
      assert.ok(String(migratedChannel.oauthGrantId || '').length > 0);
      assert.strictEqual(String(migratedChannel.settings.accessToken || ''), '');

      const grant = await OauthGrants.findOneAsync(migratedChannel.oauthGrantId);
      assert.ok(grant);
      assert.strictEqual(String(grant.provider || ''), 'github');
      assert.strictEqual(String(grant.accessToken || ''), 'github-legacy-access-token');
    } finally {
      global.fetch = originalFetch;
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels,
            updatedAt: new Date(),
          },
        },
      );
      await OauthGrants.removeAsync({
        resourceType: 'channel-connector',
        resourceId: 'github',
        'metadata.channelId': channelId,
      });
      await OauthAccounts.removeAsync({
        provider: 'github',
        'metadata.channelId': channelId,
      });
    }
  });

  it('migrates Facebook page access tokens into shared grants and clears legacy channel secrets', async function () {
    const {
      AppSettings,
      DEFAULT_SETTINGS_ID,
      ensureDefaultSettings,
    } = await import('../imports/api/settings/index.js');
    const {
      OauthAccounts,
      OauthGrants,
    } = await import('../imports/api/oauth/index.js');
    const { testFacebookConnection } = await import(
      '../imports/api/channels/server/handlers/facebook.js'
    );

    await ensureDefaultSettings();
    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    const originalChannels = structuredClone(
      Array.isArray(current && current.communicationChannels)
        ? current.communicationChannels
        : [],
    );
    const channelId = 'facebook-oauth-store-migration-test';
    const originalFetch = global.fetch;
    const fetchCalls = [];

    global.fetch = async (url) => {
      const href = String(url || '');
      fetchCalls.push(href);
      if (href.startsWith('https://graph.facebook.com/v23.0/page-123?')) {
        const requestUrl = new URL(href);
        assert.strictEqual(
          requestUrl.searchParams.get('access_token'),
          'facebook-page-legacy-access-token',
        );
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          async text() {
            return JSON.stringify({
              name: 'MetaCells Page',
            });
          },
        };
      }
      throw new Error(`Unexpected fetch URL in Facebook OAuth test: ${href}`);
    };

    try {
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels.concat([
              {
                id: channelId,
                connectorId: 'facebook',
                type: 'facebook',
                label: 'fb-grant-test',
                enabled: true,
                status: 'connected',
                authState: 'connected',
                settings: {
                  pageAccessToken: 'facebook-page-legacy-access-token',
                  pageId: 'page-123',
                  apiBaseUrl: 'https://graph.facebook.com/v23.0',
                },
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]),
            updatedAt: new Date(),
          },
        },
      );

      const appSettings = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
      const channel = (appSettings.communicationChannels || []).find(
        (item) => String(item && item.id) === channelId,
      );
      const result = await testFacebookConnection(channel.settings, channel);

      assert.strictEqual(result.ok, true);
      assert.ok(
        fetchCalls.some((href) =>
          href.startsWith('https://graph.facebook.com/v23.0/page-123?'),
        ),
      );

      const updatedSettings = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
      const migratedChannel = (updatedSettings.communicationChannels || []).find(
        (item) => String(item && item.id) === channelId,
      );
      assert.strictEqual(String(migratedChannel.oauthProvider || ''), 'facebook');
      assert.ok(String(migratedChannel.oauthAccountId || '').length > 0);
      assert.ok(String(migratedChannel.oauthGrantId || '').length > 0);
      assert.strictEqual(String(migratedChannel.settings.pageAccessToken || ''), '');

      const grant = await OauthGrants.findOneAsync(migratedChannel.oauthGrantId);
      assert.ok(grant);
      assert.strictEqual(String(grant.provider || ''), 'facebook');
      assert.strictEqual(String(grant.accessToken || ''), 'facebook-page-legacy-access-token');
    } finally {
      global.fetch = originalFetch;
      await AppSettings.updateAsync(
        { _id: DEFAULT_SETTINGS_ID },
        {
          $set: {
            communicationChannels: originalChannels,
            updatedAt: new Date(),
          },
        },
      );
      await OauthGrants.removeAsync({
        resourceType: 'channel-connector',
        resourceId: 'facebook',
        'metadata.channelId': channelId,
      });
      await OauthAccounts.removeAsync({
        provider: 'facebook',
        'metadata.channelId': channelId,
      });
    }
  });

  it('scopes workbooks to the authenticated app user', async function () {
    const {
      invokeMethod,
      invokeMethodWithContext,
      SYSTEM_METHOD_CONTEXT,
    } = await import('../lib/rpc.js');
    const { upsertGoogleUser } = await import('../imports/api/auth/index.js');

    const owner = await upsertGoogleUser({
      sub: 'owner-user',
      email: 'owner@example.com',
      email_verified: true,
      name: 'Owner User',
    });
    const stranger = await upsertGoogleUser({
      sub: 'stranger-user',
      email: 'stranger@example.com',
      email_verified: true,
      name: 'Stranger User',
    });
    const ownerContext = { userId: owner._id, user: { id: owner._id } };
    const strangerContext = {
      userId: stranger._id,
      user: { id: stranger._id },
    };

    const sheetId = await invokeMethodWithContext(
      ownerContext,
      'sheets.create',
      'Owned Workbook',
    );
    const ownerSheets = await invokeMethodWithContext(ownerContext, 'sheets.list');
    const strangerSheets = await invokeMethodWithContext(
      strangerContext,
      'sheets.list',
    );
    const ownerSheet = await invokeMethodWithContext(
      ownerContext,
      'sheets.one',
      sheetId,
    );
    const strangerSheet = await invokeMethodWithContext(
      strangerContext,
      'sheets.one',
      sheetId,
    );
    const systemSheet = await invokeMethodWithContext(
      SYSTEM_METHOD_CONTEXT,
      'sheets.one',
      sheetId,
    );
    const unscopedSheet = await invokeMethod('sheets.one', sheetId);

    assert.ok(
      ownerSheets.some((sheet) => String((sheet && sheet._id) || '') === sheetId),
    );
    assert.ok(
      !strangerSheets.some((sheet) => String((sheet && sheet._id) || '') === sheetId),
    );
    assert.ok(ownerSheet);
    const ownerWorkbook = structuredClone(ownerSheet.workbook);
    ownerWorkbook.sheets = ownerWorkbook.sheets || {};
    ownerWorkbook.sheets['sheet-1'] = ownerWorkbook.sheets['sheet-1'] || {};
    ownerWorkbook.sheets['sheet-1'].cells =
      ownerWorkbook.sheets['sheet-1'].cells || {};
    ownerWorkbook.sheets['sheet-1'].cells.E4 = {
      ...(ownerWorkbook.sheets['sheet-1'].cells.E4 || {}),
      source: '123',
    };
    await invokeMethodWithContext(
      ownerContext,
      'sheets.saveWorkbook',
      sheetId,
      ownerWorkbook,
    );
    const savedOwnerSheet = await invokeMethodWithContext(
      ownerContext,
      'sheets.one',
      sheetId,
    );
    assert.strictEqual(strangerSheet, null);
    assert.ok(systemSheet);
    assert.strictEqual(unscopedSheet, null);
    assert.strictEqual(
      String(
        savedOwnerSheet &&
          savedOwnerSheet.workbook &&
          savedOwnerSheet.workbook.sheets &&
          savedOwnerSheet.workbook.sheets['sheet-1'] &&
          savedOwnerSheet.workbook.sheets['sheet-1'].cells &&
          savedOwnerSheet.workbook.sheets['sheet-1'].cells.E4 &&
          savedOwnerSheet.workbook.sheets['sheet-1'].cells.E4.source,
      ),
      '123',
    );

    await assert.rejects(
      invokeMethodWithContext(
        strangerContext,
        'sheets.saveWorkbook',
        sheetId,
        { tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }] },
      ),
      (error) => error && error.error === 'not-found',
    );
    await assert.rejects(
      invokeMethod('sheets.saveWorkbook', sheetId, {
        tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      }),
      (error) => error && error.error === 'not-found',
    );
    await assert.rejects(
      invokeMethod('sheets.list'),
      (error) => error && error.error === 'forbidden',
    );
    await assert.rejects(
      invokeMethod('sheets.create', 'Unscoped Workbook'),
      (error) => error && error.error === 'forbidden',
    );
  });

  it('requires an authenticated app user to publish to hub', async function () {
    const { invokeMethod } = await import('../lib/rpc.js');

    await assert.rejects(
      invokeMethod('hub.publishVirtualFormulaPackage', {
        package: { manifest: { id: 'demo-formula' } },
        title: 'Demo Formula',
        description: 'A demo formula package used to verify hub publish auth.',
        tags: ['demo'],
        images: [],
      }),
      (error) => error && error.error === 'forbidden',
    );
  });

  it('encodes auth callback results in the return target fragment', async function () {
    const { appendAppAuthResultToReturnTarget } = await import(
      '../imports/api/auth/index.js'
    );

    const redirect = appendAppAuthResultToReturnTarget('/auth/callback?return_to=%2Fsheet%2F1', {
      auth: 'success',
      access_token: 'access-token',
      refresh_token: 'refresh-token',
    });

    assert.strictEqual(
      redirect,
      '/auth/callback?return_to=%2Fsheet%2F1#auth=success&access_token=access-token&refresh_token=refresh-token',
    );
  });

  it('local artifact binary storage implements write and read through one interface', async function () {
    const os = await import('node:os');
    const path = await import('node:path');
    const fs = await import('node:fs/promises');
    const { createLocalArtifactBinaryStorage } = await import(
      '../imports/api/artifacts/storage.js'
    );

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'metacells-artifact-storage-'));
    try {
      const storage = createLocalArtifactBinaryStorage({ baseDir: tempDir });
      const writeResult = await storage.writeBinary({
        key: 'artifact-key',
        buffer: Buffer.from('hello storage'),
      });
      const buffer = await storage.readBinary(writeResult);

      assert.strictEqual(writeResult.storageKind, 'local-file');
      assert.strictEqual(writeResult.storageKey, 'artifact-key');
      assert.strictEqual(buffer.toString('utf8'), 'hello storage');
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});
