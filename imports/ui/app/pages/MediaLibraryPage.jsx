import { useEffect, useMemo, useState } from 'react';
import { buildAppAuthAssetUrl } from '../../../../lib/auth-client.js';
import { rpc } from '../../../../lib/rpc-client.js';
import { Link } from '../router.jsx';
import { WorkflowPageTemplate } from '../components/WorkflowPageTemplate.jsx';
import { UniversalSearchBox } from '../components/UniversalSearchBox.jsx';
import { notifyAppError, notifyAppMessage } from '../notifications.js';
import '../../../../client/styles/pages/home.css';
import './media-library-page.css';

const TYPE_OPTIONS = [
  { value: 'all', label: 'All types' },
  { value: 'image', label: 'Images' },
  { value: 'video', label: 'Videos' },
  { value: 'pdf', label: 'PDF' },
  { value: 'docx', label: 'DOCX' },
  { value: 'xls', label: 'XLS' },
];

const SORT_OPTIONS = [
  { value: 'createdAt-desc', label: 'Newest first' },
  { value: 'createdAt-asc', label: 'Oldest first' },
  { value: 'name-asc', label: 'Name A-Z' },
  { value: 'name-desc', label: 'Name Z-A' },
  { value: 'fileType-asc', label: 'Type A-Z' },
];

const PAGE_SIZE_OPTIONS = [24, 48, 96];

function DownloadIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3v11" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 21h14" />
    </svg>
  );
}

function LinkIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M10 13a5 5 0 0 0 7.1.1l2-2a5 5 0 0 0-7.1-7.1l-1.2 1.2" />
      <path d="M14 11a5 5 0 0 0-7.1-.1l-2 2A5 5 0 0 0 12 20l1.2-1.2" />
    </svg>
  );
}

function ShareIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 12v8h16v-8" />
      <path d="M12 16V3" />
      <path d="m7 8 5-5 5 5" />
    </svg>
  );
}

function normalizeFileType(source) {
  const explicit = String(source && source.fileType || '').trim().toLowerCase();
  if (explicit) return explicit;
  const mime = String(source && source.type || '').trim().toLowerCase();
  const name = String(source && source.name || '').trim().toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.includes('pdf') || name.endsWith('.pdf')) return 'pdf';
  if (mime.includes('wordprocessingml') || name.endsWith('.docx')) return 'docx';
  if (mime.includes('spreadsheetml') || name.endsWith('.xlsx') || name.endsWith('.xls')) return 'xls';
  return explicit || 'file';
}

function getFileTypeLabel(fileType) {
  const normalized = String(fileType || '').trim().toLowerCase();
  if (normalized === 'image') return 'Image';
  if (normalized === 'video') return 'Video';
  if (normalized === 'pdf') return 'PDF';
  if (normalized === 'docx') return 'DOCX';
  if (normalized === 'xls') return 'XLS';
  return 'File';
}

function FileTypeIcon({ fileType }) {
  const normalized = String(fileType || '').trim().toLowerCase();
  if (normalized === 'image') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <circle cx="8" cy="10" r="1.6" />
        <path d="m4 17 5.5-5 4 3.5 2.5-2.5 4 4" />
      </svg>
    );
  }
  if (normalized === 'video') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="6" width="13" height="12" rx="2" />
        <path d="m16 10 5-3v10l-5-3" />
      </svg>
    );
  }
  if (normalized === 'pdf') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 3h8l4 4v14H6z" />
        <path d="M14 3v5h5" />
        <path d="M8 16h8" />
        <path d="M8 12h5" />
      </svg>
    );
  }
  if (normalized === 'docx') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 3h8l4 4v14H6z" />
        <path d="M14 3v5h5" />
        <path d="M8 12h8" />
        <path d="M8 15h8" />
        <path d="M8 18h5" />
      </svg>
    );
  }
  if (normalized === 'xls') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 3h8l4 4v14H6z" />
        <path d="M14 3v5h5" />
        <path d="M8 12h8" />
        <path d="M8 16h8" />
        <path d="M12 10v9" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v5h5" />
    </svg>
  );
}

function normalizeMediaItem(item) {
  const source = item && typeof item === 'object' ? item : {};
  return {
    _id: String(source._id || ''),
    name: String(source.name || 'artifact').trim() || 'artifact',
    type: String(source.type || 'application/octet-stream').trim(),
    fileType: normalizeFileType(source),
    size: Number(source.size) || 0,
    durationSeconds: normalizeDurationSeconds(source.durationSeconds || source.duration),
    createdAt: source.createdAt || null,
    updatedAt: source.updatedAt || null,
    url: String(source.url || ''),
    thumbnailUrl: String(source.thumbnailUrl || ''),
    prompt: String(source.prompt || ''),
    workbookName: String(source.workbookName || 'Untitled').trim() || 'Untitled',
    sheetDocumentId: String(source.sheetDocumentId || ''),
    sheetId: String(source.sheetId || ''),
    cellId: String(source.cellId || ''),
  };
}

