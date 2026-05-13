var COLOR_PROPERTY_FALLBACKS = {
  backgroundColor: 'transparent',
  borderTopColor: 'transparent',
  borderRightColor: 'transparent',
  borderBottomColor: 'transparent',
  borderLeftColor: 'transparent',
  caretColor: '#111827',
  color: '#111827',
  fill: '#111827',
  outlineColor: 'transparent',
  stroke: '#111827',
  textDecorationColor: '#111827',
};

var COLOR_PROPERTIES = Object.keys(COLOR_PROPERTY_FALLBACKS);

function clampByte(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(255, Math.round(value)));
}

function parseCssColorComponent(value) {
  var text = String(value || '').trim();
  if (!text) return null;
  if (text.endsWith('%')) {
    var percent = Number(text.slice(0, -1));
    return Number.isFinite(percent) ? (percent / 100) * 255 : null;
  }
  var number = Number(text);
  if (!Number.isFinite(number)) return null;
  return Math.abs(number) <= 1 ? number * 255 : number;
}

function parseCssAlphaComponent(value) {
  var text = String(value || '').trim();
  if (!text) return null;
  if (text.endsWith('%')) {
    var percent = Number(text.slice(0, -1));
    return Number.isFinite(percent) ? Math.max(0, Math.min(1, percent / 100)) : null;
  }
  var number = Number(text);
  if (!Number.isFinite(number)) return null;
  return Math.max(0, Math.min(1, number));
}

function normalizeCssColorFunction(value) {
  var match = String(value || '')
    .trim()
    .match(/^color\(\s*([a-z0-9-]+)\s+(.+)\)$/i);
  if (!match) return '';
  var colorSpace = String(match[1] || '').toLowerCase();
  if (
    colorSpace !== 'srgb' &&
    colorSpace !== 'srgb-linear' &&
    colorSpace !== 'display-p3' &&
    colorSpace !== 'a98-rgb' &&
    colorSpace !== 'prophoto-rgb' &&
    colorSpace !== 'rec2020'
  ) {
    return '';
  }
  var body = String(match[2] || '').trim();
  var alpha = 1;
  var slashIndex = body.indexOf('/');
  if (slashIndex !== -1) {
    var parsedAlpha = parseCssAlphaComponent(body.slice(slashIndex + 1));
    if (parsedAlpha == null) return '';
    alpha = parsedAlpha;
    body = body.slice(0, slashIndex).trim();
  }
  var parts = body.split(/\s+/).filter(Boolean);
  if (parts.length < 3) return '';
  var red = parseCssColorComponent(parts[0]);
  var green = parseCssColorComponent(parts[1]);
  var blue = parseCssColorComponent(parts[2]);
  if (red == null || green == null || blue == null) return '';
  if (alpha < 1) {
    return (
      'rgba(' +
      clampByte(red) +
      ', ' +
      clampByte(green) +
      ', ' +
      clampByte(blue) +
      ', ' +
      alpha.toFixed(4).replace(/0+$/, '').replace(/\.$/, '') +
      ')'
    );
  }
  return 'rgb(' + clampByte(red) + ', ' + clampByte(green) + ', ' + clampByte(blue) + ')';
}

function containsUnsupportedCanvasColor(value) {
  return /\b(?:color|color-mix|lab|lch|oklab|oklch)\(/i.test(String(value || ''));
}

export function normalizeHtml2CanvasColor(value, fallback) {
  var text = String(value || '').trim();
  if (!text) return fallback;
  if (!containsUnsupportedCanvasColor(text)) return text;
  var normalized = normalizeCssColorFunction(text);
  return normalized || fallback;
}

function sanitizeColorProperty(clonedElement, computedStyle, property) {
  var fallback = COLOR_PROPERTY_FALLBACKS[property] || 'transparent';
  var value = computedStyle[property];
  clonedElement.style[property] = normalizeHtml2CanvasColor(value, fallback);
}

function sanitizeComplexPaintProperty(clonedElement, computedStyle, property) {
  var value = String(computedStyle[property] || '').trim();
  if (!value || value === 'none') return;
  clonedElement.style[property] = containsUnsupportedCanvasColor(value) ? 'none' : value;
}

export function sanitizeHtml2CanvasClone(clonedDocument, sourceRoot, clonedRoot) {
  if (!clonedDocument || !sourceRoot || !clonedRoot) return;
  var sourceWindow =
    sourceRoot.ownerDocument && sourceRoot.ownerDocument.defaultView
      ? sourceRoot.ownerDocument.defaultView
      : typeof window !== 'undefined'
        ? window
        : null;
  if (!sourceWindow || typeof sourceWindow.getComputedStyle !== 'function') return;
  var sourceElements = [sourceRoot].concat(Array.from(sourceRoot.querySelectorAll('*')));
  var clonedElements = [clonedRoot].concat(Array.from(clonedRoot.querySelectorAll('*')));
  sourceElements.forEach(function (sourceElement, index) {
    var clonedElement = clonedElements[index];
    if (!sourceElement || !clonedElement || !clonedElement.style) return;
    var computedStyle = sourceWindow.getComputedStyle(sourceElement);
    COLOR_PROPERTIES.forEach(function (property) {
      sanitizeColorProperty(clonedElement, computedStyle, property);
    });
    sanitizeComplexPaintProperty(clonedElement, computedStyle, 'backgroundImage');
    sanitizeComplexPaintProperty(clonedElement, computedStyle, 'boxShadow');
    sanitizeComplexPaintProperty(clonedElement, computedStyle, 'textShadow');
  });
}

export function isUnsupportedHtml2CanvasColorError(error) {
  var message = String((error && error.message) || error || '').toLowerCase();
  return (
    message.indexOf('unsupported color function') !== -1 ||
    message.indexOf('attempting to parse an unsupported color function') !== -1
  );
}

export async function withSanitizedHtml2CanvasTarget(sourceRoot, callback) {
  if (
    !sourceRoot ||
    !sourceRoot.ownerDocument ||
    !sourceRoot.ownerDocument.body ||
    typeof sourceRoot.cloneNode !== 'function'
  ) {
    return callback(sourceRoot);
  }
  var clonedRoot = sourceRoot.cloneNode(true);
  if (!clonedRoot || !clonedRoot.style) {
    return callback(sourceRoot);
  }
  clonedRoot.style.position = 'fixed';
  clonedRoot.style.left = '-100000px';
  clonedRoot.style.top = '0';
  clonedRoot.style.width = Math.max(1, Math.round(sourceRoot.scrollWidth || sourceRoot.clientWidth || 1)) + 'px';
  clonedRoot.style.height =
    Math.max(1, Math.round(sourceRoot.scrollHeight || sourceRoot.clientHeight || 1)) + 'px';
  clonedRoot.style.pointerEvents = 'none';
  clonedRoot.style.opacity = '1';
  clonedRoot.setAttribute('aria-hidden', 'true');
  sanitizeHtml2CanvasClone(sourceRoot.ownerDocument, sourceRoot, clonedRoot);
  sourceRoot.ownerDocument.body.appendChild(clonedRoot);
  try {
    if ('scrollLeft' in clonedRoot) clonedRoot.scrollLeft = sourceRoot.scrollLeft || 0;
    if ('scrollTop' in clonedRoot) clonedRoot.scrollTop = sourceRoot.scrollTop || 0;
    sanitizeHtml2CanvasClone(sourceRoot.ownerDocument, sourceRoot, clonedRoot);
    return await callback(clonedRoot);
  } finally {
    if (clonedRoot.parentNode) {
      clonedRoot.parentNode.removeChild(clonedRoot);
    }
  }
}
