import { useEffect, useMemo, useRef, useState } from 'react';
import { buildAppApiUrl } from '../../../../lib/auth-client.js';
import { rpc } from '../../../../lib/rpc-client.js';
import { Link, useLocation, useNavigate } from '../router.jsx';
import {
  canPublishToHub,
  getHubPublishBlockedReason,
  useAuth,
} from '../auth.jsx';
import { AccountDropdown } from '../components/AccountDropdown.jsx';
import { AppPageHeader } from '../components/AppPageHeader.jsx';
import { AppPageTemplate } from '../components/AppPageTemplate.jsx';
import { MetaCellsLogo } from '../components/MetaCellsLogo.jsx';
import { UniversalSearchBox } from '../components/UniversalSearchBox.jsx';
import { WorkflowCard } from '../components/WorkflowCard.jsx';
import { WorkflowPageTemplate } from '../components/WorkflowPageTemplate.jsx';
import {
  notifyAppError,
  notifyAppMessage,
} from '../notifications.js';
import '../../../../client/styles/pages/home.css';
import './marketplace-page.css';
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

const SORT_OPTIONS = [
  { id: 'popular', label: 'Popular' },
  { id: 'newest', label: 'Newest' },
  { id: 'trending', label: 'Trending' },
];

const BUILDER_HUB_STARTERS = [
  {
    title: 'AI Startup Generator',
    description: 'Turn a raw idea into positioning, experiments, and launch tasks.',
  },
  {
    title: 'Research Workflow',
    description: 'Collect sources, extract claims, and produce a reusable brief.',
  },
  {
    title: 'Inbox Assistant',
    description: 'Classify, summarize, and prepare responses from incoming messages.',
  },
];

