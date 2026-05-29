export function getMissingAttachmentJobMessage(attachment, stale = false) {
  const source = attachment && typeof attachment === 'object' ? attachment : {};
  if (source.generated === true) {
    const mimeType = String(source.type || '').trim().toLowerCase();
    const kind = mimeType.indexOf('video/') === 0
      ? 'Video'
      : mimeType.indexOf('image/') === 0
        ? 'Image'
        : mimeType.indexOf('audio/') === 0
          ? 'Audio'
          : 'Media';
    return stale
      ? `${kind} generation state is stale. Click Update to generate it.`
      : `${kind} generation has not started yet. Click Update to generate it.`;
  }
  return stale
    ? 'File conversion state is stale. Try attaching the file again.'
    : 'File conversion job was not found. Try attaching the file again.';
}
