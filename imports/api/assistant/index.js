import { AppError } from '../../../lib/app-error.js';
import { check, Match } from '../../../lib/check.js';
import { defineModel } from '../../../lib/orm.js';
import { getPublicAppBaseUrl } from '../../../lib/service-defaults.js';
import {
  registerMethods,
  getMethodHandler,
  invokeMethodWithContext,
} from '../../../lib/rpc.js';
import { Sheets } from '../sheets/index.js';
import {
  decodeWorkbookDocument,
  encodeWorkbookForDocument,
} from '../sheets/workbook-codec.js';
import {
  getCellSourceText,
  getCellRuntimeValueText,
  listWorkbookCellEntries,
} from '../sheets/cell-record-helpers.js';
import { WorkbookStorageAdapter } from '../../engine/server-workbook-storage-adapter.js';
import { StorageService } from '../../engine/storage-service.js';
import { getRegisteredFormulas } from '../../engine/formulas/index.js';
import { ATTACHMENT_SOURCE_PREFIX } from '../../engine/attachment-source.js';
import { shouldPreferAttachmentArtifactContent } from '../../lib/attachment-text-placeholder.js';
import { normalizeAttachmentThumbnails } from '../../lib/attachment-thumbnails.js';
import {
  getRegisteredChannelConnectors,
} from '../channels/connectors/index.js';
import {
  getActiveAIProvider,
  getSettingsDoc,
} from '../settings/index.js';
import {
  assertBalanceAllowsAICall,
  recordAIUsageAndDebit,
} from '../billing/index.js';
import { getRegisteredAIProviders } from '../settings/providers/index.js';
import {
  getArtifactText,
  hydrateWorkbookAttachmentArtifacts,
  parseAttachmentSourceValue,
} from '../artifacts/index.js';
import {
  clearWorkbookCell,
  setWorkbookCellFromUpload,
  setWorkbookCellPresentation,
  setWorkbookCellSource,
} from './workbook-mutation-facade.js';
import {
  AI_PROVIDER_TYPES,
  CONTENT_KINDS,
  FORMULA_RESULT_KINDS,
  WORKBOOK_OBJECT_KINDS,
} from '../../lib/cell-state.js';

const assistantToolRegistry = [];
export const AssistantConversations = defineModel('assistant_conversations');

function normalizeAssistantUserId(value) {
  return String(value || '').trim();
}

function buildAssistantRpcContext(ownerUserId) {
  const userId = normalizeAssistantUserId(ownerUserId);
  return userId ? { userId } : null;
}

function getAssistantSettingsContext(sheetDocument) {
  const source =
    sheetDocument && typeof sheetDocument === 'object' ? sheetDocument : {};
  const ownerUserId = normalizeAssistantUserId(source.ownerUserId);
  return ownerUserId ? { userId: ownerUserId } : null;
}

function normalizeToolSlug(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function createConversationMessage(role, content, extraFields) {
  const now = new Date();
  return {
    id:
      'assistant-msg-' +
      now.getTime() +
      '-' +
      Math.random().toString(36).slice(2, 10),
    role: String(role || 'assistant'),
    content: String(content == null ? '' : content),
    createdAt: now.toISOString(),
    ...(isPlainObject(extraFields) ? extraFields : {}),
  };
}

function isReportTab(tab) {
  return !!(
    tab &&
    (tab.type === WORKBOOK_OBJECT_KINDS.REPORT ||
      String(tab.id || '') === WORKBOOK_OBJECT_KINDS.REPORT)
  );
}

function detectAssistantOutputMode(userMessage) {
  const text = String(userMessage || '').trim().toLowerCase();
  const wantsLinkOnly =
    /\b(link|url)\s+only\b/.test(text) ||
    /\bonly\s+(the\s+)?(link|url)\b/.test(text) ||
    /\bno other text\b/.test(text) ||
    /\bnothing else\b/.test(text);
  return {
    linkOnly: wantsLinkOnly,
  };
}

function extractFirstUrl(text) {
  const match = String(text || '').match(/https?:\/\/[^\s)]+/i);
  return match ? String(match[0] || '').trim() : '';
}

function buildAssistantReportUrl(sheetDocumentId, workbook) {
  const normalized = decodeWorkbookDocument(workbook || {});
  const workbookId = String(sheetDocumentId || '').trim();
  const tabs = Array.isArray(normalized.tabs) ? normalized.tabs : [];
  const activeTabId = String(normalized && normalized.activeTabId ? normalized.activeTabId : '').trim();
  const activeReportTab =
    tabs.find((tab) => isReportTab(tab) && String(tab.id || '') === activeTabId) || null;
  const fallbackReportTab = tabs.find((tab) => isReportTab(tab)) || null;
  const reportTabId = String(
    (activeReportTab && activeReportTab.id) || (fallbackReportTab && fallbackReportTab.id) || '',
  ).trim();
  if (!workbookId || !reportTabId) return '';
  return `${getPublicAppBaseUrl()}/report/${encodeURIComponent(workbookId)}/${encodeURIComponent(reportTabId)}`;
}

function getAssistantReportUrlPattern() {
  return `${getPublicAppBaseUrl()}/report/{sheetDocumentId}/{reportTabId}`;
}

function finalizeAssistantMessage(message, sheetDocumentId, workbook, userMessage) {
  const mode = detectAssistantOutputMode(userMessage);
  const rawMessage = String(message || '').trim();
  if (!mode.linkOnly) {
    return rawMessage;
  }
  const explicitUrl = extractFirstUrl(rawMessage);
  if (explicitUrl) {
    return explicitUrl;
  }
  const derivedUrl = buildAssistantReportUrl(sheetDocumentId, workbook);
  if (derivedUrl) {
    return derivedUrl;
  }
  return rawMessage;
}

function appendApiKeyQuery(url, apiKey) {
  const value = String(apiKey || '').trim();
  if (!value) return String(url || '');
  try {
    const parsed = new URL(String(url || ''));
    if (!parsed.searchParams.get('key')) {
      parsed.searchParams.set('key', value);
    }
    return parsed.toString();
  } catch (_error) {
    return String(url || '');
  }
}

function extractGeminiResponseText(data) {
  const candidates =
    data && Array.isArray(data.candidates) ? data.candidates : [];
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    const parts =
      candidate &&
      candidate.content &&
      Array.isArray(candidate.content.parts)
        ? candidate.content.parts
        : [];
    const text = parts
      .map((part) => String((part && part.text) || ''))
      .join('')
      .trim();
    if (text) {
      return text;
    }
  }
  return '';
}

async function loadAssistantConversationDoc(sheetDocumentId) {
  return (
    (await AssistantConversations.findOneAsync({
      sheetDocumentId: String(sheetDocumentId || ''),
    })) || null
  );
}

async function getStoredConversationMessages(sheetDocumentId) {
  const doc = await loadAssistantConversationDoc(sheetDocumentId);
  return Array.isArray(doc && doc.messages) ? doc.messages.slice() : [];
}

async function getStoredConversationUploads(sheetDocumentId) {
  const doc = await loadAssistantConversationDoc(sheetDocumentId);
  return Array.isArray(doc && doc.uploads) ? doc.uploads.slice() : [];
}

async function saveAssistantConversationMessages(
  sheetDocumentId,
  messages,
  extraFields,
) {
  const now = new Date();
  const current = await loadAssistantConversationDoc(sheetDocumentId);
  const nextMessages = Array.isArray(messages) ? messages.slice() : [];
  if (current && current._id) {
    await AssistantConversations.updateAsync(
      { _id: current._id },
      {
        $set: {
          sheetDocumentId: String(sheetDocumentId || ''),
          messages: nextMessages,
          updatedAt: now,
          ...(isPlainObject(extraFields) ? extraFields : {}),
        },
      },
    );
    return current._id;
  }
  return AssistantConversations.insertAsync({
    sheetDocumentId: String(sheetDocumentId || ''),
    messages: nextMessages,
    createdAt: now,
    updatedAt: now,
    ...(isPlainObject(extraFields) ? extraFields : {}),
  });
}

function serializeAssistantUpload(upload, includeContent) {
  const source = isPlainObject(upload) ? upload : {};
  const thumbnails = normalizeAttachmentThumbnails(source.thumbnails);
  const next = {
    id: String(source.id || ''),
    name: String(source.name || ''),
    type: String(source.type || ''),
    contentArtifactId: String(source.contentArtifactId || ''),
    binaryArtifactId: String(source.binaryArtifactId || ''),
    downloadUrl: String(source.downloadUrl || ''),
    previewUrl: String(source.previewUrl || ''),
    ...(thumbnails ? { thumbnails } : {}),
    createdAt: String(source.createdAt || ''),
  };
  if (includeContent) {
    next.content = String(source.content || '');
  }
  return next;
}

async function hydrateAssistantUploadsForPrompt(uploads) {
  const source = Array.isArray(uploads) ? uploads : [];
  const hydrated = [];
  for (let i = 0; i < source.length; i += 1) {
    const upload = isPlainObject(source[i]) ? source[i] : null;
    if (!upload) continue;
    const inlineContent = String(upload.content || '');
    const shouldPreferArtifactContent =
      String(upload.contentArtifactId || '').trim() &&
      shouldPreferAttachmentArtifactContent(inlineContent);
    const content =
      upload.contentArtifactId && (!inlineContent || shouldPreferArtifactContent)
        ? await getArtifactText(String(upload.contentArtifactId || ''))
        : inlineContent;
    hydrated.push(
      serializeAssistantUpload(
        {
          ...upload,
          content,
        },
        true,
      ),
    );
  }
  return hydrated;
}

async function saveAssistantConversationUploads(sheetDocumentId, uploads) {
  const now = new Date();
  const current = await loadAssistantConversationDoc(sheetDocumentId);
  const nextUploads = Array.isArray(uploads) ? uploads.slice() : [];
  if (current && current._id) {
    await AssistantConversations.updateAsync(
      { _id: current._id },
      {
        $set: {
          sheetDocumentId: String(sheetDocumentId || ''),
          uploads: nextUploads,
          updatedAt: now,
        },
      },
    );
    return current._id;
  }
  return AssistantConversations.insertAsync({
    sheetDocumentId: String(sheetDocumentId || ''),
    messages: [],
    uploads: nextUploads,
    createdAt: now,
    updatedAt: now,
  });
}

async function appendAssistantConversationUpload(sheetDocumentId, upload) {
  const current = await getStoredConversationUploads(sheetDocumentId);
  const source = isPlainObject(upload) ? upload : {};
  const uploadId =
    String(source.id || '').trim() ||
    'assistant-upload-' +
      Date.now() +
      '-' +
      Math.random().toString(36).slice(2, 10);
  const thumbnails = normalizeAttachmentThumbnails(source.thumbnails);
  const nextUpload = {
    id: uploadId,
    name: String(source.name || ''),
    type: String(source.type || ''),
    contentArtifactId: String(source.contentArtifactId || ''),
    binaryArtifactId: String(source.binaryArtifactId || ''),
    downloadUrl: String(source.downloadUrl || ''),
    previewUrl: String(source.previewUrl || ''),
    ...(thumbnails ? { thumbnails } : {}),
    createdAt: String(source.createdAt || new Date().toISOString()),
  };
  const deduped = current.filter((item) => String(item && item.id) !== uploadId);
  deduped.push(nextUpload);
  await saveAssistantConversationUploads(sheetDocumentId, deduped);
  return nextUpload;
}

