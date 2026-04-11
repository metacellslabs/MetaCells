import { useEffect, useMemo, useState } from 'react';
import { rpc } from '../../../../lib/rpc-client.js';
import { Link } from '../router.jsx';
import './marketplace-page.css';
import './settings-page.css';

const MARKETPLACE_TYPES = [
  { id: 'all', label: 'All' },
  { id: 'formulas', label: 'Formulas' },
  { id: 'channels', label: 'Channels' },
  { id: 'workbooks', label: 'Workbooks' },
];

const SORT_OPTIONS = [
  { id: 'popular', label: 'Popular' },
  { id: 'newest', label: 'Newest' },
  { id: 'trending', label: 'Trending' },
];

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
    return { label: 'Automation', tone: 'automation', icon: 'Flow' };
  }
  if (/(finance|data|analytics|sql|report|dashboard)/.test(haystack)) {
    return { label: 'Data', tone: 'data', icon: 'Data' };
  }
  if (/(api|integration|gmail|slack|crm|notion|hubspot|salesforce)/.test(haystack)) {
    return { label: 'Integrations', tone: 'integrations', icon: 'Link' };
  }
  return item && item.marketplaceType === 'formulas'
    ? { label: 'Formula', tone: 'default', icon: 'Fx' }
    : item && item.marketplaceType === 'channels'
      ? { label: 'Channel', tone: 'integrations', icon: 'Link' }
    : { label: 'Workbook', tone: 'default', icon: 'Grid' };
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