function isThumbnailMediaItem(item) {
  return /\.(cell|preview)\.(png|jpe?g|webp)$/i.test(String(item && item.name || '').trim());
}

function getMediaUrl(item) {
  return buildAppAuthAssetUrl(item && item.url ? item.url : '');
}

function getThumbnailUrl(item) {
  return buildAppAuthAssetUrl(item && item.thumbnailUrl ? item.thumbnailUrl : '');
}

function getDownloadFileName(item) {
  return String(item && item.name || 'metacells-media').trim() || 'metacells-media';
}

function getWorkbookHref(item) {
  const documentId = String(item && item.sheetDocumentId || '').trim();
  if (!documentId) return '';
  const tabId = String(item && item.sheetId || '').trim();
  return tabId
    ? `/metacell/${encodeURIComponent(documentId)}/${encodeURIComponent(tabId)}`
    : `/metacell/${encodeURIComponent(documentId)}`;
}

function getSourceHref(item) {
  const workbookHref = getWorkbookHref(item);
  const cellId = String(item && item.cellId || '').trim().toUpperCase();
  if (!workbookHref || !cellId) return workbookHref;
  return `${workbookHref}?cell=${encodeURIComponent(cellId)}`;
}

function getSourceLabel(item) {
  const sheetId = String(item && item.sheetId || '').trim();
  const cellId = String(item && item.cellId || '').trim().toUpperCase();
  return [sheetId, cellId].filter(Boolean).join('!') || 'Stored artifact';
}

async function copyText(text) {
  const value = String(text || '');
  if (!value) return false;
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    await navigator.clipboard.writeText(value);
    return true;
  }
  return false;
}

async function createPublicLink(item) {
  const artifactId = String(item && item._id || '').trim();
  if (!artifactId) throw new Error('Media artifact id is missing');
  const result = await rpc('artifacts.createMediaPublicLink', artifactId);
  const publicUrl = String(result && result.publicUrl || '').trim();
  if (!publicUrl) throw new Error('Public link was not created');
  return publicUrl;
}

function formatDate(value) {
  if (!value) return 'Unknown date';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unknown date';
  return date.toLocaleString();
}

function formatBytes(value) {
  const bytes = Number(value) || 0;
  if (!bytes) return 'Unknown size';
  const units = ['B', 'KB', 'MB', 'GB'];
  let amount = bytes;
  let index = 0;
  while (amount >= 1024 && index < units.length - 1) {
    amount /= 1024;
    index += 1;
  }
  return `${amount >= 10 || index === 0 ? Math.round(amount) : amount.toFixed(1)} ${units[index]}`;
}

function normalizeDurationSeconds(value) {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}

