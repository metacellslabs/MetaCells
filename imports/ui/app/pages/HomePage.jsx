import { useCallback, useEffect, useRef, useState } from 'react';
import { rpc } from '../../../../lib/rpc-client.js';
import { fetchWithAppAuth } from '../../../../lib/auth-client.js';
import { subscribeServerEvents } from '../../../../lib/transport/ws-client.js';
import { Link, useNavigate, useSearchParam } from '../router.jsx';
import {
  buildVirtualFormulaDefinitionMap,
  fetchVirtualFormulasCached,
} from './ui-data-cache.js';
import { fetchSettingsCachedLazy } from './load-ui-data-cache.js';
import { AppPageTemplate } from '../components/AppPageTemplate.jsx';
import { AppPageHeader } from '../components/AppPageHeader.jsx';
import { AccountDropdown } from '../components/AccountDropdown.jsx';
import { MetaCellsLogo } from '../components/MetaCellsLogo.jsx';
import { UniversalSearchBox } from '../components/UniversalSearchBox.jsx';
import { notifyAppError } from '../notifications.js';
import { useAuth } from '../auth.jsx';
import '../../../../client/styles/pages/home.css';
import './settings-page.css';

function BellIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M15 17H5.8a1 1 0 0 1-.8-1.6l1.4-1.9A5 5 0 0 0 7.4 10.5V9a4.6 4.6 0 1 1 9.2 0v1.5a5 5 0 0 0 1 2.99l1.4 1.9a1 1 0 0 1-.8 1.6H15Z" />
      <path d="M10 19a2 2 0 0 0 4 0" />
    </svg>
  );
}

function isHiddenMobileRunSheet(sheet) {
  const name = String((sheet && sheet.name) || '').trim();
  return name.startsWith('Mobile Run:');
}

function isHiddenE2EWorkbook(sheet) {
  const name = String((sheet && sheet.name) || '').trim();
  return /^E2E Workbook\b/i.test(name);
}

function inferAutomationFieldKind(inputType) {
  const normalized = String(inputType || 'string').trim().toLowerCase();
  if (
    normalized.includes('attachment') ||
    normalized.includes('file') ||
    normalized.includes('image') ||
    normalized.includes('pdf')
  ) {
    return 'file';
  }
  if (normalized === 'url' || normalized === 'link') return 'url';
  if (normalized === 'text' || normalized === 'textarea' || normalized === 'markdown') {
    return 'textarea';
  }
  return 'text';
}

function looksLikeCellRef(value) {
  return /^[A-Z]+[0-9]+$/i.test(String(value || '').trim());
}

function looksLikeFilename(value) {
  return /\.[a-z0-9]{2,6}$/i.test(String(value || '').trim());
}

function normalizeAutomationFieldLabel(key, label, kind) {
  const trimmed = String(label || '').trim();
  if (kind === 'file') {
    if (!trimmed || looksLikeCellRef(trimmed) || looksLikeFilename(trimmed)) {
      return 'Upload file';
    }
    return trimmed;
  }
  if (!trimmed || looksLikeCellRef(trimmed)) {
    if (kind === 'url') return 'Link';
    if (String(key || '').trim().toLowerCase().includes('text')) return 'Text';
    return 'Input';
  }
  return trimmed;
}

function buildAutomationInputSchema(packageJson) {
  const pkg = packageJson && typeof packageJson === 'object' ? packageJson : {};
  const definition = pkg.definition && typeof pkg.definition === 'object' ? pkg.definition : {};
  const defaults = definition.defaults && typeof definition.defaults === 'object' ? definition.defaults : {};
  const inputs = Array.isArray(definition.inputs) ? definition.inputs : [];
  const resourceRoles = Array.isArray(definition.resourceRoles) ? definition.resourceRoles : [];
  const runtimeInputCells = Array.isArray(defaults.runtimeInputCells) ? defaults.runtimeInputCells : [];
  const runtimeResourceCells = Array.isArray(defaults.runtimeResourceCells)
    ? defaults.runtimeResourceCells
    : [];
  const resourceCellIds = runtimeResourceCells
    .map((entry) => String((entry && entry.cellId) || '').trim().toUpperCase())
    .filter(Boolean);
  const hasRequiredFileRole = resourceRoles.some((entry) => {
    const required = !(entry && entry.required === false);
    const bindingMode = String((entry && entry.bindingMode) || '').trim().toLowerCase();
    const acceptedMimeTypes = Array.isArray(entry && entry.acceptedMimeTypes)
      ? entry.acceptedMimeTypes
      : [];
    return (
      required &&
      (
        bindingMode.includes('attachment') ||
        bindingMode.includes('file') ||
        acceptedMimeTypes.some((value) => String(value || '').trim())
      )
    );
  });

  const fields = inputs
    .map((entry, index) => {
      const item = entry && typeof entry === 'object' ? entry : {};
      const runtimeInputCellId = String(
        (
          runtimeInputCells[index] &&
          runtimeInputCells[index].cellId
        ) || '',
      )
        .trim()
        .toUpperCase();
      if (runtimeInputCellId && resourceCellIds.includes(runtimeInputCellId)) {
        return null;
      }

      const key = String(item.id || item.name || `input-${index + 1}`).trim() || `input-${index + 1}`;
      const inputType = String(item.type || 'string').trim() || 'string';
      const kind = inferAutomationFieldKind(inputType);
      const label = normalizeAutomationFieldLabel(key, item.name || key, kind);
      const looksCellish = looksLikeCellRef(item.name) || looksLikeCellRef(item.id);
      if (hasRequiredFileRole && kind !== 'file' && looksCellish) {
        return null;
      }
      return {
        key,
        label,
        kind,
        inputType,
        required: item.required !== false,
        placeholder:
          kind === 'file'
            ? 'Choose a file'
            : kind === 'url'
              ? 'https://example.com'
              : String(item.description || '').trim(),
        helpText: String(item.description || '').trim() || `Provide ${inputType}.`,
      };
    })
    .filter(Boolean);

  resourceRoles.forEach((entry) => {
    const item = entry && typeof entry === 'object' ? entry : {};
    const required = !(item.required === false);
    const bindingMode = String(item.bindingMode || '').trim().toLowerCase();
    const acceptedMimeTypes = Array.isArray(item.acceptedMimeTypes) ? item.acceptedMimeTypes : [];
    const looksLikeFileRole =
      bindingMode.includes('attachment') ||
      bindingMode.includes('file') ||
      acceptedMimeTypes.some((value) => String(value || '').trim());
    if (!required || !looksLikeFileRole) return;
    const key = String(item.id || '').trim();
    if (!key || fields.some((field) => field.key === key)) return;
    const mimeHint = acceptedMimeTypes
      .map((value) => String(value || '').trim())
      .filter(Boolean)
      .join(', ');
    fields.push({
      key,
      label: normalizeAutomationFieldLabel('', item.label || item.name || 'File', 'file'),
      kind: 'file',
      inputType: 'file',
      required: true,
      placeholder: 'Choose a file',
      helpText: String(item.description || '').trim() || (mimeHint ? `Choose a file: ${mimeHint}.` : 'Choose a file.'),
    });
  });

  if (fields.some((field) => field.kind === 'file' && field.required)) {
    return fields.filter((field) => {
      if (field.kind === 'file') return true;
      const normalizedKey = String(field.key || '').trim().toLowerCase();
      const normalizedLabel = String(field.label || '').trim().toLowerCase();
      const genericInput =
        (normalizedKey === 'input' || /^input-\d+$/.test(normalizedKey)) &&
        (!normalizedLabel || normalizedLabel === 'input' || normalizedLabel.startsWith('input '));
      return !genericInput;
    });
  }

  return fields;
}

