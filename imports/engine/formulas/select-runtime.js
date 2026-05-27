export const SELECT_DISPLAY_PREFIX = '__SELECT__:';

function parseAttachmentSource(value) {
  const text = String(value == null ? '' : value);
  if (text.indexOf('__ATTACHMENT__:') !== 0) return null;
  try {
    const parsed = JSON.parse(text.slice('__ATTACHMENT__:'.length));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_error) {
    return null;
  }
}

function serializeAttachmentSource(attachment) {
  return '__ATTACHMENT__:' + JSON.stringify(attachment || {});
}

function inferAttachmentKind(attachment) {
  const source = attachment && typeof attachment === 'object' ? attachment : {};
  const generatedAs = String(source.generatedAs || '').trim().toLowerCase();
  const type = String(source.type || source.mimeType || '').trim().toLowerCase();
  const name = String(source.name || '').trim().toLowerCase();
  if (generatedAs === 'image' || type.indexOf('image/') === 0 || /\.(png|jpe?g|gif|webp|svg)$/i.test(name)) {
    return 'image';
  }
  if (generatedAs === 'video' || type.indexOf('video/') === 0 || /\.(mp4|mov|webm|m4v)$/i.test(name)) {
    return 'video';
  }
  if (generatedAs === 'audio' || type.indexOf('audio/') === 0 || /\.(mp3|wav|m4a|ogg)$/i.test(name)) {
    return 'audio';
  }
  if (generatedAs === 'pdf' || type === 'application/pdf' || /\.pdf$/i.test(name)) {
    return 'pdf';
  }
  if (generatedAs || type || source.artifactId || source.binaryArtifactId) {
    return 'artifact';
  }
  return 'file';
}

function inferAttachmentLabel(attachment, fallback) {
  const source = attachment && typeof attachment === 'object' ? attachment : {};
  return (
    String(source.name || '').trim() ||
    String(source.title || '').trim() ||
    String(source.generatedAs || '').trim() ||
    String(source.type || source.mimeType || '').trim() ||
    String(fallback || '').trim() ||
    'Attached file'
  );
}

function normalizeSelectOptionItem(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : null;
  if (source) {
    const attachment =
      source.attachment && typeof source.attachment === 'object'
        ? source.attachment
        : parseAttachmentSource(source.value);
    const itemValue = attachment
      ? String(source.value || serializeAttachmentSource(attachment))
      : String(source.value == null ? source.label || '' : source.value);
    const label = attachment
      ? inferAttachmentLabel(attachment, source.label || itemValue)
      : String(source.label == null ? itemValue : source.label).trim();
    if (!itemValue || !label) return null;
    const option = {
      label,
      value: itemValue,
      kind: String(source.kind || (attachment ? inferAttachmentKind(attachment) : 'text')),
    };
    if (attachment) option.attachment = attachment;
    if (String(source.thumbnailUrl || '').trim()) {
      option.thumbnailUrl = String(source.thumbnailUrl || '').trim();
    }
    return option;
  }

  const text = String(value == null ? '' : value).trim();
  if (!text) return null;
  const attachment = parseAttachmentSource(text);
  if (attachment) {
    return {
      label: inferAttachmentLabel(attachment, text),
      value: text,
      kind: inferAttachmentKind(attachment),
      attachment,
    };
  }
  return {
    label: text,
    value: text,
    kind: 'text',
  };
}

export function normalizeSelectOptionItems(values) {
  const source = Array.isArray(values) ? values : [];
  const seen = new Set();
  const result = [];
  for (let i = 0; i < source.length; i += 1) {
    const option = normalizeSelectOptionItem(source[i]);
    if (!option || seen.has(option.value)) continue;
    seen.add(option.value);
    result.push(option);
  }
  return result;
}

export function normalizeSelectOptions(values) {
  return normalizeSelectOptionItems(values).map((option) => option.label);
}

export function buildSelectDisplayValue(options, selected) {
  const optionItems = normalizeSelectOptionItems(options);
  const selectedValue = String(selected == null ? '' : selected);
  const selectedOption =
    optionItems.find((option) => option.value === selectedValue) ||
    optionItems.find((option) => option.label === selectedValue) ||
    optionItems[0] ||
    null;
  return (
    SELECT_DISPLAY_PREFIX +
    JSON.stringify({
      options: optionItems,
      selectedValue: selectedOption ? selectedOption.value : selectedValue,
      selected: selectedOption ? selectedOption.label : selectedValue,
    })
  );
}

export function parseSelectDisplayValue(value) {
  const text = String(value == null ? '' : value);
  if (text.indexOf(SELECT_DISPLAY_PREFIX) !== 0) return null;
  try {
    const parsed = JSON.parse(text.substring(SELECT_DISPLAY_PREFIX.length));
    if (!parsed || typeof parsed !== 'object') return null;
    const optionItems = normalizeSelectOptionItems(parsed.options);
    const selectedValue = String(
      parsed.selectedValue == null ? parsed.selected || '' : parsed.selectedValue,
    );
    const selectedOption =
      optionItems.find((option) => option.value === selectedValue) ||
      optionItems.find((option) => option.label === String(parsed.selected || '')) ||
      optionItems[0] ||
      null;
    return {
      optionItems,
      options: optionItems.map((option) => option.label),
      selectedValue: selectedOption ? selectedOption.value : selectedValue,
      selected: selectedOption
        ? selectedOption.label
        : String(parsed.selected == null ? selectedValue : parsed.selected),
    };
  } catch (_error) {
    return null;
  }
}

export function isSelectFormulaRaw(value) {
  return /^\s*=\s*SELECT\s*\(/i.test(String(value || ''));
}
