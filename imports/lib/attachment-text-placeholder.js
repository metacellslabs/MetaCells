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