function visibleAutomationInputSchema(automation) {
  const fields = Array.isArray(automation && automation.inputSchema) ? automation.inputSchema : [];
  const hasRequiredFile = fields.some((field) => field && field.kind === 'file' && field.required);
  if (!hasRequiredFile) return fields;
  return fields.filter((field) => {
    if (!field || field.kind === 'file') return true;
    const key = String(field.key || '').trim().toLowerCase();
    const label = String(field.label || '').trim().toLowerCase();
    const placeholder = String(field.placeholder || '').trim().toLowerCase();
    return !(
      (key === 'input' || /^input-\d+$/.test(key)) &&
      (!label || label === 'input') &&
      (!placeholder || placeholder === 'input')
    );
  });
}

function triggerInputFieldsForAutomation(automation) {
  return visibleAutomationInputSchema(automation).filter((field) => field && field.kind !== 'file');
}

function normalizeChannelTriggerInputKey(fields, value) {
  const target = String(value || '').trim();
  const source = Array.isArray(fields) ? fields : [];
  if (!source.length) return '';
  if (target && source.some((field) => String(field.key || '').trim() === target)) {
    return target;
  }
  return String((source[0] && source[0].key) || '').trim();
}

function describeTriggerInputField(automation, inputTargetKey) {
  const fields = triggerInputFieldsForAutomation(automation);
  const matched =
    fields.find((field) => String(field.key || '').trim() === String(inputTargetKey || '').trim()) ||
    null;
  return String((matched && (matched.label || matched.key)) || inputTargetKey || 'Input').trim();
}

function firstAutomationFileField(automation) {
  return visibleAutomationInputSchema(automation).find((field) => field.kind === 'file') || null;
}

function emptyAutomationValues(automation) {
  const next = {};
  visibleAutomationInputSchema(automation).forEach((field) => {
    if (field.kind !== 'file') next[field.key] = '';
  });
  return next;
}

function readFileAsDataUrl(file) {
  if (!file) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.onload = () =>
      resolve({
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        size: file.size || 0,
        dataUrl: String(reader.result || ''),
      });
    reader.readAsDataURL(file);
  });
}

function waitForNextFrame() {
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
}

const MAX_AUTOMATION_FILE_SIZE_BYTES = 8 * 1024 * 1024;
const MAX_AUTOMATION_TOTAL_FILE_SIZE_BYTES = 16 * 1024 * 1024;

const RUN_STARTER_SYSTEMS = [
  {
    title: 'AI Inbox Operator',
    description: 'Classify incoming messages, draft replies, and route follow-ups.',
    meta: '3 operators',
  },
  {
    title: 'Research Workflow',
    description: 'Turn links and notes into claims, sources, and an editable brief.',
    meta: 'Live logic',
  },
  {
    title: 'Lead Qualification System',
    description: 'Score prospects, enrich context, and prepare the next action.',
    meta: 'Remix ready',
  },
  {
    title: 'Content Engine',
    description: 'Generate, review, and adapt posts from one reusable system.',
    meta: 'Fast iteration',
  },
];

function RuntimeSignal({ label = 'Runtime live' }) {
  return (
    <span className="builder-runtime-signal">
      <span className="builder-runtime-dot" aria-hidden="true" />
      {label}
    </span>
  );
}

function BuilderPreviewStrip({ items }) {
  const source = Array.isArray(items) ? items : [];
  if (!source.length) return null;
  return (
    <div className="builder-preview-strip" aria-label="Builder preview systems">
      {source.map((item) => {
        const content = (
          <>
          <div className="builder-preview-graph" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <div className="builder-preview-copy">
            <span className="builder-preview-title">{item.title}</span>
            <span className="builder-preview-description">{item.description}</span>
          </div>
          <span className="builder-preview-meta">{item.meta}</span>
          </>
        );
        return item.href ? (
          <Link key={item.title} className="builder-preview-card" to={item.href}>
            {content}
          </Link>
        ) : (
          <div key={item.title} className="builder-preview-card">
            {content}
          </div>
        );
      })}
    </div>
  );
}

function hasFeaturedTag(item) {
  return (Array.isArray(item && item.tags) ? item.tags : []).some(
    (tag) => String(tag || '').trim().replace(/^#/, '').toLowerCase() === 'featured',
  );
}

function pickRandomItems(items, count) {
  const source = Array.isArray(items) ? items.filter(Boolean) : [];
  return source
    .map((item) => ({ item, sort: Math.random() }))
    .sort((left, right) => left.sort - right.sort)
    .map(({ item }) => item)
    .slice(0, count);
}

function buildHubWorkbookPreviewItems(items) {
  const source = Array.isArray(items) ? items : [];
  const featured = source.filter(hasFeaturedTag);
  const candidates = featured.length >= 3 ? featured : source;
  return pickRandomItems(candidates, 3).map((item) => {
    const title = String((item && item.title) || 'Untitled system').trim();
    const solutionId = String((item && item.id) || '').trim();
    return {
      title,
      description:
        String((item && (item.shortDescription || item.fullDescription)) || '').trim() ||
        'Clone a live builder system from Hub and shape it into your own runtime.',
      meta: '#featured',
      href: solutionId
        ? `/marketplace/workbook/${encodeURIComponent(solutionId)}`
        : '/marketplace',
    };
  });
}

async function encodeAutomationFilesForUpload(selectedFiles, options = {}) {
  const entries = Object.entries(
    selectedFiles && typeof selectedFiles === 'object' ? selectedFiles : {},
  ).filter(([, value]) => !!value);
  const totalBytes = entries.reduce(
    (sum, [, file]) => sum + Number(file && file.size ? file.size : 0),
    0,
  );

  if (totalBytes > MAX_AUTOMATION_TOTAL_FILE_SIZE_BYTES) {
    throw new Error('Selected files are too large. Keep total upload size under 16 MB.');
  }

  const onProgress =
    options && typeof options.onProgress === 'function' ? options.onProgress : null;
  const uploadedFiles = {};

  for (let index = 0; index < entries.length; index += 1) {
    const [key, file] = entries[index];
    const fileSize = Number(file && file.size ? file.size : 0);
    if (fileSize > MAX_AUTOMATION_FILE_SIZE_BYTES) {
      throw new Error(`File "${String(file && file.name ? file.name : key)}" is too large. Keep each file under 8 MB.`);
    }
    if (onProgress) {
      onProgress({
        current: index + 1,
        total: entries.length,
        name: String(file && file.name ? file.name : key),
      });
    }
    uploadedFiles[key] = await readFileAsDataUrl(file);
    await waitForNextFrame();
  }

  return uploadedFiles;
}

function pickLocalFile(options = {}) {
  if (typeof document === 'undefined') return Promise.resolve(null);
  const settings = options && typeof options === 'object' ? options : {};
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    if (settings.accept) input.accept = settings.accept;
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    input.style.top = '-9999px';
    input.addEventListener(
      'change',
      () => {
        const file = input.files && input.files[0] ? input.files[0] : null;
        input.remove();
        resolve(file);
      },
      { once: true },
    );
    document.body.appendChild(input);
    input.click();
  });
}

