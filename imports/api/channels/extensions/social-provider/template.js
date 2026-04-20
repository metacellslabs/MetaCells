function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeList(values) {
  return Array.isArray(values)
    ? values.map((item) => normalizeText(item)).filter(Boolean)
    : [];
}

function buildFieldOverrideMap(value) {
  const source = asPlainObject(value);
  return Object.keys(source).reduce((result, key) => {
    const normalizedKey = normalizeText(key);
    if (!normalizedKey) return result;
    result[normalizedKey] = asPlainObject(source[key]);
    return result;
  }, {});
}

function normalizeBoolean(value, fallback = false) {
  return typeof value === 'boolean' ? value : fallback;
}

function appendBlueprintNotes(notes, note) {
  const normalizedNote = normalizeText(note);
  if (!normalizedNote) return normalizeList(notes);
  const output = normalizeList(notes);
  if (!output.includes(normalizedNote)) {
    output.push(normalizedNote);
  }
  return output;
}

function normalizeFeatures(input) {
  const source = asPlainObject(input);
  return {
    supportsOAuth: normalizeBoolean(source.supportsOAuth, true),
    supportsPublishing: normalizeBoolean(source.supportsPublishing, true),
    supportsTextPosts: normalizeBoolean(source.supportsTextPosts, false),
    supportsImagePosts: normalizeBoolean(source.supportsImagePosts, false),
    supportsVideoPosts: normalizeBoolean(source.supportsVideoPosts, false),
    supportsShortVideo: normalizeBoolean(source.supportsShortVideo, false),
    supportsComments: normalizeBoolean(source.supportsComments, false),
    supportsCommentReplies: normalizeBoolean(source.supportsCommentReplies, false),
    supportsInsights: normalizeBoolean(source.supportsInsights, false),
    supportsPolling: normalizeBoolean(source.supportsPolling, false),
    supportsWebhooks: normalizeBoolean(source.supportsWebhooks, false),
    supportsMultiAccount: normalizeBoolean(source.supportsMultiAccount, false),
  };
}

export function defineSocialProviderBlueprint(definition) {
  const source = asPlainObject(definition);
  return {
    id: normalizeText(source.id || source.connectorId),
    connectorId: normalizeText(source.connectorId),
    providerKey: normalizeText(source.providerKey || source.id || source.connectorId),
    name: normalizeText(source.name || source.provider || source.connectorId),
    provider: normalizeText(source.provider || source.name || source.connectorId),
    providerTemplate: 'social-provider',
    status: normalizeText(source.status || 'planned'),
    maturity: normalizeText(source.maturity || source.status || 'planned'),
    docs: normalizeList(source.docs),
    summary: normalizeText(source.summary),
    popularMethods: normalizeList(source.popularMethods),
    entities: normalizeList(source.entities),
    features: normalizeFeatures(source.features),
    notes: appendBlueprintNotes(
      source.notes,
      'Large media, generated content, and fetched channel payloads must stay outside workbook/runtimeWorkbook; keep only metadata plus artifact/cache refs in cells.',
    ),
  };
}

export function buildGenericSocialProviderSettingsFields(options = {}) {
  const source = asPlainObject(options);
  const providerName = normalizeText(source.providerName || 'Social provider');
  const accountIdKey = normalizeText(source.accountIdKey || 'accountId');
  const accountIdLabel = normalizeText(source.accountIdLabel || 'Account ID');
  const defaultLabel = normalizeText(source.defaultLabel || source.providerKey || 'social');
  const apiBaseUrl = normalizeText(source.apiBaseUrl);
  const extraFields = Array.isArray(source.extraFields) ? source.extraFields : [];
  const hiddenKeys = new Set(normalizeList(source.hiddenKeys));
  const fieldOverrides = buildFieldOverrideMap(source.fieldOverrides);

  return [
    {
      key: 'label',
      label: 'Channel label',
      type: 'text',
      placeholder: defaultLabel,
      defaultValue: defaultLabel,
    },
    { key: 'enabled', label: 'Enabled', type: 'checkbox', defaultValue: true },
    {
      key: 'accessToken',
      label: 'Access token',
      type: 'password',
      placeholder: `${providerName} OAuth access token`,
      defaultValue: '',
    },
    {
      key: accountIdKey,
      label: accountIdLabel,
      type: 'text',
      placeholder: '1234567890',
      defaultValue: '',
    },
    {
      key: 'apiBaseUrl',
      label: 'API base URL',
      type: 'text',
      placeholder: apiBaseUrl || `${providerName} API base URL`,
      defaultValue: apiBaseUrl,
    },
    {
      key: 'defaultCaption',
      label: 'Default caption',
      type: 'text',
      placeholder: 'Optional default caption',
      defaultValue: '',
    },
    {
      key: 'defaultImageUrl',
      label: 'Default image URL',
      type: 'text',
      placeholder: 'https://...',
      defaultValue: '',
    },
    {
      key: 'defaultVideoUrl',
      label: 'Default video URL',
      type: 'text',
      placeholder: 'https://...',
      defaultValue: '',
    },
    {
      key: 'pollLookbackDays',
      label: 'Poll lookback days',
      type: 'number',
      placeholder: '14',
      defaultValue: 14,
    },
    {
      key: 'mediaLimit',
      label: 'Recent media limit',
      type: 'number',
      placeholder: '10',
      defaultValue: 10,
    },
    {
      key: 'commentsLimit',
      label: 'Comments per media limit',
      type: 'number',
      placeholder: '25',
      defaultValue: 25,
    },
  ]
    .concat(extraFields)
    .map((field) => {
      const key = normalizeText(field && field.key);
      const override = fieldOverrides[key];
      return {
        ...(field && typeof field === 'object' ? field : {}),
        ...(override && typeof override === 'object' ? override : {}),
        ...(hiddenKeys.has(key) ? { hidden: true } : {}),
      };
    });
}

export function buildGenericSocialProviderHelp(options = {}) {
  const source = asPlainObject(options);
  const providerName = normalizeText(source.providerName || 'Social provider');
  const extraHelp = normalizeList(source.extraHelp);
  const connectOnly = normalizeBoolean(source.connectOnly, false);
  return [
    connectOnly
      ? `Configure the ${providerName} app credentials and connect the remote account through OAuth.`
      : `Configure the ${providerName} OAuth token plus the remote account/page/user ID for the channel.`,
    'The social-provider template is meant for outbound publishing plus inbound comment/feed polling and post analytics.',
    'Use channel blueprints/packages for reusable metadata, then keep connector-specific OAuth and media upload behavior in the runtime handler.',
    'Do not persist large media bodies, generated captions, or fetched channel payloads inline in workbook/runtimeWorkbook; persist refs and hydrate the content only when preview or server compute needs it.',
  ].concat(extraHelp);
}