export function MarketplacePage() {
  const [items, setItems] = useState([]);
  const [installedFormulaNames, setInstalledFormulaNames] = useState([]);
  const [installedChannelTitles, setInstalledChannelTitles] = useState([]);
  const [installedFormulaResult, setInstalledFormulaResult] = useState(null);
  const [installedChannelResult, setInstalledChannelResult] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [importingSlug, setImportingSlug] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTag, setSelectedTag] = useState('');
  const [selectedType, setSelectedType] = useState('formulas');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [sortMode, setSortMode] = useState('popular');

  useEffect(() => {
    document.body.classList.add('route-home');
    document.body.classList.remove('route-sheet');
    return () => {
      document.body.classList.remove('route-home');
    };
  }, []);

  useEffect(() => {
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
        console.error('Failed to load installed formulas for marketplace', error);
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
        console.error('Failed to load installed channel packages for marketplace', error);
      });
  }, []);

  useEffect(() => {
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
        console.error('Failed to load marketplace', error);
        setIsLoading(false);
        window.alert(error.reason || error.message || 'Failed to load marketplace');
      });
  }, [searchQuery, selectedType]);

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

  const handleImport = (item) => {
    const slug = String((item && item.slug) || '');
    if (!slug || importingSlug) return;

    const itemType =
      String((item && item.marketplaceType) || selectedType || 'workbooks').trim() ||
      'workbooks';
    const isInstalledFormula =
      itemType === 'formulas' &&
      installedFormulaNames.includes(String((item && item.title) || '').trim().toUpperCase());
    const isInstalledChannel =
      itemType === 'channels' &&
      installedChannelTitles.includes(String((item && item.title) || '').trim().toUpperCase());
    if (isInstalledFormula || isInstalledChannel) return;

    setImportingSlug(slug);
    const solution = {
      id: String((item && item.id) || ''),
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
                'This Hub formula needs required configuration. Import it from the formula tracker inside a workbook.',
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
              : item.title || item.slug || item.id || 'formula',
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
              `${installedLabel || 'formula'}${
                activatedChannels ? ` (+${String(activatedChannels)} channel)` : ''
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
              : item.title || item.slug || item.id || 'channel',
          ).trim();
          const installedName = installedLabel.toUpperCase();
          setInstalledChannelTitles((current) =>
            current.includes(installedName) ? current : current.concat(installedName),
          );
          setInstalledChannelResult({
            name: installedLabel || 'channel',
            mode: String((result && result.mode) || '').trim() || 'installed',
          });
          return;
        }
        navigate(`/metacell/${encodeURIComponent(result.sheetId)}`);
      })
      .catch((error) => {
        setImportingSlug('');
        window.alert(
          error.reason ||
            error.message ||
            (itemType === 'formulas'
              ? 'Failed to import formula'
              : itemType === 'channels'
                ? 'Failed to import channel package'
              : 'Failed to import workbook'),
        );
      });
  };

  return (
    <main className="home-page marketplace-page">
      <section className="home-card marketplace-shell">
        <div className="home-section-head">
          <div className="marketplace-headline">
            <div className="marketplace-headline-top">
              <Link className="home-secondary-link marketplace-back-link" to="/">
                ← Back
              </Link>
              <div className="marketplace-kicker">Workflows hub</div>
            </div>
            <h2>Install intelligent formulas without leaving the app.</h2>
            <p className="marketplace-lede">
              Browse faster, compare at a glance, and install the right workflow in a few clicks.
            </p>
          </div>
        </div>

        <div className="marketplace-hero-metrics">
          <div className="marketplace-hero-metric">
            <strong>{visibleItems.length}</strong>
            <span>matching items</span>
          </div>
          <div className="marketplace-hero-metric">
            <strong>{totalInstalls}</strong>
            <span>recorded installs</span>
          </div>
          <div className="marketplace-hero-metric">
            <strong>{installedCount}</strong>
            <span>already installed</span>
          </div>
        </div>

        <div className="marketplace-type-tabs" role="tablist" aria-label="Workflows hub types">
          {MARKETPLACE_TYPES.map((type) => (
            <button
              key={type.id}
              type="button"
              role="tab"
              aria-selected={selectedType === type.id}
              className={`marketplace-type-tab${selectedType === type.id ? ' active' : ''}`}
              onClick={() => setSelectedType(type.id)}
            >
              {type.label}
            </button>
          ))}
        </div>

        <div className="marketplace-search-row">
          <input
            className="settings-input marketplace-search-input"
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder={
              selectedType === 'formulas'
                ? 'Search AI formulas (e.g. KYB, onboarding, lead scoring...)'
                : selectedType === 'all'
                  ? 'Search formulas and workbooks: finance dashboard, onboarding helper, hiring workflow...'
                  : 'Search workbooks: finance dashboard, sales pipeline tracker, hiring workflow...'
            }
          />
        </div>

        <div className="marketplace-toolbar-row">
          <div className="marketplace-sort-tabs" role="tablist" aria-label="Sort marketplace items">
            {SORT_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                role="tab"
                aria-selected={sortMode === option.id}
                className={`marketplace-sort-tab${sortMode === option.id ? ' active' : ''}`}
                onClick={() => setSortMode(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        {categories.length > 1 ? (
          <div className="marketplace-category-pills">
            {categories.map((category) => (
              <button
                key={category}
                type="button"
                className={`marketplace-category-pill${selectedCategory === category ? ' is-active' : ''}`}
                onClick={() => setSelectedCategory(category)}
              >
                {category}
              </button>
            ))}
          </div>
        ) : null}

        {availableTags.length ? (
          <div className="marketplace-tag-cloud">
            {availableTags.map((entry) => (
              <button
                key={entry.tag}
                type="button"
                className={`marketplace-tag-cloud-item${selectedTag === entry.tag ? ' is-active' : ''}`}
                onClick={() =>
                  setSelectedTag((current) => (current === entry.tag ? '' : entry.tag))
                }
              >
                <span>{entry.tag}</span>
                <strong>{entry.count}</strong>
              </button>
            ))}
          </div>
        ) : null}

        {!isLoading && !visibleItems.length ? (
          <div className="home-empty-card marketplace-empty-card">
            <p className="home-empty marketplace-empty-title">
              {selectedType === 'formulas'
                ? 'No formulas found.'
                : selectedType === 'all'
                  ? 'No workflows found.'
                  : 'No workbooks found.'}
            </p>
            <p className="home-empty-note marketplace-empty-note">
              Try a broader search, switch category, or clear the selected tag filter.
            </p>
          </div>
        ) : null}

        {isLoading ? (
          <div className="marketplace-grid">
            {Array.from({ length: 6 }).map((_, index) => (
              <article key={`skeleton-${index}`} className="marketplace-card marketplace-card-premium marketplace-card-skeleton">
                <div className="marketplace-card-image" />
                <div className="marketplace-card-copy">
                  <div className="marketplace-skeleton-line short" />
                  <div className="marketplace-skeleton-line medium" />
                  <div className="marketplace-skeleton-line long" />
                  <div className="marketplace-skeleton-line medium" />
                </div>
                <div className="marketplace-card-actions">
                  <div className="marketplace-skeleton-button" />
                </div>
              </article>
            ))}
          </div>
        ) : null}

        {!isLoading && visibleItems.length ? (
          <div className="marketplace-grid">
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
              const category = inferMarketplaceCategory(item);
              const visibleTags = (Array.isArray(item && item.tags) ? item.tags : [])
                .filter(
                  (tag) =>
                    String(tag || '').trim() &&
                    String(tag || '').trim() !== category.label,
                )
                .slice(0, 2);

              return (
                <article
                  key={item.slug || item.id}
                  className={`marketplace-card marketplace-card-premium tone-${category.tone}${isInstalled ? ' is-installed' : ''}`}
                >
                  {item.previewImageUrl ? (
                    <img
                      className="marketplace-card-image"
                      src={item.previewImageUrl}
                      alt={item.title}
                    />
                  ) : (
                    <div className="marketplace-card-image marketplace-card-image-placeholder">
                      <div className="marketplace-card-illustration-badge" aria-hidden="true">
                        <MarketplaceIcon name={category.icon} />
                      </div>
                      <span>{category.label}</span>
                    </div>
                  )}
                  <div className="marketplace-card-copy">
                    <div className="marketplace-card-topline">
                      <span className={`marketplace-card-category tone-${category.tone}`}>
                        {category.label}
                      </span>
                      <span className="marketplace-card-type">
                        {item.marketplaceType === 'formulas'
                          ? 'Formula'
                          : item.marketplaceType === 'channels'
                            ? 'Channel'
                            : 'Workbook'}
                      </span>
                    </div>
                    <h3>{item.title}</h3>
                    <p>{item.shortDescription || item.fullDescription}</p>
                    {visibleTags.length ? (
                      <div className="marketplace-tags">
                        {visibleTags.map((tag) => (
                          <span key={`${item.slug}-${tag}`} className="marketplace-tag">
                            {tag}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <div className="marketplace-tags marketplace-tags-empty" />
                    )}
                    {item.marketplaceType === 'channels' && buildMarketplaceCapabilityChips(item).length ? (
                      <div className="marketplace-tags">
                        {buildMarketplaceCapabilityChips(item).map((label) => (
                          <span key={`${item.slug || item.id}-${label}`} className="marketplace-tag">
                            {label}
                          </span>
                        ))}
                      </div>
                    ) : null}
                    <div className="marketplace-card-stats">
                      <span>{formatMetric(item.downloadsCount, 'installs')}</span>
                      <span>{formatMetric(item.starsCount, 'stars')}</span>
                      <span>{item.authorName || 'MetaCells'}</span>
                      {isInstalled ? (
                        <span className="marketplace-card-installed">Installed</span>
                      ) : null}
                    </div>
                  </div>
                  <div className="marketplace-card-actions">
                    <button
                      type="button"
                      className={`home-create-button marketplace-install-button${isInstalled ? ' is-installed' : ''}`}
                      onClick={() => handleImport(item)}
                      disabled={importingSlug === item.slug || isInstalled}
                    >
                      {isInstalled
                        ? 'Installed'
                        : importingSlug === item.slug
                          ? 'Importing...'
                          : item.marketplaceType === 'formulas'
                            ? 'Install in app'
                            : item.marketplaceType === 'channels'
                              ? 'Install channel'
                            : 'Import to app'}
                    </button>
                    <Link className="home-secondary-link marketplace-preview-link" to="/settings">
                      View installed
                    </Link>
                  </div>
                </article>
              );
            })}
          </div>
        ) : null}
      </section>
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
              <div className="workbook-publish-result-badge">Installed</div>
              <h2
                id="marketplace-installed-formula-title"
                className="app-dialog-title"
              >
                Formula installed in app
              </h2>
              <p className="app-dialog-description">
                The formula is now available in this app and will appear as installed in the marketplace.
              </p>
            </div>
            <div className="app-dialog-body workbook-publish-result-body">
              <div className="marketplace-installed-formula-chip">
                @{String(installedFormulaResult.name || '').trim() || 'formula'}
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
              <div className="workbook-publish-result-badge">Installed</div>
              <h2
                id="marketplace-installed-channel-title"
                className="app-dialog-title"
              >
                Channel package installed
              </h2>
              <p className="app-dialog-description">
                The channel package is now stored locally and will appear as installed in the marketplace and in Settings.
              </p>
            </div>
            <div className="app-dialog-body workbook-publish-result-body">
              <div className="marketplace-installed-formula-chip">
                @{String(installedChannelResult.name || '').trim() || 'channel'}
              </div>
              <div className="marketplace-tags" style={{ marginTop: 12 }}>
                <span className="marketplace-tag">
                  {installedChannelResult.mode || 'installed'}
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
    </main>
  );
}