async function removeAssistantConversationUpload(sheetDocumentId, uploadId) {
  const current = await getStoredConversationUploads(sheetDocumentId);
  const nextUploads = current.filter(
    (item) => String(item && item.id) !== String(uploadId || ''),
  );
  await saveAssistantConversationUploads(sheetDocumentId, nextUploads);
  return nextUploads;
}

async function getAssistantUploadById(sheetDocumentId, uploadId) {
  const uploads = await getStoredConversationUploads(sheetDocumentId);
  return (
    uploads.find((item) => item && String(item.id || '') === String(uploadId || '')) ||
    null
  );
}

function toPlainTextContent(content) {
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        typeof part === 'string'
          ? part
          : part && typeof part === 'object'
            ? String(part.text || '')
            : '',
      )
      .join('\n\n')
      .trim();
  }
  return String(content == null ? '' : content);
}

function getDefaultFormattingManifest() {
  return {
    formats: [
      'text',
      'number',
      'number_0',
      'number_2',
      'percent',
      'percent_2',
      'date',
      'currency_usd',
      'currency_eur',
      'currency_gbp',
    ],
    align: ['left', 'center', 'right'],
    fontFamilies: ['default', 'serif', 'sans', 'mono', 'display'],
    fontSizeRange: { min: 10, max: 28 },
    decimalPlacesRange: { min: 0, max: 6 },
    borders: ['top', 'right', 'bottom', 'left'],
    presentationFields: [
      'format',
      'align',
      'wrapText',
      'bold',
      'italic',
      'decimalPlaces',
      'backgroundColor',
      'fontFamily',
      'fontSize',
      'trimDisplayValue',
      'borders',
    ],
    toolUsage:
      'Use set_cell_presentation or patch_workbook cellUpdates.presentation to apply cell formatting and visual presentation.',
  };
}

function getDefaultScheduleManifest() {
  return {
    supported: true,
    kinds: ['once', 'daily', 'weekly', 'monthly', 'interval', 'cron'],
    note:
      'Schedules run server-side. Mutations to schedules should use tools, not free text.',
  };
}

function clonePlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? JSON.parse(JSON.stringify(value))
    : {};
}

function normalizeWorkbookTabName(value) {
  return String(value || '').trim();
}

function getWorkbookTabs(context) {
  if (!context || !context.storage || typeof context.storage.readTabs !== 'function') {
    return [];
  }
  return (Array.isArray(context.storage.readTabs()) ? context.storage.readTabs() : [])
    .filter((tab) => tab && typeof tab === 'object')
    .map((tab) => ({
      id: String(tab.id || '').trim(),
      name: normalizeWorkbookTabName(tab.name || tab.id || ''),
      type:
        tab.type === WORKBOOK_OBJECT_KINDS.REPORT
          ? WORKBOOK_OBJECT_KINDS.REPORT
          : WORKBOOK_OBJECT_KINDS.SHEET,
    }))
    .filter((tab) => tab.id);
}

function getWorkbookSheetTabs(context) {
  return getWorkbookTabs(context).filter((tab) => tab.type !== WORKBOOK_OBJECT_KINDS.REPORT);
}

function findWorkbookTabById(context, tabId) {
  const target = String(tabId || '').trim();
  if (!target) return null;
  return getWorkbookTabs(context).find((tab) => tab.id === target) || null;
}

function findWorkbookSheetTabById(context, tabId) {
  const tab = findWorkbookTabById(context, tabId);
  return tab && tab.type !== WORKBOOK_OBJECT_KINDS.REPORT ? tab : null;
}

