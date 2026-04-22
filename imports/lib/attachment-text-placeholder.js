export function isAttachmentTextPlaceholder(value) {
  var text = String(value == null ? '' : value).trim();
  if (!text) return false;
  var normalized = text
    .replace(/^(?:[-*+]\s+|\d+\.\s+)/, '')
    .trim();
  return (
    /^\[\s*attached file\s*:[^\]]+\]$/i.test(normalized) ||
    /^<\s*attached file\s*:[^>]+>$/i.test(normalized) ||
    /^attached file\s*:\s*.+$/i.test(normalized)
  );
}

export function isAttachmentTextLikelyBinary(value) {
  var text = String(value == null ? '' : value);
  if (!text) return false;
  if (/^PK[\u0000-\u001f]/.test(text)) return true;
  if (text.indexOf('\u0000') !== -1) return true;

  var sample = text.slice(0, 4096);
  var suspicious = 0;
  var replacement = 0;
  var measured = 0;

  for (var index = 0; index < sample.length; index += 1) {
    var code = sample.charCodeAt(index);
    measured += 1;
    if (code === 65533) {
      replacement += 1;
      continue;
    }
    if (code === 9 || code === 10 || code === 13) continue;
    if (code >= 32 && code !== 127) continue;
    suspicious += 1;
  }

  if (!measured) return false;
  if (replacement / measured >= 0.01) return true;
  if (suspicious / measured >= 0.02) return true;
  return false;
}

export function shouldPreferAttachmentArtifactContent(value) {
  return (
    isAttachmentTextPlaceholder(value) ||
    isAttachmentTextLikelyBinary(value)
  );
}
