const SEARCH_INDEX_URL = '/search-index.json';
const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.platform || '');
const WINKING_ROBOT_ICON = '<rect x="5" y="8" width="14" height="10" rx="3"></rect><path d="M12 8V4"></path><path d="M9 13h.01"></path><path d="M14.5 13h2"></path><path d="M9 16h6"></path><path d="M8 8l-2-3"></path><path d="M16 8l2-3"></path>';

const ICONS = {
  app: '<rect x="4" y="5" width="16" height="14" rx="2"></rect><path d="M8 9h8"></path><path d="M8 13h5"></path>',
  artifact: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"></path><path d="M12 12l8-4.5"></path><path d="M12 12v9"></path><path d="M12 12L4 7.5"></path>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M4 4.5A2.5 2.5 0 0 1 6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5z"></path>',
  bot: '<rect x="5" y="8" width="14" height="10" rx="3"></rect><path d="M12 8V4"></path><path d="M9 13h.01"></path><path d="M15 13h.01"></path><path d="M9 16h6"></path>',
  briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"></rect><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><path d="M3 13h18"></path>',
  check: '<path d="M20 6 9 17l-5-5"></path>',
  code: '<path d="m16 18 6-6-6-6"></path><path d="m8 6-6 6 6 6"></path>',
  compass: '<circle cx="12" cy="12" r="9"></circle><path d="m15 9-2 6-6 2 2-6 6-2z"></path>',
  database: '<ellipse cx="12" cy="5" rx="8" ry="3"></ellipse><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5"></path><path d="M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"></path>',
  desktop: WINKING_ROBOT_ICON,
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><path d="M14 2v6h6"></path>',
  formula: '<path d="M4 19h16"></path><path d="M7 19 12 5"></path><path d="M12 5h7"></path><path d="M9 12h6"></path>',
  globe: '<circle cx="12" cy="12" r="10"></circle><path d="M2 12h20"></path><path d="M12 2a15.3 15.3 0 0 1 0 20"></path><path d="M12 2a15.3 15.3 0 0 0 0 20"></path>',
  grid: '<rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect>',
  help: '<circle cx="12" cy="12" r="10"></circle><path d="M9.1 9a3 3 0 1 1 5.8 1c-.8 1.3-2.9 1.7-2.9 3"></path><path d="M12 17h.01"></path>',
  image: '<rect x="3" y="5" width="18" height="14" rx="2"></rect><circle cx="8.5" cy="10.5" r="1.5"></circle><path d="m21 15-5-5L5 19"></path>',
  link: '<path d="M10 13a5 5 0 0 0 7.1 0l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1"></path><path d="M14 11a5 5 0 0 0-7.1 0l-2 2a5 5 0 0 0 7.1 7.1l1.1-1.1"></path>',
  list: '<path d="M8 6h13"></path><path d="M8 12h13"></path><path d="M8 18h13"></path><path d="M3 6h.01"></path><path d="M3 12h.01"></path><path d="M3 18h.01"></path>',
  media: '<path d="m10 8 6 4-6 4V8z"></path><rect x="3" y="5" width="18" height="14" rx="2"></rect>',
  mobile: WINKING_ROBOT_ICON,
  package: '<path d="M21 8a2 2 0 0 0-1-1.7l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.7l7 4a2 2 0 0 0 2 0l7-4a2 2 0 0 0 1-1.7Z"></path><path d="M3.3 7 12 12l8.7-5"></path><path d="M12 22V12"></path>',
  play: '<circle cx="12" cy="12" r="10"></circle><path d="m10 8 6 4-6 4V8z"></path>',
  search: '<circle cx="11" cy="11" r="7"></circle><path d="m21 21-4.3-4.3"></path>',
  settings: '<path d="M12 15.5A3.5 3.5 0 1 0 12 8a3.5 3.5 0 0 0 0 7.5z"></path><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1A2 2 0 1 1 4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.6-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1A2 2 0 1 1 7 4.2l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.6V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.6h.1a1.7 1.7 0 0 0 1.9-.3l.1-.1A2 2 0 1 1 19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.6 1h.1a2 2 0 1 1 0 4H21a1.7 1.7 0 0 0-1.6 1z"></path>',
  sparkles: '<path d="m12 3 1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3z"></path><path d="m19 16 .7 2.3L22 19l-2.3.7L19 22l-.7-2.3L16 19l2.3-.7L19 16z"></path>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M22 21v-2a4 4 0 0 0-3-3.9"></path><path d="M16 3.1a4 4 0 0 1 0 7.8"></path>',
  video: '<path d="m22 8-6 4 6 4V8z"></path><rect x="2" y="6" width="14" height="12" rx="2"></rect>',
  welcome: '<path d="M20 6 9 17l-5-5"></path><path d="M4 4h16v16H4z"></path>',
  workflow: '<path d="M6 3v6"></path><path d="M18 15v6"></path><rect x="3" y="9" width="6" height="6" rx="1"></rect><rect x="15" y="3" width="6" height="6" rx="1"></rect><rect x="15" y="15" width="6" height="6" rx="1"></rect><path d="M9 12h3a3 3 0 0 0 3-3"></path><path d="M15 18h-3a3 3 0 0 1-3-3"></path>',
};

