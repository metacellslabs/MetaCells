function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeHtmlWithBreaks(value) {
  return escapeHtml(value).replace(/\r\n?/g, '\n').replace(/\n/g, '<br>');
}

function getControlText(control) {
  if (!control) return '';
  if ('value' in control) return String(control.value == null ? '' : control.value);
  return String(control.textContent == null ? '' : control.textContent);
}

export function collectMentionTokenRanges(value) {
  var text = String(value == null ? '' : value);
  if (!text) return [];
  var pattern =
    /(^|[^@A-Za-z0-9_:/<])((?:_)?@@?(?:(?:'[^']+'|[A-Za-z][A-Za-z0-9 _-]*)!)?\$?[A-Za-z]+\$?[0-9]+(?::\$?[A-Za-z]+\$?[0-9]+|:\$?[0-9]+)?|(?:_)?@@?[A-Za-z_][A-Za-z0-9_-]*|\/[A-Za-z][A-Za-z0-9_-]*)/g;
  var ranges = [];
  var match;
  while ((match = pattern.exec(text))) {
    var start = match.index;
    var leading = String(match[1] || '');
    var token = String(match[2] || '');
    var tokenStart = start + leading.length;
    var marker = '@';
    var bodyStart = 1;
    var kind = 'mention';
    if (token.charAt(0) === '/') {
      marker = '/';
      bodyStart = 1;
      kind = 'channel';
    } else {
      var markerStart = token.indexOf('@');
      marker = token.slice(markerStart, markerStart + 2) === '@@' ? '@@' : '@';
      bodyStart = markerStart + marker.length;
      if (markerStart > 0) {
        kind = 'raw-source';
      } else if (marker === '@@') {
        kind = 'hidden-context';
      }
    }
    ranges.push({
      start: tokenStart,
      end: tokenStart + token.length,
      token: token,
      marker: marker,
      body: token.slice(bodyStart),
      kind: kind,
    });
  }
  return ranges;
}

export function buildMentionTokenParts(value) {
  var text = String(value == null ? '' : value);
  var ranges = collectMentionTokenRanges(text);
  if (!ranges.length) return text ? [{ type: 'text', text: text }] : [];
  var parts = [];
  var lastIndex = 0;
  for (var i = 0; i < ranges.length; i++) {
    var range = ranges[i];
    if (range.start > lastIndex) {
      parts.push({
        type: 'text',
        text: text.slice(lastIndex, range.start),
      });
    }
    parts.push({
      type: 'mention',
      text: text.slice(range.start, range.end),
      start: range.start,
      end: range.end,
      kind: range.kind,
    });
    lastIndex = range.end;
  }
  if (lastIndex < text.length) {
    parts.push({
      type: 'text',
      text: text.slice(lastIndex),
    });
  }
  return parts;
}

export function renderMentionTokensHtml(value, options) {
  var opts = options && typeof options === 'object' ? options : {};
  var parts = buildMentionTokenParts(value);
  if (!parts.length) return '';
  var html = '';
  for (var i = 0; i < parts.length; i++) {
    var part = parts[i];
    if (part.type !== 'mention') {
      html += escapeHtmlWithBreaks(part.text);
      continue;
    }
    if (opts.hideHiddenContext === true && part.kind === 'hidden-context') {
      continue;
    }
    html +=
      "<span class='mention-token-highlight'>" +
      escapeHtml(part.text) +
      '</span>';
  }
  return html;
}

function resolveMentionMirror(control) {
  if (!control || !control.parentElement) return null;
  var parent = control.parentElement;
  var mirror =
    parent.querySelector &&
    parent.querySelector(':scope > .mention-token-input-mirror');
  if (mirror) return mirror;
  if (
    control.classList &&
    control.classList.contains('cell-anchor-input') &&
    parent.ownerDocument
  ) {
    mirror = parent.ownerDocument.createElement('div');
    mirror.className = 'mention-token-input-mirror cell-edit-mention-mirror';
    mirror.setAttribute('aria-hidden', 'true');
    parent.appendChild(mirror);
    return mirror;
  }
  return null;
}

function shouldShowControlMirror(control) {
  if (!control) return false;
  if (
    control.classList &&
    control.classList.contains('cell-anchor-input')
  ) {
    return (
      control.classList.contains('editing') &&
      !control.classList.contains('overlay-source-editing')
    );
  }
  return true;
}

export function syncMentionTokenHighlight(control) {
  var mirror = resolveMentionMirror(control);
  if (!mirror || !control) return false;
  var visible = shouldShowControlMirror(control);
  mirror.hidden = !visible;
  if (!visible) return true;
  var text = getControlText(control);
  mirror.innerHTML = renderMentionTokensHtml(text);
  mirror.dataset.empty = text ? 'false' : 'true';
  if (typeof control.scrollTop === 'number') {
    mirror.scrollTop = control.scrollTop;
  }
  if (typeof control.scrollLeft === 'number') {
    mirror.scrollLeft = control.scrollLeft;
  }
  return true;
}

export function bindMentionTokenHighlight(control) {
  if (!control || control.__metacellsMentionTokenHighlightBound) return;
  control.__metacellsMentionTokenHighlightBound = true;
  if (control.classList && typeof control.classList.add === 'function') {
    control.classList.add('mention-token-highlight-control');
  }
  var sync = function () {
    syncMentionTokenHighlight(control);
  };
  control.addEventListener('input', sync);
  control.addEventListener('scroll', sync, { passive: true });
  control.addEventListener('focus', sync);
  control.addEventListener('blur', sync);
  sync();
}
