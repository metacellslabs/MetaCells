export function isAttachmentTextPlaceholder(value) {
  var text = String(value == null ? '' : value).trim();
  if (!text) return false;
  return (
    /^\[\s*attached file\s*:[^\]]+\]$/i.test(text) ||
    /^<\s*attached file\s*:[^>]+>$/i.test(text)
  );
}