let records = [];
let palette;
let input;
let resultsEl;
let activeIndex = 0;

function iconSvg(name, className = 'mc-icon') {
  const path = ICONS[name] || ICONS.file;
  return `<svg class="${className}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${path}</svg>`;
}

function iconNameForRecord(record) {
  const title = String(record && record.title ? record.title : '').toLowerCase();
  const section = String(record && record.section ? record.section : '').toLowerCase();
  const path = String(record && record.path ? record.path : '').toLowerCase();
  if (title.includes('quickstart')) return 'play';
  if (title.includes('welcome')) return 'welcome';
  if (title.includes('formula') || title.includes('newformula')) return 'formula';
  if (title.includes('ai ') || title.includes('brainstorm') || title.includes('operator')) return 'sparkles';
  if (title.includes('share') || title.includes('link') || title.includes('shortener')) return 'link';
  if (title.includes('media') || title.includes('artifact')) return 'media';
  if (title.includes('website') || title.includes('web app')) return 'globe';
  if (title.includes('mobile')) return 'mobile';
  if (title.includes('desktop')) return 'desktop';
  if (title.includes('hub') || title.includes('package')) return 'package';
  if (title.includes('integrator') || title.includes('consultant')) return 'briefcase';
  if (title.includes('solution')) return 'workflow';
  if (title.includes('settings') || title.includes('billing')) return 'settings';
  if (title.includes('search')) return 'search';
  if (section === 'products') return 'package';
  if (section === 'setup') return 'settings';
  if (section === 'learn') return 'book';
  if (section === 'solutions') return 'workflow';
  if (section === 'integrators') return 'briefcase';
  if (section === 'app-help-reference') return 'help';
  if (section === 'miscellaneous') return 'settings';
  if (path === '/docs/') return 'book';
  return 'file';
}

function iconNameForLabel(label, href = '') {
  const text = String(label || '').trim().toLowerCase();
  const url = String(href || '').toLowerCase();
  if (text === 'docs') return 'book';
  if (text === 'welcome') return 'welcome';
  if (text === 'quickstart') return 'play';
  if (text === 'products') return 'package';
  if (text === 'solutions') return 'workflow';
  if (text === 'integrators') return 'briefcase';
  if (text === 'learn') return 'book';
  if (text === 'setup') return 'settings';
  if (text === 'reference') return 'help';
  if (text === 'website' || text === 'web app' || url.includes('metacells.dev')) return 'globe';
  if (text === 'app') return 'app';
  if (text === 'hub') return 'package';
  if (text.includes('mobile')) return 'mobile';
  if (text.includes('desktop')) return 'desktop';
  if (text.includes('local search') || text.includes('search')) return 'search';
  if (text.includes('shortener') || text.includes('link')) return 'link';
  if (text.includes('image')) return 'image';
  if (text.includes('speech')) return 'bot';
  if (text.includes('video')) return 'video';
  if (text.includes('user guide')) return 'compass';
  if (text.includes('miscellaneous')) return 'settings';
  return 'file';
}

function scoreRecord(record, query) {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const title = record.title.toLowerCase();
  const path = record.path.toLowerCase();
  const headings = (record.headings || []).join(' ').toLowerCase();
  const text = record.text.toLowerCase();
  let score = 0;
  if (title === q) score += 100;
  if (title.includes(q)) score += 50;
  if (path.includes(q)) score += 20;
  if (headings.includes(q)) score += 15;
  if (text.includes(q)) score += 5;
  for (const term of q.split(/\s+/).filter(Boolean)) {
    if (title.includes(term)) score += 12;
    if (headings.includes(term)) score += 6;
    if (text.includes(term)) score += 2;
  }
  return score;
}

function navigateTo(record) {
  if (!record) return;
  closePalette();
  window.location.href = `${window.location.origin}/#${record.path}`;
}