function collectSheetReferenceNames(source) {
  const text = String(source == null ? '' : source);
  if (!text) return [];
  const names = [];
  const seen = new Set();
  const pattern =
    /(^|[^A-Za-z0-9_])(?:_?@)?(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!\$?[A-Za-z]{1,4}\$?\d+(?::\$?[A-Za-z]{1,4}\$?\d+)?/g;
  let match;
  while ((match = pattern.exec(text))) {
    const name = normalizeWorkbookTabName(match[2] || match[3] || '');
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names;
}

function assertKnownSheetReferences(context, source, details = {}) {
  const refs = collectSheetReferenceNames(source);
  if (!refs.length) return;
  const sheetTabs = getWorkbookSheetTabs(context);
  const names = new Set(sheetTabs.map((tab) => tab.name.toLowerCase()));
  const missing = refs.filter((name) => !names.has(name.toLowerCase()));
  if (!missing.length) return;
  const available = sheetTabs.map((tab) => tab.name).filter(Boolean);
  const cellLabel =
    details && details.sheetId && details.cellId
      ? ` for ${String(details.sheetId)}!${String(details.cellId).toUpperCase()}`
      : '';
  throw new Error(
    [
      `Unknown sheet reference${cellLabel}: ${missing.join(', ')}.`,
      available.length
        ? `Use one of these existing sheet names in formulas: ${available.join(', ')}.`
        : 'Create or rename a sheet before writing formulas that reference it.',
      'Assistant tools target sheets by tab id, but formula text must reference the visible tab name.',
    ].join(' '),
  );
}

function getFormulaLanguageGuide() {
  return {
    aiCellModel: {
      source:
        'AI prompt cells store the prompt as plain cell source text, without a leading = and without a literal leading shortcut marker.',
      resultModePath: 'cell.meta.ai.resultMode',
      resultModes: [
        CONTENT_KINDS.VALUE,
        FORMULA_RESULT_KINDS.LIST,
        FORMULA_RESULT_KINDS.TABLE,
      ],
      toolUsage:
        'When using assistant tools, set the source prompt separately from cell metadata. Do not encode Prompt mode in the prompt text.',
      important:
        "Do not write literal sources beginning with ' for AI prompts through tools. Do not use =SET_NAME(...) just to name a cell; use named-cell tools or metadata tools.",
    },
    shortcutNotation: [
      {
        prefix: "'",
        meaning:
          'Human editor shortcut notation for single-cell AI answer. Assistant tools should instead set source to the prompt text and meta.ai.resultMode to value.',
      },
      {
        prefix: '>',
        meaning:
          'Human editor shortcut notation for AI list spill. Assistant tools should instead set source to the prompt text and meta.ai.resultMode to list.',
      },
      {
        prefix: '#',
        meaning:
          'Human editor shortcut notation for AI table spill. Assistant tools should instead set source to the prompt text and meta.ai.resultMode to table.',
      },
    ],
    mentions: [
      {
        syntax: '@idea',
        meaning: 'Use the computed value of the named cell idea.',
      },
      {
        syntax: '@B1',
        meaning: 'Use the computed value of cell B1 from the current sheet.',
      },
      {
        syntax: '@Sheet 1!B1',
        meaning: 'Use the computed value from another sheet.',
      },
      {
        syntax: '@B1:C5',
        meaning: 'Use the values from a region.',
      },
      {
        syntax: '_@idea',
        meaning:
          'Use the raw source/formula of the referenced cell instead of its computed value.',
      },
      {
        syntax: '@@brief',
        meaning:
          'Use the named cell as hidden AI context or instruction, not visible prompt text.',
      },
      {
        syntax: '@policy',
        meaning:
          'If the cell is a file cell, the extracted file content is used in AI prompts.',
      },
    ],
    aiFormulaMethods: [
      {
        name: 'askAI',
        signature: 'askAI(prompt)',
        resultMode: CONTENT_KINDS.VALUE,
        summary:
          'Legacy formula method for a one-shot AI text answer. Prefer prompt source plus meta.ai.resultMode=value for assistant-created prompt cells.',
        examples: ['`=askAI(@B1)`'],
      },
      {
        name: 'listAI',
        signature: 'listAI(prompt, [count])',
        resultMode: FORMULA_RESULT_KINDS.LIST,
        summary:
          'Legacy formula method for AI list spill output. Prefer prompt source plus meta.ai.resultMode=list for assistant-created prompt cells.',
        examples: ['`=listAI(@B1, 10)`'],
      },
      {
        name: 'tableAI',
        signature: 'tableAI(prompt, [columns], [rows])',
        resultMode: FORMULA_RESULT_KINDS.TABLE,
        summary:
          'Legacy formula method for AI table spill output. Prefer prompt source plus meta.ai.resultMode=table for assistant-created prompt cells.',
        examples: ['`=tableAI(@B1, "Name,Score", 10)`'],
      },
    ],
    examples: [
      {
        title: 'Long formula AI',
        formula:
          '=IF(B1="","", AI_COMPLETION("Generate key partners for the business idea: " & B1))',
        meaning:
          'Traditional spreadsheet formula that calls AI for one cell when B1 is present.',
      },
      {
        title: 'Single-cell AI shortcut',
        formula: 'Generate key partners for the business idea: @B1',
        meta: { ai: { resultMode: CONTENT_KINDS.VALUE } },
        meaning:
          'Single-cell AI prompt using a mention instead of string concatenation.',
      },
      {
        title: 'AI list spill',
        formula: 'top 10 customer pains for @B1',
        meta: { ai: { resultMode: FORMULA_RESULT_KINDS.LIST } },
        meaning:
          'With resultMode list, generates a list and spills one item per row below the cell.',
      },
      {
        title: 'AI table spill',
        formula: 'compare @B1 with competitors',
        meta: { ai: { resultMode: FORMULA_RESULT_KINDS.TABLE } },
        meaning:
          'With resultMode table, generates a table and spills it below/right.',
      },
      {
        title: 'Region mention',
        formula: 'Summarise @B2:D12 for @B1',
        meta: { ai: { resultMode: CONTENT_KINDS.VALUE } },
        meaning: 'Uses a whole cell range as prompt context.',
      },
      {
        title: 'Hidden context mention',
        formula: 'Write partner ideas for @B1 with @@brief',
        meta: { ai: { resultMode: CONTENT_KINDS.VALUE } },
        meaning:
          'Uses @B1 visibly and @@brief as hidden instruction/persona context.',
      },
      {
        title: 'Channel table feed',
        formula: '/sf extract action items for @B1',
        meta: { ai: { resultMode: FORMULA_RESULT_KINDS.TABLE } },
        meaning:
          'With resultMode list or table, processes matching channel events and spills one result per event.',
      },
    ],
    guidance: [
      'When creating AI formulas, use mentions like @B1 or @idea instead of manually concatenating cell values into strings where possible.',
      'For AI cells without a leading =formula, rely on cell metadata to decide whether the result is value, list, or table.',
      'When creating AI prompt cells through tools, write the prompt source exactly as the user should see it, for example "Summarise @B2:D12"; set cell.meta.ai.resultMode separately.',
      'Use set_cell_name or patch_workbook namedCellUpdates for names. Do not create helper cells containing =SET_NAME(...) unless the user explicitly asks for a workbook formula that mutates names.',
      'When a formula references another sheet, the formula text must use the visible tab name, not the tab id. If you create a sheet and then reference it, create or rename the tab first and use that exact name.',
    ],
  };
}

function buildFormulaManifest() {
  return getRegisteredFormulas().map((formula) => ({
    name: String(formula.name || ''),
    signature: String(formula.signature || ''),
    summary: String(formula.summary || ''),
    aliases: Array.isArray(formula.aliases) ? formula.aliases.slice() : [],
    examples: Array.isArray(formula.examples) ? formula.examples.slice() : [],
    effectPolicy:
      formula.effectPolicy && typeof formula.effectPolicy === 'object'
        ? clonePlainObject(formula.effectPolicy)
        : null,
  }));
}

function buildAIProviderManifest(settingsDoc) {
  const byId = new Map();
  const addProvider = (provider, source) => {
    if (!provider || typeof provider !== 'object') return;
    const id = String(provider.id || '').trim();
    if (!id) return;
    const previous = byId.get(id) || {};
    byId.set(id, {
      ...previous,
      id,
      name: String(provider.name || previous.name || id),
      type: String(provider.type || previous.type || ''),
      enabled: provider.enabled !== false,
      sourceKind: String(provider.sourceKind || previous.sourceKind || source || ''),
      packageId: String(provider.packageId || previous.packageId || ''),
      packageTitle: String(provider.packageTitle || previous.packageTitle || ''),
      model: String(provider.model || previous.model || ''),
      defaultModelId: String(
        provider.defaultModelId || provider.model || previous.defaultModelId || '',
      ),
      availableModels: Array.from(
        new Set(
          []
            .concat(previous.availableModels || [])
            .concat(
              Array.isArray(provider.availableModels)
                ? provider.availableModels
                : [],
            )
            .map((item) => String(item || '').trim())
            .filter(Boolean),
        ),
      ),
      capabilities: {
        ...(previous.capabilities && typeof previous.capabilities === 'object'
          ? previous.capabilities
          : {}),
        ...(provider.capabilities && typeof provider.capabilities === 'object'
          ? clonePlainObject(provider.capabilities)
          : {}),
      },
      connected:
        previous.connected === true ||
        source === 'configured' ||
        source === 'available',
      configured:
        previous.configured === true ||
        String(provider.apiKey || '').trim() !== '',
      hasApiKey:
        previous.hasApiKey === true ||
        String(provider.apiKey || '').trim() !== '',
    });
  };

  getRegisteredAIProviders().forEach((provider) => addProvider(provider, 'built-in'));
  (Array.isArray(settingsDoc && settingsDoc.availableAIProviders)
    ? settingsDoc.availableAIProviders
    : []
  ).forEach((provider) => addProvider(provider, 'available'));
  (Array.isArray(settingsDoc && settingsDoc.aiProviders)
    ? settingsDoc.aiProviders
    : []
  ).forEach((provider) => addProvider(provider, 'configured'));

  const activeId = String((settingsDoc && settingsDoc.activeAIProviderId) || '');
  return Array.from(byId.values()).map((provider) => ({
    id: provider.id,
    name: provider.name,
    type: provider.type,
    enabled: provider.enabled !== false,
    active: provider.id === activeId,
    connected: provider.connected === true,
    configured: provider.configured === true,
    hasApiKey: provider.hasApiKey === true,
    sourceKind: provider.sourceKind,
    packageId: provider.packageId,
    packageTitle: provider.packageTitle,
    model: provider.model,
    defaultModelId: provider.defaultModelId,
    models: provider.availableModels,
    availableModels: provider.availableModels,
    capabilities: provider.capabilities,
  }));
}

function buildAIGenerationManifest(formulas, providers) {
  const formulaByName = new Map(
    (Array.isArray(formulas) ? formulas : []).map((formula) => [
      String(formula && formula.name ? formula.name : '').toUpperCase(),
      formula,
    ]),
  );
  const generationFormulaNames = [
    'IMAGE',
    'VIDEO',
    'AUDIO',
    'MUSIC',
    'SAY',
    'CREATE_CONTENT',
    'BRAINSTORM',
    'PERSON',
    'VECSEARCH',
    'VECLOOKUPS',
  ];
  return {
    promptCells: {
      source:
        'Plain prompt source with @ mentions; result shape is controlled by cell.meta.ai.resultMode.',
      resultModes: [
        CONTENT_KINDS.VALUE,
        FORMULA_RESULT_KINDS.LIST,
        FORMULA_RESULT_KINDS.TABLE,
      ],
      metadataPath: 'cell.meta.ai.resultMode',
    },
    legacyFormulaMethods: getFormulaLanguageGuide().aiFormulaMethods,
    registeredGenerationFormulas: generationFormulaNames
      .map((name) => formulaByName.get(name))
      .filter(Boolean),
    providers: (Array.isArray(providers) ? providers : []).map((provider) => ({
      id: String(provider.id || ''),
      name: String(provider.name || ''),
      type: String(provider.type || ''),
      enabled: provider.enabled !== false,
      active: provider.active === true,
      connected: provider.connected === true,
      configured: provider.configured === true,
      capabilities:
        provider.capabilities && typeof provider.capabilities === 'object'
          ? clonePlainObject(provider.capabilities)
          : {},
      availableModels: Array.isArray(provider.availableModels)
        ? provider.availableModels.slice()
        : [],
    })),
  };
}

function buildMediaCapabilitiesManifest(formulas) {
  const formulaByName = new Map(
    (Array.isArray(formulas) ? formulas : []).map((formula) => [
      String(formula && formula.name ? formula.name : '').toUpperCase(),
      formula,
    ]),
  );
  const attachmentFormulaNames = [
    'IMAGE',
    'VIDEO',
    'AUDIO',
    'MUSIC',
    'SAY',
    'CREATE_CONTENT',
    'SPEAK',
    'FILE',
    'PDF',
    'DOCX',
    'XLS',
    'WEBSITE',
  ];
  return {
    supported: true,
    attachmentSourcePrefix: ATTACHMENT_SOURCE_PREFIX,
    formulas: attachmentFormulaNames
      .map((name) => formulaByName.get(name))
      .filter(Boolean),
    generatedTypes: [
      'image/png',
      'video/mp4',
      'audio/mpeg',
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'text/plain',
      'text/html',
      'text/csv',
      'text/markdown',
      'application/json',
      'application/xml',
    ],
    reportSyntax: [
      'Use File:@\'Sheet 1\'!C6 in report content for a file picker or linked file control bound to a sheet cell.',
      'Use plain @\'Sheet 1\'!C6 when the report should display the computed attachment value instead of an editable file input.',
    ],
    guidance: [
      'Use IMAGE, VIDEO, AUDIO, MUSIC, SAY, CREATE_CONTENT, SPEAK, FILE, PDF, DOCX, XLS, and WEBSITE formulas when the user asks to generate or package media, files, documents, spreadsheets, websites, or previews.',
      'Use @cell or @name mentions to pass generated files between formulas, for example passing an image cell into a video prompt or a range cell into a document formula.',
      'Assistant chat uploads are available as chatFiles context. To place an uploaded file on the sheet, use assistant upload/file tools rather than inventing attachment JSON manually.',
    ],
  };
}

function buildChannelManifest(settingsDoc) {
  const configuredChannels = Array.isArray(
    settingsDoc && settingsDoc.communicationChannels,
  )
    ? settingsDoc.communicationChannels
    : [];
  const configuredByConnector = new Map();
  for (let i = 0; i < configuredChannels.length; i += 1) {
    const channel = configuredChannels[i];
    if (!channel || !channel.connectorId) continue;
    const key = String(channel.connectorId || '');
    if (!configuredByConnector.has(key)) configuredByConnector.set(key, []);
    configuredByConnector.get(key).push({
      id: String(channel.id || ''),
      label: String(channel.label || ''),
      enabled: channel.enabled !== false,
      status: String(channel.status || ''),
    });
  }
  return getRegisteredChannelConnectors().map((connector) => ({
    id: String(connector.id || ''),
    name: String(connector.name || ''),
    type: String(connector.type || ''),
    description: String(connector.description || ''),
    descriptionWithCapabilities: [
      String(connector.description || ''),
      Array.isArray(connector.capabilities && connector.capabilities.actions) &&
      connector.capabilities.actions.length
        ? `Actions: ${connector.capabilities.actions.join(', ')}.`
        : '',
      Array.isArray(connector.capabilities && connector.capabilities.entities) &&
      connector.capabilities.entities.length
        ? `Entities: ${connector.capabilities.entities.join(', ')}.`
        : '',
    ]
      .filter(Boolean)
      .join(' '),
    supportsReceive: connector.supportsReceive !== false,
    supportsSend: !!connector.supportsSend,
    supportsSearch: connector.supportsSearch !== false,
    capabilities:
      connector && connector.capabilities && typeof connector.capabilities === 'object'
        ? {
            ...connector.capabilities,
            actions: Array.isArray(connector.capabilities.actions)
              ? connector.capabilities.actions.slice()
              : [],
            entities: Array.isArray(connector.capabilities.entities)
              ? connector.capabilities.entities.slice()
              : [],
          }
        : null,
    sendParams: Array.isArray(connector.sendParams)
      ? connector.sendParams.slice()
      : [],
    searchParams: Array.isArray(connector.searchParams)
      ? connector.searchParams.slice()
      : ['query', 'limit'],
    mentioningFormulas: Array.isArray(connector.mentioningFormulas)
      ? connector.mentioningFormulas.slice()
      : [],
    configuredChannels: configuredByConnector.get(String(connector.id || '')) || [],
  }));
}

function buildChannelLanguageGuide(channels) {
  const source = Array.isArray(channels) ? channels : [];
  const configuredChannels = [];
  const receiveExamples = [];
  const sendExamples = [];
  const guidance = [
    'Treat configured receive-capable channels as live event streams that the workbook can process with formulas.',
    'If the user asks about incoming emails, messages, notifications, tickets, or channel events, prefer workbook formulas using the configured channel label instead of generic prose.',
    'To build a running value, list, or table from incoming channel events, use prompt sources like `/label classify each event` and set meta.ai.resultMode to value, list, or table.',
    'A plain channel mention like `/label` inside an AI prompt source binds the prompt to that channel payload. Use meta.ai.resultMode instead of separate formula prefixes.',
    'If the user asks to include only events matching a condition, encode that condition in the formula prompt so each event is filtered/classified during processing.',
    'Use outbound channel send tools or `/label:send:{...}` formulas only when the user wants to send a message. Do not confuse receive flows with send flows.',
  ];

  source.forEach((connector) => {
    if (!connector || !Array.isArray(connector.configuredChannels)) return;
    connector.configuredChannels
      .filter((channel) => channel && channel.enabled !== false)
      .forEach((channel) => {
        const label = String(channel.label || '').trim();
        if (!label) return;
        configuredChannels.push({
          label,
          connectorName: String(connector.name || ''),
          connectorType: String(connector.type || ''),
          supportsReceive: connector.supportsReceive !== false,
          supportsSend: !!connector.supportsSend,
          status: String(channel.status || ''),
          mentioningFormulas: Array.isArray(connector.mentioningFormulas)
            ? connector.mentioningFormulas.slice(0, 3)
            : [],
          help: Array.isArray(connector.help) ? connector.help.slice(0, 4) : [],
        });

        if (connector.supportsReceive !== false) {
          receiveExamples.push(
            `/${label} summarise each incoming event in one line`,
            `/${label} extract action items`,
            `/${label} include only payment requests and return one result per matching event`,
          );
        }
        if (connector.supportsSend) {
          sendExamples.push(
            `/${label}:send:{"to":"user@example.com","subj":"Hi","body":"hello"}`,
          );
        }
      });
  });

  return {
    configuredChannels,
    receiveExamples: Array.from(new Set(receiveExamples)),
    sendExamples: Array.from(new Set(sendExamples)),
    guidance,
  };
}

function summarizeWorkbook(workbook) {
  const normalized = decodeWorkbookDocument(workbook || {});
  const tabs = Array.isArray(normalized.tabs) ? normalized.tabs : [];
  const sheets = isPlainObject(normalized.sheets) ? normalized.sheets : {};
  const sheetSummaries = tabs.map((tab) => {
    const sheet = sheets[tab.id] || {};
    const cells = isPlainObject(sheet.cells) ? sheet.cells : {};
    const reportContent = String(sheet.reportContent || '');
    return {
      id: String(tab.id || ''),
      name: String(tab.name || ''),
      type:
        tab.type === WORKBOOK_OBJECT_KINDS.REPORT
          ? WORKBOOK_OBJECT_KINDS.REPORT
          : WORKBOOK_OBJECT_KINDS.SHEET,
      cellCount: Object.keys(cells).length,
      reportLength: reportContent.length,
    };
  });
  return {
    activeTabId: String(normalized.activeTabId || ''),
    aiMode: String(normalized.aiMode || ''),
    namedCells: normalized.namedCells || {},
    tabs: sheetSummaries,
  };
}

export function registerAssistantTool(definition) {
  if (!definition || typeof definition !== 'object' || !definition.name) {
    throw new Error('Assistant tool definition requires a name');
  }
  assistantToolRegistry.push(definition);
}

export function getRegisteredAssistantTools() {
  return assistantToolRegistry.slice();
}

function buildStaticAssistantToolsManifest() {
  return getRegisteredAssistantTools().map((tool) => ({
    name: String(tool.name || ''),
    description: String(tool.description || ''),
    args: isPlainObject(tool.args) ? tool.args : {},
    mutatesWorkbook: tool.mutatesWorkbook !== false,
    capabilityTags: Array.isArray(tool.capabilityTags)
      ? tool.capabilityTags.slice()
      : [],
  }));
}

function buildDynamicChannelToolsManifest(channels) {
  const seenToolNames = {};
  return (Array.isArray(channels) ? channels : []).flatMap((channel) => {
    if (
      !channel ||
      !Array.isArray(channel.configuredChannels) ||
      !channel.configuredChannels.length
    ) {
      return [];
    }
    return channel.configuredChannels
      .filter((configured) => configured && configured.enabled !== false)
      .flatMap((configured) => {
        const label = String(configured.label || channel.name || channel.id || '')
          .trim();
        const labelSlug = normalizeToolSlug(label || configured.id || channel.id);
        const connectorId = String(channel.id || '');
        const configuredId = String(configured.id || '');
        const tools = [];

        if (channel.supportsSend === true) {
          const baseToolName = `channel_send_${labelSlug}`;
          const seenCount = Number(seenToolNames[baseToolName] || 0);
          seenToolNames[baseToolName] = seenCount + 1;
          const toolName =
            seenCount > 0
              ? `${baseToolName}_${normalizeToolSlug(configuredId || 'channel')}`
              : baseToolName;
          const args = {};
          (Array.isArray(channel.sendParams) ? channel.sendParams : []).forEach(
            (param) => {
              if (param === 'attachments') args[param] = 'array';
              else if (param === 'to') args[param] = 'string|array';
              else args[param] = 'string';
            },
          );
          if (!Object.prototype.hasOwnProperty.call(args, 'body')) {
            args.body = 'string';
          }
          tools.push({
            name: toolName,
            description: `Send an outbound message through configured channel /${label}.`,
            args,
            mutatesWorkbook: false,
            capabilityTags: ['channels', 'send', connectorId],
            channelId: configuredId,
            channelLabel: label,
            connectorId,
            dynamicType: 'send',
          });
        }

        if (channel.supportsSearch !== false) {
          const baseToolName = `channel_search_${labelSlug}`;
          const seenCount = Number(seenToolNames[baseToolName] || 0);
          seenToolNames[baseToolName] = seenCount + 1;
          const toolName =
            seenCount > 0
              ? `${baseToolName}_${normalizeToolSlug(configuredId || 'channel')}`
              : baseToolName;
          const args = {};
          (Array.isArray(channel.searchParams) ? channel.searchParams : ['query', 'limit'])
            .forEach((param) => {
              args[param] = param === 'limit' ? 'number' : 'string';
            });
          if (!Object.prototype.hasOwnProperty.call(args, 'query')) {
            args.query = 'string';
          }
          if (!Object.prototype.hasOwnProperty.call(args, 'limit')) {
            args.limit = 'number';
          }
          tools.push({
            name: toolName,
            description: `Search configured channel /${label} and return standardized results.`,
            args,
            mutatesWorkbook: false,
            capabilityTags: ['channels', 'search', connectorId],
            channelId: configuredId,
            channelLabel: label,
            connectorId,
            dynamicType: 'search',
          });
        }

        return tools;
      });
  });
}

function buildAssistantToolsManifest(channels) {
  return buildStaticAssistantToolsManifest().concat(
    buildDynamicChannelToolsManifest(channels),
  );
}

async function loadSettingsDoc(contextOrOptions = null) {
  return getSettingsDoc(contextOrOptions);
}

export function buildAssistantManifestFromSettings(sheetDocumentId, workbook, settingsDoc = {}) {
  const channelManifest = buildChannelManifest(settingsDoc);
  const providers = buildAIProviderManifest(settingsDoc);
  const formulas = buildFormulaManifest();
  return {
    workbookId: String(sheetDocumentId || ''),
    activeProviderId: String((settingsDoc && settingsDoc.activeAIProviderId) || ''),
    providers,
    formulas,
    aiGenerations: buildAIGenerationManifest(formulas, providers),
    media: buildMediaCapabilitiesManifest(formulas),
    formulaLanguage: getFormulaLanguageGuide(),
    channelLanguage: buildChannelLanguageGuide(channelManifest),
    channels: channelManifest,
    formatting: getDefaultFormattingManifest(),
    schedules: getDefaultScheduleManifest(),
    reports: {
      supported: true,
      note: 'Reports are stored as report tabs with HTML/markdown-like rich content.',
      syntaxGuidance: [
        'Use plain mentions like @\'Sheet 1\'!B4 when you want to display a computed value in a report.',
        'Use Input:@\'Sheet 1\'!B2 when you want an editable report input bound to a sheet cell.',
        'Use File:@\'Sheet 1\'!C6 when you want a file picker or linked file control in a report.',
        'When a sheet name contains spaces, always quote it in report references, for example @\'Sheet 1\'!B2.',
        'Do not use plain @Sheet 1!B2 for editable report fields. That displays a value, not an input.',
        `If the user asks for a public report link, provide the full published report URL in the format ${getAssistantReportUrlPattern()}.`,
        'Use the workbook id as sheetDocumentId and the target report tab id as reportTabId when constructing a report link.',
      ],
      examples: [
        '# Cafe Financial Summary\n## Assumptions\n- Monthly Revenue: Input:@\'Sheet 1\'!B2\n- Monthly Costs: Input:@\'Sheet 1\'!B3\n## Results\n- Calculated Net Profit: @\'Sheet 1\'!B4',
      ],
    },
    workbookSummary: summarizeWorkbook(workbook),
    tools: buildAssistantToolsManifest(channelManifest),
  };
}

export async function buildAssistantManifest(sheetDocumentId, workbook, settingsContext = null) {
  const settingsDoc = await loadSettingsDoc(settingsContext);
  return buildAssistantManifestFromSettings(sheetDocumentId, workbook, settingsDoc);
}

function buildAssistantSystemPrompt(manifest) {
  return [
    'You are the MetaCells workbook assistant.',
    'You help edit sheets, reports, formatting, media, files, schedules, and workbook structure.',
    'Use tools for any workbook mutation. Do not claim changes unless the tool call succeeded.',
    'You receive a manifest describing formulas, channels, schedules, reports, media, formatting, and tools.',
    'Pay close attention to formulas and media in the manifest. They are registry-derived so they describe the currently installed built-in and channel formulas.',
    'Pay close attention to formulaLanguage in the manifest. It explains AI shortcut syntax, mentions, and examples.',
    'Pay close attention to reports.syntaxGuidance in the manifest when editing report content.',
    'For editable report fields, use Input:@\'Sheet Name\'!B2 syntax. Plain @\'Sheet Name\'!B2 only displays a value.',
    'When a sheet name contains spaces, quote it in report references, for example @\'Sheet 1\'!B2.',
    'Workbook tool arguments use tab ids as sheetId/reportTabId. Formula and report text use visible tab names before !. Never reference a sheet name that is not present in workbookContext.tabs or created/renamed earlier in the same tool call.',
    'When creating sheets and formulas in one patch_workbook call, put tabUpdates first conceptually, then cellUpdates, and use the exact created tab name in formula text.',
    `If the user asks to share, publish, or send a public report link, provide the full URL as ${getAssistantReportUrlPattern()} using the workbook id and the chosen report tab id.`,
    'If the user asks for link only, URL only, no other text, or equivalent, the final message must contain only the absolute URL and nothing else.',
    'After tool execution, preserve the requested output format exactly. Do not add summaries, intros, confirmations, or follow-up questions when the user asked for only a link.',
    'Pay close attention to channelLanguage and channels in the manifest. They describe configured live channels, their labels, and examples.',
    'You also receive the current workbook JSON with every user message.',
    'The user payload also includes workbookContext. Use workbookContext.fileCells first when the user refers to a document, attachment, or file cell like C3.',
    'The user payload also includes channelContext. Use it when the user refers to email, inbox, incoming messages, connected channels, notifications, or message automation.',
    'If configured receive-capable channels exist and the user asks to collect, list, classify, summarise, or filter incoming emails/messages, prefer creating or editing workbook formulas that use those channel labels.',
    'For channel-driven AI results, prefer `/label ...` prompt sources and set meta.ai.resultMode to value, list, or table depending on the desired shape.',
    'If the user asks for a list of payment-request emails, assume they likely want a channel-driven table or list in the workbook, not a general explanation.',
    'For AI prompt cells created through tools, do not include a literal leading apostrophe, >, or # in cell source. Set Prompt mode through meta.ai.resultMode using set_cell_ai_result_mode, set_cell_meta, or patch_workbook cellUpdates.meta.',
    'If the user task naturally has input data, intermediate calculations, and an output/result, create a same-sheet =NEWFORMULA(...) definition for that workflow instead of only writing loose cells. Place it on the relevant current sheet unless the user asked for another sheet, wire the input cells and output cell/range explicitly, and mention in the final response that you created the NEWFORMULA definition.',
    'For named cells, use set_cell_name or patch_workbook namedCellUpdates. Do not create =SET_NAME(...) formulas unless the user explicitly wants a formula-based name mutation.',
    'Do not say that channel setup is required if channelContext already shows configured enabled channels.',
    'When responding, return JSON only with this schema:',
    '{"message":"string","toolCalls":[{"name":"tool_name","arguments":{}}]}',
    'If no tool is needed, return an empty toolCalls array.',
    'If a user asks for unsupported behavior, explain that in message and do not invent tools.',
    'Prefer minimal, precise tool calls.',
    'MetaCells manifest:',
    JSON.stringify(manifest),
  ].join('\n');
}

function buildChannelPromptContext(manifest) {
  const channels = Array.isArray(manifest && manifest.channels)
    ? manifest.channels
    : [];
  return {
    configuredChannels: channels.flatMap((connector) =>
      (Array.isArray(connector && connector.configuredChannels)
        ? connector.configuredChannels
        : []
      )
        .filter((channel) => channel && channel.enabled !== false)
        .map((channel) => ({
          label: String(channel.label || ''),
          connectorName: String(connector.name || ''),
          connectorType: String(connector.type || ''),
          supportsReceive: connector.supportsReceive !== false,
          supportsSend: !!connector.supportsSend,
          status: String(channel.status || ''),
          mentioningExamples: Array.isArray(connector.mentioningFormulas)
            ? connector.mentioningFormulas.slice(0, 3)
            : [],
          help: Array.isArray(connector.help) ? connector.help.slice(0, 4) : [],
        })),
    ),
    receiveCapableLabels: channels.flatMap((connector) =>
      connector && connector.supportsReceive !== false
        ? (Array.isArray(connector.configuredChannels)
            ? connector.configuredChannels
            : []
          )
            .filter((channel) => channel && channel.enabled !== false)
            .map((channel) => String(channel.label || '').trim())
            .filter(Boolean)
        : [],
    ),
    sendCapableLabels: channels.flatMap((connector) =>
      connector && connector.supportsSend
        ? (Array.isArray(connector.configuredChannels)
            ? connector.configuredChannels
            : []
          )
            .filter((channel) => channel && channel.enabled !== false)
            .map((channel) => String(channel.label || '').trim())
            .filter(Boolean)
        : [],
    ),
    guidance:
      manifest && manifest.channelLanguage && Array.isArray(manifest.channelLanguage.guidance)
        ? manifest.channelLanguage.guidance
        : [],
    receiveExamples:
      manifest && manifest.channelLanguage && Array.isArray(manifest.channelLanguage.receiveExamples)
        ? manifest.channelLanguage.receiveExamples
        : [],
    sendExamples:
      manifest && manifest.channelLanguage && Array.isArray(manifest.channelLanguage.sendExamples)
        ? manifest.channelLanguage.sendExamples
        : [],
  };
}

function buildWorkbookPromptContext(workbook) {
  const normalized = decodeWorkbookDocument(workbook || {});
  const tabs = Array.isArray(normalized.tabs) ? normalized.tabs : [];
  const tabItems = tabs
    .filter((tab) => tab && typeof tab === 'object')
    .map((tab) => ({
      tabId: String(tab.id || ''),
      tabName: String(tab.name || tab.id || ''),
      type:
        tab.type === WORKBOOK_OBJECT_KINDS.REPORT
          ? WORKBOOK_OBJECT_KINDS.REPORT
          : WORKBOOK_OBJECT_KINDS.SHEET,
    }));
  const fileCells = [];
  const populatedCells = [];
  const entriesBySheetId = new Map();

  listWorkbookCellEntries(normalized).forEach((entry) => {
    const list = entriesBySheetId.get(entry.sheetId) || [];
    list.push(entry);
    entriesBySheetId.set(entry.sheetId, list);
  });

  tabs.forEach((tab) => {
    const entries = entriesBySheetId.get(String(tab.id || '')) || [];
    entries.forEach(({ cellId, cell }) => {
      const source = getCellSourceText(cell);
      const value = getCellRuntimeValueText(cell);
      const attachment = parseAttachmentSourceValue(source);
      if (attachment) {
        fileCells.push({
          tabId: String(tab.id || ''),
          tabName: String(tab.name || ''),
          cellId: String(cellId || '').toUpperCase(),
          name: String(attachment.name || ''),
          mimeType: String(attachment.type || ''),
          contentPreview: String(attachment.content || '').slice(0, 4000),
          hasContent: !!String(attachment.content || '').trim(),
        });
        return;
      }
      if (!source && !value) return;
      populatedCells.push({
        tabId: String(tab.id || ''),
        tabName: String(tab.name || ''),
        cellId: String(cellId || '').toUpperCase(),
        source: source.slice(0, 500),
        value: value.slice(0, 500),
      });
    });
  });

  return {
    activeTabId: String(normalized.activeTabId || ''),
    tabs: tabItems,
    guidance: [
      'Use tabId values for assistant tool sheetId/reportTabId arguments.',
      'Use tabName values in formula/report text before !, for example @\'Exact Tab Name\'!B2.',
      'Do not invent sheet names in formulas. Create or rename a tab first, then reference the exact tabName.',
    ],
    fileCells,
    populatedCells: populatedCells.slice(0, 200),
  };
}

function buildConversationMessages(
  systemPrompt,
  conversation,
  manifest,
  workbook,
  userMessage,
  uploads,
) {
  const messages = [{ role: 'system', content: systemPrompt }];
  const history = Array.isArray(conversation) ? conversation : [];
  for (let i = 0; i < history.length; i += 1) {
    const item = history[i];
    if (!item || typeof item !== 'object') continue;
    const role = String(item.role || '').trim().toLowerCase();
    if (!role || ['system', 'user', 'assistant'].indexOf(role) === -1)
      continue;
    messages.push({
      role,
      content: toPlainTextContent(item.content),
    });
  }
  messages.push({
    role: 'user',
    content: JSON.stringify({
      message: String(userMessage || ''),
      workbook,
      workbookContext: buildWorkbookPromptContext(workbook),
      channelContext: buildChannelPromptContext(manifest),
      chatFiles: Array.isArray(uploads) ? uploads : [],
    }),
  });
  return messages;
}

async function callProviderChat(messages, settingsContext = null) {
  const provider = await getActiveAIProvider(settingsContext);
  const billingUserId = normalizeAssistantUserId(
    settingsContext && settingsContext.userId,
  );
  await assertBalanceAllowsAICall({
    userId: billingUserId,
    provider,
  });
  const model = String(
    provider && provider.model
      ? provider.model
      : 'gpt-4.1-mini',
  );
  const requestBaseUrl = String(provider.baseUrl || '').replace(/\/+$/, '');
  const requestHeaders = { 'Content-Type': 'application/json' };
  let requestUrl =
    provider.type === AI_PROVIDER_TYPES.GEMINI
      ? `${requestBaseUrl}/models/${encodeURIComponent(model)}:generateContent`
      : `${requestBaseUrl}/chat/completions`;
  if (
    (
      provider.type === AI_PROVIDER_TYPES.DEEPSEEK ||
      provider.type === AI_PROVIDER_TYPES.OPENAI ||
      provider.type === AI_PROVIDER_TYPES.NVIDIA ||
      provider.type === AI_PROVIDER_TYPES.BEDROCK ||
      provider.type === AI_PROVIDER_TYPES.VERTEX ||
      provider.type === AI_PROVIDER_TYPES.CORPORATE
    ) &&
    provider.apiKey
  ) {
    requestHeaders.Authorization = `Bearer ${provider.apiKey}`;
  }
  if (provider.type === AI_PROVIDER_TYPES.GEMINI && provider.apiKey) {
    requestHeaders['X-goog-api-key'] = provider.apiKey;
    requestUrl = appendApiKeyQuery(requestUrl, provider.apiKey);
  }
  const response = await fetch(requestUrl, {
    method: 'POST',
    headers: requestHeaders,
    body: JSON.stringify(
      provider.type === AI_PROVIDER_TYPES.GEMINI
        ? {
            contents: Array.isArray(messages)
              ? messages.map((message) => ({
                  role:
                    String(message && message.role || 'user').trim().toLowerCase() === 'assistant'
                      ? 'model'
                      : 'user',
                  parts: [{ text: toPlainTextContent(message && message.content) }],
                }))
              : [],
          }
        : {
            model,
            messages: Array.isArray(messages)
              ? messages.map((message) => ({
                  role: String(message.role || 'user'),
                  content: toPlainTextContent(message.content),
                }))
              : [],
          },
    ),
  });
  if (!response.ok) {
    const errorText = String(await response.text()).trim();
    throw new Error(
      `Assistant chat failed with HTTP ${response.status}${
        errorText ? `: ${errorText}` : ''
      }`,
    );
  }
  const data = await response.json();
  try {
    await recordAIUsageAndDebit({
      userId: billingUserId,
      provider,
      modelId: model,
      capabilityKey: 'assistant_chat',
      responseData: data,
      jobId:
        'assistant-chat-' +
        Date.now() +
        '-' +
        Math.random().toString(36).slice(2, 10),
    });
  } catch (_billingError) {}
  if (provider.type === AI_PROVIDER_TYPES.GEMINI) {
    return String(extractGeminiResponseText(data) || '');
  }
  const message =
    data && data.choices && data.choices[0] && data.choices[0].message;
  return toPlainTextContent(message && message.content);
}

function parseAssistantEnvelope(text) {
  const raw = String(text || '').trim();
  if (!raw) return { message: '', toolCalls: [] };
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return { message: raw, toolCalls: [] };
  try {
    const parsed = JSON.parse(match[0]);
    return {
      message: String((parsed && parsed.message) || '').trim(),
      toolCalls: Array.isArray(parsed && parsed.toolCalls)
        ? parsed.toolCalls
        : [],
    };
  } catch (error) {
    return { message: raw, toolCalls: [] };
  }
}

function makeTabId(kind) {
  return `${
    kind === WORKBOOK_OBJECT_KINDS.REPORT
      ? WORKBOOK_OBJECT_KINDS.REPORT
      : WORKBOOK_OBJECT_KINDS.SHEET
  }-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

async function persistAssistantWorkbook(sheetDocumentId, workbook, rpcContext = null) {
  const saveWorkbook = getMethodHandler('sheets.saveWorkbook');
  const computeGrid = getMethodHandler('sheets.computeGrid');
  if (typeof saveWorkbook !== 'function' || typeof computeGrid !== 'function') {
    throw new Error('Workbook persistence methods are unavailable');
  }
  await invokeMethodWithContext(
    rpcContext,
    'sheets.saveWorkbook',
    sheetDocumentId,
    workbook,
  );
  const activeTabId = String(workbook.activeTabId || '') || 'sheet-1';
  const result = await invokeMethodWithContext(
    rpcContext,
    'sheets.computeGrid',
    sheetDocumentId,
    activeTabId,
    {
      workbookSnapshot: workbook,
      forceRefreshAI: false,
      manualTriggerAI: false,
      includeWorkbookSnapshot: true,
    },
  );
  return result && result.workbook ? decodeWorkbookDocument(result.workbook) : decodeWorkbookDocument(workbook);
}

async function sendAssistantChannelMessage(
  channelLabel,
  payload,
  channelId,
  rpcContext = null,
) {
  const sendByLabel = getMethodHandler('channels.sendByLabel');
  if (typeof sendByLabel === 'function') {
    return invokeMethodWithContext(
      rpcContext,
      'channels.sendByLabel',
      channelLabel,
      payload,
    );
  }
  const sendChannel = getMethodHandler('channels.send');
  if (typeof sendChannel !== 'function') {
    throw new Error('Channel send method is unavailable');
  }
  return invokeMethodWithContext(
    rpcContext,
    'channels.send',
    channelId,
    payload,
  );
}

async function searchAssistantChannel(
  channelLabel,
  payload,
  channelId,
  rpcContext = null,
) {
  const searchByLabel = getMethodHandler('channels.searchByLabel');
  if (typeof searchByLabel === 'function') {
    return invokeMethodWithContext(
      rpcContext,
      'channels.searchByLabel',
      channelLabel,
      String((payload && payload.query) || ''),
      payload,
    );
  }
  const searchChannel = getMethodHandler('channels.search');
  if (typeof searchChannel !== 'function') {
    throw new Error('Channel search method is unavailable');
  }
  return invokeMethodWithContext(
    rpcContext,
    'channels.search',
    channelId,
    String((payload && payload.query) || ''),
    payload,
  );
}

function normalizeChannelPayloadValue(key, value) {
  if (key === 'attachments') {
    return Array.isArray(value) ? value : [];
  }
  if (key === 'limit') {
    return Math.max(1, Math.min(100, parseInt(value, 10) || 20));
  }
  if (key === 'to') {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string' && value.trim()) return value;
    return [];
  }
  return String(value == null ? '' : value);
}

function getDynamicAssistantTool(toolName, context) {
  const tools = buildDynamicChannelToolsManifest(
    context && context.manifest ? context.manifest.channels : [],
  );
  const match = tools.find((tool) => tool && tool.name === toolName);
  if (!match) return null;
  return {
    ...match,
    run: async (args) => {
      const payload = {};
      Object.keys(match.args || {}).forEach((key) => {
        payload[key] = normalizeChannelPayloadValue(key, args && args[key]);
      });
      if (match.dynamicType === 'search') {
        return searchAssistantChannel(
          match.channelLabel,
          payload,
          match.channelId,
          context && context.rpcContext,
        );
      }
      return sendAssistantChannelMessage(
        match.channelLabel,
        payload,
        match.channelId,
        context && context.rpcContext,
      );
    },
  };
}

async function runAssistantTool(toolCall, context) {
  const name = String(toolCall && toolCall.name ? toolCall.name : '').trim();
  const args = isPlainObject(toolCall && toolCall.arguments)
    ? toolCall.arguments
    : {};
  const registry = getRegisteredAssistantTools();
  const tool =
    registry.find((item) => item && item.name === name) ||
    getDynamicAssistantTool(name, context);
  if (!tool) {
    throw new Error(`Unknown assistant tool: ${name}`);
  }
  return tool.run(args, context);
}

function registerBuiltInAssistantTools() {
  if (assistantToolRegistry.length) return;

  registerAssistantTool({
    name: 'patch_workbook',
    description:
      'Apply a batch workbook patch across many cells, reports, schedules, and tabs in one tool call.',
    args: {
      cellUpdates: 'array',
      namedCellUpdates: 'array',
      reportUpdates: 'array',
      tabUpdates: 'array',
      activeTabId: 'string',
    },
    capabilityTags: ['workbook', 'batch', 'write'],
    run: async (args, context) => {
      const cellUpdates = Array.isArray(args && args.cellUpdates)
        ? args.cellUpdates
        : [];
      const namedCellUpdates = Array.isArray(args && args.namedCellUpdates)
        ? args.namedCellUpdates
        : [];
      const reportUpdates = Array.isArray(args && args.reportUpdates)
        ? args.reportUpdates
        : [];
      const tabUpdates = Array.isArray(args && args.tabUpdates)
        ? args.tabUpdates
        : [];
      const changed = [];

      for (let i = 0; i < tabUpdates.length; i += 1) {
        const update = tabUpdates[i];
        if (!isPlainObject(update)) continue;
        const action = String(update.action || '').trim().toLowerCase();
        const tabs = context.storage.readTabs();
        if (action === 'create') {
          check(update.name, String);
          const type =
            String(update.type || WORKBOOK_OBJECT_KINDS.SHEET).trim().toLowerCase() ===
            WORKBOOK_OBJECT_KINDS.REPORT
              ? WORKBOOK_OBJECT_KINDS.REPORT
              : WORKBOOK_OBJECT_KINDS.SHEET;
          const id = String(update.tabId || '') || makeTabId(type);
          tabs.push({
            id,
            name: String(update.name || '').trim() || id,
            type,
          });
          context.storage.saveTabs(tabs);
          changed.push({
            kind: 'create_tab',
            id,
            type,
            name: String(update.name || '').trim() || id,
          });
          continue;
        }
        if (action === 'rename') {
          check(update.tabId, String);
          check(update.name, String);
          context.storage.saveTabs(
            tabs.map((tab) =>
              tab && tab.id === update.tabId
                ? { ...tab, name: String(update.name || '').trim() || tab.name }
                : tab,
            ),
          );
          changed.push({
            kind: 'rename_tab',
            tabId: String(update.tabId || ''),
            name: String(update.name || '').trim(),
          });
          continue;
        }
        if (action === 'delete') {
          check(update.tabId, String);
          const tabId = String(update.tabId || '');
          context.storage.clearSheetStorage(tabId);
          context.storage.saveTabs(tabs.filter((tab) => tab && tab.id !== tabId));
          changed.push({ kind: 'delete_tab', tabId });
        }
      }

      for (let i = 0; i < cellUpdates.length; i += 1) {
        const update = cellUpdates[i];
        if (!isPlainObject(update)) continue;
        check(update.sheetId, String);
        check(update.cellId, String);
        const sheetId = String(update.sheetId || '');
        const cellId = String(update.cellId || '').toUpperCase();
        if (!findWorkbookSheetTabById(context, sheetId)) {
          throw new Error(
            `Unknown target sheetId for ${sheetId}!${cellId}. Use an existing tab id from workbookContext.tabs or create the tab first.`,
          );
        }
        if (update.clear === true) {
          clearWorkbookCell(context, sheetId, cellId);
          changed.push({ kind: 'clear_cell', sheetId, cellId });
          continue;
        }
        if (Object.prototype.hasOwnProperty.call(update, 'source')) {
          assertKnownSheetReferences(context, update.source, { sheetId, cellId });
          setWorkbookCellSource(context, sheetId, cellId, update.source);
          changed.push({ kind: 'set_cell_source', sheetId, cellId });
        }
        if (Object.prototype.hasOwnProperty.call(update, 'meta')) {
          check(update.meta, Match.Where(isPlainObject));
          context.storage.setCellMeta(sheetId, cellId, update.meta);
          changed.push({ kind: 'set_cell_meta', sheetId, cellId });
        }
        if (Object.prototype.hasOwnProperty.call(update, 'attachmentUploadId')) {
          check(update.attachmentUploadId, String);
          const upload = await context.getUpload(update.attachmentUploadId);
          if (!upload) {
            throw new Error(
              `Assistant upload not found: ${String(update.attachmentUploadId || '')}`,
            );
          }
          setWorkbookCellFromUpload(context, sheetId, cellId, upload);
          changed.push({
            kind: 'set_file_cell',
            sheetId,
            cellId,
            uploadId: String(update.attachmentUploadId || ''),
          });
        }
        if (Object.prototype.hasOwnProperty.call(update, 'presentation')) {
          check(update.presentation, Match.Where(isPlainObject));
          setWorkbookCellPresentation(context, sheetId, cellId, update.presentation);
          changed.push({ kind: 'set_cell_presentation', sheetId, cellId });
        }
      }

      for (let i = 0; i < namedCellUpdates.length; i += 1) {
        const update = namedCellUpdates[i];
        if (!isPlainObject(update)) continue;
        check(update.sheetId, String);
        check(update.cellId, String);
        check(update.name, String);
        if (!findWorkbookSheetTabById(context, update.sheetId)) {
          throw new Error(
            `Unknown target sheetId for named cell ${String(update.sheetId || '')}!${String(update.cellId || '').toUpperCase()}. Use an existing tab id from workbookContext.tabs or create the tab first.`,
          );
        }
        const rangeRef = isPlainObject(update.rangeRef)
          ? {
              startCellId: String(update.rangeRef.startCellId || '').toUpperCase(),
              endCellId: String(update.rangeRef.endCellId || '').toUpperCase(),
            }
          : null;
        const result = context.storage.setCellName(
          String(update.sheetId || ''),
          String(update.cellId || '').toUpperCase(),
          String(update.name || ''),
          rangeRef && rangeRef.startCellId && rangeRef.endCellId ? rangeRef : null,
        );
        if (!result || result.ok !== true) {
          throw new Error((result && result.error) || 'Unable to set cell name.');
        }
        changed.push({
          kind: 'set_cell_name',
          sheetId: String(update.sheetId || ''),
          cellId: String(update.cellId || '').toUpperCase(),
          name: String((result && result.name) || ''),
        });
      }

      for (let i = 0; i < reportUpdates.length; i += 1) {
        const update = reportUpdates[i];
        if (!isPlainObject(update)) continue;
        check(update.reportTabId, String);
        check(update.content, String);
        if (!findWorkbookTabById(context, update.reportTabId)) {
          throw new Error(
            `Unknown reportTabId for report update: ${String(update.reportTabId || '')}. Use an existing report tab id or create the report tab first.`,
          );
        }
        assertKnownSheetReferences(context, update.content, {
          sheetId: update.reportTabId,
          cellId: WORKBOOK_OBJECT_KINDS.REPORT,
        });
        context.storage.setReportContent(update.reportTabId, update.content);
        changed.push({
          kind: 'set_report_content',
          reportTabId: String(update.reportTabId || ''),
        });
      }

      if (args && typeof args.activeTabId === 'string' && args.activeTabId.trim()) {
        if (!findWorkbookTabById(context, args.activeTabId)) {
          throw new Error(
            `Unknown activeTabId: ${String(args.activeTabId || '')}. Use an existing tab id or create the tab first.`,
          );
        }
        context.storage.setActiveSheetId(args.activeTabId);
        changed.push({ kind: 'set_active_tab', tabId: String(args.activeTabId) });
      }

      if (!changed.length) {
        return { ok: true, changed: 0 };
      }
      context.markMutated('patch_workbook', { changed });
      return { ok: true, changed: changed.length };
    },
  });

  registerAssistantTool({
    name: 'set_file_cell_from_upload',
    description:
      'Attach an uploaded chat file to a workbook cell, turning it into a file cell.',
    args: {
      sheetId: 'string',
      cellId: 'string',
      uploadId: 'string',
    },
    capabilityTags: ['cells', 'files', 'write'],
    run: async (args, context) => {
      check(args.sheetId, String);
      check(args.cellId, String);
      check(args.uploadId, String);
      if (!findWorkbookSheetTabById(context, args.sheetId)) {
        throw new Error(`Unknown target sheetId: ${String(args.sheetId || '')}`);
      }
      const upload = await context.getUpload(args.uploadId);
      if (!upload) {
        throw new Error(`Assistant upload not found: ${String(args.uploadId || '')}`);
      }
      setWorkbookCellFromUpload(context, args.sheetId, args.cellId, upload);
      context.markMutated('set_file_cell_from_upload', {
        sheetId: args.sheetId,
        cellId: String(args.cellId || '').toUpperCase(),
        uploadId: String(args.uploadId || ''),
      });
      return {
        ok: true,
        upload: serializeAssistantUpload(upload, false),
      };
    },
  });

  registerAssistantTool({
    name: 'get_workbook',
    description: 'Return the current workbook JSON snapshot.',
    args: {},
    mutatesWorkbook: false,
    capabilityTags: ['workbook', 'read'],
    run: async (_args, context) => ({
      workbook: context.getWorkbook(),
    }),
  });

  registerAssistantTool({
    name: 'set_cell_source',
    description:
      'Set the raw source/formula of a cell. For AI prompt cells, pass the prompt text without a leading apostrophe, >, or #, and set meta separately.',
    args: {
      sheetId: 'string',
      cellId: 'string',
      source: 'string',
    },
    capabilityTags: ['cells', 'write'],
    run: async (args, context) => {
      check(args.sheetId, String);
      check(args.cellId, String);
      check(args.source, String);
      if (!findWorkbookSheetTabById(context, args.sheetId)) {
        throw new Error(`Unknown target sheetId: ${String(args.sheetId || '')}`);
      }
      assertKnownSheetReferences(context, args.source, {
        sheetId: args.sheetId,
        cellId: args.cellId,
      });
      setWorkbookCellSource(context, args.sheetId, args.cellId, args.source);
      context.markMutated('set_cell_source', {
        sheetId: args.sheetId,
        cellId: String(args.cellId || '').toUpperCase(),
      });
      return { ok: true };
    },
  });

  registerAssistantTool({
    name: 'set_cell_meta',
    description:
      'Patch supported cell metadata such as { ai: { resultMode: "value|list|table", providerId, modelId, search, sort, filters }, locked }. Use this for AI Prompt mode instead of encoding mode in source text.',
    args: {
      sheetId: 'string',
      cellId: 'string',
      meta: 'object',
    },
    capabilityTags: ['cells', 'metadata', 'ai', 'write'],
    run: async (args, context) => {
      check(args.sheetId, String);
      check(args.cellId, String);
      check(args.meta, Match.Where(isPlainObject));
      if (!findWorkbookSheetTabById(context, args.sheetId)) {
        throw new Error(`Unknown target sheetId: ${String(args.sheetId || '')}`);
      }
      context.storage.setCellMeta(args.sheetId, args.cellId, args.meta);
      context.markMutated('set_cell_meta', {
        sheetId: args.sheetId,
        cellId: String(args.cellId || '').toUpperCase(),
      });
      return {
        ok: true,
        meta: context.storage.getCellMeta(args.sheetId, args.cellId),
      };
    },
  });

  registerAssistantTool({
    name: 'set_cell_ai_result_mode',
    description:
      'Set an AI prompt cell result mode. Use value for a single answer, list for one-column spill results, table for grid spill results. Pass an empty resultMode to clear the mode.',
    args: {
      sheetId: 'string',
      cellId: 'string',
      resultMode: 'string',
    },
    capabilityTags: ['cells', 'metadata', 'ai', 'write'],
    run: async (args, context) => {
      check(args.sheetId, String);
      check(args.cellId, String);
      check(args.resultMode, String);
      if (!findWorkbookSheetTabById(context, args.sheetId)) {
        throw new Error(`Unknown target sheetId: ${String(args.sheetId || '')}`);
      }
      const resultMode = String(args.resultMode || '').trim().toLowerCase();
      if (
        resultMode &&
        resultMode !== CONTENT_KINDS.VALUE &&
        resultMode !== FORMULA_RESULT_KINDS.LIST &&
        resultMode !== FORMULA_RESULT_KINDS.TABLE
      ) {
        throw new Error('resultMode must be value, list, table, or empty.');
      }
      context.storage.setCellMeta(args.sheetId, args.cellId, {
        ai: { resultMode },
      });
      context.markMutated('set_cell_ai_result_mode', {
        sheetId: args.sheetId,
        cellId: String(args.cellId || '').toUpperCase(),
        resultMode,
      });
      return {
        ok: true,
        meta: context.storage.getCellMeta(args.sheetId, args.cellId),
      };
    },
  });

  registerAssistantTool({
    name: 'set_cell_name',
    description:
      'Assign or clear a workbook name for a cell or range. Use this instead of creating =SET_NAME(...) helper formulas.',
    args: {
      sheetId: 'string',
      cellId: 'string',
      name: 'string',
      rangeRef: 'object',
    },
    capabilityTags: ['cells', 'metadata', 'named-cells', 'write'],
    run: async (args, context) => {
      check(args.sheetId, String);
      check(args.cellId, String);
      check(args.name, String);
      if (!findWorkbookSheetTabById(context, args.sheetId)) {
        throw new Error(`Unknown target sheetId: ${String(args.sheetId || '')}`);
      }
      const rangeRef = isPlainObject(args.rangeRef)
        ? {
            startCellId: String(args.rangeRef.startCellId || '').toUpperCase(),
            endCellId: String(args.rangeRef.endCellId || '').toUpperCase(),
          }
        : null;
      const result = context.storage.setCellName(
        args.sheetId,
        String(args.cellId || '').toUpperCase(),
        args.name,
        rangeRef && rangeRef.startCellId && rangeRef.endCellId ? rangeRef : null,
      );
      if (!result || result.ok !== true) {
        throw new Error((result && result.error) || 'Unable to set cell name.');
      }
      context.markMutated('set_cell_name', {
        sheetId: args.sheetId,
        cellId: String(args.cellId || '').toUpperCase(),
        name: String(result.name || ''),
      });
      return { ok: true, name: String(result.name || '') };
    },
  });

  registerAssistantTool({
    name: 'clear_cell',
    description: 'Clear cell source.',
    args: {
      sheetId: 'string',
      cellId: 'string',
    },
    capabilityTags: ['cells', 'write'],
    run: async (args, context) => {
      check(args.sheetId, String);
      check(args.cellId, String);
      if (!findWorkbookSheetTabById(context, args.sheetId)) {
        throw new Error(`Unknown target sheetId: ${String(args.sheetId || '')}`);
      }
      clearWorkbookCell(context, args.sheetId, args.cellId);
      context.markMutated('clear_cell', {
        sheetId: args.sheetId,
        cellId: String(args.cellId || '').toUpperCase(),
      });
      return { ok: true };
    },
  });

  registerAssistantTool({
    name: 'set_cell_presentation',
    description: 'Update formatting and presentation fields for a cell.',
    args: {
      sheetId: 'string',
      cellId: 'string',
      presentation: 'object',
    },
    capabilityTags: ['formatting', 'write'],
    run: async (args, context) => {
      check(args.sheetId, String);
      check(args.cellId, String);
      check(args.presentation, Match.Where(isPlainObject));
      if (!findWorkbookSheetTabById(context, args.sheetId)) {
        throw new Error(`Unknown target sheetId: ${String(args.sheetId || '')}`);
      }
      setWorkbookCellPresentation(context, args.sheetId, args.cellId, args.presentation);
      context.markMutated('set_cell_presentation', {
        sheetId: args.sheetId,
        cellId: String(args.cellId || '').toUpperCase(),
      });
      return { ok: true };
    },
  });

  registerAssistantTool({
    name: 'set_report_content',
    description: 'Replace the content of a report tab.',
    args: {
      reportTabId: 'string',
      content: 'string',
    },
    capabilityTags: ['reports', 'write'],
    run: async (args, context) => {
      check(args.reportTabId, String);
      check(args.content, String);
      if (!findWorkbookTabById(context, args.reportTabId)) {
        throw new Error(`Unknown reportTabId: ${String(args.reportTabId || '')}`);
      }
      assertKnownSheetReferences(context, args.content, {
        sheetId: args.reportTabId,
        cellId: WORKBOOK_OBJECT_KINDS.REPORT,
      });
      context.storage.setReportContent(args.reportTabId, args.content);
      context.markMutated('set_report_content', {
        reportTabId: args.reportTabId,
      });
      return { ok: true };
    },
  });

  registerAssistantTool({
    name: 'create_tab',
    description: 'Create a new sheet or report tab.',
    args: {
      name: 'string',
      type: 'string',
    },
    capabilityTags: ['tabs', 'write', 'reports'],
    run: async (args, context) => {
      check(args.name, String);
      const type =
        String(args.type || WORKBOOK_OBJECT_KINDS.SHEET).trim().toLowerCase() ===
        WORKBOOK_OBJECT_KINDS.REPORT
          ? WORKBOOK_OBJECT_KINDS.REPORT
          : WORKBOOK_OBJECT_KINDS.SHEET;
      const tabs = context.storage.readTabs();
      const id = makeTabId(type);
      const name = String(args.name || '').trim() || id;
      tabs.push({ id, name, type });
      context.storage.saveTabs(tabs);
      context.storage.setActiveSheetId(id);
      context.markMutated('create_tab', { id, type, name });
      return { ok: true, id, type, name };
    },
  });

  registerAssistantTool({
    name: 'rename_tab',
    description: 'Rename an existing tab.',
    args: {
      tabId: 'string',
      name: 'string',
    },
    capabilityTags: ['tabs', 'write'],
    run: async (args, context) => {
      check(args.tabId, String);
      check(args.name, String);
      if (!findWorkbookTabById(context, args.tabId)) {
        throw new Error(`Unknown tabId: ${String(args.tabId || '')}`);
      }
      const tabs = context.storage.readTabs().map((tab) =>
        tab && tab.id === args.tabId
          ? { ...tab, name: String(args.name || '').trim() || tab.name }
          : tab,
      );
      context.storage.saveTabs(tabs);
      context.markMutated('rename_tab', {
        tabId: args.tabId,
        name: String(args.name || '').trim(),
      });
      return { ok: true, tabId: args.tabId, name: String(args.name || '').trim() };
    },
  });

  registerAssistantTool({
    name: 'delete_tab',
    description: 'Delete an existing tab.',
    args: {
      tabId: 'string',
    },
    capabilityTags: ['tabs', 'write'],
    run: async (args, context) => {
      check(args.tabId, String);
      const tabId = String(args.tabId || '');
      if (!findWorkbookTabById(context, tabId)) {
        throw new Error(`Unknown tabId: ${tabId}`);
      }
      const tabs = context.storage.readTabs().filter((tab) => tab && tab.id !== tabId);
      context.storage.clearSheetStorage(tabId);
      context.storage.saveTabs(tabs);
      if (String(context.storage.getActiveSheetId('') || '') === tabId && tabs[0]) {
        context.storage.setActiveSheetId(tabs[0].id);
      }
      context.markMutated('delete_tab', { tabId });
      return { ok: true };
    },
  });

  registerAssistantTool({
    name: 'list_channels',
    description: 'Return configured channels and connector capabilities.',
    args: {},
    mutatesWorkbook: false,
    capabilityTags: ['channels', 'read'],
    run: async (_args, context) => ({
      channels: context.manifest.channels,
    }),
  });
}

async function handleAssistantChat({
  sheetDocumentId,
  workbookSnapshot,
  message,
}) {
  const sheetId = String(sheetDocumentId || '').trim();
  if (!sheetId) throw new Error('Assistant chat requires sheetDocumentId');
  const sheetDoc = await Sheets.findOneAsync(
    { _id: sheetId },
    { fields: { workbook: 1, ownerUserId: 1 } },
  );
  if (!sheetDoc) throw new AppError('not-found', 'Workbook not found');
  const settingsContext = getAssistantSettingsContext(sheetDoc);
  const rpcContext = buildAssistantRpcContext(
    settingsContext && settingsContext.userId,
  );
  let workbook = await hydrateWorkbookAttachmentArtifacts(
    decodeWorkbookDocument(workbookSnapshot || sheetDoc.workbook || {}),
  );
  const persistedConversation = await getStoredConversationMessages(sheetId);
  const persistedUploads = await getStoredConversationUploads(sheetId);
  const promptUploads = await hydrateAssistantUploadsForPrompt(persistedUploads);
  const manifest = await buildAssistantManifest(sheetId, workbook, settingsContext);
  const systemPrompt = buildAssistantSystemPrompt(manifest);
  const userTurn = createConversationMessage('user', String(message || ''));
  const conversation = persistedConversation.concat(userTurn);
  let messages = buildConversationMessages(
    systemPrompt,
    conversation,
    manifest,
    workbook,
    message,
    promptUploads,
  );
  const activity = [];
  let workbookMutated = false;
  let assistantMessage = '';

  for (let iteration = 0; iteration < 4; iteration += 1) {
    const responseText = await callProviderChat(messages, settingsContext);
    const envelope = parseAssistantEnvelope(responseText);
    assistantMessage = envelope.message || assistantMessage;
    if (!Array.isArray(envelope.toolCalls) || !envelope.toolCalls.length) {
      break;
    }

    const adapter = new WorkbookStorageAdapter(workbook, {
      sheetDocumentId: sheetId,
    });
    const storage = new StorageService(adapter);
    const mutationLog = [];
    const context = {
      manifest,
      storage,
      getWorkbook: () => adapter.snapshot(),
      getUpload: (uploadId) => getAssistantUploadById(sheetId, uploadId),
      rpcContext,
      markMutated: (kind, details) => {
        workbookMutated = true;
        mutationLog.push({
          kind: String(kind || ''),
          details: isPlainObject(details) ? details : {},
        });
      },
    };

    const toolResults = [];
    for (let i = 0; i < envelope.toolCalls.length; i += 1) {
      const toolCall = envelope.toolCalls[i];
      try {
        const result = await runAssistantTool(toolCall, context);
        toolResults.push({
          name: String(toolCall && toolCall.name ? toolCall.name : ''),
          ok: true,
          result,
        });
      } catch (error) {
        toolResults.push({
          name: String(toolCall && toolCall.name ? toolCall.name : ''),
          ok: false,
          error: error && error.message ? error.message : String(error),
        });
      }
    }

    if (mutationLog.length) {
      workbook = await persistAssistantWorkbook(
        sheetId,
        adapter.snapshot(),
        rpcContext,
      );
      workbook = await hydrateWorkbookAttachmentArtifacts(workbook);
    } else {
      workbook = adapter.snapshot();
    }

    activity.push({
      assistantMessage: envelope.message || '',
      toolResults,
      mutations: mutationLog,
    });

    messages.push({
      role: 'assistant',
      content: JSON.stringify({
        message: envelope.message || '',
        toolCalls: envelope.toolCalls,
      }),
    });
    messages.push({
      role: 'user',
      content: JSON.stringify({
        message:
          'Tool results for the previous assistant action. Return the final user-facing output now unless another tool call is strictly necessary. Preserve the user requested output format exactly. If the user asked for only a link or only a URL, return only that absolute URL and nothing else.',
        workbook,
        workbookContext: buildWorkbookPromptContext(workbook),
        channelContext: buildChannelPromptContext(manifest),
        chatFiles: promptUploads,
        toolResults,
      }),
    });
  }

  return {
    message: finalizeAssistantMessage(assistantMessage, sheetId, workbook, message),
    workbook,
    manifest,
    activity,
    workbookMutated,
    uploads: persistedUploads.map((item) => serializeAssistantUpload(item, false)),
    conversation: conversation.concat(
      assistantMessage
        ? [createConversationMessage('assistant', assistantMessage)]
        : [],
    ),
  };
}

registerBuiltInAssistantTools();

registerMethods({
  async 'assistant.chat'(payload) {
    check(payload, Match.Where(isPlainObject));
    check(payload.sheetDocumentId, String);
    check(payload.message, String);
    const result = await handleAssistantChat(payload);
    await saveAssistantConversationMessages(
      payload.sheetDocumentId,
      Array.isArray(result && result.conversation) ? result.conversation : [],
      {
        lastMessageAt: new Date(),
      },
    );
    return result;
  },
  async 'assistant.getManifest'(sheetDocumentId, workbookSnapshot) {
    check(sheetDocumentId, String);
    const sheetDoc = await Sheets.findOneAsync(
      { _id: sheetDocumentId },
      { fields: { workbook: 1, ownerUserId: 1 } },
    );
    if (!sheetDoc) throw new AppError('not-found', 'Workbook not found');
    const settingsContext = getAssistantSettingsContext(sheetDoc);
    return buildAssistantManifest(
      sheetDocumentId,
      workbookSnapshot || sheetDoc.workbook || {},
      settingsContext,
    );
  },
  async 'assistant.getConversation'(sheetDocumentId) {
    check(sheetDocumentId, String);
    const sheetDoc = await Sheets.findOneAsync(
      { _id: sheetDocumentId },
      { fields: { _id: 1 } },
    );
    if (!sheetDoc) throw new AppError('not-found', 'Workbook not found');
    const doc = await loadAssistantConversationDoc(sheetDocumentId);
    return {
      messages:
        Array.isArray(doc && doc.messages) ? doc.messages.slice() : [],
      uploads: Array.isArray(doc && doc.uploads)
        ? doc.uploads.map((item) => serializeAssistantUpload(item, false))
        : [],
      updatedAt:
        doc && doc.updatedAt instanceof Date
          ? doc.updatedAt.toISOString()
          : String((doc && doc.updatedAt) || ''),
    };
  },
  async 'assistant.uploadFile'(sheetDocumentId, fileName, mimeType, base64Data) {
    check(sheetDocumentId, String);
    check(fileName, String);
    check(mimeType, String);
    check(base64Data, String);
    const sheetDoc = await Sheets.findOneAsync(
      { _id: sheetDocumentId },
      { fields: { _id: 1 } },
    );
    if (!sheetDoc) throw new AppError('not-found', 'Workbook not found');
    const extractContent = getMethodHandler('files.extractContent');
    if (typeof extractContent !== 'function') {
      throw new AppError(
        'files-unavailable',
        'File extraction method is unavailable',
      );
    }
    const extracted = await extractContent(
      fileName,
      mimeType,
      base64Data,
    );
    const upload = await appendAssistantConversationUpload(sheetDocumentId, {
      id:
        'assistant-upload-' +
        Date.now() +
        '-' +
        Math.random().toString(36).slice(2, 10),
      name: String((extracted && extracted.name) || fileName || 'Attached file'),
      type: String((extracted && extracted.type) || mimeType || ''),
      contentArtifactId: String(
        (extracted && extracted.contentArtifactId) || '',
      ),
      binaryArtifactId: String(
        (extracted && extracted.binaryArtifactId) || '',
      ),
      downloadUrl: String((extracted && extracted.downloadUrl) || ''),
      previewUrl: String((extracted && extracted.previewUrl) || ''),
      ...(normalizeAttachmentThumbnails(extracted && extracted.thumbnails)
        ? { thumbnails: normalizeAttachmentThumbnails(extracted && extracted.thumbnails) }
        : {}),
      createdAt: new Date().toISOString(),
    });
    return serializeAssistantUpload(upload, false);
  },
  async 'assistant.clearConversation'(sheetDocumentId) {
    check(sheetDocumentId, String);
    await AssistantConversations.removeAsync({
      sheetDocumentId: String(sheetDocumentId || ''),
    });
    return { ok: true };
  },
  async 'assistant.removeUpload'(sheetDocumentId, uploadId) {
    check(sheetDocumentId, String);
    check(uploadId, String);
    const uploads = await removeAssistantConversationUpload(
      sheetDocumentId,
      uploadId,
    );
    return {
      ok: true,
      uploads: uploads.map((item) => serializeAssistantUpload(item, false)),
    };
  },
});
