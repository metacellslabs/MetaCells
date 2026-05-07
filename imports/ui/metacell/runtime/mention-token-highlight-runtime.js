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

export function renderMentionTokensHtml(value) {
  var text = String(value == null ? '' : value);
  if (!text) return '';
  var pattern =
    /(^|[^@A-Za-z0-9_])(@@?)(\$?[A-Za-z]+\$?[0-9]+(?::\$?[A-Za-z]+\$?[0-9]+)?|[A-Za-z_][A-Za-z0-9_-]*)/g;
  var html = '';
  var lastIndex = 0;
  var match;
  while ((match = pattern.exec(text))) {
    var start = match.index;
    var leading = String(match[1] || '');
    var marker = String(match[2] || '');
    var tokenBody = String(match[3] || '');
    var tokenStart = start + leading.length;
    html += escapeHtmlWithBreaks(text.slice(lastIndex, tokenStart));
    html +=
      "<span class='mention-token-highlight'>" +
      escapeHtml(marker + tokenBody) +
      '</span>';
    lastIndex = tokenStart + marker.length + tokenBody.length;
  }
  html += escapeHtmlWithBreaks(text.slice(lastIndex));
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
  mirror.innerHTML = renderMentionTokensHtml(control.value || '');
  mirror.dataset.empty = String(control.value || '') ? 'false' : 'true';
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
  control.classList.add('mention-token-highlight-control');
  var sync = function () {
    syncMentionTokenHighlight(control);
  };
  control.addEventListener('input', sync);
  control.addEventListener('scroll', sync, { passive: true });
  control.addEventListener('focus', sync);
  control.addEventListener('blur', sync);
  sync();
}