function renderResults(query) {
  if (!resultsEl) return;
  const matches = records
    .map((record) => ({ record, score: scoreRecord(record, query) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.record.title.localeCompare(b.record.title))
    .slice(0, 10);

  activeIndex = Math.min(activeIndex, Math.max(matches.length - 1, 0));
  resultsEl.innerHTML = '';

  if (!query.trim()) {
    resultsEl.innerHTML =
      '<div class="mc-search-empty">Type a page, formula, product, or workflow name.</div>';
    return;
  }

  if (!matches.length) {
    resultsEl.innerHTML = '<div class="mc-search-empty">No docs found.</div>';
    return;
  }

  matches.forEach(({ record }, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `mc-search-result${index === activeIndex ? ' is-active' : ''}`;
    button.innerHTML = `
      ${iconSvg(iconNameForRecord(record), 'mc-icon mc-search-result-icon')}
      <span class="mc-search-result-copy">
        <span class="mc-search-result-title"></span>
        <span class="mc-search-result-path"></span>
      </span>
    `;
    button.querySelector('.mc-search-result-title').textContent = record.title;
    button.querySelector('.mc-search-result-path').textContent = record.path;
    button.addEventListener('click', () => navigateTo(record));
    resultsEl.appendChild(button);
  });
}

function openPalette(initialQuery = '') {
  if (!palette) return;
  palette.hidden = false;
  document.documentElement.classList.add('mc-search-open');
  input.value = initialQuery;
  activeIndex = 0;
  renderResults(initialQuery);
  window.setTimeout(() => input.focus(), 0);
}

function closePalette() {
  if (!palette) return;
  palette.hidden = true;
  document.documentElement.classList.remove('mc-search-open');
}

function moveActive(delta) {
  const items = Array.from(resultsEl.querySelectorAll('.mc-search-result'));
  if (!items.length) return;
  activeIndex = (activeIndex + delta + items.length) % items.length;
  items.forEach((item, index) => item.classList.toggle('is-active', index === activeIndex));
  items[activeIndex].scrollIntoView({ block: 'nearest' });
}

function selectActive() {
  const items = Array.from(resultsEl.querySelectorAll('.mc-search-result'));
  if (items[activeIndex]) items[activeIndex].click();
}

function createPalette() {
  palette = document.createElement('div');
  palette.className = 'mc-search-palette';
  palette.hidden = true;
  palette.innerHTML = `
      <div class="mc-search-backdrop"></div>
    <div class="mc-search-dialog" role="dialog" aria-modal="true" aria-label="Search Docs">
      <div class="mc-search-input-row">
        ${iconSvg('search', 'mc-icon mc-search-input-icon')}
        <input class="mc-search-input" type="search" placeholder="Search Docs..." autocomplete="off" />
        <kbd>Esc</kbd>
      </div>
      <div class="mc-search-results" role="listbox"></div>
    </div>
  `;
  document.body.appendChild(palette);
  input = palette.querySelector('.mc-search-input');
  resultsEl = palette.querySelector('.mc-search-results');

  palette.querySelector('.mc-search-backdrop').addEventListener('click', closePalette);
  input.addEventListener('input', () => {
    activeIndex = 0;
    renderResults(input.value);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closePalette();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveActive(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveActive(-1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      selectActive();
    }
  });
}

function createNavbarButton() {
  const rightItems = document.querySelector('.navbar__items--right');
  if (!rightItems || document.querySelector('.mc-navbar-search')) return false;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'mc-navbar-search';
  button.innerHTML = `
    ${iconSvg('search', 'mc-icon mc-navbar-search-icon')}
    <span class="mc-navbar-search-label">Search Docs</span>
    <kbd>${isMac ? '⌘' : 'Ctrl'} K</kbd>
  `;
  button.addEventListener('click', () => openPalette());
  rightItems.prepend(button);
  return true;
}

function watchNavbarButton() {
  if (createNavbarButton()) return;
  const observer = new MutationObserver(() => {
    if (createNavbarButton()) observer.disconnect();
  });
  observer.observe(document.body, { childList: true, subtree: true });
  window.setTimeout(() => observer.disconnect(), 10000);
}

function addIconToLink(link) {
  if (!link || link.dataset.mcIconAdded === 'true') return;
  if (link.querySelector('.mc-nav-icon')) return;
  const label = String(link.textContent || '').trim();
  if (!label) return;
  const href = link.getAttribute('href') || link.getAttribute('to') || '';
  const icon = document.createElement('span');
  icon.className = 'mc-nav-icon';
  icon.innerHTML = iconSvg(iconNameForLabel(label, href), 'mc-icon');
  link.prepend(icon);
  link.dataset.mcIconAdded = 'true';
}

function decorateDocLinks() {
  document
    .querySelectorAll(
      '.navbar__link, .dropdown__link, .menu__link, .footer__link, .footer__link-item, .pagination-nav__link',
    )
    .forEach(addIconToLink);
}

function watchDocLinkIcons() {
  decorateDocLinks();
  const observer = new MutationObserver(decorateDocLinks);
  observer.observe(document.body, { childList: true, subtree: true });
}

async function loadIndex() {
  try {
    const response = await fetch(SEARCH_INDEX_URL, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Search index HTTP ${response.status}`);
    const data = await response.json();
    records = Array.isArray(data.records) ? data.records : [];
  } catch (error) {
    console.warn('[MetaCells docs] Search index failed to load', error);
  }
}

function bindKeyboard() {
  document.addEventListener('keydown', (event) => {
    const isShortcut = (isMac ? event.metaKey : event.ctrlKey) && event.key.toLowerCase() === 'k';
    if (!isShortcut) return;
    event.preventDefault();
    openPalette();
  });
}

async function initSearch() {
  createPalette();
  watchNavbarButton();
  watchDocLinkIcons();
  bindKeyboard();
  await loadIndex();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initSearch, { once: true });
} else {
  initSearch();
}
