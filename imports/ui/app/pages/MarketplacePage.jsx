import { useEffect, useState } from 'react';
import { rpc } from '../../../../lib/rpc-client.js';
import { Link, useNavigate } from '../router.jsx';

const MARKETPLACE_TYPES = [
  { id: 'all', label: 'All' },
  { id: 'workbooks', label: 'Workbooks' },
  { id: 'formulas', label: 'Formulas' },
];

function formatPublishedDate(value) {
  if (!value) return 'Unscheduled';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unscheduled';
  return date.toLocaleDateString();
}

export function MarketplacePage() {
  const navigate = useNavigate();
  const [items, setItems] = useState([]);
  const [installedFormulaNames, setInstalledFormulaNames] = useState([]);
  const [installedFormulaResult, setInstalledFormulaResult] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [importingSlug, setImportingSlug] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTag, setSelectedTag] = useState('');
  const [selectedType, setSelectedType] = useState('workbooks');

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
  }, []);

  useEffect(() => {
    setIsLoading(true);
    const request =
      selectedType === 'all'
        ? Promise.all([
            rpc('hub.listMarketplaceWorkbooks', searchQuery),
            rpc('hub.listMarketplaceVirtualFormulas', searchQuery),
          ]).then(([workbooks, formulas]) =>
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
              ),
          )
        : rpc(
            selectedType === 'formulas'
              ? 'hub.listMarketplaceVirtualFormulas'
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
        window.alert(
          error.reason || error.message || 'Failed to load marketplace',
        );
      });
  }, [searchQuery, selectedType]);

  useEffect(() => {
    setSelectedTag('');
  }, [selectedType]);

  const tagCounts = new Map();
  for (const item of items) {
    const tags = Array.isArray(item && item.tags) ? item.tags : [];
    for (const tag of tags) {
      const normalizedTag = String(tag || '').trim();
      if (!normalizedTag) continue;
      tagCounts.set(normalizedTag, (tagCounts.get(normalizedTag) || 0) + 1);
    }
  }
  const availableTags = Array.from(tagCounts.entries())
    .sort((left, right) => {
      if (right[1] !== left[1]) return right[1] - left[1];
      return left[0].localeCompare(right[0]);
    })
    .map(([tag, count]) => ({ tag, count }));
  const visibleItems = selectedTag
    ? items.filter((item) =>
        Array.isArray(item && item.tags) &&
        item.tags.some((tag) => String(tag || '').trim() === selectedTag),
      )
    : items;

  const handleImport = (item) => {
    const slug = String((item && item.slug) || '');
    if (!slug || importingSlug) return;
    const itemType =
      String((item && item.marketplaceType) || selectedType || 'workbooks').trim() ||
      'workbooks';
    const isInstalledFormula =
      itemType === 'formulas' &&
      installedFormulaNames.includes(String((item && item.title) || '').trim().toUpperCase());
    if (isInstalledFormula) return;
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
            if (bindingRequirements.length || needsConfig) {
              throw new Error(
                'This Hub formula needs bindings or configuration. Import it from the formula tracker inside a workbook.',
              );
            }
            return rpc('hub.importMarketplaceVirtualFormula', {
              solution,
              ownerId: 'local-runtime',
              bindingEntries: [],
              configurableCellOverrides: [],
            });
          })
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
          const installedName = installedLabel.toUpperCase();
          setInstalledFormulaNames((current) =>
            current.includes(installedName) ? current : current.concat(installedName),
          );
          setInstalledFormulaResult({
            name: installedLabel || 'formula',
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
              : 'Failed to import workbook'),
        );
      });
  };

  return (
    <main className="home-page marketplace-page">
      <section className="home-card">
        <div className="home-section-head">
          <h2>Marketplace</h2>
          <div className="home-actions">
            <Link className="home-secondary-link" to="/">
              ← Back
            </Link>
            <span className="home-meta">
              {isLoading
                ? 'Loading marketplace...'
                : `${items.length} ${
                    selectedType === 'all'
                      ? 'items'
                      : selectedType === 'formulas'
                        ? 'formula'
                        : 'workbook'
                  }${items.length === 1 ? '' : 's'}`}
            </span>
          </div>
        </div>
        <div className="marketplace-type-tabs" role="tablist" aria-label="Marketplace types">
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
                ? 'Search formulas: translation table, sentiment classifier, lead scoring...'
                : selectedType === 'all'
                  ? 'Search workbooks and formulas: finance dashboard, translation helper, hiring workflow...'
                : 'Semantic search: quarterly finance dashboard, sales pipeline tracker, hiring workflow...'
            }
          />
        </div>
        {availableTags.length ? (
          <div className="marketplace-tag-cloud">
            {availableTags.map((entry) => (
              <button
                key={entry.tag}
                type="button"
                className={`marketplace-tag-cloud-item${selectedTag === entry.tag ? ' is-active' : ''}`}
                onClick={() =>
                  setSelectedTag((current) =>
                    current === entry.tag ? '' : entry.tag,
                  )
                }
              >
                <span>{entry.tag}</span>
                <strong>{entry.count}</strong>
              </button>
            ))}
          </div>
        ) : null}

        {!isLoading && !visibleItems.length ? (
          <div className="home-empty-card">
            <p className="home-empty">
              {selectedType === 'formulas'
                ? 'No formulas found.'
                : selectedType === 'all'
                  ? 'No marketplace items found.'
                  : 'No workbooks found.'}
            </p>
            <p className="home-empty-note">
              Try a different semantic query or clear the selected tag filter.
            </p>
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
              return (
                <article key={item.slug} className="marketplace-card">
                  {item.previewImageUrl ? (
                    <img
                      className="marketplace-card-image"
                      src={item.previewImageUrl}
                      alt={item.title}
                    />
                  ) : (
                    <div className="marketplace-card-image marketplace-card-image-placeholder">
                      {item.marketplaceType === 'formulas' ? 'Formula' : 'Workbook'}
                    </div>
                  )}
                  <div className="marketplace-card-copy">
                    <div className="marketplace-card-meta">
                      <span className="marketplace-card-type">
                        {item.marketplaceType === 'formulas' ? 'Formula' : 'Workbook'}
                      </span>
                      {isInstalledFormula ? (
                        <span className="marketplace-card-installed">Installed</span>
                      ) : null}
                      <span>{formatPublishedDate(item.publishedAt)}</span>
                      <span>{item.authorName || 'Unknown author'}</span>
                    </div>
                    <h3>{item.title}</h3>
                    <p>{item.shortDescription || item.fullDescription}</p>
                    {Array.isArray(item.tags) && item.tags.length ? (
                      <div className="marketplace-tags">
                        {item.tags.map((tag) => (
                          <span key={`${item.slug}-${tag}`} className="marketplace-tag">
                            {tag}
                          </span>
                        ))}
                      </div>
                    ) : null}
                    <div className="marketplace-card-stats">
                      <span>{Number(item.downloadsCount || 0)} downloads</span>
                      <span>{Number(item.starsCount || 0)} stars</span>
                    </div>
                  </div>
                  <div className="marketplace-card-actions">
                    <button
                      type="button"
                      className="home-create-button"
                      onClick={() => handleImport(item)}
                      disabled={importingSlug === item.slug || isInstalledFormula}
                    >
                      {isInstalledFormula
                        ? 'Installed'
                        : importingSlug === item.slug
                          ? 'Importing...'
                          : item.marketplaceType === 'formulas'
                            ? 'Install in app'
                            : 'Import to app'}
                    </button>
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
    </main>
  );
}