function BuilderHubStarterGrid() {
  return (
    <div className="builder-preview-strip marketplace-builder-starters" aria-label="Featured workflows">
      {BUILDER_HUB_STARTERS.map((item) => (
        <div key={item.title} className="builder-preview-card">
          <div className="builder-preview-copy">
            <span className="builder-preview-title">{item.title}</span>
            <span className="builder-preview-description">{item.description}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

function MarketplaceIcon({ name }) {
  if (name === 'Shield') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M12 2.5 19 5.4v5.7c0 4.5-2.8 8.6-7 10.4-4.2-1.8-7-5.9-7-10.4V5.4l7-2.9Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <path
          d="m8.6 12.2 2.2 2.2 4.6-4.9"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (name === 'Data') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <ellipse
          cx="12"
          cy="6"
          rx="6.5"
          ry="2.8"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        />
        <path
          d="M5.5 6v5c0 1.5 2.9 2.8 6.5 2.8s6.5-1.3 6.5-2.8V6"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        />
        <path
          d="M5.5 11v5c0 1.5 2.9 2.8 6.5 2.8s6.5-1.3 6.5-2.8v-5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        />
      </svg>
    );
  }
  if (name === 'Fx') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M5 18 10.2 6h2.1L7.1 18H5Z"
          fill="currentColor"
        />
        <path
          d="m13.5 7.3 5 0"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        <path
          d="m16 7.3-3 9.4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        <path
          d="m12.7 16.7 5 0"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (name === 'AI') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="3.1" fill="none" stroke="currentColor" strokeWidth="1.8" />
        <path
          d="M12 3.5v3M12 17.5v3M20.5 12h-3M6.5 12h-3M18 6l-2.1 2.1M8.1 15.9 6 18M18 18l-2.1-2.1M8.1 8.1 6 6"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (name === 'Flow') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3.5" y="4" width="6" height="4.5" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
        <rect x="14.5" y="4" width="6" height="4.5" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
        <rect x="9" y="15.5" width="6" height="4.5" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
        <path
          d="M6.5 8.5v2.2c0 1.2 1 2.2 2.2 2.2h6.6c1.2 0 2.2-1 2.2-2.2V8.5M12 12.9v2.6"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (name === 'Link') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M10 14 8.3 15.7a3.2 3.2 0 1 1-4.5-4.5L7 8"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M14 10 15.7 8.3a3.2 3.2 0 1 1 4.5 4.5L17 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="m9 15 6-6"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M4 5.5h16v13H4zM12 5.5v13M4 12h16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function inferMarketplaceCategory(item) {
  const haystack = [
    String((item && item.title) || ''),
    String((item && item.shortDescription) || ''),
    String((item && item.fullDescription) || ''),
    ...(Array.isArray(item && item.tags) ? item.tags : []),
  ]
    .join(' ')
    .toLowerCase();

  if (/(kyb|kyc|compliance|risk|regulation|security|audit)/.test(haystack)) {
    return { label: 'Compliance', tone: 'compliance', icon: 'Shield' };
  }
  if (/(ai|agent|llm|prompt|gpt|model|assistant|copilot)/.test(haystack)) {
    return { label: 'AI', tone: 'ai', icon: 'AI' };
  }
  if (/(automation|workflow|ops|sync|pipeline|orchestration|trigger)/.test(haystack)) {
    return { label: 'Workflow', tone: 'automation', icon: 'Flow' };
  }
  if (/(finance|data|analytics|sql|report|dashboard)/.test(haystack)) {
    return { label: 'Data', tone: 'data', icon: 'Data' };
  }
  if (/(api|integration|gmail|slack|crm|notion|hubspot|salesforce)/.test(haystack)) {
    return { label: 'Integrations', tone: 'integrations', icon: 'Link' };
  }
  return item && item.marketplaceType === 'formulas'
    ? { label: 'Workflow', tone: 'default', icon: 'Fx' }
    : item && item.marketplaceType === 'channels'
      ? { label: 'Workflow', tone: 'integrations', icon: 'Link' }
    : { label: 'Workflow', tone: 'default', icon: 'Grid' };
}

function buildMarketplaceCapabilityChips(item) {
  const haystack = [
    String((item && item.title) || ''),
    String((item && item.shortDescription) || ''),
    String((item && item.fullDescription) || ''),
    ...(Array.isArray(item && item.tags) ? item.tags : []),
  ]
    .join(' ')
    .toLowerCase();

  const capabilities = [
    [/kyc/, 'KYC'],
    [/(virtual|virtual cards?)/, 'Virtual'],
    [/(physical|plastic)/, 'Physical'],
    [/(sensitive|pan|cvv)/, 'Sensitive'],
    [/(order|issuance)/, 'Orders'],
    [/program/, 'Programs'],
    [/permission/, 'Permissions'],
    [/(limit|spending limit)/, 'Limits'],
    [/reference/, 'References'],
    [/contact/, 'Contacts'],
    [/(relayed auth|authorisation|authorization)/, 'Relayed auth'],
  ];

  return capabilities
    .filter(([pattern]) => pattern.test(haystack))
    .map(([, label]) => label)
    .slice(0, 5);
}

function formatMetric(value, label) {
  const normalized = Number(value || 0);
  if (normalized >= 1000) {
    const compact =
      normalized >= 10000
        ? `${Math.round(normalized / 1000)}k`
        : `${(normalized / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    return `${compact} ${label}`;
  }
  return `${normalized} ${label}`;
}

function sortMarketplaceItems(items, sortMode) {
  return [...items].sort((left, right) => {
    if (sortMode === 'newest') {
      return (
        new Date(right && right.publishedAt ? right.publishedAt : 0).getTime() -
        new Date(left && left.publishedAt ? left.publishedAt : 0).getTime()
      );
    }
    if (sortMode === 'trending') {
      const leftScore =
        Number(left && left.downloadsCount ? left.downloadsCount : 0) * 0.6 +
        Number(left && left.starsCount ? left.starsCount : 0) * 1.8;
      const rightScore =
        Number(right && right.downloadsCount ? right.downloadsCount : 0) * 0.6 +
        Number(right && right.starsCount ? right.starsCount : 0) * 1.8;
      return rightScore - leftScore;
    }
    return (
      Number(right && right.downloadsCount ? right.downloadsCount : 0) +
      Number(right && right.starsCount ? right.starsCount : 0) * 2 -
      (Number(left && left.downloadsCount ? left.downloadsCount : 0) +
        Number(left && left.starsCount ? left.starsCount : 0) * 2)
    );
  });
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function getDirectWorkbookSlug(location) {
  const source = location && typeof location === 'object' ? location : {};
  const pathname = normalizeText(source.pathname || '/');
  const segments = pathname.split('/').filter(Boolean);
  if (segments[0] === 'marketplace') {
    if (segments.length === 2 && segments[1]) return normalizeText(segments[1]);
    if (
      segments.length === 3 &&
      (segments[1] === 'workbook' || segments[1] === 'workbooks') &&
      segments[2]
    ) {
      return normalizeText(segments[2]);
    }
  }
  const params = new URLSearchParams(normalizeText(source.search).replace(/^\?/, ''));
  return normalizeText(
    params.get('workbookId') || params.get('workbook') || params.get('workbookSlug'),
  );
}

function buildWorkbookExperimentPath(solutionId) {
  return `/marketplace/workbook/${encodeURIComponent(normalizeText(solutionId))}`;
}

function getWebAuthProviders(auth) {
  const loginPaths =
    auth && auth.config && auth.config.loginPaths && typeof auth.config.loginPaths === 'object'
      ? auth.config.loginPaths
      : {};
  const providers = Array.isArray(auth && auth.config && auth.config.providers)
    ? auth.config.providers
    : [];
  const available = providers
    .map((provider) => normalizeText(provider).toLowerCase())
    .filter((provider) => provider && normalizeText(loginPaths[provider]));
  if (available.length > 0) return available;
  if (normalizeText(auth && auth.config && auth.config.loginPath)) return ['google'];
  return [];
}

function getAuthProviderLabel(provider) {
  if (provider === 'apple') return 'Continue with Apple';
  return 'Continue with Google';
}

async function fetchPublicMarketplaceWorkbook(solutionId) {
  const normalizedSolutionId = normalizeText(solutionId);
  if (!normalizedSolutionId) return null;
  const response = await fetch(
    buildAppApiUrl(`/api/marketplace/workbooks/${encodeURIComponent(normalizedSolutionId)}`),
    { cache: 'no-store' },
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      normalizeText(payload && payload.error) || 'Failed to load workflow',
    );
  }
  return payload && payload.workbook && typeof payload.workbook === 'object'
    ? {
        ...payload.workbook,
        marketplaceType: 'workbooks',
      }
    : null;
}

export function MarketplacePage() {
  const auth = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [items, setItems] = useState([]);
  const [directWorkbookItem, setDirectWorkbookItem] = useState(null);
  const [directWorkbookError, setDirectWorkbookError] = useState('');
  const [directWorkbookLoading, setDirectWorkbookLoading] = useState(false);
  const [installedFormulaNames, setInstalledFormulaNames] = useState([]);
  const [installedChannelTitles, setInstalledChannelTitles] = useState([]);
  const [installedFormulaResult, setInstalledFormulaResult] = useState(null);
  const [installedChannelResult, setInstalledChannelResult] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [importingSlug, setImportingSlug] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTag, setSelectedTag] = useState('');
  const [selectedType] = useState('all');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [sortMode, setSortMode] = useState('popular');
  const autoImportedWorkbookSlugRef = useRef('');
  const directWorkbookSlug = useMemo(
    () => getDirectWorkbookSlug(location),
    [location.pathname, location.search],
  );

  useEffect(() => {
    document.body.classList.add('route-home');
    document.body.classList.remove('route-sheet');
    return () => {
      document.body.classList.remove('route-home');
    };
  }, []);

  useEffect(() => {
    if (auth.ready !== true) return;
    if (auth.enabled === true && auth.authenticated !== true) {
      setInstalledFormulaNames([]);
      setInstalledChannelTitles([]);
      return;
    }
    Promise.all([
      rpc('virtualFormulas.listDefinitions'),
      rpc('virtualFormulas.listInstallations', 'local-runtime'),
    ])
      .then(([definitions, installations]) => {
        const definitionById = {};
        (Array.isArray(definitions) ? definitions : []).forEach((record) => {
          const definition =
            record && record.definition && typeof record.definition === 'object'
              ? record.definition
              : null;
          const definitionId = String(definition && definition.id ? definition.id : '').trim();
          if (!definitionId) return;
          definitionById[definitionId] = definition;
        });
        const names = [];
        (Array.isArray(installations) ? installations : []).forEach((installation) => {
          if (!installation || installation.active === false) return;
          const definition = definitionById[String(installation.definitionId || '').trim()];
          const name = String(definition && definition.name ? definition.name : '')
            .trim()
            .toUpperCase();
          if (!name || names.includes(name)) return;
          names.push(name);
        });
        setInstalledFormulaNames(names);
      })
      .catch((error) => {
        console.error('Failed to load added workflows for Explore', error);
      });
    rpc('channelPackages.listLocalPackages')
      .then((records) => {
        const titles = [];
        (Array.isArray(records) ? records : []).forEach((record) => {
          const manifest = record && record.manifest ? record.manifest : {};
          const blueprint = record && record.blueprint ? record.blueprint : {};
          const title = String(blueprint.name || manifest.title || '').trim().toUpperCase();
          if (!title || titles.includes(title)) return;
          titles.push(title);
        });
        setInstalledChannelTitles(titles);
      })
      .catch((error) => {
        console.error('Failed to load workflow connections for Explore', error);
      });
  }, [auth.authenticated, auth.enabled, auth.ready]);

  useEffect(() => {
    if (auth.ready !== true) return;
    if (auth.enabled === true && auth.authenticated !== true && directWorkbookSlug) {
      setItems([]);
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    const request =
      selectedType === 'all'
        ? Promise.all([
            rpc('hub.listMarketplaceWorkbooks', searchQuery),
            rpc('hub.listMarketplaceVirtualFormulas', searchQuery),
            rpc('hub.listMarketplaceChannels', searchQuery),
          ]).then(([workbooks, formulas, channels]) =>
            []
              .concat(
                (Array.isArray(workbooks) ? workbooks : []).map((item) => ({
                  ...item,
                  marketplaceType: 'workbooks',
                })),
              )
              .concat(
                (Array.isArray(formulas) ? formulas : []).map((item) => ({
                  ...item,
                  marketplaceType: 'formulas',
                })),
              )
              .concat(
                (Array.isArray(channels) ? channels : []).map((item) => ({
                  ...item,
                  marketplaceType: 'channels',
                })),
              ),
          )
        : rpc(
            selectedType === 'formulas'
              ? 'hub.listMarketplaceVirtualFormulas'
              : selectedType === 'channels'
                ? 'hub.listMarketplaceChannels'
              : 'hub.listMarketplaceWorkbooks',
            searchQuery,
          ).then((result) =>
            (Array.isArray(result) ? result : []).map((item) => ({
              ...item,
              marketplaceType: selectedType,
            })),
          );

    request
      .then((result) => {
        setItems(Array.isArray(result) ? result : []);
        setIsLoading(false);
      })
      .catch((error) => {
        console.error('Failed to load Explore', error);
        setIsLoading(false);
        notifyAppError(error.reason || error.message || 'Failed to load workflows');
      });
  }, [auth.authenticated, auth.enabled, auth.ready, directWorkbookSlug, searchQuery, selectedType]);

  useEffect(() => {
    if (!directWorkbookSlug) {
      setDirectWorkbookItem(null);
      setDirectWorkbookError('');
      setDirectWorkbookLoading(false);
      return;
    }
    let cancelled = false;
    setDirectWorkbookLoading(true);
    setDirectWorkbookError('');
    fetchPublicMarketplaceWorkbook(directWorkbookSlug)
      .then((workbook) => {
        if (cancelled) return;
        setDirectWorkbookItem(workbook);
        setDirectWorkbookLoading(false);
      })
      .catch((error) => {
        if (cancelled) return;
        setDirectWorkbookItem(null);
        setDirectWorkbookLoading(false);
        setDirectWorkbookError(
          normalizeText(error && error.message) || 'Failed to load workflow',
        );
      });
    return () => {
      cancelled = true;
    };
  }, [directWorkbookSlug]);

  useEffect(() => {
    setSelectedTag('');
    setSelectedCategory('All');
  }, [selectedType]);

  const availableTags = useMemo(() => {
    const tagCounts = new Map();
    items.forEach((item) => {
      const tags = Array.isArray(item && item.tags) ? item.tags : [];
      tags.forEach((tag) => {
        const normalizedTag = String(tag || '').trim();
        if (!normalizedTag) return;
        tagCounts.set(normalizedTag, (tagCounts.get(normalizedTag) || 0) + 1);
      });
    });
    return Array.from(tagCounts.entries())
      .sort((left, right) => {
        if (right[1] !== left[1]) return right[1] - left[1];
        return left[0].localeCompare(right[0]);
      })
      .map(([tag, count]) => ({ tag, count }));
  }, [items]);

  const categories = useMemo(() => {
    const next = Array.from(new Set(items.map((item) => inferMarketplaceCategory(item).label)));
    return ['All'].concat(next);
  }, [items]);

  const taggedItems = selectedTag
    ? items.filter(
        (item) =>
          Array.isArray(item && item.tags) &&
          item.tags.some((tag) => String(tag || '').trim() === selectedTag),
      )
    : items;

  const visibleItems = useMemo(() => {
    const categoryItems =
      selectedCategory === 'All'
        ? taggedItems
        : taggedItems.filter(
            (item) => inferMarketplaceCategory(item).label === selectedCategory,
          );
    return sortMarketplaceItems(categoryItems, sortMode);
  }, [selectedCategory, sortMode, taggedItems]);

  const totalInstalls = visibleItems.reduce(
    (sum, item) => sum + Number(item && item.downloadsCount ? item.downloadsCount : 0),
    0,
  );

  const installedCount = visibleItems.filter(
    (item) =>
      (
        item.marketplaceType === 'formulas' &&
        installedFormulaNames.includes(String((item && item.title) || '').trim().toUpperCase())
      ) || (
        item.marketplaceType === 'channels' &&
        installedChannelTitles.includes(String((item && item.title) || '').trim().toUpperCase())
      ),
  ).length;

  const hubPublishReady = canPublishToHub(auth);
  const hubPublishBlockedReason = getHubPublishBlockedReason(auth);
  const directVisibleWorkbook =
    directWorkbookItem ||
    items.find(
      (item) =>
        item &&
        item.marketplaceType === 'workbooks' &&
        (String(item.slug || '') === directWorkbookSlug ||
          String(item.id || '') === directWorkbookSlug),
    ) ||
    null;
  const webAuthProviders = getWebAuthProviders(auth);

  const handleHubSignIn = (provider = '') => {
    if (auth.enabled === true && auth.configured === true) {
      auth.login(
        directWorkbookSlug ? buildWorkbookExperimentPath(directWorkbookSlug) : '/marketplace',
        provider,
      );
      return;
    }
    notifyAppMessage({
      tone: 'info',
      title: 'Hub sign-in required',
      body: hubPublishBlockedReason,
    });
  };

  const handleImport = (item) => {
    const solutionId = String((item && item.id) || '').trim();
    const slug = String((item && item.slug) || '').trim();
    const importKey = solutionId || slug;
    if (!solutionId || importingSlug) return;

    const itemType =
      String((item && item.marketplaceType) || selectedType || 'workbooks').trim() ||
      'workbooks';
    if (
      itemType === 'workbooks' &&
      auth.enabled === true &&
      auth.configured === true &&
      auth.authenticated !== true
    ) {
      auth.login(buildWorkbookExperimentPath(solutionId));
      return;
    }
    const isInstalledFormula =
      itemType === 'formulas' &&
      installedFormulaNames.includes(String((item && item.title) || '').trim().toUpperCase());
    const isInstalledChannel =
      itemType === 'channels' &&
      installedChannelTitles.includes(String((item && item.title) || '').trim().toUpperCase());
    if (isInstalledFormula || isInstalledChannel) return;

    setImportingSlug(importKey);
    const solution = {
      id: solutionId,
      slug,
      title: String((item && item.title) || ''),
    };
    const importRequest =
      itemType === 'formulas'
        ? rpc('hub.importMarketplaceVirtualFormula', { solution }).then((preview) => {
            const requirements =
              preview && preview.requirements && typeof preview.requirements === 'object'
                ? preview.requirements
                : {};
            const bindingRequirements = Array.isArray(requirements.bindingRequirements)
              ? requirements.bindingRequirements
              : [];
            const configurableCells = Array.isArray(requirements.configurableCells)
              ? requirements.configurableCells
              : [];
            const needsConfig = configurableCells.some(
              (entry) =>
                entry &&
                entry.required === true &&
                !Object.prototype.hasOwnProperty.call(entry, 'defaultValue'),
            );
            if (needsConfig) {
              throw new Error(
                'This workflow needs setup before it can be used here.',
              );
            }
            return rpc('hub.importMarketplaceVirtualFormula', {
              solution,
              ownerId: 'local-runtime',
              bindingEntries: [],
              configurableCellOverrides: [],
              allowPendingBindings: bindingRequirements.length > 0,
            });
          })
        : itemType === 'channels'
          ? rpc('hub.importMarketplaceChannel', { solution })
        : rpc('hub.importMarketplaceWorkbook', solution);

    importRequest
      .then((result) => {
        setImportingSlug('');
        if (itemType === 'formulas') {
          const installedLabel = String(
            result &&
              result.definition &&
              result.definition.definition &&
              result.definition.definition.name
              ? result.definition.definition.name
            : item.title || item.slug || item.id || 'logic',
          ).trim();
          const activatedChannels = Array.isArray(
            result &&
              result.channelSetup &&
              result.channelSetup.activatedChannels,
          )
            ? result.channelSetup.activatedChannels.length
            : 0;
          const installedName = installedLabel.toUpperCase();
          setInstalledFormulaNames((current) =>
            current.includes(installedName) ? current : current.concat(installedName),
          );
          setInstalledFormulaResult({
            name:
              `${installedLabel || 'logic'}${
                activatedChannels ? ` (+${String(activatedChannels)} trigger)` : ''
              }`,
          });
          return;
        }
        if (itemType === 'channels') {
          const installedLabel = String(
            result &&
              result.package &&
              result.package.blueprint &&
              result.package.blueprint.name
              ? result.package.blueprint.name
            : item.title || item.slug || item.id || 'workflow',
          ).trim();
          const installedName = installedLabel.toUpperCase();
          setInstalledChannelTitles((current) =>
            current.includes(installedName) ? current : current.concat(installedName),
          );
          setInstalledChannelResult({
            name: installedLabel || 'workflow',
            mode: String((result && result.mode) || '').trim() || 'ready',
          });
          return;
        }
        navigate(`/metacell/${encodeURIComponent(result.sheetId)}`);
      })
      .catch((error) => {
        setImportingSlug('');
        notifyAppError(
          error.reason ||
            error.message ||
            (itemType === 'formulas'
              ? 'Failed to add workflow'
              : itemType === 'channels'
                ? 'Failed to add workflow'
              : 'Failed to add workflow'),
        );
      });
  };

  useEffect(() => {
    if (!directWorkbookSlug || auth.authenticated !== true || importingSlug) return;
    if (autoImportedWorkbookSlugRef.current === directWorkbookSlug) return;
    const item = directVisibleWorkbook;
    if (!item || !String(item.id || '').trim()) return;
    autoImportedWorkbookSlugRef.current = directWorkbookSlug;
    handleImport(item);
  }, [auth.authenticated, directWorkbookSlug, directVisibleWorkbook, importingSlug]);

  if (directWorkbookSlug) {
    const directTitle =
      normalizeText(directVisibleWorkbook && directVisibleWorkbook.title) || directWorkbookSlug;
    const directDescription =
      normalizeText(
        (directVisibleWorkbook && directVisibleWorkbook.shortDescription) ||
          (directVisibleWorkbook && directVisibleWorkbook.fullDescription),
      ) ||
      'Use this workflow as a private copy you can run and customize.';
    const primaryProvider = webAuthProviders[0] || 'google';
    const secondaryProviders = webAuthProviders.filter((provider) => provider !== primaryProvider);

    return (
      <AppPageTemplate
        className="home-page marketplace-page marketplace-template-page"
        headerClassName="marketplace-template-header"
        bodyClassName="marketplace-template-body"
        sidebarClassName="marketplace-sidebar marketplace-sidebar--hidden"
        contentClassName="marketplace-template-content"
        header={null}
        sidebar={null}
        content={
          <>
            <div className="marketplace-template-topbar">
              <Link className="marketplace-template-brand" to="/" aria-label="Go to home">
                <MetaCellsLogo
                  className="marketplace-template-logo"
                  compact
                  decorative
                />
              </Link>
              <Link className="home-secondary-link app-page-back-link" to="/marketplace">
                Back to Explore
              </Link>
            </div>
            <section className="marketplace-template-hero" aria-label="Workflow template">
              <div className="marketplace-template-copy">
                <h1>{directTitle}</h1>
                <p>{directDescription}</p>
                {directWorkbookError ? (
                  <p className="marketplace-template-error">{directWorkbookError}</p>
                ) : null}
                <div className="marketplace-template-actions">
                  {hubPublishReady ? (
                    <button
                      type="button"
                      className="home-create-button marketplace-template-primary"
                      onClick={() => directVisibleWorkbook && handleImport(directVisibleWorkbook)}
                      disabled={
                        directWorkbookLoading ||
                        !directVisibleWorkbook ||
                        importingSlug === String(
                          directVisibleWorkbook.id || directVisibleWorkbook.slug || '',
                        )
                      }
                    >
                      {importingSlug ? 'Adding workflow...' : 'Use Workflow'}
                    </button>
                  ) : auth.enabled === true && auth.configured === true ? (
                    <>
                      <button
                        type="button"
                        className="home-create-button marketplace-template-primary"
                        onClick={() => handleHubSignIn(primaryProvider)}
                        disabled={directWorkbookLoading}
                      >
                        {directWorkbookLoading
                          ? 'Loading template...'
                          : getAuthProviderLabel(primaryProvider)}
                      </button>
                      {secondaryProviders.map((provider) => (
                        <button
                          key={provider}
                          type="button"
                          className="home-secondary-button marketplace-template-secondary"
                          onClick={() => handleHubSignIn(provider)}
                          disabled={directWorkbookLoading}
                        >
                          {getAuthProviderLabel(provider)}
                        </button>
                      ))}
                    </>
                  ) : (
                    <button
                      type="button"
                      className="home-create-button marketplace-template-primary"
                      onClick={() => directVisibleWorkbook && handleImport(directVisibleWorkbook)}
                      disabled={directWorkbookLoading || !directVisibleWorkbook}
                    >
                      {directWorkbookLoading ? 'Loading workflow...' : 'Use Workflow'}
                    </button>
                  )}
                </div>
              </div>
              <div className="marketplace-template-preview" aria-hidden="true">
                {normalizeText(directVisibleWorkbook && directVisibleWorkbook.previewImageUrl) ? (
                  <img
                    src={directVisibleWorkbook.previewImageUrl}
                    alt=""
                    loading="lazy"
                  />
                ) : (
                  <div className="marketplace-template-placeholder" />
                )}
              </div>
            </section>
          </>
        }
      />
    );
  }

  return (
    <>
      <WorkflowPageTemplate
        activePage="explore"
        title="Explore"
        subtitle="AI workflows that do work for you."
        search={{
          value: searchQuery,
          onChange: setSearchQuery,
          onAction: () => setSearchQuery((current) => String(current || '').trim()),
          placeholder: 'Search workflows...',
        }}
        headerActions={
          <>
            <Link
              className="home-dashboard-approval-icon"
              to="/actions"
              aria-label="Open approvals"
              title="Review pending confirmation requests"
            >
              <BellIcon />
            </Link>
            {!hubPublishReady && auth.ready === true ? (
              <button
                type="button"
                className="settings-primary-button marketplace-signin-button"
                onClick={() => handleHubSignIn(webAuthProviders[0] || '')}
              >
                {getAuthProviderLabel(webAuthProviders[0] || 'google')}
              </button>
            ) : null}
          </>
        }
        beforeToolbar={
          !hubPublishReady && auth.ready === true ? (
            <div className="home-empty-card marketplace-auth-callout">
              <p className="home-empty marketplace-empty-title">
                Sign in to use workflows.
              </p>
              <p className="home-empty-note marketplace-empty-note">
                {hubPublishBlockedReason}
              </p>
              {auth.enabled === true && auth.configured === true ? (
                <div className="marketplace-auth-actions">
                  {webAuthProviders.map((provider) => (
                    <button
                      key={provider}
                      type="button"
                      className="settings-primary-button marketplace-auth-callout-button"
                      onClick={() => handleHubSignIn(provider)}
                      disabled={directWorkbookLoading}
                    >
                      {getAuthProviderLabel(provider)}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null
        }
      >
          <>
            <div className="marketplace-results-head">
              <div className="marketplace-filter-label">
                {isLoading ? 'Loading workflows...' : 'Ready to use'}
              </div>
            </div>

            {!isLoading && !visibleItems.length ? (
              <div className="home-empty-card marketplace-empty-card builder-empty-state">
                <p className="home-empty marketplace-empty-title">No exact workflow yet.</p>
                <p className="home-empty-note marketplace-empty-note">
                  Try a broader search, or start from a featured workflow.
                </p>
                <BuilderHubStarterGrid />
              </div>
            ) : null}

            {isLoading ? (
              <div className="workflow-grid marketplace-grid">
                {Array.from({ length: 6 }).map((_, index) => (
                  <article key={`skeleton-${index}`} className="workflow-card marketplace-card-skeleton">
                    <div className="workflow-card-copy">
                      <div className="marketplace-skeleton-line short" />
                      <div className="marketplace-skeleton-line medium" />
                    </div>
                    <div className="marketplace-skeleton-button" />
                  </article>
                ))}
              </div>
            ) : null}

            {!isLoading && visibleItems.length ? (
              <div className="workflow-grid marketplace-grid">
                {visibleItems.map((item) => {
                  const isInstalledFormula =
                    item.marketplaceType === 'formulas' &&
                    installedFormulaNames.includes(
                      String((item && item.title) || '').trim().toUpperCase(),
                    );
                  const isInstalledChannel =
                    item.marketplaceType === 'channels' &&
                    installedChannelTitles.includes(
                      String((item && item.title) || '').trim().toUpperCase(),
                    );
                  const isInstalled = isInstalledFormula || isInstalledChannel;
                  return (
                    <WorkflowCard
                      key={item.id || item.slug}
                      className={isInstalled ? 'is-installed' : ''}
                      title={item.title}
                      description={item.shortDescription || item.fullDescription}
                      actionLabel={
                        isInstalled
                          ? 'Added'
                          : importingSlug === String(item.id || item.slug || '')
                            ? 'Adding...'
                            : 'Use Workflow'
                      }
                      onAction={() => handleImport(item)}
                      disabled={
                        importingSlug === String(item.id || item.slug || '') || isInstalled
                      }
                    />
                  );
                })}
              </div>
            ) : null}
          </>
      </WorkflowPageTemplate>
      {installedFormulaResult ? (
        <div
          className="app-dialog-overlay"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setInstalledFormulaResult(null);
            }
          }}
        >
          <div
            className="app-dialog-modal workbook-publish-result-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="marketplace-installed-formula-title"
          >
            <div className="app-dialog-header">
              <div className="workbook-publish-result-badge">Added</div>
              <h2
                id="marketplace-installed-formula-title"
                className="app-dialog-title"
              >
                Workflow added
              </h2>
              <p className="app-dialog-description">
                The workflow is now available to run.
              </p>
            </div>
            <div className="app-dialog-body workbook-publish-result-body">
              <div className="marketplace-installed-formula-chip">
                @{String(installedFormulaResult.name || '').trim() || 'logic'}
              </div>
            </div>
            <div className="app-dialog-actions">
              <button
                type="button"
                className="app-dialog-button"
                onClick={() => setInstalledFormulaResult(null)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {installedChannelResult ? (
        <div
          className="app-dialog-overlay"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setInstalledChannelResult(null);
            }
          }}
        >
          <div
            className="app-dialog-modal workbook-publish-result-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="marketplace-installed-channel-title"
          >
            <div className="app-dialog-header">
              <div className="workbook-publish-result-badge">Added</div>
              <h2
                id="marketplace-installed-channel-title"
                className="app-dialog-title"
              >
                Workflow added
              </h2>
              <p className="app-dialog-description">
                The workflow is now available to run.
              </p>
            </div>
            <div className="app-dialog-body workbook-publish-result-body">
              <div className="marketplace-installed-formula-chip">
                  @{String(installedChannelResult.name || '').trim() || 'workflow'}
              </div>
              <div className="marketplace-tags" style={{ marginTop: 12 }}>
                <span className="marketplace-tag">
                  {installedChannelResult.mode || 'cloned'}
                </span>
              </div>
            </div>
            <div className="app-dialog-actions">
              <button
                type="button"
                className="app-dialog-button"
                onClick={() => setInstalledChannelResult(null)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