function formatDuration(value) {
  const totalSeconds = Math.max(0, Math.round(Number(value) || 0));
  if (!totalSeconds) return '';
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function compareText(left, right) {
  return String(left || '').localeCompare(String(right || ''), undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

function getTime(value) {
  const time = new Date(value || 0).getTime();
  return Number.isFinite(time) ? time : 0;
}

function sortMediaItems(items, sortValue) {
  const list = (Array.isArray(items) ? items : []).slice();
  switch (sortValue) {
    case 'createdAt-asc':
      return list.sort((a, b) => getTime(a.createdAt) - getTime(b.createdAt));
    case 'name-asc':
      return list.sort((a, b) => compareText(a.name, b.name));
    case 'name-desc':
      return list.sort((a, b) => compareText(b.name, a.name));
    case 'fileType-asc':
      return list.sort((a, b) => compareText(a.fileType, b.fileType) || compareText(a.name, b.name));
    case 'createdAt-desc':
    default:
      return list.sort((a, b) => getTime(b.createdAt) - getTime(a.createdAt));
  }
}

function renderPreview(item, durationLabel, onDuration) {
  const url = getMediaUrl(item);
  const thumbnailUrl = getThumbnailUrl(item);
  if (item.fileType === 'image') {
    return thumbnailUrl ? (
      <img src={thumbnailUrl} alt="" loading="lazy" />
    ) : (
      <span className="media-library-card__placeholder">Image preview</span>
    );
  }
  if (item.fileType === 'video') {
    return thumbnailUrl ? (
      <>
        <img src={thumbnailUrl} alt="" loading="lazy" />
        <VideoDurationProbe src={url} onDuration={onDuration} />
        {durationLabel ? <span className="media-library-card__duration">{durationLabel}</span> : null}
        <span className="media-library-card__play" aria-hidden="true" />
      </>
    ) : (
      <>
        <video
          src={url}
          muted
          playsInline
          preload="metadata"
          onLoadedMetadata={(event) => onDuration(event.currentTarget.duration)}
        />
        {durationLabel ? <span className="media-library-card__duration">{durationLabel}</span> : null}
        <span className="media-library-card__play" aria-hidden="true" />
      </>
    );
  }
  if (item.fileType === 'pdf') {
    return <iframe src={url} title={item.name} loading="lazy" />;
  }
  return <span className="media-library-card__placeholder">{item.fileType || 'File'}</span>;
}

export function MediaLibraryPage() {
  const [items, setItems] = useState([]);
  const [activeItem, setActiveItem] = useState(null);
  const [measuredDurations, setMeasuredDurations] = useState({});
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [sortValue, setSortValue] = useState('createdAt-desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE_OPTIONS[0]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    document.body.classList.add('route-home');
    document.body.classList.remove('route-sheet');
    return () => {
      document.body.classList.remove('route-home');
    };
  }, []);

  useEffect(() => {
    if (!activeItem) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setActiveItem(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [activeItem]);

  const handleCopyPublicLink = async (item) => {
    try {
      const publicUrl = await createPublicLink(item);
      await copyText(publicUrl);
      notifyAppMessage({
        tone: 'success',
        title: 'Public link copied',
        body: 'The shareable media link is ready.',
      });
    } catch (error) {
      notifyAppError(error, { fallbackTitle: 'Failed to create public link' });
    }
  };

  const handleShare = async (item) => {
    try {
      const publicUrl = await createPublicLink(item);
      const shareData = {
        title: getDownloadFileName(item),
        text: item && item.prompt ? String(item.prompt).slice(0, 180) : getDownloadFileName(item),
        url: publicUrl,
      };
      if (
        typeof navigator !== 'undefined' &&
        typeof navigator.share === 'function'
      ) {
        await navigator.share(shareData);
        return;
      }
      await copyText(publicUrl);
      notifyAppMessage({
        tone: 'success',
        title: 'Public link copied',
        body: 'Share it in Instagram, TikTok, LinkedIn, X, or another channel.',
      });
    } catch (error) {
      notifyAppError(error, { fallbackTitle: 'Failed to share media' });
    }
  };

  const handleVideoDuration = (itemId, durationSeconds) => {
    const normalizedDuration = normalizeDurationSeconds(durationSeconds);
    if (!itemId || !normalizedDuration) return;
    setMeasuredDurations((current) => {
      if (Math.round(Number(current[itemId]) || 0) === Math.round(normalizedDuration)) return current;
      return {
        ...current,
        [itemId]: normalizedDuration,
      };
    });
  };

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    rpc('artifacts.listMediaLibrary', { limit: 1000 })
      .then((records) => {
        if (cancelled) return;
        setItems(
          (Array.isArray(records) ? records : [])
            .map(normalizeMediaItem)
            .filter((item) => !isThumbnailMediaItem(item)),
        );
        setLoadError('');
      })
      .catch((error) => {
        if (cancelled) return;
        setLoadError(
          String((error && (error.reason || error.message)) || 'Failed to load media library'),
        );
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const filteredItems = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    const matches = items.filter((item) => {
      if (typeFilter !== 'all' && item.fileType !== typeFilter) return false;
      if (!normalizedQuery) return true;
      return (
        item.name.toLowerCase().includes(normalizedQuery) ||
        item.prompt.toLowerCase().includes(normalizedQuery)
      );
    });
    return sortMediaItems(matches, sortValue);
  }, [items, query, sortValue, typeFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / pageSize));
  const normalizedPage = Math.min(Math.max(page, 1), totalPages);
  const pageStartIndex = filteredItems.length ? (normalizedPage - 1) * pageSize : 0;
  const paginatedItems = filteredItems.slice(pageStartIndex, pageStartIndex + pageSize);
  const pageEndIndex = pageStartIndex + paginatedItems.length;

  useEffect(() => {
    setPage(1);
  }, [query, sortValue, typeFilter, pageSize]);

  useEffect(() => {
    if (page !== normalizedPage) setPage(normalizedPage);
  }, [normalizedPage, page]);

  const typeCounts = useMemo(() => {
    return items.reduce(
      (acc, item) => {
        acc.total += 1;
        if (item.fileType === 'image') acc.image += 1;
        if (item.fileType === 'video') acc.video += 1;
        if (item.fileType === 'pdf') acc.pdf += 1;
        if (item.fileType === 'docx') acc.docx += 1;
        if (item.fileType === 'xls') acc.xls += 1;
        return acc;
      },
      { total: 0, image: 0, video: 0, pdf: 0, docx: 0, xls: 0 },
    );
  }, [items]);

  const pageContent = (
    <>
      <section className="media-library-panel">
        <div className="media-library-toolbar">
          <UniversalSearchBox
            className="media-library-search"
            label=""
            value={query}
            onChange={setQuery}
            onAction={() => setQuery((current) => String(current || '').trim())}
            actionLabel="Search"
            placeholder="Search file name or prompt..."
            countText={!isLoading ? `${filteredItems.length} media` : ''}
          />
          <label>
            <span>Type</span>
            <select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)}>
              {TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Sort</span>
            <select value={sortValue} onChange={(event) => setSortValue(event.target.value)}>
              {SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="media-library-summary" aria-label="Media totals">
          <strong>{typeCounts.total}</strong>
          {['image', 'video', 'pdf', 'docx', 'xls'].map((fileType) => (
            <span
              key={fileType}
              className="media-library-type-counter"
              title={`${getFileTypeLabel(fileType)}: ${typeCounts[fileType] || 0}`}
              aria-label={`${getFileTypeLabel(fileType)}: ${typeCounts[fileType] || 0}`}
            >
              <FileTypeIcon fileType={fileType} />
              <span>{typeCounts[fileType] || 0}</span>
            </span>
          ))}
        </div>

        {isLoading ? (
          <p className="home-empty-note">Loading media...</p>
        ) : loadError ? (
          <p className="home-empty-note">Failed to load media: {loadError}</p>
        ) : !filteredItems.length ? (
          <p className="home-empty-note">No media matches the current filters.</p>
        ) : (
          <>
            <div className="media-library-grid">
              {paginatedItems.map((item) => (
                <MediaLibraryCard
                  key={item._id}
                  item={item}
                  durationSeconds={item.durationSeconds || measuredDurations[item._id] || 0}
                  onOpenPreview={setActiveItem}
                  onCopyPublicLink={handleCopyPublicLink}
                  onShare={handleShare}
                  onVideoDuration={handleVideoDuration}
                />
              ))}
            </div>
            <div className="media-library-pagination" aria-label="Media pagination">
              <div className="media-library-pagination__range">
                {pageStartIndex + 1}-{pageEndIndex} of {filteredItems.length}
              </div>
              <label className="media-library-pagination__size">
                <span>Per page</span>
                <select
                  value={pageSize}
                  onChange={(event) => setPageSize(Number(event.target.value) || PAGE_SIZE_OPTIONS[0])}
                >
                  {PAGE_SIZE_OPTIONS.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </label>
              <div className="media-library-pagination__buttons">
                <button
                  type="button"
                  onClick={() => setPage((value) => Math.max(1, value - 1))}
                  disabled={normalizedPage <= 1}
                >
                  Previous
                </button>
                <span>
                  Page {normalizedPage} of {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setPage((value) => Math.min(totalPages, value + 1))}
                  disabled={normalizedPage >= totalPages}
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </section>
      {activeItem ? (
        <div
          className="media-library-fullscreen"
          role="dialog"
          aria-modal="true"
          aria-label={activeItem.name}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setActiveItem(null);
          }}
        >
          <div className="media-library-fullscreen__panel">
            <header className="media-library-fullscreen__head">
              <div>
                <strong>{activeItem.name}</strong>
                <span>
                  {activeItem.type} · {formatBytes(activeItem.size)}
                  {activeItem.fileType === 'video' && (activeItem.durationSeconds || measuredDurations[activeItem._id])
                    ? ` · ${formatDuration(activeItem.durationSeconds || measuredDurations[activeItem._id])}`
                    : ''}
                </span>
              </div>
              <div className="media-library-fullscreen__actions">
                <a
                  aria-label="Download"
                  title="Download"
                  href={getMediaUrl(activeItem)}
                  download={getDownloadFileName(activeItem)}
                  target="_blank"
                  rel="noreferrer"
                >
                  <DownloadIcon />
                </a>
                <button
                  type="button"
                  aria-label="Copy public link"
                  title="Copy public link"
                  onClick={() => handleCopyPublicLink(activeItem)}
                >
                  <LinkIcon />
                </button>
                <button
                  type="button"
                  aria-label="Share"
                  title="Share"
                  onClick={() => handleShare(activeItem)}
                >
                  <ShareIcon />
                </button>
                <button type="button" onClick={() => setActiveItem(null)} aria-label="Close" title="Close">
                  <span aria-hidden="true">×</span>
                </button>
              </div>
            </header>
            <div className="media-library-fullscreen__body">
              {activeItem.fileType === 'image' ? (
                <img src={getMediaUrl(activeItem)} alt="" />
              ) : activeItem.fileType === 'video' ? (
                <video
                  src={getMediaUrl(activeItem)}
                  controls
                  autoPlay
                  onLoadedMetadata={(event) => handleVideoDuration(activeItem._id, event.currentTarget.duration)}
                />
              ) : activeItem.fileType === 'pdf' ? (
                <iframe src={getMediaUrl(activeItem)} title={activeItem.name} />
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );

  return (
    <WorkflowPageTemplate
      activePage="media"
      title="Media Library"
      subtitle="Generated images, videos, and PDFs from your workbooks, including old outputs from deleted or recalculated cells."
      className="media-library-page"
      bodyClassName="media-library-page__body"
      contentClassName="media-library-page__content"
    >
      {pageContent}
    </WorkflowPageTemplate>
  );
}

function VideoDurationProbe({ src, onDuration }) {
  if (!src) return null;
  return (
    <video
      className="media-library-card__duration-probe"
      src={src}
      muted
      playsInline
      preload="metadata"
      tabIndex={-1}
      aria-hidden="true"
      onLoadedMetadata={(event) => onDuration(event.currentTarget.duration)}
    />
  );
}

function MediaLibraryCard({
  item,
  durationSeconds,
  onOpenPreview,
  onCopyPublicLink,
  onShare,
  onVideoDuration,
}) {
  const workbookHref = getWorkbookHref(item);
  const sourceHref = getSourceHref(item);
  const sourceLabel = getSourceLabel(item);
  const durationLabel = item.fileType === 'video' ? formatDuration(durationSeconds) : '';
  const handleDuration = (duration) => {
    if (typeof onVideoDuration === 'function') onVideoDuration(item._id, duration);
  };

  return (
    <article className="media-library-card">
      <button
        className="media-library-card__preview"
        data-file-type={item.fileType}
        type="button"
        onClick={() => onOpenPreview(item)}
        title="Open fullscreen preview"
      >
        <span className="media-library-card__preview-frame">
          {renderPreview(item, durationLabel, handleDuration)}
        </span>
      </button>
      <div className="media-library-card__body">
        <div className="media-library-card__title-row">
          <h2 title={item.name}>{item.name}</h2>
          <span
            className="media-library-card__type-icon"
            title={getFileTypeLabel(item.fileType)}
            aria-label={getFileTypeLabel(item.fileType)}
          >
            <FileTypeIcon fileType={item.fileType} />
          </span>
        </div>
        <dl>
          <div>
            <dt>Created</dt>
            <dd>{formatDate(item.createdAt)}</dd>
          </div>
          <div>
            <dt>Workbook</dt>
            <dd>
              {workbookHref ? (
                <Link className="media-library-card__meta-link" to={workbookHref}>
                  {item.workbookName}
                </Link>
              ) : (
                item.workbookName
              )}
            </dd>
          </div>
          <div>
            <dt>Source</dt>
            <dd>
              {sourceHref ? (
                <Link className="media-library-card__meta-link" to={sourceHref}>
                  {sourceLabel}
                </Link>
              ) : (
                sourceLabel
              )}
            </dd>
          </div>
          <div>
            <dt>File</dt>
            <dd>{item.type} · {formatBytes(item.size)}</dd>
          </div>
          {item.fileType === 'video' ? (
            <div>
              <dt>Duration</dt>
              <dd>{durationLabel || 'Reading metadata'}</dd>
            </div>
          ) : null}
        </dl>
        {item.prompt ? (
          <p className="media-library-card__prompt" title={item.prompt}>
            {item.prompt}
          </p>
        ) : null}
        <div className="media-library-card__actions">
          <a
            aria-label="Download"
            title="Download"
            href={getMediaUrl(item)}
            download={getDownloadFileName(item)}
            target="_blank"
            rel="noreferrer"
          >
            <DownloadIcon />
          </a>
          <button
            type="button"
            aria-label="Copy public link"
            title="Copy public link"
            onClick={() => onCopyPublicLink(item)}
          >
            <LinkIcon />
          </button>
          <button type="button" aria-label="Share" title="Share" onClick={() => onShare(item)}>
            <ShareIcon />
          </button>
        </div>
      </div>
    </article>
  );
}