export function HomePage({ mode = 'run' }) {
  const navigate = useNavigate();
  const auth = useAuth();
  const [triggerAutomationId] = useSearchParam('automation');
  const workspaceTab = mode === 'sandbox' ? 'playground' : 'run';
  const automationTriggerMode = mode === 'trigger';
  useEffect(() => {
    document.body.classList.add('route-home');
    document.body.classList.remove('route-sheet');

    return () => {
      document.body.classList.remove('route-home');
    };
  }, []);

  const [isLoading, setIsLoading] = useState(true);
  const [sheets, setSheets] = useState([]);
  const [automations, setAutomations] = useState([]);
  const [sandboxHubWorkbooks, setSandboxHubWorkbooks] = useState([]);
  const [isLoadingSandboxHubWorkbooks, setIsLoadingSandboxHubWorkbooks] = useState(false);
  const [isLoadingAutomations, setIsLoadingAutomations] = useState(true);
  const [hubAutomationResults, setHubAutomationResults] = useState([]);
  const [isLoadingHubAutomations, setIsLoadingHubAutomations] = useState(false);
  const [installingHubAutomationId, setInstallingHubAutomationId] = useState('');
  const [sheetQuery, setSheetQuery] = useState('');
  const [automationQuery, setAutomationQuery] = useState('');
  const [selectedAutomationId, setSelectedAutomationId] = useState('');
  const [automationFormValues, setAutomationFormValues] = useState({});
  const [selectedAutomationFiles, setSelectedAutomationFiles] = useState({});
  const [isSubmittingAutomation, setIsSubmittingAutomation] = useState(false);
  const [automationSubmitPhase, setAutomationSubmitPhase] = useState('');
  const [automationRunError, setAutomationRunError] = useState('');
  const [automationRunResult, setAutomationRunResult] = useState(null);
  const [configuredChannels, setConfiguredChannels] = useState([]);
  const [automationTriggers, setAutomationTriggers] = useState([]);
  const [isLoadingAutomationTriggers, setIsLoadingAutomationTriggers] = useState(true);
  const [selectedTriggerChannelId, setSelectedTriggerChannelId] = useState('');
  const [selectedTriggerInputKey, setSelectedTriggerInputKey] = useState('');
  const [isSavingAutomationTrigger, setIsSavingAutomationTrigger] = useState(false);
  const [automationTriggerError, setAutomationTriggerError] = useState('');
  const removedSheetIdsRef = useRef(new Set());
  const automationPollTimerRef = useRef(null);
  const automationComposerRef = useRef(null);
  const loadSheets = useCallback(() => {
    rpc('sheets.list')
      .then((data) => {
        const removedSheetIds = removedSheetIdsRef.current;
        const nextSheets = Array.isArray(data) ? data : [];
        setSheets(
          nextSheets.filter(
            (sheet) =>
              !removedSheetIds.has(String((sheet && sheet._id) || '')) &&
              !isHiddenMobileRunSheet(sheet) &&
              !isHiddenE2EWorkbook(sheet),
          ),
        );
        setIsLoading(false);
      })
      .catch((err) => {
        console.error('Failed to load sheets', err);
        setIsLoading(false);
      });
  }, []);
  useEffect(() => {
    loadSheets();
  }, [loadSheets]);

  const loadAutomations = useCallback(() => {
    setIsLoadingAutomations(true);
    fetchVirtualFormulasCached()
      .then((bundle) => {
        const definitionById = buildVirtualFormulaDefinitionMap(bundle && bundle.definitions);
        const nextAutomations = (Array.isArray(bundle && bundle.installations) ? bundle.installations : [])
          .filter((installation) => installation && installation.active !== false)
          .map((installation) => {
            const definitionId = String((installation && installation.definitionId) || '').trim();
            const record = definitionById[definitionId] || {};
            const definition =
              record && record.definition && typeof record.definition === 'object'
                ? record.definition
                : {};
            const manifest =
              record && record.manifest && typeof record.manifest === 'object'
                ? record.manifest
                : {};
            const packageJson =
              record && record.package && typeof record.package === 'object'
                ? record.package
                : record;
            return {
              installationId: String((installation && installation._id) || '').trim(),
              definitionId,
              title:
                String(definition.name || manifest.title || definitionId || 'Workflow').trim() ||
                'Workflow',
              description: String(definition.description || manifest.description || '').trim(),
              inputSchema: buildAutomationInputSchema(packageJson),
            };
          })
          .filter((item) => item.installationId);
        setAutomations(nextAutomations);
        setIsLoadingAutomations(false);
      })
      .catch((error) => {
        console.error('Failed to load automations', error);
        setIsLoadingAutomations(false);
      });
  }, []);

  useEffect(() => {
    loadAutomations();
  }, [loadAutomations]);

  useEffect(() => {
    if (workspaceTab !== 'playground') return undefined;
    let cancelled = false;
    setIsLoadingSandboxHubWorkbooks(true);
    rpc('hub.listMarketplaceWorkbooks', '')
      .then((items) => {
        if (cancelled) return;
        setSandboxHubWorkbooks(buildHubWorkbookPreviewItems(items));
        setIsLoadingSandboxHubWorkbooks(false);
      })
      .catch((error) => {
        if (cancelled) return;
        console.error('Failed to load featured Hub systems for sandbox', error);
        setSandboxHubWorkbooks([]);
        setIsLoadingSandboxHubWorkbooks(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceTab]);

  useEffect(() => {
    fetchSettingsCachedLazy()
      .then((settings) => {
        const channels = Array.isArray(settings && settings.communicationChannels)
          ? settings.communicationChannels
          : [];
        setConfiguredChannels(
          channels.filter(
            (channel) =>
              channel &&
              channel.enabled !== false &&
              String(channel.label || '').trim(),
          ),
        );
      })
      .catch((error) => {
        console.error('Failed to load configured channels', error);
        setConfiguredChannels([]);
      });
  }, []);

  const loadAutomationTriggers = useCallback(() => {
    setIsLoadingAutomationTriggers(true);
    rpc('automationTriggers.list')
      .then((items) => {
        setAutomationTriggers(Array.isArray(items) ? items : []);
        setIsLoadingAutomationTriggers(false);
      })
      .catch((error) => {
        console.error('Failed to load automation triggers', error);
        setAutomationTriggers([]);
        setIsLoadingAutomationTriggers(false);
      });
  }, []);

  useEffect(() => {
    loadAutomationTriggers();
  }, [loadAutomationTriggers]);

  useEffect(() => {
    const query = String(automationQuery || '').trim();
    if (!query) {
      setHubAutomationResults([]);
      setIsLoadingHubAutomations(false);
      return undefined;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      setIsLoadingHubAutomations(true);
      rpc('hub.listMarketplaceVirtualFormulas', query)
        .then((items) => {
          if (cancelled) return;
          setHubAutomationResults(Array.isArray(items) ? items : []);
          setIsLoadingHubAutomations(false);
        })
        .catch((error) => {
          if (cancelled) return;
          console.error('Failed to load hub automations', error);
          setHubAutomationResults([]);
          setIsLoadingHubAutomations(false);
        });
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [automationQuery]);

  useEffect(() => () => {
    if (automationPollTimerRef.current) {
      window.clearTimeout(automationPollTimerRef.current);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeServerEvents((message) => {
      const event =
        message &&
        message.type === 'server.event' &&
        message.event &&
        typeof message.event === 'object'
          ? message.event
          : null;
      if (!event) return;
      if (String(event.scope || '') === 'automation-triggers') {
        const type = String(event.type || '');
        const payload =
          event.payload && typeof event.payload === 'object' ? event.payload : {};
        if (type === 'automation-triggers.updated' && payload.trigger) {
          setAutomationTriggers((current) => {
            const source = Array.isArray(current) ? current : [];
            const nextTrigger = payload.trigger;
            const nextId = String((nextTrigger && nextTrigger._id) || '').trim();
            if (!nextId) return source;
            const existingIndex = source.findIndex(
              (item) => String((item && item._id) || '').trim() === nextId,
            );
            if (existingIndex === -1) return [nextTrigger, ...source];
            return source.map((item, index) => (index === existingIndex ? nextTrigger : item));
          });
        }
        if (type === 'automation-triggers.removed') {
          const triggerId = String(payload.triggerId || '').trim();
          if (!triggerId) return;
          setAutomationTriggers((current) =>
            (Array.isArray(current) ? current : []).filter(
              (item) => String((item && item._id) || '').trim() !== triggerId,
            ),
          );
        }
        return;
      }
      if (String(event.scope || '') !== 'sheets') return;

      const type = String(event.type || '');
      const payload =
        event.payload && typeof event.payload === 'object' ? event.payload : {};
      const sheetId = String(event.sheetId || payload.sheetId || '');
      if (!sheetId) return;

      if (type === 'sheets.removed') {
        removedSheetIdsRef.current.add(sheetId);
        setSheets((current) =>
          (Array.isArray(current) ? current : []).filter(
            (sheet) => String((sheet && sheet._id) || '') !== sheetId,
          ),
        );
        return;
      }

      if (type === 'sheets.renamed') {
        setSheets((current) =>
          (Array.isArray(current) ? current : []).map((sheet) =>
            String((sheet && sheet._id) || '') !== sheetId
              ? sheet
              : {
                  ...sheet,
                  name: String(payload.name || (sheet && sheet.name) || ''),
                  updatedAt: payload.updatedAt || (sheet && sheet.updatedAt) || null,
                },
          ),
        );
        return;
      }

      if (type === 'sheets.created') {
        if (isHiddenMobileRunSheet(payload) || isHiddenE2EWorkbook(payload)) return;
        removedSheetIdsRef.current.delete(sheetId);
        setSheets((current) => {
          const source = Array.isArray(current) ? current : [];
          if (
            source.some((sheet) => String((sheet && sheet._id) || '') === sheetId)
          ) {
            return source;
          }
          return [
            {
              _id: sheetId,
              name: String(payload.name || 'Untitled'),
              createdAt: payload.createdAt || null,
              updatedAt: payload.updatedAt || payload.createdAt || null,
            },
            ...source,
          ];
        });
      }
    });
    return unsubscribe;
  }, []);

  const [isCreating, setIsCreating] = useState(false);
  const [deletingSheetId, setDeletingSheetId] = useState('');
  const [deleteSheetDialog, setDeleteSheetDialog] = useState(null);

  const handleCreateSheet = () => {
    if (isCreating) return;
    setIsCreating(true);

    rpc('sheets.create')
      .then((sheetId) => {
        setIsCreating(false);
        const normalizedSheetId = String(sheetId || '').trim();
        if (!normalizedSheetId) {
          loadSheets();
          return;
        }
        const targetPath = `/metacell/${encodeURIComponent(normalizedSheetId)}`;
        navigate(targetPath);
        window.setTimeout(() => {
          if (window.location.pathname !== targetPath) {
            window.location.assign(targetPath);
          }
        }, 100);
      })
      .catch((error) => {
        setIsCreating(false);
        notifyAppError(error.reason || error.message || 'Failed to create metacell');
      });
  };

  const handleDeleteSheet = (sheetId, sheetName) => {
    if (deletingSheetId) return;
    setDeleteSheetDialog({
      sheetId: String(sheetId || ''),
      sheetName: String(sheetName || ''),
    });
  };

  const confirmDeleteSheet = () => {
    if (!deleteSheetDialog || deletingSheetId) return;
    const sheetId = deleteSheetDialog.sheetId;
    setDeletingSheetId(sheetId);
    setDeleteSheetDialog(null);
    removedSheetIdsRef.current.add(sheetId);
    setSheets((current) =>
      (Array.isArray(current) ? current : []).filter(
        (sheet) => String((sheet && sheet._id) || '') !== sheetId,
      ),
    );
    rpc('sheets.remove', sheetId)
      .then(() => setDeletingSheetId(''))
      .catch((error) => {
        removedSheetIdsRef.current.delete(sheetId);
        loadSheets();
        setDeletingSheetId('');
        notifyAppError(error.reason || error.message || 'Failed to delete metacell');
      });
  };

  const selectedAutomation =
    automations.find((item) => item.installationId === selectedAutomationId) || null;
  const selectedAutomationTriggerFields = triggerInputFieldsForAutomation(selectedAutomation);
  const selectedAutomationTriggerCount = selectedAutomation
    ? automationTriggers.filter(
        (trigger) =>
          String((trigger && trigger.installationId) || '').trim() ===
          String(selectedAutomation.installationId || '').trim(),
      ).length
    : 0;
  const visibleSheets = sheets.filter((sheet) =>
    String((sheet && sheet.name) || '')
      .toLowerCase()
      .includes(String(sheetQuery || '').trim().toLowerCase()),
  );
  const visibleAutomations = automations.filter((item) =>
    String(item.title || '').toLowerCase().includes(String(automationQuery || '').trim().toLowerCase()),
  );
  const visibleHubAutomations = hubAutomationResults.filter((item) => {
    const title = String((item && item.title) || '').trim().toUpperCase();
    if (!title) return false;
    return !automations.some(
      (automation) => String(automation.title || '').trim().toUpperCase() === title,
    );
  });
  const canRunSelectedAutomation =
    !!selectedAutomation &&
    visibleAutomationInputSchema(selectedAutomation).every((field) => {
      if (!field.required) return true;
      if (field.kind === 'file') return !!selectedAutomationFiles[field.key];
      return String(automationFormValues[field.key] || '').trim().length > 0;
    });

  const resetAutomationComposer = useCallback((automation) => {
    setSelectedAutomationId(String((automation && automation.installationId) || ''));
    setAutomationFormValues(automation ? emptyAutomationValues(automation) : {});
    setSelectedAutomationFiles({});
    setAutomationRunError('');
    setAutomationRunResult(null);
    setAutomationTriggerError('');
  }, []);

  useEffect(() => {
    if (!automationTriggerMode) return;
    const targetId = String(triggerAutomationId || '').trim();
    const automation =
      automations.find((item) => String(item.installationId || '').trim() === targetId) ||
      null;
    if (!targetId || !automation) {
      setSelectedAutomationId('');
      return;
    }
    resetAutomationComposer(automation);
    setSelectedTriggerInputKey(
      normalizeChannelTriggerInputKey(
        triggerInputFieldsForAutomation(automation),
        '',
      ),
    );
  }, [
    automationTriggerMode,
    automations,
    resetAutomationComposer,
    triggerAutomationId,
  ]);

  const focusAutomationComposer = useCallback(() => {
    if (typeof window === 'undefined') return;
    window.requestAnimationFrame(() => {
      const composer = automationComposerRef.current;
      if (!composer) return;
      if (typeof composer.scrollIntoView === 'function') {
        composer.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      const focusTarget = composer.querySelector(
        'textarea, input:not([type="file"]), button[type="submit"]',
      );
      if (focusTarget && typeof focusTarget.focus === 'function') {
        focusTarget.focus();
      }
    });
  }, []);

  const pollAutomationRun = useCallback((runId) => {
    if (!runId) return;
    if (automationPollTimerRef.current) {
      window.clearTimeout(automationPollTimerRef.current);
    }
    automationPollTimerRef.current = window.setTimeout(async () => {
      try {
        const response = await fetchWithAppAuth(`/api/mobile/automations/runs/${encodeURIComponent(runId)}`);
        const payload = await response.json();
        if (!response.ok) {
          throw new Error(String(payload && payload.error ? payload.error : 'Failed to fetch run status'));
        }
        if (String(payload.status || '').toLowerCase() === 'completed') {
          setAutomationRunResult(payload);
          setAutomationSubmitPhase('');
          setIsSubmittingAutomation(false);
          return;
        }
        if (String(payload.status || '').toLowerCase() === 'failed') {
          setAutomationRunError(String(payload.error || payload.statusText || 'Workflow failed'));
          setAutomationRunResult(payload);
          setAutomationSubmitPhase('');
          setIsSubmittingAutomation(false);
          return;
        }
        setAutomationRunResult(payload);
        setAutomationSubmitPhase('Workflow runtime is active...');
        pollAutomationRun(runId);
      } catch (error) {
        setAutomationRunError(String(error && error.message ? error.message : error));
        setAutomationSubmitPhase('');
        setIsSubmittingAutomation(false);
      }
    }, 1200);
  }, []);

  const startAutomationRun = useCallback(async ({
    automation,
    formValues,
    files,
  }) => {
    if (!automation || isSubmittingAutomation) return;
    setIsSubmittingAutomation(true);
    setAutomationSubmitPhase('');
    setAutomationRunError('');
    setAutomationRunResult(null);
    try {
      const uploadedFiles = await encodeAutomationFilesForUpload(files, {
        onProgress: ({ current, total, name }) => {
          setAutomationSubmitPhase(
            `Preparing file ${current}/${total}: ${name}`,
          );
        },
      });
      setAutomationSubmitPhase('Starting workflow runtime...');
      const response = await fetchWithAppAuth('/api/automations/installed/run', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          installationId: automation.installationId,
          automationTitle: automation.title,
          inputs: formValues,
          files: uploadedFiles,
          source: 'web-home-page',
        }),
      });
      const payload = await response.json();
      if (!response.ok) {
        throw new Error(String(payload && payload.error ? payload.error : 'Failed to start workflow'));
      }
      setAutomationRunResult(payload);
      if (String(payload.status || '').toLowerCase() === 'completed') {
        setAutomationSubmitPhase('');
        setIsSubmittingAutomation(false);
        return;
      }
      if (String(payload.status || '').toLowerCase() === 'failed') {
        setAutomationRunError(String(payload.error || payload.statusText || 'Workflow failed'));
        setAutomationSubmitPhase('');
        setIsSubmittingAutomation(false);
        return;
      }
      setAutomationSubmitPhase('Workflow runtime is active...');
      pollAutomationRun(String(payload.runId || ''));
    } catch (error) {
      setAutomationRunError(String(error && error.message ? error.message : error));
      setAutomationSubmitPhase('');
      setIsSubmittingAutomation(false);
    }
  }, [
    isSubmittingAutomation,
    pollAutomationRun,
  ]);

  const submitAutomationRun = useCallback(async (event) => {
    event.preventDefault();
    if (!selectedAutomation || isSubmittingAutomation) return;
    await startAutomationRun({
      automation: selectedAutomation,
      formValues: automationFormValues,
      files: selectedAutomationFiles,
    });
  }, [
    automationFormValues,
    isSubmittingAutomation,
    selectedAutomation,
    selectedAutomationFiles,
    startAutomationRun,
  ]);

  const handleRunAutomationClick = useCallback((automation) => {
    if (!automation || isSubmittingAutomation) return;
    const fields = visibleAutomationInputSchema(automation);
    resetAutomationComposer(automation);
    if (!fields.length) {
      startAutomationRun({
        automation,
        formValues: emptyAutomationValues(automation),
        files: {},
      });
      return;
    }
    focusAutomationComposer();
  }, [
    focusAutomationComposer,
    isSubmittingAutomation,
    resetAutomationComposer,
    startAutomationRun,
  ]);

  const handleConfigureAutomationTrigger = useCallback((automation) => {
    if (!automation) return;
    const installationId = String(automation.installationId || '').trim();
    navigate(
      `/run/trigger${installationId ? `?automation=${encodeURIComponent(installationId)}` : ''}`,
    );
  }, [navigate]);

  const pickAutomationFile = useCallback(async (automation) => {
    const fileField = firstAutomationFileField(automation);
    if (!fileField) {
      handleRunAutomationClick(automation);
      return;
    }
    const file = await pickLocalFile();
    if (!file) return;
    setSelectedAutomationId(String(automation.installationId || ''));
    setAutomationFormValues(emptyAutomationValues(automation));
    setSelectedAutomationFiles({ [fileField.key]: file });
    setAutomationRunError('');
    setAutomationRunResult(null);
    setAutomationTriggerError('');
    focusAutomationComposer();
  }, [focusAutomationComposer, handleRunAutomationClick]);

  useEffect(() => {
    if (!selectedAutomation) {
      setSelectedTriggerInputKey('');
      return;
    }
    setSelectedTriggerInputKey((current) =>
      normalizeChannelTriggerInputKey(
        triggerInputFieldsForAutomation(selectedAutomation),
        current,
      ),
    );
  }, [selectedAutomation]);

  useEffect(() => {
    setSelectedTriggerChannelId((current) => {
      const source = Array.isArray(configuredChannels) ? configuredChannels : [];
      if (
        current &&
        source.some((channel) => String((channel && channel.id) || '').trim() === current)
      ) {
        return current;
      }
      return String((source[0] && source[0].id) || '').trim();
    });
  }, [configuredChannels]);

  const handleSaveAutomationTrigger = useCallback(async () => {
    if (!selectedAutomation || isSavingAutomationTrigger) return;
    const inputKey = normalizeChannelTriggerInputKey(
      triggerInputFieldsForAutomation(selectedAutomation),
      selectedTriggerInputKey,
    );
    if (!selectedTriggerChannelId) {
      setAutomationTriggerError('Select a channel first.');
      return;
    }
    if (!inputKey) {
      setAutomationTriggerError('This workflow needs a text input before it can listen to a channel event.');
      return;
    }
    setIsSavingAutomationTrigger(true);
    setAutomationTriggerError('');
    try {
      await rpc('automationTriggers.upsert', {
        installationId: selectedAutomation.installationId,
        channelId: selectedTriggerChannelId,
        eventType: 'message.new',
        inputTargetKey: inputKey,
        inputPayloadType: 'message',
        active: true,
      });
    } catch (error) {
      setAutomationTriggerError(
        String(error && (error.reason || error.message) ? error.reason || error.message : error),
      );
    } finally {
      setIsSavingAutomationTrigger(false);
    }
  }, [
    isSavingAutomationTrigger,
    selectedAutomation,
    selectedTriggerChannelId,
    selectedTriggerInputKey,
  ]);

  const handleRemoveAutomationTrigger = useCallback(async (triggerId) => {
    const normalizedTriggerId = String(triggerId || '').trim();
    if (!normalizedTriggerId) return;
    try {
      await rpc('automationTriggers.remove', normalizedTriggerId);
    } catch (error) {
      notifyAppError(error.reason || error.message || 'Failed to remove live operator');
    }
  }, []);

  const handleInstallHubAutomation = useCallback((item) => {
    const solutionId = String((item && item.id) || '').trim();
    if (!solutionId || installingHubAutomationId) return;
    setInstallingHubAutomationId(solutionId);
    rpc('hub.importMarketplaceVirtualFormula', {
      solution: {
        id: solutionId,
        slug: String((item && item.slug) || '').trim(),
        title: String((item && item.title) || '').trim(),
      },
    })
      .then(() => loadAutomations())
      .then(() => {
        setInstallingHubAutomationId('');
      })
      .catch((error) => {
        setInstallingHubAutomationId('');
        notifyAppError(error.reason || error.message || 'Failed to clone workflow from Builder Hub');
      });
  }, [installingHubAutomationId, loadAutomations]);

  const automationTriggerContent = (
    <div className="automation-trigger-page">
      <div className="automation-trigger-page-head">
        <Link className="home-secondary-link automation-trigger-back" to="/run">
          Back
        </Link>
      </div>
      {selectedAutomation ? (
        <div className="automation-composer-card automation-trigger-card">
          <div className="automation-composer-head">
            <div>
              <h3>{selectedAutomation.title}</h3>
              <div className="automation-trigger-description">
                On new message, start this workflow and write the message into{' '}
                <strong>
                  {describeTriggerInputField(
                    selectedAutomation,
                    selectedTriggerInputKey,
                  ) || 'Input'}
                </strong>
                .
              </div>
            </div>
          </div>

          <div className="automation-fields">
            <label className="automation-field">
              <span className="automation-field-label">Channel</span>
              <select
                className="settings-input automation-trigger-control"
                value={selectedTriggerChannelId}
                onChange={(event) => setSelectedTriggerChannelId(event.currentTarget.value)}
              >
                {(Array.isArray(configuredChannels) ? configuredChannels : []).map((channel) => (
                  <option
                    key={String((channel && channel.id) || '').trim()}
                    value={String((channel && channel.id) || '').trim()}
                  >
                    {String((channel && channel.label) || '').trim()}
                  </option>
                ))}
              </select>
            </label>

            <label className="automation-field">
              <span className="automation-field-label">Event</span>
              <input
                className="settings-input automation-trigger-control"
                type="text"
                value="New message"
                readOnly
              />
            </label>

            <label className="automation-field">
              <span className="automation-field-label">Workflow input</span>
              <select
                className="settings-input automation-trigger-control"
                value={selectedTriggerInputKey}
                onChange={(event) => setSelectedTriggerInputKey(event.currentTarget.value)}
              >
                {selectedAutomationTriggerFields.map((field) => (
                  <option key={field.key} value={field.key}>
                    {field.label || field.key}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {!configuredChannels.length ? (
            <div className="home-empty-note">Connect a channel first.</div>
          ) : null}

          {!selectedAutomationTriggerFields.length ? (
            <div className="home-empty-note">
              This workflow does not expose a text input for channel messages.
            </div>
          ) : null}

          {automationTriggerError ? (
            <div className="automation-run-error">{automationTriggerError}</div>
          ) : null}

          <div className="automation-composer-actions">
            <button
              type="button"
              className="home-create-button automation-run-button"
              onClick={handleSaveAutomationTrigger}
              disabled={
                isSavingAutomationTrigger ||
                !configuredChannels.length ||
                !selectedAutomationTriggerFields.length
              }
            >
              {isSavingAutomationTrigger ? 'Saving...' : 'Save trigger'}
            </button>
          </div>

          <div className="automation-trigger-list">
            <div className="automation-trigger-list-head">
              <span>Saved triggers</span>
              {selectedAutomationTriggerCount ? (
                <span className="settings-item-chip">
                  {selectedAutomationTriggerCount}
                </span>
              ) : null}
            </div>
            {isLoadingAutomationTriggers ? (
              <div className="home-empty-note">Loading triggers...</div>
            ) : null}
            {!isLoadingAutomationTriggers && !selectedAutomationTriggerCount ? (
              <div className="home-empty-note">No live operators attached to this workflow yet.</div>
            ) : null}
            {!isLoadingAutomationTriggers &&
            automationTriggers.filter(
              (trigger) =>
                String((trigger && trigger.installationId) || '').trim() ===
                String(selectedAutomation.installationId || '').trim(),
            ).length ? (
              <div className="automation-list">
                {automationTriggers
                  .filter(
                    (trigger) =>
                      String((trigger && trigger.installationId) || '').trim() ===
                      String(selectedAutomation.installationId || '').trim(),
                  )
                  .map((trigger) => (
                    <div key={trigger._id} className="automation-list-row">
                      <div className="automation-list-main">
                        <span className="automation-list-title">
                          {String(trigger.channelLabel || '').trim() || 'Channel'}
                        </span>
                        <span className="automation-trigger-meta">
                          New message {'->'} {describeTriggerInputField(selectedAutomation, trigger.inputTargetKey)}
                        </span>
                      </div>
                      <div className="automation-list-actions">
                        <button
                          type="button"
                          className="home-secondary-button automation-inline-button"
                          onClick={() => handleRemoveAutomationTrigger(trigger._id)}
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="home-empty-card">
          <p className="home-empty">
            {isLoadingAutomations ? 'Loading workflows...' : 'Select a workflow system from Runtime to attach an operator.'}
          </p>
        </div>
      )}
    </div>
  );

  return (
    <>
      <AppPageTemplate
        className="home-page home-page--dashboard"
        headerClassName="home-card home-dashboard-header app-page-shell-header"
        bodyClassName="home-card app-page-shell-body home-workspace-card home-workspace-card--single-column"
        sidebarClassName="home-layout-sidebar--hidden"
        contentClassName={`app-page-shell-content${workspaceTab === 'playground' ? ' home-workspace-main' : ''}`}
        header={
          <AppPageHeader
            showLogo={false}
            showAccountMenu={false}
            top={
              <div className="home-dashboard-topbar">
                <Link className="app-page-header__brand home-dashboard-brand" to="/" aria-label="Go to home">
                  <MetaCellsLogo className="app-page-header__logo" decorative />
                </Link>
                <div className="home-dashboard-controls">
                  <div className="home-dashboard-nav">
                    <div className="home-workspace-tabs" role="tablist" aria-label="Builder workspace views">
                      <Link
                        to="/run"
                        role="tab"
                        aria-selected={workspaceTab === 'run'}
                        className={`home-workspace-tab home-workspace-tab--run${workspaceTab === 'run' ? ' active' : ''}`}
                      >
                        Runtime
                      </Link>
                    </div>
                  </div>
                  <div className="home-dashboard-actions">
                    <Link
                      className="home-secondary-button"
                      to="/marketplace"
                      reloadDocument={true}
                      title="Explore reusable workflow systems"
                    >
                      Explore
                    </Link>
                    <Link
                      className="home-dashboard-approval-icon"
                      to="/actions"
                      aria-label="Open approvals"
                      title="Review pending confirmation requests"
                    >
                      <BellIcon />
                    </Link>
                    {auth.enabled !== true ? (
                      <Link
                        className="home-secondary-button"
                        to="/settings"
                        title="Open settings"
                      >
                        Settings
                      </Link>
                    ) : null}
                    <AccountDropdown />
                  </div>
                </div>
              </div>
            }
            title={
              automationTriggerMode
                ? 'Live Operator'
                : workspaceTab === 'playground'
                  ? 'Workflow Lab'
                  : 'Build Operational AI Systems'
            }
            subtitle={
              automationTriggerMode
                ? selectedAutomation
                  ? selectedAutomation.title
                  : 'Attach channel events to reusable workflow logic.'
                : workspaceTab === 'playground'
                  ? 'Prototype visual workflows, prompts, tools, and reusable logic before they become systems.'
                  : 'Compose workflows, prompts, tools, and operators into living AI systems.'
            }
          />
        }
        sidebar={null}
        content={
          automationTriggerMode ? (
            automationTriggerContent
          ) : workspaceTab === 'playground' ? (
            <>
              <div className="builder-runtime-panel builder-runtime-panel--sandbox">
                <div>
                  <RuntimeSignal label="Experimental runtime" />
                  <h2>Try ideas instantly</h2>
                  <p>
                    Use the lab as a fast canvas for workflow prototypes, operator sketches,
                    and reusable AI logic.
                  </p>
                </div>
                {isLoadingSandboxHubWorkbooks ? (
                  <div className="home-empty-note">Loading featured systems from Hub...</div>
                ) : (
                  <BuilderPreviewStrip items={sandboxHubWorkbooks} />
                )}
              </div>
              <div className="home-list-toolbar">
                <UniversalSearchBox
                  className="home-search-box"
                  label=""
                  value={sheetQuery}
                  onChange={setSheetQuery}
                  onAction={() => setSheetQuery((current) => String(current || '').trim())}
                  actionLabel="Search"
                  placeholder="Search experiments, systems, operators..."
                  countText={!isLoading ? `${visibleSheets.length} experiments` : ''}
                />
                <button
                  type="button"
                  className="home-create-button home-list-toolbar-action"
                  onClick={handleCreateSheet}
                  disabled={isCreating}
                >
                  {isCreating ? 'Building...' : 'Build System'}
                </button>
              </div>
              <div className="home-panel-scroll-area">
                {isLoading ? (
                  <div className="home-loading-card" aria-live="polite">
                    <div className="home-loading-header">Warming the lab runtime...</div>
                    <div className="home-loading-list" aria-hidden="true">
                      {Array.from({ length: 5 }).map((_, index) => (
                        <div key={`sheet-loading-${index + 1}`} className="home-loading-row">
                          <span className="home-loading-bar home-loading-bar-title" />
                          <span className="home-loading-bar home-loading-bar-action" />
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {!isLoading && !sheets.length ? (
                  <div className="home-empty-card builder-empty-state">
                    <RuntimeSignal label="Builder preview" />
                    <p className="home-empty">Start with a blank system or remix a starter.</p>
                    <p className="home-empty-note">
                      Experimental systems. Rough edges. Fast iteration.
                    </p>
                    {isLoadingSandboxHubWorkbooks ? (
                      <div className="home-empty-note">Loading featured systems from Hub...</div>
                    ) : (
                      <BuilderPreviewStrip items={sandboxHubWorkbooks} />
                    )}
                  </div>
                ) : null}

                {!isLoading && sheets.length && !visibleSheets.length ? (
                  <div className="home-empty-card builder-empty-state">
                    <p className="home-empty">No matching experiments yet.</p>
                    <p className="home-empty-note">
                      Try a broader idea, or build a new system from this search.
                    </p>
                  </div>
                ) : null}

                {!isLoading && visibleSheets.length ? (
                  <div className="sheet-list">
                    {visibleSheets.map((sheet) => (
                      <div key={sheet._id} className="sheet-list-item">
                        <Link className="sheet-list-link" to={`/metacell/${sheet._id}`}>
                          <div className="sheet-list-copy">
                            <span className="sheet-list-name">{sheet.name}</span>
                            <span className="builder-row-meta">Experiment canvas</span>
                          </div>
                        </Link>
                        <button
                          type="button"
                          className="home-secondary-button automation-inline-button sheet-list-delete"
                          onClick={() => handleDeleteSheet(sheet._id, sheet.name)}
                          disabled={deletingSheetId === sheet._id}
                          aria-label={`Delete ${sheet.name}`}
                        >
                          {deletingSheetId === sheet._id ? 'Deleting...' : 'Delete'}
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            </>
          ) : (
            <div className="automation-home-layout automation-home-layout--list-only">
              <div className="automation-home-list">
                <div className="builder-runtime-panel">
                  <div>
                    <RuntimeSignal label="Workflow runtime" />
                    <h2>Systems you can run, remix, and evolve</h2>
                    <p>
                      Build systems instead of stitching tools together. Each workflow can
                      become a reusable operator for real work.
                    </p>
                  </div>
                  <div className="builder-runtime-metrics" aria-label="Runtime signals">
                    <span>{automations.length} active systems</span>
                    <span>{automationTriggers.length} live operators</span>
                    <span>Builder preview</span>
                  </div>
                </div>
                <div className="home-list-toolbar">
                  <UniversalSearchBox
                    className="home-search-box"
                    label=""
                    value={automationQuery}
                    onChange={setAutomationQuery}
                    onAction={() => setAutomationQuery((current) => String(current || '').trim())}
                    actionLabel="Search"
                    placeholder="What do you want to build?"
                    countText=""
                  />
                </div>
                <div className="automation-home-list-scroll">
                  {!isLoadingAutomations && !automations.length ? (
                    <div className="home-empty-card builder-empty-state">
                      <RuntimeSignal label="Builder preview" />
                      <p className="home-empty">Your first workflow system can start anywhere.</p>
                      <p className="home-empty-note">
                        Clone a starter, sketch an operator, or build reusable logic from a
                        messy task you do every week.
                      </p>
                      <BuilderPreviewStrip items={RUN_STARTER_SYSTEMS} />
                      <Link className="home-create-button builder-empty-action" to="/marketplace">
                        <span>Explore systems to remix</span>
                        <span className="builder-empty-action-icon" aria-hidden="true">→</span>
                      </Link>
                    </div>
                  ) : null}

                  {!isLoadingAutomations && automations.length && !visibleAutomations.length ? (
                    <div className="home-empty-card builder-empty-state">
                      <p className="home-empty">No local systems match yet.</p>
                      <p className="home-empty-note">
                        Search Builder Hub below or open Explore to clone a system into this runtime.
                      </p>
                    </div>
                  ) : null}

                  {!isLoadingAutomations && visibleAutomations.length ? (
                    <div className="automation-list">
                      {visibleAutomations.slice(0, 12).map((automation) => (
                        <div key={automation.installationId} className="automation-list-row">
                          <div className="automation-list-main">
                            <div className="builder-row-title-line">
                              <RuntimeSignal label="Ready" />
                              <span className="automation-list-title">{automation.title}</span>
                            </div>
                            <div className="automation-list-chips">
                              {firstAutomationFileField(automation) ? (
                                <span className="settings-item-chip">File operator</span>
                              ) : visibleAutomationInputSchema(automation).length ? (
                                <span className="settings-item-chip">Prompt input</span>
                              ) : null}
                              {automationTriggers.some(
                                (trigger) =>
                                  String((trigger && trigger.installationId) || '').trim() ===
                                  String(automation.installationId || '').trim(),
                              ) ? (
                                <span className="settings-item-chip">Live operator</span>
                              ) : null}
                              <span className="settings-item-chip">Reusable logic</span>
                            </div>
                          </div>
                          <div className="automation-list-actions">
                            <button
                              type="button"
                              className="home-secondary-button automation-inline-button automation-trigger-button"
                              onClick={() => handleConfigureAutomationTrigger(automation)}
                            >
                              Operator
                            </button>
                            <button
                              type="button"
                              className="home-secondary-button automation-inline-button automation-run-list-button"
                              onClick={() =>
                                firstAutomationFileField(automation)
                                  ? pickAutomationFile(automation)
                                  : handleRunAutomationClick(automation)
                              }
                            >
                              Start
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {String(automationQuery || '').trim() ? (
                    <div className="automation-hub-results">
                      <div className="automation-hub-results-head">
                        <span>Builder Hub matches</span>
                        <Link className="home-secondary-link" to="/marketplace">
                          Explore more systems
                        </Link>
                      </div>
                      {isLoadingHubAutomations ? (
                        <div className="home-empty-note">Searching the workflow ecosystem...</div>
                      ) : null}
                      {!isLoadingHubAutomations && !visibleHubAutomations.length ? (
                        <div className="home-empty-note">No matching systems yet. Try a broader builder intent.</div>
                      ) : null}
                      {!isLoadingHubAutomations && visibleHubAutomations.length ? (
                        <div className="automation-list">
                          {visibleHubAutomations.slice(0, 8).map((automation) => (
                            <div
                              key={String((automation && automation.id) || (automation && automation.slug) || '')}
                              className="automation-list-row automation-list-row-hub"
                            >
                              <div className="automation-list-main">
                                <div className="builder-row-title-line">
                                  <RuntimeSignal label="Remixable" />
                                  <span className="automation-list-title">
                                    {String((automation && automation.title) || 'Untitled system')}
                                  </span>
                                </div>
                              </div>
                              <div className="automation-list-actions">
                                <button
                                  type="button"
                                  className="home-secondary-button automation-inline-button"
                                  onClick={() => handleInstallHubAutomation(automation)}
                                  disabled={
                                    installingHubAutomationId ===
                                    String((automation && automation.id) || '').trim()
                                  }
                                >
                                  {installingHubAutomationId ===
                                  String((automation && automation.id) || '').trim()
                                    ? 'Cloning...'
                                    : 'Clone & Remix'}
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>

              {selectedAutomation ? (
                <div ref={automationComposerRef} className="automation-home-composer">
                  <form
                    className="automation-composer-card"
                    onSubmit={submitAutomationRun}
                  >
                    <div className="automation-composer-head">
                      <div>
                        <h3>{selectedAutomation.title}</h3>
                        <p>Runtime inputs for this workflow system.</p>
                      </div>
                    </div>

                    <div className="automation-fields">
                      {visibleAutomationInputSchema(selectedAutomation).map((field) =>
                        field.kind === 'file' ? (
                          <label key={field.key} className="automation-field">
                            <div className="automation-file-picker">
                              <span className="automation-file-picker-button">Choose file</span>
                              <span className="automation-file-picker-name">
                                {selectedAutomationFiles[field.key]
                                  ? selectedAutomationFiles[field.key].name
                                  : 'No file chosen'}
                              </span>
                              <input
                                className="automation-file-picker-input"
                                type="file"
                                onChange={(event) => {
                                  const file =
                                    event.currentTarget.files && event.currentTarget.files[0]
                                      ? event.currentTarget.files[0]
                                      : null;
                                  if (
                                    file &&
                                    Number(file.size || 0) > MAX_AUTOMATION_FILE_SIZE_BYTES
                                  ) {
                                    setAutomationRunError(
                                      `File "${String(file.name || field.key)}" is too large. Keep each file under 8 MB.`,
                                    );
                                    return;
                                  }
                                  setSelectedAutomationFiles((current) => ({
                                    ...current,
                                    [field.key]: file,
                                  }));
                                  setAutomationRunError('');
                                }}
                              />
                            </div>
                          </label>
                        ) : field.kind === 'textarea' || field.kind === 'text' ? (
                          <label key={field.key} className="automation-field">
                            <textarea
                              className="settings-input automation-textarea"
                              rows="7"
                              value={automationFormValues[field.key] || ''}
                              placeholder={field.placeholder || field.label || 'Input'}
                              onChange={(event) =>
                                setAutomationFormValues((current) => ({
                                  ...current,
                                  [field.key]: event.currentTarget.value,
                                }))
                              }
                            />
                          </label>
                        ) : (
                          <label key={field.key} className="automation-field">
                            <input
                              className="settings-input"
                              type={field.kind === 'url' ? 'url' : 'text'}
                              value={automationFormValues[field.key] || ''}
                              placeholder={field.placeholder || field.label || 'Input'}
                              onChange={(event) =>
                                setAutomationFormValues((current) => ({
                                  ...current,
                                  [field.key]: event.currentTarget.value,
                                }))
                              }
                            />
                          </label>
                        ),
                      )}
                    </div>

                    {automationRunError ? (
                      <div className="automation-run-error">{automationRunError}</div>
                    ) : null}

                    {isSubmittingAutomation && automationSubmitPhase ? (
                      <div className="home-empty-note">{automationSubmitPhase}</div>
                    ) : null}

                    <div className="automation-composer-actions">
                      <button
                        type="submit"
                        className="home-create-button automation-run-button"
                        disabled={!canRunSelectedAutomation || isSubmittingAutomation}
                      >
                        {isSubmittingAutomation ? 'Starting...' : 'Start'}
                      </button>
                    </div>

                    {automationRunResult ? (
                      <div className="automation-run-result">
                        {(() => {
                          const resultFiles = Array.isArray(automationRunResult.resultFiles)
                            ? automationRunResult.resultFiles
                            : automationRunResult.resultFileUrl
                              ? [
                                  {
                                    name: automationRunResult.resultFileName || 'Result file',
                                    url: automationRunResult.resultFileUrl,
                                  },
                                ]
                              : [];
                          return (
                            <>
                        <div className="automation-run-status">
                          {String(automationRunResult.statusText || automationRunResult.status || '').trim() || 'Completed'}
                        </div>
                        {resultFiles.map((file, index) => (
                          <div key={`${String(file && file.url ? file.url : '')}-${index}`} className="automation-result-file">
                            <span className="automation-result-file-name">
                              {String(file && file.name ? file.name : `Result file ${index + 1}`).trim()}
                            </span>
                            <a
                              className="home-secondary-button automation-inline-button"
                              href={String(file && file.url ? file.url : '').trim()}
                              target="_blank"
                              rel="noreferrer"
                              download={String(file && file.name ? file.name : '').trim() || true}
                            >
                              Open output
                            </a>
                          </div>
                        ))}
                        {automationRunResult.resultText ? (
                          <pre className="automation-result-text">
                            {automationRunResult.resultText}
                          </pre>
                        ) : null}
                            </>
                          );
                        })()}
                      </div>
                    ) : null}
                  </form>

                </div>
              ) : null}
            </div>
          )
        }
      />
      {deleteSheetDialog ? (
        <div
          className="app-dialog-overlay"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget) setDeleteSheetDialog(null);
          }}
        >
          <div
            className="app-dialog-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-sheet-dialog-title"
          >
            <div className="app-dialog-header">
              <h2 id="delete-sheet-dialog-title" className="app-dialog-title">
                Delete metacell?
              </h2>
              <p className="app-dialog-description">
                This will permanently remove "
                {deleteSheetDialog.sheetName}
                ".
              </p>
            </div>
            <div className="app-dialog-actions">
              <button
                type="button"
                className="app-dialog-button"
                onClick={() => setDeleteSheetDialog(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="app-dialog-button app-dialog-button-primary is-danger"
                onClick={confirmDeleteSheet}
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
