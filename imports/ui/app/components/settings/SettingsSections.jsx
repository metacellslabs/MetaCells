import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  providerHasMatchingTest,
  providerLooksConfigured,
} from '../../../../api/settings/provider-status.js';
import {
  getDefaultShortenerApiBaseUrl,
} from '../../../../../lib/service-defaults.js';
import { Link } from '../../router.jsx';
import { ServiceBadge } from '../icons/ServiceBadge.jsx';
import { UniversalSearchBox } from '../UniversalSearchBox.jsx';

const INSTAGRAM_VISIBLE_CHANNEL_SETTING_KEYS = new Set([
  'defaultPublishKind',
]);

const GOOGLE_DRIVE_VISIBLE_CHANNEL_SETTING_KEYS = new Set([
  'workspaceFolderName',
  'autoCreateWorkspaceFolder',
]);
const CAPABILITY_DEFAULT_ROWS = [
  { key: 'text2text', label: 'Text', hint: 'Default text generation' },
  { key: 'image2text', label: 'Vision', hint: 'Describe file-cell images' },
  { key: 'imageGeneration', label: 'Image', hint: '=IMAGE' },
  { key: 'videoGeneration', label: 'Video', hint: '=VIDEO' },
  { key: 'audioGeneration', label: 'Speak', hint: '=SPEAK' },
];
const CAPABILITY_ALIASES = {
  text2text: ['text2text', 'chat', 'textGeneration'],
  image2text: ['image2text', 'vision', 'imageUnderstanding'],
  imageGeneration: ['imageGeneration', 'text2image'],
  videoGeneration: ['videoGeneration', 'text2video'],
  audioGeneration: ['audioGeneration', 'text2audio'],
};
const SHORTENER_API_URL_PLACEHOLDER = getDefaultShortenerApiBaseUrl();

function buildCapabilityChips(features) {
  const source = features && typeof features === 'object' ? features : {};
  const preferred = [
    ['supportsKyc', 'KYC'],
    ['supportsVirtualCards', 'Virtual'],
    ['supportsPhysicalCards', 'Physical'],
    ['supportsSensitiveReveal', 'Sensitive'],
    ['supportsCardOrders', 'Orders'],
    ['supportsPrograms', 'Programs'],
    ['supportsPermissions', 'Permissions'],
    ['supportsLimits', 'Limits'],
    ['supportsReferences', 'References'],
    ['supportsContacts', 'Contacts'],
    ['supportsRelayedAuthorisation', 'Relayed auth'],
    ['supportsOAuth', 'OAuth'],
    ['supportsPublishing', 'Publish'],
    ['supportsTextPosts', 'Text'],
    ['supportsImagePosts', 'Images'],
    ['supportsVideoPosts', 'Video'],
    ['supportsShortVideo', 'Short video'],
    ['supportsComments', 'Comments'],
    ['supportsCommentReplies', 'Replies'],
    ['supportsInsights', 'Insights'],
    ['supportsPolling', 'Polling'],
    ['supportsWebhooks', 'Webhooks'],
    ['supportsMultiAccount', 'Multi-account'],
  ];
  return preferred
    .filter(([key]) => !!source[key])
    .map(([, label]) => label)
    .slice(0, 6);
}

function normalizeSettingsSearchText(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function renderSettingsInlineMarkdown(text, keyPrefix = 'settings-md') {
  const source = String(text == null ? '' : text);
  const tokens = source.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g);
  return tokens.map((token, index) => {
    const key = `${keyPrefix}-${index}`;
    if (/^`[^`]+`$/.test(token)) {
      return <code key={key}>{token.slice(1, -1)}</code>;
    }
    if (/^\*\*[^*]+\*\*$/.test(token)) {
      return <strong key={key}>{renderSettingsInlineMarkdown(token.slice(2, -2), key)}</strong>;
    }
    if (/^\*[^*]+\*$/.test(token)) {
      return <em key={key}>{renderSettingsInlineMarkdown(token.slice(1, -1), key)}</em>;
    }
    const linkMatch = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (linkMatch) {
      const href = String(linkMatch[2] || '').trim();
      const safeHref = /^(https?:|\/|#)/i.test(href) ? href : '#';
      return (
        <a key={key} href={safeHref} target="_blank" rel="noreferrer">
          {linkMatch[1]}
        </a>
      );
    }
    return <Fragment key={key}>{token}</Fragment>;
  });
}

function normalizePublicImageUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  try {
    const url = new URL(text);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return url.toString();
  } catch (_error) {
    return '';
  }
}

function getAccountAvatarUrl(channel, draft, settings) {
  return normalizePublicImageUrl(
    draft?.accountAvatarUrl ||
      draft?.profilePictureUrl ||
      settings?.accountAvatarUrl ||
      settings?.profilePictureUrl ||
      channel?.accountAvatarUrl ||
      channel?.profilePictureUrl ||
      channel?.avatarUrl ||
      '',
  );
}

function getAccountAvatarInitials(label) {
  const words = String(label || '')
    .trim()
    .replace(/^@+/, '')
    .split(/[\s._-]+/)
    .filter(Boolean);
  const initials = words
    .slice(0, 2)
    .map((word) => word.slice(0, 1).toUpperCase())
    .join('');
  return initials || 'AC';
}

const CHANNEL_TYPE_LABELS = {
  all: 'All types',
  messenger: 'Messengers',
  'social-media': 'Social media',
  'card-provider': 'Cards',
  channel: 'Other',
};

function resolveChannelEntryType(connector, channel) {
  const connectorId = String(connector?.id || channel?.connectorId || '')
    .trim()
    .toLowerCase();
  const providerTemplate = String(connector?.providerTemplate || '')
    .trim()
    .toLowerCase();
  const connectorType = String(connector?.type || channel?.type || '')
    .trim()
    .toLowerCase();

  if (providerTemplate === 'card-provider') return 'card-provider';
  if (providerTemplate === 'social-provider') return 'social-media';
  if (
    connectorType === 'messenger' ||
    ['telegram', 'slack', 'discord', 'whatsapp'].includes(connectorId)
  ) {
    return 'messenger';
  }
  if (
    connectorType === 'social-media' ||
    ['instagram', 'twitter', 'facebook', 'tiktok', 'linkedin', 'reddit'].includes(connectorId)
  ) {
    return 'social-media';
  }
  return 'channel';
}

function getChannelTypeLabel(type) {
  return CHANNEL_TYPE_LABELS[String(type || '').trim().toLowerCase()] || 'Other';
}

function getChannelConnectionLabel(status, authState) {
  const normalizedStatus = String(status || '').trim().toLowerCase();
  const normalizedAuthState = String(authState || '').trim().toLowerCase();
  if (normalizedStatus === 'connected' || normalizedAuthState === 'connected') return 'Connected';
  if (normalizedStatus === 'oauth-in-progress' || normalizedAuthState === 'oauth-in-progress') {
    return 'Connecting';
  }
  if (normalizedStatus === 'error' || normalizedAuthState === 'error') return 'Needs attention';
  if (normalizedStatus === 'pending-config' || normalizedAuthState === 'pending-config') {
    return 'Not connected';
  }
  return normalizedStatus || normalizedAuthState || 'Not connected';
}

function isSystemLevelChannelEntry(entry) {
  const connectorId = String(entry?.connectorId || entry?.id || entry?.type || '')
    .trim()
    .toLowerCase();
  return (
    connectorId === 'voice' ||
    connectorId === 'google-places' ||
    connectorId === 'cards' ||
    connectorId === 'claude-code' ||
    connectorId === 'google-drive' ||
    connectorId === 'reddit'
  );
}

function getChannelUserIssue(connectorId, issue) {
  const normalizedConnectorId = String(connectorId || '').trim().toLowerCase();
  const normalizedIssue = String(issue || '').trim();
  if (!normalizedIssue) return '';
  if (
    normalizedConnectorId === 'instagram' &&
    /instagram access token is required/i.test(normalizedIssue)
  ) {
    return 'Connect Instagram to finish setup.';
  }
  return normalizedIssue;
}

function draftSettingsToText(settings) {
  if (!settings || typeof settings !== 'object') return '';
  return Object.values(settings)
    .map((value) => {
      if (value == null) return '';
      if (typeof value === 'object') return '';
      return String(value);
    })
    .filter(Boolean)
    .join(' ');
}

function getCapabilityAliases(capabilityKey) {
  const normalized = String(capabilityKey || '').trim();
  if (!normalized) return [];
  return Array.from(new Set(CAPABILITY_ALIASES[normalized] || [normalized]));
}

function getProviderCapabilityConfig(provider, capabilityKey) {
  const capabilities =
    provider && provider.capabilities && typeof provider.capabilities === 'object'
      ? provider.capabilities
      : {};
  const aliases = getCapabilityAliases(capabilityKey);
  for (let index = 0; index < aliases.length; index += 1) {
    const candidate = capabilities[aliases[index]];
    if (candidate && typeof candidate === 'object') return candidate;
  }
  return null;
}

function getLiveModelCatalog(provider) {
  return provider && provider.liveModelCatalog && typeof provider.liveModelCatalog === 'object'
    ? provider.liveModelCatalog
    : null;
}

function getLiveModelsForCapability(provider, capabilityKey) {
  const catalog = getLiveModelCatalog(provider);
  const models = Array.isArray(catalog?.models) ? catalog.models : [];
  const aliases = getCapabilityAliases(capabilityKey);
  return models.filter((model) => {
    if (
      String(capabilityKey || '').trim() === 'image2text' &&
      modelSupportsImageInput(provider, model?.id)
    ) {
      return true;
    }
    return aliases.some((alias) => !!(model?.capabilities && model.capabilities[alias] === true));
  });
}

function modelSupportsImageInput(provider, modelId) {
  const providerType = String((provider && provider.type) || '').trim().toLowerCase();
  const modelName = String(modelId || '').trim().toLowerCase();
  if (!providerType || !modelName) return false;
  if (providerType === 'deepseek') {
    return modelName.includes('vl') || modelName.includes('vision');
  }
  if (providerType === 'openai') {
    return modelName.includes('gpt-4o') || modelName.includes('gpt-4.1');
  }
  if (providerType === 'vertex' || providerType === 'bedrock' || providerType === 'corporate') {
    return (
      modelName.includes('vision') ||
      modelName.includes('image') ||
      modelName.includes('gemini') ||
      modelName.includes('claude')
    );
  }
  if (providerType === 'gemini') {
    return modelName.includes('gemini');
  }
  if (providerType === 'lm_studio') {
    return (
      modelName.includes('vision') ||
      modelName.includes('vl') ||
      modelName.includes('vlm') ||
      modelName.includes('llava') ||
      /glm.*\d+v/.test(modelName)
    );
  }
  return false;
}

function providerSupportsCapability(provider, capabilityKey) {
  const liveModels = getLiveModelsForCapability(provider, capabilityKey);
  if (liveModels.length) return true;
  if (getLiveModelCatalog(provider) && capabilityKey !== 'text2text') {
    return false;
  }
  if (capabilityKey === 'image2text') {
    return getProviderModelsForCapability(provider, capabilityKey).some((modelId) =>
      modelSupportsImageInput(provider, modelId),
    );
  }
  const capability = getProviderCapabilityConfig(provider, capabilityKey);
  if (capability) {
    return capability.enabled === true;
  }
  if (capabilityKey === 'text2text') {
    const providerType = String((provider && provider.type) || '').trim().toLowerCase();
    if (providerType === 'image_generator' || providerType === 'local_search') {
      return false;
    }
    return true;
  }
  return false;
}

function getProviderModelsForCapability(provider, capabilityKey) {
  const liveModels = getLiveModelsForCapability(provider, capabilityKey);
  if (liveModels.length) {
    return Array.from(
      new Set(
        liveModels
          .map((item) => String(item?.id || '').trim())
          .filter(Boolean),
      ),
    );
  }
  const models = [];
  const capability = getProviderCapabilityConfig(provider, capabilityKey);
  if (capability) {
    const capabilityDefault = String(
      capability.defaultModelId || capability.model || '',
    ).trim();
    if (capabilityDefault) models.push(capabilityDefault);
    (Array.isArray(capability.models) ? capability.models : []).forEach((item) => {
      const modelId =
        item && typeof item === 'object'
          ? String(item.id || '').trim()
          : String(item || '').trim();
      if (modelId) models.push(modelId);
    });
    if (!models.length && getLiveModelCatalog(provider)) {
      return [];
    }
  }
  const providerDefault = String(
    (provider && (provider.defaultModelId || provider.model)) || '',
  ).trim();
  if (providerDefault) models.push(providerDefault);
  (Array.isArray(provider?.availableModels) ? provider.availableModels : []).forEach((item) => {
    const modelId =
      item && typeof item === 'object'
        ? String(item.id || '').trim()
        : String(item || '').trim();
    if (modelId) models.push(modelId);
  });
  const normalizedModels = Array.from(new Set(models));
  if (capabilityKey === 'image2text') {
    return normalizedModels.filter((modelId) => modelSupportsImageInput(provider, modelId));
  }
  return normalizedModels;
}

export function SettingsTabs({ tabs, activeTab, onSelect }) {
  return (
    <div className="settings-tabs" role="tablist" aria-label="Settings sections">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={activeTab === tab.id}
          className={`settings-tab-button${activeTab === tab.id ? ' active' : ''}`}
          onClick={() => onSelect(tab.id)}
        >
          <span className="settings-tab-button-label">{tab.label}</span>
        </button>
      ))}
    </div>
  );
}

export function SettingsAIProvidersSection(props) {
  const {
    registeredProviders,
    selectedChipId,
    setSelectedChipId,
    providerDrafts,
    providerDraftDirtyById,
    fetchingModelsForId,
    activeProviderId,
    handleProviderDraftChange,
    handleFetchModels,
    handleTestProvider,
    handleSaveProvider,
    handleSaveAndActivate,
    savingProviderId,
    testingProviderId,
  } = props;
  const selectedProvider = registeredProviders.find((p) => p.id === selectedChipId);
  const draft = selectedProvider ? providerDrafts[selectedProvider.id] || selectedProvider : null;
  const liveCatalog = selectedProvider ? getLiveModelCatalog(selectedProvider) : null;
  const models = Array.isArray(liveCatalog?.models) ? liveCatalog.models : [];
  const isFetching = selectedProvider && fetchingModelsForId === selectedProvider.id;
  const isTesting = selectedProvider && testingProviderId === selectedProvider.id;
  const isActive = selectedProvider && activeProviderId === selectedProvider.id;
  const isDirty = !!(
    selectedProvider &&
    providerDraftDirtyById &&
    providerDraftDirtyById[selectedProvider.id]
  );
  const hasMatchingTest = !!(draft && providerHasMatchingTest(draft));
  const looksConfigured = !!(draft && providerLooksConfigured(draft));
  const hasUsableConfig = hasMatchingTest || looksConfigured;
  const isOperatorManagedKey = !!(
    draft &&
    draft.operatorManaged === true &&
    draft.apiKeyConfigured === true
  );
  const canSaveProvider = !!(
    selectedProvider &&
    !savingProviderId &&
    hasUsableConfig &&
    (isActive ? isDirty : true)
  );
  const suggestedModels =
    selectedProvider && Array.isArray(selectedProvider.availableModels)
      ? selectedProvider.availableModels
      : [];
  const hasExplicitModelField = !!(
    selectedProvider &&
    Array.isArray(selectedProvider.fields) &&
    selectedProvider.fields.some((field) => String(field?.key || '').trim() === 'model')
  );
  const showModelField =
    !!selectedProvider &&
    (hasExplicitModelField || models.length > 1 || (!models.length && suggestedModels.length > 1));
  const additionalProviderFields =
    selectedProvider && Array.isArray(selectedProvider.fields)
      ? selectedProvider.fields.filter((field) => {
          const key = String(field?.key || '').trim();
          return (
            !!key &&
            key !== 'baseUrl' &&
            key !== 'apiKey' &&
            key !== 'model' &&
            field.hidden !== true
          );
        })
      : [];
  const hasCredentialHelp =
    selectedProvider &&
    ((Array.isArray(selectedProvider.credentialSteps) &&
      selectedProvider.credentialSteps.length > 0) ||
      (Array.isArray(selectedProvider.credentialLinks) &&
        selectedProvider.credentialLinks.length > 0));
  const activeProvider =
    registeredProviders.find((provider) => provider.id === activeProviderId) ||
    selectedProvider ||
    null;
  const showSelectedConfig = !!(selectedProvider && draft);
  const [isMobileProviderLayout, setIsMobileProviderLayout] = useState(false);
  const [showMobileProviderDetail, setShowMobileProviderDetail] = useState(false);

  useEffect(() => {
    if (!activeProviderId) return;
    setSelectedChipId(activeProviderId);
  }, [activeProviderId, setSelectedChipId]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mediaQuery = window.matchMedia('(max-width: 720px)');
    const syncLayout = () => {
      const mobile = mediaQuery.matches;
      setIsMobileProviderLayout(mobile);
      if (!mobile) {
        setShowMobileProviderDetail(false);
      }
    };
    syncLayout();
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', syncLayout);
      return () => mediaQuery.removeEventListener('change', syncLayout);
    }
    mediaQuery.addListener(syncLayout);
    return () => mediaQuery.removeListener(syncLayout);
  }, []);

  const showProviderList = !isMobileProviderLayout || !showMobileProviderDetail;
  const showProviderDetail = !isMobileProviderLayout || showMobileProviderDetail;

  return (
    <>
      <div className="home-section-head">
        <h2>AI Providers</h2>
      </div>
      {activeProvider ? (
        <div
          className={`settings-provider-browser${isMobileProviderLayout ? ' settings-provider-browser--mobile' : ''}${showMobileProviderDetail ? ' settings-provider-browser--mobile-detail' : ''}`}
        >
          {showProviderList ? (
            <aside className="settings-provider-sidebar">
            <div className="settings-provider-browser-list">
              {registeredProviders.map((provider) => {
                const isSelected = selectedChipId === provider.id;
                const isProviderActive = activeProviderId === provider.id;
                const providerDraft =
                  providerDrafts && providerDrafts[provider.id]
                    ? providerDrafts[provider.id]
                    : provider;
                const providerLooksReady = providerLooksConfigured(providerDraft);
                const isConfigured =
                  (providerHasMatchingTest(providerDraft) || providerLooksReady) &&
                  !(providerDraftDirtyById && providerDraftDirtyById[provider.id]);
                return (
                  <button
                    key={provider.id}
                    type="button"
                    className={`settings-provider-browser-item${isSelected ? ' active' : ''}`}
                    onClick={() => {
                      setSelectedChipId(provider.id);
                      if (isMobileProviderLayout) {
                        setShowMobileProviderDetail(true);
                      }
                    }}
                  >
                    <ServiceBadge
                      kind="provider"
                      id={provider.id}
                      name={provider.name}
                      size="md"
                      className="settings-provider-browser-icon"
                    />
                    <div className="settings-provider-browser-item-head">
                      <div className="settings-provider-browser-item-badges">
                        {isProviderActive ? (
                          <span className="settings-provider-browser-badge">Active</span>
                        ) : null}
                        {isConfigured && !isProviderActive ? (
                          <span className="settings-provider-browser-badge settings-provider-browser-badge-muted">
                            Configured
                          </span>
                        ) : null}
                        {!isConfigured && providerLooksReady ? (
                          <span className="settings-provider-browser-badge settings-provider-browser-badge-muted">
                            Configured
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <div className="settings-provider-browser-item-copy">
                      <strong>{provider.name}</strong>
                    </div>
                  </button>
                );
              })}
            </div>
            </aside>
          ) : null}

          {showProviderDetail ? (
            <div className="settings-provider-detail">
            <div className="settings-provider-config">
              <div className="settings-provider-config-head">
                <div className="settings-provider-title settings-provider-title--stacked">
                  {isMobileProviderLayout ? (
                    <button
                      type="button"
                      className="settings-provider-mobile-back"
                      onClick={() => setShowMobileProviderDetail(false)}
                    >
                      {'<- Back'}
                    </button>
                  ) : null}
                  <div className="settings-provider-detail-title-row">
                    <ServiceBadge
                      kind="provider"
                      id={selectedProvider.id}
                      name={selectedProvider.name}
                      size="md"
                      className="settings-provider-detail-icon"
                    />
                    <strong>{selectedProvider.name}</strong>
                  </div>
                </div>
              </div>
              <p className="settings-provider-note">
                {isActive ? 'Currently used by MetaCells' : 'Available to configure'}
              </p>

              {showSelectedConfig ? (
                <>
              <details className="settings-advanced-block settings-technical-details" open>
                <summary>Provider setup</summary>
                <div className="settings-advanced-content">
              <div className="settings-field">
                <label
                  className="settings-label"
                  htmlFor={`provider-${selectedProvider.id}-baseUrl`}
                >
                  Base URL
                </label>
                <input
                  id={`provider-${selectedProvider.id}-baseUrl`}
                  className="settings-input"
                  type="text"
                  value={String(draft.baseUrl || '')}
                  onChange={(e) =>
                    handleProviderDraftChange(selectedProvider.id, 'baseUrl', e.target.value)
                  }
                  placeholder={
                    selectedProvider.fields?.find((f) => f.key === 'baseUrl')?.placeholder ||
                    'https://...'
                  }
                />
              </div>

              {selectedProvider.fields?.some((f) => f.key === 'apiKey') ? (
                <div className="settings-field">
                  <label
                    className="settings-label"
                    htmlFor={`provider-${selectedProvider.id}-apiKey`}
                  >
                    API Key
                  </label>
                  {isOperatorManagedKey ? (
                    <p className="settings-provider-note">
                      Server-managed key is configured for this provider.
                    </p>
                  ) : (
                    <input
                      id={`provider-${selectedProvider.id}-apiKey`}
                      className="settings-input"
                      type="password"
                      value={String(draft.apiKey || '')}
                      onChange={(e) =>
                        handleProviderDraftChange(selectedProvider.id, 'apiKey', e.target.value)
                      }
                      placeholder={
                        selectedProvider.fields?.find((f) => f.key === 'apiKey')?.placeholder ||
                        'sk-...'
                      }
                    />
                  )}
                </div>
              ) : null}

              {showModelField ? (
                <div className="settings-field">
                  <label
                    className="settings-label"
                    htmlFor={`provider-${selectedProvider.id}-model`}
                  >
                    Model
                  </label>
                  <div className="settings-model-row">
                    {models.length ? (
                      <select
                        id={`provider-${selectedProvider.id}-model`}
                        className="settings-input settings-model-select"
                        value={String(draft.model || '')}
                        onChange={(e) =>
                          handleProviderDraftChange(selectedProvider.id, 'model', e.target.value)
                        }
                      >
                        <option value="">Select a model…</option>
                        {models.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.id}
                            {m.ownedBy || m.owned_by ? ` (${m.ownedBy || m.owned_by})` : ''}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id={`provider-${selectedProvider.id}-model`}
                        className="settings-input"
                        type="text"
                        value={String(draft.model || '')}
                        onChange={(e) =>
                          handleProviderDraftChange(selectedProvider.id, 'model', e.target.value)
                        }
                        placeholder="Model ID"
                      />
                    )}
                  </div>
                </div>
              ) : null}

              {additionalProviderFields.map((field) => {
                const fieldKey = String(field.key || '').trim();
                const fieldId = `provider-${selectedProvider.id}-${fieldKey}`;
                const helperText = String(
                  field.helperText || field.description || '',
                ).trim();
                if (field.type === 'checkbox') {
                  return (
                    <div key={fieldKey} className="settings-checkbox-row">
                      <label
                        className="settings-checkbox-label"
                        htmlFor={fieldId}
                      >
                        <input
                          id={fieldId}
                          type="checkbox"
                          checked={Boolean(draft[fieldKey])}
                          disabled={field.readOnly}
                          onChange={(event) =>
                            handleProviderDraftChange(
                              selectedProvider.id,
                              fieldKey,
                              event.target.checked,
                            )
                          }
                        />
                        <span>{field.label}</span>
                      </label>
                      {helperText ? (
                        <p className="settings-provider-note">{helperText}</p>
                      ) : null}
                    </div>
                  );
                }
                if (field.type === 'select') {
                  const options = Array.isArray(field.options) ? field.options : [];
                  return (
                    <div key={fieldKey} className="settings-field">
                      <label className="settings-label" htmlFor={fieldId}>
                        {field.label}
                      </label>
                      <select
                        id={fieldId}
                        className="settings-input"
                        value={String(draft[fieldKey] ?? '')}
                        disabled={field.readOnly}
                        onChange={(event) =>
                          handleProviderDraftChange(
                            selectedProvider.id,
                            fieldKey,
                            event.target.value,
                          )
                        }
                      >
                        <option value="">Select…</option>
                        {options.map((option) => (
                          <option key={option.value || option.label} value={option.value}>
                            {option.label || option.value}
                          </option>
                        ))}
                      </select>
                      {helperText ? (
                        <p className="settings-provider-note">{helperText}</p>
                      ) : null}
                    </div>
                  );
                }
                return (
                  <div key={fieldKey} className="settings-field">
                    <label className="settings-label" htmlFor={fieldId}>
                      {field.label}
                    </label>
                    <input
                      id={fieldId}
                      className="settings-input"
                      type={field.type === 'number' ? 'number' : field.type === 'password' ? 'password' : 'text'}
                      value={String(draft[fieldKey] ?? '')}
                      disabled={field.readOnly}
                      onChange={(event) =>
                        handleProviderDraftChange(
                          selectedProvider.id,
                          fieldKey,
                          event.target.value,
                        )
                      }
                      placeholder={field.placeholder || ''}
                    />
                    {helperText ? (
                      <p className="settings-provider-note">{helperText}</p>
                    ) : null}
                  </div>
                );
              })}
                </div>
              </details>

              <div className="settings-actions">
                <button
                  type="button"
                  className="settings-fetch-models-button"
                  onClick={() => handleTestProvider(selectedProvider.id)}
                  disabled={
                    !!isTesting ||
                    !!savingProviderId ||
                    isOperatorManagedKey ||
                    !String(draft.baseUrl || '').trim() ||
                    (showModelField &&
                      String(draft.type || selectedProvider.type || '').trim() !== 'lm_studio' &&
                      !String(draft.model || '').trim())
                  }
                >
                  {isOperatorManagedKey ? 'Server managed' : isTesting ? 'Testing…' : 'Test'}
                </button>
                <button
                  type="button"
                  className="settings-save-activate-button"
                  onClick={() =>
                    isActive
                      ? handleSaveProvider(selectedProvider.id)
                      : handleSaveAndActivate(selectedProvider.id)
                  }
                  disabled={!canSaveProvider}
                >
                  {savingProviderId === selectedProvider.id
                    ? 'Saving…'
                    : isActive
                      ? 'Save'
                      : isDirty
                        ? 'Save and activate'
                        : 'Set active'}
                </button>
              </div>
              <p className="settings-provider-note">
                {hasMatchingTest
                  ? isDirty
                    ? 'Connection works. Save to use this provider.'
                    : 'Ready to use.'
                  : looksConfigured
                    ? isDirty
                      ? 'Save to use this provider.'
                      : 'Ready to use.'
                    : 'Open Provider setup to finish connecting this provider.'}
              </p>

              <details className="settings-advanced-block settings-technical-details">
                <summary>Advanced model tools</summary>
                <div className="settings-advanced-content">
                  <div className="settings-model-row">
                    <button
                      type="button"
                      className="settings-fetch-models-button"
                      onClick={() => handleFetchModels(selectedProvider.id)}
                      disabled={!!isFetching || !String(draft.baseUrl || '').trim()}
                    >
                      {isFetching ? 'Loading…' : 'Load models'}
                    </button>
                  </div>

                  {suggestedModels.length > 0 && !models.length ? (
                    <p className="settings-provider-note">
                      Suggested: {suggestedModels.join(', ')}
                    </p>
                  ) : null}

                  {hasCredentialHelp ? (
                    <div className="settings-help-panel">
                      {selectedProvider.credentialSteps &&
                      selectedProvider.credentialSteps.length ? (
                        <ol className="settings-help-steps">
                          {selectedProvider.credentialSteps.map((step) => (
                            <li key={step}>{step}</li>
                          ))}
                        </ol>
                      ) : null}
                      {selectedProvider.credentialLinks &&
                      selectedProvider.credentialLinks.length ? (
                        <div className="settings-help-links">
                          {selectedProvider.credentialLinks.map((link) => (
                            <a
                              key={`${selectedProvider.id}-${link.url}`}
                              className="settings-help-link"
                              href={link.url}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {link.label}
                            </a>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </details>
                </>
              ) : null}
            </div>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="settings-provider-config settings-provider-config-empty">
          <p>No provider selected.</p>
        </div>
      )}
    </>
  );
}

export function SettingsCapabilitiesSection(props) {
  const {
    configuredProviders,
    capabilityDefaultsDraft,
    capabilityDefaultsDirty,
    savingCapabilityDefaults,
    onCapabilityDefaultChange,
    onSaveCapabilityDefaults,
  } = props;

  const capabilityDefaultRows = CAPABILITY_DEFAULT_ROWS.map((row) => {
    const supportedProviders = configuredProviders.filter((provider) =>
      providerSupportsCapability(provider, row.key),
    );
    const selection =
      capabilityDefaultsDraft && capabilityDefaultsDraft[row.key]
        ? capabilityDefaultsDraft[row.key]
        : { providerId: '', modelId: '' };
    const selectedCapabilityProvider =
      supportedProviders.find((provider) => provider.id === selection.providerId) || null;
    const modelOptions = getProviderModelsForCapability(selectedCapabilityProvider, row.key);
    const selectedModelId =
      String(selection.modelId || '').trim() &&
      modelOptions.includes(String(selection.modelId || '').trim())
        ? String(selection.modelId || '').trim()
        : '';
    return {
      ...row,
      selection,
      supportedProviders,
      selectedCapabilityProvider,
      modelOptions,
      selectedModelId,
    };
  });

  return (
    <>
      <div className="home-section-head">
        <h2>Capabilities</h2>
      </div>
      {configuredProviders.length ? (
        <div className="settings-provider-config">
          <div className="settings-provider-config-head">
            <div className="settings-provider-title-copy settings-provider-title-compact">
              <strong>AI provider active per capability</strong>
              <span className="settings-provider-subtitle">
                Pick provider and model for Text, Vision, Image, Video, and Speak.
              </span>
            </div>
            <button
              type="button"
              className="settings-fetch-models-button"
              onClick={onSaveCapabilityDefaults}
              disabled={!capabilityDefaultsDirty || savingCapabilityDefaults}
            >
              {savingCapabilityDefaults ? 'Saving…' : 'Save defaults'}
            </button>
          </div>
          <div className="settings-capability-default-list">
            {capabilityDefaultRows.map((row) => (
              <div key={row.key} className="settings-capability-default-row">
                <div className="settings-capability-default-copy">
                  <strong>{row.label}</strong>
                  <span>{row.hint}</span>
                </div>
                <select
                  className="settings-input"
                  value={row.selectedCapabilityProvider?.id || ''}
                  onChange={(event) =>
                    onCapabilityDefaultChange(row.key, 'providerId', event.target.value)
                  }
                  disabled={!row.supportedProviders.length}
                >
                  <option value="">
                    {row.supportedProviders.length ? 'Select provider' : 'No provider'}
                  </option>
                  {row.supportedProviders.map((provider) => (
                    <option key={provider.id} value={provider.id}>
                      {provider.name}
                    </option>
                  ))}
                </select>
                <details className="settings-advanced-block settings-technical-details settings-capability-model-details">
                  <summary>Model</summary>
                  <select
                    className="settings-input"
                    value={row.selectedModelId}
                    onChange={(event) =>
                      onCapabilityDefaultChange(row.key, 'modelId', event.target.value)
                    }
                    disabled={!row.selectedCapabilityProvider || !row.modelOptions.length}
                  >
                    <option value="">Provider default</option>
                    {row.modelOptions.map((modelId) => (
                      <option key={modelId} value={modelId}>
                        {modelId}
                      </option>
                    ))}
                  </select>
                </details>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="settings-provider-config settings-provider-config-empty">
          <p>There are no active AI providers yet.</p>
          <Link className="settings-help-link settings-capability-empty-link" to="/settings?tab=ai">
            Open AI provider setup
          </Link>
        </div>
      )}
    </>
  );
}

export function SettingsChannelsSection(props) {
  const {
    communicationChannels,
    registeredChannelConnectors,
    addingChannel,
    handleAddChannel,
    channelDrafts,
    handleChannelDraftChange,
    handleSaveChannel,
    savingChannelId,
    handleTestChannel,
    testingChannelId,
    removingChannelId,
    handleRemoveChannel,
    connectingOauthChannelId,
    handleConnectChannel,
  } = props;

  const [channelSearchQuery, setChannelSearchQuery] = useState('');
  const [channelTypeFilter, setChannelTypeFilter] = useState('all');
  const [selectedConnectorId, setSelectedConnectorId] = useState('');
  const [selectedAccountId, setSelectedAccountId] = useState('');

  const channelGroups = useMemo(() => {
    const connectors = (Array.isArray(registeredChannelConnectors)
      ? registeredChannelConnectors
      : []
    ).filter((connector) => !isSystemLevelChannelEntry(connector));
    const visibleChannels = (Array.isArray(communicationChannels) ? communicationChannels : [])
      .filter((channel) => !isSystemLevelChannelEntry(channel));
    const connectorById = new Map(
      connectors
        .filter((connector) => connector && String(connector.id || '').trim())
        .map((connector) => [String(connector.id || '').trim(), connector]),
    );
    const groups = new Map();

    connectors.forEach((connector) => {
      const connectorId = String(connector.id || '').trim();
      if (!connectorId) return;
      const channelType = resolveChannelEntryType(connector, null);
      groups.set(connectorId, {
        key: connectorId,
        connectorId,
        connector,
        label: String(connector.name || connector.id || '').trim(),
        description: String(connector.description || '').trim(),
        channelType,
        channelTypeLabel: getChannelTypeLabel(channelType),
        accounts: [],
      });
    });

    visibleChannels.forEach((channel) => {
      if (!channel) return;
      const connectorId = String(channel.connectorId || channel.type || '').trim();
      if (!connectorId) return;
      const connector = connectorById.get(connectorId) || null;
      if (!groups.has(connectorId)) {
        const channelType = resolveChannelEntryType(connector, channel);
        groups.set(connectorId, {
          key: connectorId,
          connectorId,
          connector,
          label: String(connector?.name || channel.connectorId || channel.type || '').trim(),
          description: String(connector?.description || '').trim(),
          channelType,
          channelTypeLabel: getChannelTypeLabel(channelType),
          accounts: [],
        });
      }

      const draft = channelDrafts[channel.id] || {};
      const settings = draft.settings || channel.settings || {};
      const accountLabel = String(
        draft.accountLabel ||
          settings.connectedUsername ||
          channel.accountLabel ||
          '',
      ).trim();
      const label = String(draft.label || channel.label || accountLabel || channel.id || '')
        .trim();
      const avatarUrl = getAccountAvatarUrl(channel, draft, settings);
      const status = String(draft.status || channel.status || 'pending').trim();
      const authState = String(draft.authState || channel.authState || 'pending-config').trim();
      const connectionLabel = getChannelConnectionLabel(status, authState);
      const enabled = draft.enabled !== false;
      groups.get(connectorId).accounts.push({
        key: String(channel.id || ''),
        channel,
        draft,
        settings,
        label,
        accountLabel,
        avatarUrl,
        status,
        authState,
        connectionLabel,
        enabled,
        searchText: normalizeSettingsSearchText(
          [label, accountLabel, status, authState, draftSettingsToText(settings)].join(' '),
        ),
      });
    });

    return Array.from(groups.values())
      .map((group) => {
        const enabledCount = group.accounts.filter((account) => account.enabled).length;
        const needsAttentionCount = group.accounts.filter(
          (account) => account.connectionLabel === 'Needs attention',
        ).length;
        return {
          ...group,
          enabledCount,
          needsAttentionCount,
          searchText: normalizeSettingsSearchText(
            [
              group.label,
              group.connectorId,
              group.description,
              group.channelTypeLabel,
              ...group.accounts.map((account) => account.searchText),
            ].join(' '),
          ),
        };
      })
      .sort((a, b) => {
        const aEmpty = a.accounts.length ? 0 : 1;
        const bEmpty = b.accounts.length ? 0 : 1;
        if (aEmpty !== bEmpty) return aEmpty - bEmpty;
        return String(a.label || '').localeCompare(String(b.label || ''));
      });
  }, [channelDrafts, communicationChannels, registeredChannelConnectors]);

  const channelTypeOptions = useMemo(() => {
    const presentTypes = new Set(channelGroups.map((entry) => entry.channelType));
    return ['all', 'messenger', 'social-media', 'card-provider', 'channel']
      .filter((type) => type === 'all' || presentTypes.has(type))
      .map((type) => ({
        value: type,
        label: getChannelTypeLabel(type),
      }));
  }, [channelGroups]);

  const filteredChannelGroups = useMemo(() => {
    const query = normalizeSettingsSearchText(channelSearchQuery);
    return channelGroups.filter((group) => {
      const matchesType = channelTypeFilter === 'all' || group.channelType === channelTypeFilter;
      const matchesQuery = !query || group.searchText.includes(query);
      return matchesType && matchesQuery;
    });
  }, [channelGroups, channelSearchQuery, channelTypeFilter]);

  useEffect(() => {
    if (!filteredChannelGroups.length) {
      setSelectedConnectorId('');
      return;
    }
    if (filteredChannelGroups.some((entry) => entry.key === selectedConnectorId)) return;
    setSelectedConnectorId(filteredChannelGroups[0].key);
  }, [filteredChannelGroups, selectedConnectorId]);

  const selectedGroup =
    filteredChannelGroups.find((entry) => entry.key === selectedConnectorId) ||
    filteredChannelGroups[0] ||
    null;
  const selectedConnector = selectedGroup?.connector || null;
  const selectedAccount =
    selectedGroup?.accounts.find((account) => account.key === selectedAccountId) ||
    selectedGroup?.accounts[0] ||
    null;
  const selectedChannel = selectedAccount?.channel || null;
  const selectedDraft = selectedChannel ? channelDrafts[selectedChannel.id] || {} : {};
  const selectedDraftSettings = selectedDraft.settings || {};
  const selectedChannelStatusText = String(
    selectedDraft.status || selectedChannel?.status || 'pending',
  );
  const selectedChannelAuthState = String(
    selectedDraft.authState || selectedChannel?.authState || 'pending-config',
  );
  const selectedChannelConnectionLabel = getChannelConnectionLabel(
    selectedChannelStatusText,
    selectedChannelAuthState,
  );
  const selectedChannelConnected = selectedChannelConnectionLabel === 'Connected';
  const selectedChannelEnabled = selectedDraft.enabled !== false;
  const selectedChannelConnectorId = String(selectedChannel?.connectorId || '').trim();
  const selectedChannelIsInstagram = selectedChannelConnectorId === 'instagram';
  const selectedChannelIsGoogleDrive = selectedChannelConnectorId === 'google-drive';
  const selectedChannelAccountLabel = String(
    selectedDraft.accountLabel ||
      selectedDraftSettings.connectedUsername ||
      selectedChannel?.accountLabel ||
      '',
  ).trim();
  const selectedChannelLastIssue = getChannelUserIssue(
    selectedChannelConnectorId,
    selectedDraft.authError || selectedDraft.watchError || selectedDraft.lastTestMessage || '',
  );
  const canInteractiveOauthConnect = !!(
    selectedConnector &&
    selectedConnector.capabilities &&
    selectedConnector.capabilities.oauth &&
    selectedConnector.providerFeatures &&
    selectedConnector.providerFeatures.supportsInteractiveOAuth
  );
  const selectedConnectorIdForActions = String(
    selectedConnector?.id || selectedGroup?.connectorId || '',
  ).trim();

  const renderAdvancedField = (field) => {
    if (
      field.key === 'label' ||
      field.hidden ||
      (String(selectedChannel.connectorId || '') === 'instagram' &&
        !INSTAGRAM_VISIBLE_CHANNEL_SETTING_KEYS.has(String(field.key || ''))) ||
      (String(selectedChannel.connectorId || '') === 'google-drive' &&
        !GOOGLE_DRIVE_VISIBLE_CHANNEL_SETTING_KEYS.has(String(field.key || '')))
    ) {
      return null;
    }
    return (
      <div
        key={field.key}
        className={`settings-field${field.multiline ? ' settings-channel-config-span-full' : ''}`}
      >
        <label className="settings-label" htmlFor={`channel-${selectedChannel.id}-${field.key}`}>
          {field.label}
        </label>
        {field.type === 'checkbox' ? (
          <input
            id={`channel-${selectedChannel.id}-${field.key}`}
            type="checkbox"
            checked={Boolean(selectedDraftSettings[field.key])}
            disabled={field.readOnly}
            onChange={(event) =>
              handleChannelDraftChange(
                selectedChannel.id,
                'settings',
                event.target.checked,
                field.key,
              )
            }
          />
        ) : field.type === 'select' ? (
          <select
            id={`channel-${selectedChannel.id}-${field.key}`}
            className="settings-input"
            value={String(selectedDraftSettings[field.key] ?? field.defaultValue ?? '')}
            disabled={field.readOnly}
            onChange={(event) =>
              handleChannelDraftChange(
                selectedChannel.id,
                'settings',
                event.target.value,
                field.key,
              )
            }
          >
            {(field.options || []).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        ) : field.multiline ? (
          <textarea
            id={`channel-${selectedChannel.id}-${field.key}`}
            className="settings-input"
            value={String(selectedDraftSettings[field.key] ?? '')}
            readOnly={field.readOnly}
            onChange={(event) =>
              handleChannelDraftChange(
                selectedChannel.id,
                'settings',
                event.target.value,
                field.key,
              )
            }
            placeholder={field.placeholder || ''}
            rows={4}
          />
        ) : (
          <input
            id={`channel-${selectedChannel.id}-${field.key}`}
            className="settings-input"
            type={
              field.type === 'password' ? 'password' : field.type === 'number' ? 'number' : 'text'
            }
            value={String(selectedDraftSettings[field.key] ?? '')}
            readOnly={field.readOnly}
            onChange={(event) =>
              handleChannelDraftChange(
                selectedChannel.id,
                'settings',
                event.target.value,
                field.key,
              )
            }
            placeholder={field.placeholder || ''}
          />
        )}
      </div>
    );
  };

  return (
    <>
      <div className="home-section-head">
        <h2>Communication Channels</h2>
      </div>
      <div className="settings-section-copy">
        <p>
          Connect accounts and services that formulas can publish to, read from, or automate.
        </p>
      </div>

      <div className="settings-channel-browser">
        <aside className="settings-channel-sidebar">
          <div className="settings-channel-sidebar-head">
            <div>
              <div className="settings-live-feed-head">Channels</div>
              <p className="settings-provider-note">One channel type, multiple accounts.</p>
            </div>
            <span className="settings-channel-count">{channelGroups.length}</span>
          </div>
          <div className="settings-field">
            <label className="settings-label" htmlFor="settings-channel-type-filter">
              Type
            </label>
            <select
              id="settings-channel-type-filter"
              className="settings-input"
              value={channelTypeFilter}
              onChange={(event) => setChannelTypeFilter(event.target.value)}
            >
              {channelTypeOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div className="settings-field">
            <UniversalSearchBox
              className="settings-search-box"
              label="Search"
              value={channelSearchQuery}
              onChange={setChannelSearchQuery}
              placeholder="Search channels"
              countText={`${filteredChannelGroups.length} shown`}
            />
          </div>
          <div className="settings-channel-browser-list">
            {filteredChannelGroups.length ? (
              filteredChannelGroups.map((group) => {
                const isSelected = selectedGroup && selectedGroup.key === group.key;
                return (
                  <button
                    key={group.key}
                    type="button"
                    className={`settings-channel-browser-item${isSelected ? ' active' : ''}`}
                    onClick={() => setSelectedConnectorId(group.key)}
                  >
                    <ServiceBadge
                      kind="channel"
                      id={group.connectorId}
                      name={group.label}
                      size="md"
                      className="settings-channel-browser-icon"
                    />
                    <div className="settings-channel-browser-item-copy">
                      <div className="settings-channel-browser-item-title-row">
                        <strong>{group.label || group.connectorId}</strong>
                        {group.needsAttentionCount ? (
                          <span className="settings-channel-browser-badge settings-channel-browser-badge-error">
                            Action
                          </span>
                        ) : group.accounts.length ? (
                          <span className="settings-channel-browser-badge">Active</span>
                        ) : null}
                      </div>
                      <span className="settings-provider-subtitle">
                        {group.accounts.length
                          ? `${group.accounts.length} account${group.accounts.length === 1 ? '' : 's'} · ${group.enabledCount} enabled`
                          : `Not connected · ${group.channelTypeLabel}`}
                      </span>
                    </div>
                  </button>
                );
              })
            ) : (
              <div className="settings-provider-card settings-provider-config-empty">
                <p>No channels match your search.</p>
              </div>
            )}
          </div>
        </aside>

        <div className="settings-channel-detail">
          {!selectedGroup ? (
            <div className="settings-provider-card settings-provider-config-empty">
              <p>Select a channel on the left to configure it.</p>
            </div>
          ) : (
            <div className="settings-provider-card settings-channel-detail-card">
              <div className="settings-provider-head">
                <div className="settings-provider-title">
                  <ServiceBadge
                    kind="channel"
                    id={selectedGroup.connectorId}
                    name={selectedGroup.label}
                    size="md"
                    className="settings-channel-detail-icon"
                  />
                  <div className="settings-provider-title-copy">
                    <strong>{selectedGroup.label || selectedGroup.connectorId}</strong>
                    <span className="settings-provider-subtitle">
                      {selectedGroup.description || 'Communication channel'}
                    </span>
                  </div>
                </div>
                <span
                  className={`settings-status ${
                    selectedGroup.needsAttentionCount
                      ? 'settings-status-error'
                      : selectedGroup.accounts.length
                        ? 'settings-status-connected'
                        : 'settings-status-pending'
                  }`}
                >
                  {selectedGroup.needsAttentionCount
                    ? 'Needs attention'
                    : selectedGroup.accounts.length
                      ? 'Connected'
                      : 'Not connected'}
                </span>
              </div>

              <div className="settings-channel-toolbar">
                <div className="settings-channel-overview">
                  <span className="settings-channel-overview-chip">
                    {selectedGroup.channelTypeLabel}
                  </span>
                  <span className="settings-channel-overview-chip settings-channel-overview-chip-muted">
                    {selectedGroup.accounts.length
                      ? `${selectedGroup.accounts.length} account${selectedGroup.accounts.length === 1 ? '' : 's'}`
                      : 'No accounts'}
                  </span>
                  <span className="settings-channel-overview-chip settings-channel-overview-chip-muted">
                    {selectedGroup.accounts.length
                      ? `${selectedGroup.enabledCount} enabled`
                      : 'Disabled until connected'}
                  </span>
                </div>
                <div className="settings-actions settings-channel-toolbar-actions">
                  <button
                    type="button"
                    onClick={() => handleAddChannel(selectedConnectorIdForActions)}
                    disabled={
                      !selectedConnectorIdForActions ||
                      addingChannel === selectedConnectorIdForActions
                    }
                  >
                    {addingChannel === selectedConnectorIdForActions
                      ? 'Adding...'
                      : selectedGroup.accounts.length
                        ? 'Add account'
                        : 'Connect account'}
                  </button>
                </div>
              </div>

              <div className="settings-channel-section">
                <div className="settings-channel-section-head">
                  <div>
                    <div className="settings-channel-section-title">Accounts</div>
                    <p className="settings-channel-section-copy">
                      Connected accounts for this channel type.
                    </p>
                  </div>
                </div>
                {selectedGroup.accounts.length ? (
                  <div className="settings-channel-account-list">
                    {selectedGroup.accounts.map((account) => {
                      const accountChannel = account.channel || {};
                      const accountSelected = selectedAccount && selectedAccount.key === account.key;
                      const accountStatusClass =
                        account.connectionLabel === 'Connected'
                          ? 'settings-status-connected'
                          : account.connectionLabel === 'Needs attention'
                            ? 'settings-status-error'
                            : 'settings-status-pending';
                      const accountIssue = getChannelUserIssue(
                        accountChannel.connectorId,
                        account.draft.authError ||
                          account.draft.watchError ||
                          account.draft.lastTestMessage ||
                          '',
                      );
                      const accountAvatarLabel =
                        account.accountLabel || account.label || account.key || 'Account';
                      return (
                        <div
                          key={account.key}
                          className={`settings-channel-account-row${
                            accountSelected ? ' active' : ''
                          }`}
                        >
                          <button
                            type="button"
                            className="settings-channel-account-main"
                            onClick={() => setSelectedAccountId(account.key)}
                          >
                            <span
                              className="settings-channel-account-avatar"
                              aria-hidden="true"
                            >
                              {account.avatarUrl ? (
                                <img
                                  src={account.avatarUrl}
                                  alt=""
                                  loading="lazy"
                                  referrerPolicy="no-referrer"
                                />
                              ) : (
                                <span>{getAccountAvatarInitials(accountAvatarLabel)}</span>
                              )}
                            </span>
                            <div className="settings-channel-account-copy">
                              <strong>{account.label || account.accountLabel || account.key}</strong>
                              <span className="settings-provider-subtitle">
                                {account.accountLabel || 'No external account linked'}
                              </span>
                              {accountIssue ? (
                                <span className="settings-provider-note settings-provider-note-error">
                                  {accountIssue}
                                </span>
                              ) : null}
                            </div>
                            <div className="settings-channel-account-state">
                              <span className={`settings-status ${accountStatusClass}`}>
                                {account.connectionLabel}
                              </span>
                              <span
                                className={`settings-channel-state-pill ${
                                  account.enabled
                                    ? 'settings-channel-state-pill-on'
                                    : 'settings-channel-state-pill-off'
                                }`}
                              >
                                {account.enabled ? 'Enabled' : 'Disabled'}
                              </span>
                            </div>
                          </button>
                          <div className="settings-channel-account-actions">
                            <button type="button" onClick={() => setSelectedAccountId(account.key)}>
                              Configure
                            </button>
                            {canInteractiveOauthConnect ? (
                              <button
                                type="button"
                                onClick={() => handleConnectChannel(accountChannel.id)}
                                disabled={
                                  connectingOauthChannelId === accountChannel.id ||
                                  removingChannelId === accountChannel.id
                                }
                              >
                                {connectingOauthChannelId === accountChannel.id
                                  ? 'Redirecting...'
                                  : account.connectionLabel === 'Connected'
                                    ? 'Reconnect'
                                    : 'Connect'}
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="settings-formula-remove-button"
                              onClick={() =>
                                handleRemoveChannel(
                                  accountChannel.id,
                                  account.draft.label || accountChannel.label,
                                )
                              }
                              disabled={removingChannelId === accountChannel.id}
                            >
                              {removingChannelId === accountChannel.id
                                ? 'Disconnecting...'
                                : 'Disconnect'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="settings-provider-card settings-provider-config-empty">
                    <p>No accounts connected yet.</p>
                  </div>
                )}
              </div>

              {selectedConnector?.help?.length ? (
                <div className="settings-channel-section">
                  <div className="settings-channel-section-head">
                    <div>
                      <div className="settings-channel-section-title">How It Works</div>
                    </div>
                  </div>
                  <div className="settings-help-panel">
                    {selectedConnector.help.map((item, index) => (
                      <p key={`${selectedConnector.id || 'channel'}-help-${index}`}>
                        {renderSettingsInlineMarkdown(
                          item,
                          `${selectedConnector.id || 'channel'}-help-${index}`,
                        )}
                      </p>
                    ))}
                  </div>
                </div>
              ) : null}

              {selectedChannel ? (
                <>
                  <div className="settings-channel-section">
                    <div className="settings-channel-section-head">
                      <div>
                        <div className="settings-channel-section-title">Configuration</div>
                        <p className="settings-channel-section-copy">
                          Account label and runtime behavior.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleSaveChannel(selectedChannel.id)}
                        disabled={
                          savingChannelId === selectedChannel.id ||
                          removingChannelId === selectedChannel.id
                        }
                      >
                        {savingChannelId === selectedChannel.id ? 'Saving...' : 'Save'}
                      </button>
                    </div>
                    <div className="settings-channel-config-grid">
                      <div className="settings-channel-toggle-card">
                        <label
                          className="settings-checkbox-label"
                          htmlFor={`channel-${selectedChannel.id}-enabled`}
                        >
                          <input
                            id={`channel-${selectedChannel.id}-enabled`}
                            type="checkbox"
                            checked={selectedDraft.enabled !== false}
                            onChange={(event) =>
                              handleChannelDraftChange(
                                selectedChannel.id,
                                'enabled',
                                event.target.checked,
                              )
                            }
                          />
                          <span>Enabled</span>
                        </label>
                      </div>
                      <div className="settings-field">
                        <label
                          className="settings-label"
                          htmlFor={`channel-${selectedChannel.id}-label`}
                        >
                          Account label
                        </label>
                        <input
                          id={`channel-${selectedChannel.id}-label`}
                          className="settings-input"
                          type="text"
                          value={String(selectedDraft.label || selectedChannel.label || '')}
                          onChange={(event) =>
                            handleChannelDraftChange(selectedChannel.id, 'label', event.target.value)
                          }
                          placeholder="Account label"
                        />
                      </div>
                    </div>
                    <details className="settings-advanced-block settings-technical-details">
                      <summary>Advanced account settings</summary>
                      <div className="settings-channel-config-grid">
                        {(selectedConnector?.settingsFields || []).map(renderAdvancedField)}
                      </div>
                    </details>
                  </div>

                  <div className="settings-channel-section">
                    <div className="settings-channel-section-head">
                      <div>
                        <div className="settings-channel-section-title">Connection</div>
                        <p className="settings-channel-section-copy">
                          External account linking and connection health.
                        </p>
                      </div>
                    </div>
                    <div className="settings-actions settings-channel-section-actions">
                      {canInteractiveOauthConnect ? (
                        <button
                          type="button"
                          onClick={() => handleConnectChannel(selectedChannel.id)}
                          disabled={
                            connectingOauthChannelId === selectedChannel.id ||
                            removingChannelId === selectedChannel.id
                          }
                        >
                          {connectingOauthChannelId === selectedChannel.id
                            ? 'Redirecting...'
                            : selectedChannelConnected
                              ? 'Reconnect account'
                              : 'Connect account'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleTestChannel(selectedChannel.id)}
                          disabled={
                            testingChannelId === selectedChannel.id ||
                            removingChannelId === selectedChannel.id
                          }
                        >
                          {testingChannelId === selectedChannel.id
                            ? 'Testing...'
                            : 'Test connection'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="settings-formula-remove-button"
                        onClick={() =>
                          handleRemoveChannel(
                            selectedChannel.id,
                            selectedDraft.label || selectedChannel.label,
                          )
                        }
                        disabled={removingChannelId === selectedChannel.id}
                      >
                        {removingChannelId === selectedChannel.id
                          ? 'Disconnecting...'
                          : 'Disconnect account'}
                      </button>
                    </div>
                    {selectedChannelIsInstagram && !selectedChannelConnected ? (
                      <div className="settings-help-panel">
                        <p>
                          Connect Instagram and approve the professional account you want MetaCells to use.
                        </p>
                      </div>
                    ) : null}
                    <div className="settings-kv-list settings-kv-list-compact">
                      <div className="settings-kv-item">
                        <span className="settings-label">Connection</span>
                        <strong>{selectedChannelConnectionLabel}</strong>
                      </div>
                      <div className="settings-kv-item">
                        <span className="settings-label">Account</span>
                        <strong>
                          {selectedChannelIsInstagram &&
                          String(selectedDraftSettings.connectedUsername || '').trim()
                            ? `@${String(selectedDraftSettings.connectedUsername || '').trim()}`
                            : selectedChannelAccountLabel || 'Not connected'}
                        </strong>
                      </div>
                      <div className="settings-kv-item">
                        <span className="settings-label">
                          {selectedChannelIsGoogleDrive ? 'Workspace' : 'Enabled'}
                        </span>
                        <strong>
                          {selectedChannelIsGoogleDrive
                            ? String(selectedDraftSettings.folderId || '').trim() ||
                              String(selectedChannel.settings?.folderId || '').trim()
                              ? 'Ready'
                              : 'Will be created'
                            : selectedChannelEnabled
                              ? 'On'
                              : 'Off'}
                        </strong>
                      </div>
                    </div>
                    {selectedChannelLastIssue && !selectedChannelConnected ? (
                      <p className="settings-provider-note settings-provider-note-error">
                        {selectedChannelLastIssue}
                      </p>
                    ) : null}
                  </div>
                </>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

export function SettingsFormulasSection({
  installedFormulas,
  removingInstallationId,
  onUninstallInstallation,
  installedChannelPackages,
  removingChannelPackageId,
  onRemoveChannelPackage,
  onAddChannelFromPackage,
  availableChannelBlueprints,
  installingBlueprintId,
  publishingBlueprintId,
  onInstallChannelBlueprint,
  onPublishChannelBlueprint,
  addingChannel,
}) {
  const items = Array.isArray(installedFormulas) ? installedFormulas : [];
  const activeCount = items.filter((item) => item && item.active !== false).length;
  const channelPackages = Array.isArray(installedChannelPackages)
    ? installedChannelPackages
    : [];
  const blueprints = Array.isArray(availableChannelBlueprints)
    ? availableChannelBlueprints
    : [];

  return (
    <>
      <div className="home-section-head">
        <h2>Formulas</h2>
      </div>
      <div className="settings-section-copy">
        <p>
          Installed from Hub and available in the local runtime.
        </p>
        <p className="settings-formulas-summary-line">
          {items.length} installed
          {items.length && activeCount !== items.length ? ` • ${activeCount} active` : ''}
        </p>
      </div>

      {!items.length ? (
        <p className="home-empty-note">No Hub formulas installed yet.</p>
      ) : (
        <div className="settings-formulas-grid">
          {items.map((item) => {
            const installationId = String(item.installationId || '');
            const isRemoving = removingInstallationId === installationId;
            const updatedLabel = item.updatedAt
              ? new Date(item.updatedAt).toLocaleDateString()
              : '';
            return (
              <div key={installationId} className="settings-provider-card settings-formula-card">
                <div className="settings-formula-card-head">
                  <div className="settings-formula-card-head-main">
                    <div className="settings-formula-badge">
                      ={item.name || item.definitionId || 'FORMULA'}
                    </div>
                    <div className="settings-provider-title-copy">
                      <strong className="settings-formula-title">
                        {item.name || item.definitionId || 'Unnamed formula'}
                      </strong>
                      <span className="settings-provider-subtitle">
                        {item.description || 'Installed Hub formula'}
                      </span>
                    </div>
                  </div>
                  <div className="settings-formula-card-head-side">
                    {item.active === false ? (
                      <span className="settings-status settings-status-pending">Inactive</span>
                    ) : null}
                    <button
                      type="button"
                      className="settings-formula-remove-button"
                      onClick={() => onUninstallInstallation(installationId, item.name)}
                      disabled={isRemoving}
                    >
                      {isRemoving ? 'Uninstalling...' : 'Uninstall'}
                    </button>
                  </div>
                </div>

                <div className="settings-formula-signature-wrap">
                  <code className="settings-formula-signature">
                    {item.signature || item.name || item.definitionId || 'FORMULA()'}
                  </code>
                </div>

                <div className="settings-formula-meta-row">
                  <span className="settings-formula-chip">
                    {Number(item.inputCount || 0)} input{Number(item.inputCount || 0) === 1 ? '' : 's'}
                  </span>
                  <span className="settings-formula-chip">
                    {String(item.outputKind || 'cell')}
                  </span>
                  {updatedLabel ? (
                    <span className="settings-formula-chip">updated {updatedLabel}</span>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="settings-formulas-secondary-list">
        <details className="settings-formulas-secondary">
          <summary className="settings-formulas-secondary-summary">
            <span className="settings-formulas-secondary-title">Channel Packages</span>
            <span className="settings-formulas-secondary-meta">
              {channelPackages.length} installed
            </span>
          </summary>
          <div className="settings-formulas-secondary-body">
            {!channelPackages.length ? (
              <p className="home-empty-note">No Hub channel packages installed yet.</p>
            ) : (
              <div className="settings-formulas-grid settings-formulas-grid-secondary">
                {channelPackages.map((item) => {
                  const manifest = item && item.manifest ? item.manifest : {};
                  const blueprint = item && item.blueprint ? item.blueprint : {};
                  const packageId = String(manifest.id || '');
                  const isRemoving = removingChannelPackageId === packageId;
                  const isBuiltIn = !!(item && item.metadata && item.metadata.executableBuiltIn);
                  const isAddingChannel = addingChannel === packageId;
                  return (
                    <div key={packageId} className="settings-provider-card settings-formula-card">
                      <div className="settings-formula-card-head">
                        <div className="settings-formula-card-head-main">
                          <ServiceBadge
                            kind="channel"
                            id={blueprint.connectorId || manifest.connectorId || packageId}
                            name={blueprint.name || manifest.title || packageId || 'Channel'}
                            size="md"
                            className="settings-formula-service-badge"
                          />
                          <div className="settings-provider-title-copy">
                            <strong className="settings-formula-title">
                              {blueprint.name || manifest.title || packageId || 'Unnamed channel'}
                            </strong>
                            <span className="settings-provider-subtitle">
                              {blueprint.summary ||
                                manifest.description ||
                                'Installed Hub channel package'}
                            </span>
                          </div>
                        </div>
                        <div className="settings-formula-card-head-side">
                          <span
                            className={`settings-status settings-status-${
                              isBuiltIn ? 'resolved' : 'pending'
                            }`}
                          >
                            {isBuiltIn ? 'Built-in' : 'Blueprint'}
                          </span>
                        </div>
                      </div>

                      <div className="settings-formula-meta-row">
                        <span className="settings-formula-chip">
                          {manifest.providerTemplate || blueprint.providerTemplate || 'channel'}
                        </span>
                        <span className="settings-formula-chip">
                          {blueprint.provider || blueprint.providerKey || 'provider'}
                        </span>
                        <span className="settings-formula-chip">
                          {blueprint.connectorId || manifest.connectorId || packageId}
                        </span>
                        {buildCapabilityChips(
                          (blueprint && blueprint.features) ||
                            (manifest && manifest.providerFeatures) ||
                            (item && item.connector && item.connector.providerFeatures) ||
                            (item && item.handler && item.handler.providerFeatures),
                        ).map((label) => (
                          <span key={`${packageId}-${label}`} className="settings-formula-chip">
                            {label}
                          </span>
                        ))}
                      </div>

                      <div className="settings-actions settings-formula-actions">
                        {isBuiltIn ? (
                          <button
                            type="button"
                            onClick={() => onAddChannelFromPackage(packageId)}
                            disabled={isRemoving || isAddingChannel}
                          >
                            {isAddingChannel ? 'Adding...' : 'Add channel'}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="settings-formula-remove-button"
                          onClick={() =>
                            onRemoveChannelPackage(packageId, blueprint.name || manifest.title)
                          }
                          disabled={isRemoving}
                        >
                          {isRemoving ? 'Removing...' : 'Remove'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </details>

        <details className="settings-formulas-secondary">
          <summary className="settings-formulas-secondary-summary">
            <span className="settings-formulas-secondary-title">Available Blueprints</span>
            <span className="settings-formulas-secondary-meta">
              {blueprints.length} available
            </span>
          </summary>
          <div className="settings-formulas-secondary-body">
            {!blueprints.length ? (
              <p className="home-empty-note">No channel blueprints available.</p>
            ) : (
              <div className="settings-formulas-grid settings-formulas-grid-secondary">
                {blueprints.map((item) => {
                  const blueprintId = String(item.id || '');
                  const isInstalling = installingBlueprintId === blueprintId;
                  const isPublishing = publishingBlueprintId === blueprintId;
                  return (
                    <div key={blueprintId} className="settings-provider-card settings-formula-card">
                      <div className="settings-formula-card-head">
                        <div className="settings-formula-card-head-main">
                          <ServiceBadge
                            kind="channel"
                            id={item.connectorId || blueprintId}
                            name={item.name || blueprintId || 'Channel'}
                            size="md"
                            className="settings-formula-service-badge"
                          />
                          <div className="settings-provider-title-copy">
                            <strong className="settings-formula-title">
                              {item.name || blueprintId || 'Blueprint'}
                            </strong>
                            <span className="settings-provider-subtitle">
                              {item.summary || 'Channel blueprint'}
                            </span>
                          </div>
                        </div>
                        <div className="settings-formula-card-head-side">
                          <span className="settings-status settings-status-pending">
                            {item.status || 'blueprint'}
                          </span>
                        </div>
                      </div>

                      <div className="settings-formula-meta-row">
                        <span className="settings-formula-chip">
                          {item.providerTemplate || 'channel'}
                        </span>
                        <span className="settings-formula-chip">
                          {item.provider || item.providerKey || 'provider'}
                        </span>
                        <span className="settings-formula-chip">
                          {item.connectorId || blueprintId}
                        </span>
                        {buildCapabilityChips(item.features).map((label) => (
                          <span key={`${blueprintId}-${label}`} className="settings-formula-chip">
                            {label}
                          </span>
                        ))}
                      </div>

                      <div className="settings-actions settings-formula-actions">
                        <button
                          type="button"
                          onClick={() => onInstallChannelBlueprint(blueprintId, item.name)}
                          disabled={isInstalling || isPublishing}
                        >
                          {isInstalling ? 'Installing...' : 'Install locally'}
                        </button>
                        <button
                          type="button"
                          onClick={() => onPublishChannelBlueprint(blueprintId, item)}
                          disabled={isInstalling || isPublishing}
                        >
                          {isPublishing ? 'Publishing...' : 'Publish to Hub'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </details>
      </div>
    </>
  );
}

export function SettingsGeneralSection({
  activeProviderLabel,
  registeredProviders,
  configuredChannelsCount,
  configuredSecretsCount,
  generalDraft,
  onGeneralDraftChange,
  onSaveGeneralSettings,
  savingGeneralSettings,
  generalDirty,
  shortenerDraft,
  onShortenerDraftChange,
  onSaveShortenerSettings,
  savingShortenerSettings,
  shortenerDirty,
  workbookUiDraft,
  workbookThemeOptions,
  onWorkbookUiDraftChange,
  onSaveWorkbookUiSettings,
  savingWorkbookUiSettings,
  workbookUiDirty,
  desktopUpdateState,
  onCheckDesktopUpdate,
  onInstallDesktopUpdate,
  voiceCallsEnabled,
  handoffPhone,
  handoffPhoneDraft,
  onHandoffPhoneDraftChange,
  handoffCodeDraft,
  onHandoffCodeDraftChange,
  onSendHandoffPhoneCode,
  sendingHandoffCode,
  onVerifyHandoffPhoneCode,
  verifyingHandoffCode,
  onClearHandoffPhone,
  clearingHandoffPhone,
}) {
  const showDesktopUpdater = desktopUpdateState && desktopUpdateState.supported;
  const desktopUpdateAvailable =
    showDesktopUpdater &&
    desktopUpdateState.update &&
    desktopUpdateState.update.available;
  const desktopUpdateBusy =
    showDesktopUpdater &&
    (desktopUpdateState.checking || desktopUpdateState.installing);

  return (
    <>
      <div className="home-section-head">
        <h2>General</h2>
      </div>
      <div className="settings-kv-list settings-general-summary">
        <div className="settings-kv-item">
          <span className="settings-label">Default AI provider</span>
          <strong>{activeProviderLabel}</strong>
        </div>
        <div className="settings-kv-item">
          <span className="settings-label">AI providers</span>
          <strong>{registeredProviders.length}</strong>
        </div>
        <div className="settings-kv-item">
          <span className="settings-label">Connected channels</span>
          <strong>{configuredChannelsCount}</strong>
        </div>
      </div>

      <div className="settings-provider-card settings-general-card">
        <div className="settings-provider-head">
          <strong>Appearance</strong>
          <span className="settings-status">workbook UI</span>
        </div>
        <div className="settings-field-grid settings-field-grid-two">
          <div className="settings-field">
            <label className="settings-label" htmlFor="workbook-ui-theme">
              Theme
            </label>
            <select
              id="workbook-ui-theme"
              className="settings-input"
              value={String((workbookUiDraft && workbookUiDraft.theme) || 'light')}
              onChange={(event) =>
                onWorkbookUiDraftChange('theme', event.target.value)
              }
            >
              {(Array.isArray(workbookThemeOptions) ? workbookThemeOptions : []).map(
                (option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ),
              )}
            </select>
          </div>
        </div>
        <div className="settings-actions">
          <button
            type="button"
            onClick={onSaveWorkbookUiSettings}
            disabled={!!savingWorkbookUiSettings || !workbookUiDirty}
          >
            {savingWorkbookUiSettings ? 'Saving...' : 'Save UI settings'}
          </button>
        </div>
      </div>

      <div className="settings-provider-card settings-general-card">
        <div className="settings-provider-head">
          <strong>Call handoff phone</strong>
          <span className="settings-status">
            {voiceCallsEnabled
              ? handoffPhone?.verified
                ? 'verified'
                : 'verification required'
              : 'disabled'}
          </span>
        </div>
        <div className="settings-field-grid settings-field-grid-two">
          <div className="settings-field">
            <label className="settings-label" htmlFor="handoff-phone-number">
              Phone number
            </label>
            <input
              id="handoff-phone-number"
              className="settings-input"
              type="tel"
              value={String(handoffPhoneDraft || '')}
              onChange={(event) => onHandoffPhoneDraftChange(event.target.value)}
              placeholder="+358401234567"
              disabled={!voiceCallsEnabled}
            />
          </div>
          <div className="settings-field">
            <label className="settings-label" htmlFor="handoff-phone-code">
              SMS code
            </label>
            <input
              id="handoff-phone-code"
              className="settings-input"
              type="text"
              inputMode="numeric"
              value={String(handoffCodeDraft || '')}
              onChange={(event) => onHandoffCodeDraftChange(event.target.value)}
              placeholder="6 digits"
              disabled={!voiceCallsEnabled}
            />
          </div>
        </div>
        <p className="settings-provider-note">
          OpenAI voice calls can transfer to this verified phone when the agent calls
          the handoff tool. Verification uses Telnyx SMS and is available only when
          production voice calls are enabled.
        </p>
        <div className="settings-actions">
          <button
            type="button"
            onClick={onSendHandoffPhoneCode}
            disabled={!voiceCallsEnabled || !!sendingHandoffCode}
          >
            {sendingHandoffCode ? 'Sending...' : 'Send SMS code'}
          </button>
          <button
            type="button"
            onClick={onVerifyHandoffPhoneCode}
            disabled={!voiceCallsEnabled || !!verifyingHandoffCode || !String(handoffCodeDraft || '').trim()}
          >
            {verifyingHandoffCode ? 'Verifying...' : 'Verify phone'}
          </button>
          {handoffPhone?.phoneNumber ? (
            <button
              type="button"
              className="settings-danger-button"
              onClick={onClearHandoffPhone}
              disabled={!voiceCallsEnabled || !!clearingHandoffPhone}
            >
              {clearingHandoffPhone ? 'Removing...' : 'Remove'}
            </button>
          ) : null}
        </div>
      </div>

      <details className="settings-provider-card settings-general-details settings-technical-details">
        <summary>
          <span>Advanced app settings</span>
          <span className="settings-status">network and diagnostics</span>
        </summary>
        <div className="settings-field">
          <label className="settings-label" htmlFor="general-public-base-url">
            Public URL
          </label>
          <input
            id="general-public-base-url"
            className="settings-input"
            type="text"
            value={String((generalDraft && generalDraft.publicBaseUrl) || '')}
            onChange={(event) =>
              onGeneralDraftChange('publicBaseUrl', event.target.value)
            }
            placeholder="https://media.metacells.dev"
          />
        </div>
        <label
          className="settings-checkbox-label settings-general-inline-check"
          htmlFor="workbook-ui-show-technical-notifications"
        >
          <input
            id="workbook-ui-show-technical-notifications"
            type="checkbox"
            checked={workbookUiDraft?.showTechnicalNotifications === true}
            onChange={(event) =>
              onWorkbookUiDraftChange(
                'showTechnicalNotifications',
                event.target.checked,
              )
            }
          />
          <span>Show diagnostics notifications</span>
        </label>
        <div className="settings-actions">
          <button
            type="button"
            onClick={onSaveGeneralSettings}
            disabled={!!savingGeneralSettings || !generalDirty}
          >
            {savingGeneralSettings ? 'Saving...' : 'Save public URL'}
          </button>
          <button
            type="button"
            onClick={onSaveWorkbookUiSettings}
            disabled={!!savingWorkbookUiSettings || !workbookUiDirty}
          >
            {savingWorkbookUiSettings ? 'Saving...' : 'Save diagnostics'}
          </button>
        </div>
      </details>

      {showDesktopUpdater ? (
        <details className="settings-provider-card settings-general-details">
          <summary>
            <span>Desktop updates</span>
            <span className="settings-status">
              {desktopUpdateAvailable ? `Version ${desktopUpdateState.update.version}` : 'Stable channel'}
            </span>
          </summary>
          <div className="settings-kv-list settings-general-summary">
            <div className="settings-kv-item">
              <span className="settings-label">Current version</span>
              <strong>
                {desktopUpdateState.update?.current_version || 'Installed app'}
              </strong>
            </div>
            <div className="settings-kv-item">
              <span className="settings-label">Available version</span>
              <strong>
                {desktopUpdateAvailable ? desktopUpdateState.update.version : 'None'}
              </strong>
            </div>
          </div>
          {desktopUpdateState.status ? (
            <p className="settings-provider-note">{desktopUpdateState.status}</p>
          ) : null}
          {desktopUpdateState.error ? (
            <p className="settings-provider-note settings-provider-note-error">
              {desktopUpdateState.error}
            </p>
          ) : null}
          {desktopUpdateAvailable && desktopUpdateState.update.body ? (
            <p className="settings-provider-note">{desktopUpdateState.update.body}</p>
          ) : null}
          <div className="settings-actions">
            <button
              type="button"
              onClick={onCheckDesktopUpdate}
              disabled={desktopUpdateBusy}
            >
              {desktopUpdateState.checking ? 'Checking...' : 'Check for updates'}
            </button>
            {desktopUpdateAvailable ? (
              <button
                type="button"
                onClick={onInstallDesktopUpdate}
                disabled={desktopUpdateBusy}
              >
                {desktopUpdateState.installing ? 'Installing...' : 'Install and restart'}
              </button>
            ) : null}
          </div>
        </details>
      ) : null}

      <details className="settings-provider-card settings-general-details">
        <summary>
          <span>Short links</span>
          <span className="settings-status">link sharing</span>
        </summary>
        <div className="settings-field">
          <label className="settings-label" htmlFor="shortener-api-base-url">
            Shortener API URL
          </label>
          <input
            id="shortener-api-base-url"
            className="settings-input"
            type="text"
            value={String((shortenerDraft && shortenerDraft.apiBaseUrl) || '')}
            onChange={(event) =>
              onShortenerDraftChange('apiBaseUrl', event.target.value)
            }
            placeholder={SHORTENER_API_URL_PLACEHOLDER}
          />
        </div>
        <div className="settings-field">
          <label className="settings-label" htmlFor="shortener-token">
            Bearer token
          </label>
          <input
            id="shortener-token"
            className="settings-input"
            type="password"
            value={String((shortenerDraft && shortenerDraft.token) || '')}
            onChange={(event) =>
              onShortenerDraftChange('token', event.target.value)
            }
            placeholder="Required for create/stats requests"
          />
        </div>
        <p className="settings-provider-note">
          Redirects stay public on the shortener service. MetaCells uses this URL and token for
          `SHORT()` and `SHORT_STATS()`.
        </p>
        <div className="settings-actions">
          <button
            type="button"
            onClick={onSaveShortenerSettings}
            disabled={!!savingShortenerSettings || !shortenerDirty}
          >
            {savingShortenerSettings ? 'Saving...' : 'Save shortener settings'}
          </button>
        </div>
      </details>
    </>
  );
}

export function SettingsJobsSection({
  jobSettingsDraft,
  handleJobSettingsDraftChange,
  handleSaveJobSettings,
  savingJobSettings,
  jobActivity,
  jobStats,
}) {
  return (
    <>
      <div className="home-section-head">
        <h2>Jobs</h2>
      </div>
      <div className="settings-section-copy">
        <p>
          Durable server jobs back AI calls and file conversion. These settings are
        </p>
      </div>
      <div className="settings-provider-card">
        <div className="settings-provider-head">
          <strong>Worker control</strong>
          <span className="settings-status">
            {jobSettingsDraft.workerEnabled ? 'Enabled' : 'Paused'}
          </span>
        </div>
        <div className="settings-checkbox-row">
          <label
            className="settings-checkbox-label"
            htmlFor="job-settings-worker-enabled"
          >
            <input
              id="job-settings-worker-enabled"
              type="checkbox"
              checked={jobSettingsDraft.workerEnabled !== false}
              onChange={(event) =>
                handleJobSettingsDraftChange('workerEnabled', event.target.checked)
              }
            />
            <span>Enable durable job worker</span>
          </label>
        </div>
        <p className="settings-provider-note">
          If disabled, queued jobs stay persisted in  and will resume when the
          worker is re-enabled.
        </p>
      </div>

      <div className="settings-provider-card">
        <div className="settings-provider-head">
          <strong>Live job events</strong>
          <span className="settings-status">websocket totals</span>
        </div>
        <div className="settings-kv-list settings-kv-list-compact">
          <div className="settings-kv-item">
            <span className="settings-label">Queued events</span>
            <strong>{Number((jobStats && jobStats.queued) || 0)}</strong>
          </div>
          <div className="settings-kv-item">
            <span className="settings-label">Running events</span>
            <strong>{Number((jobStats && jobStats.running) || 0)}</strong>
          </div>
          <div className="settings-kv-item">
            <span className="settings-label">Retrying events</span>
            <strong>{Number((jobStats && jobStats.retrying) || 0)}</strong>
          </div>
          <div className="settings-kv-item">
            <span className="settings-label">Failed events</span>
            <strong>{Number((jobStats && jobStats.failed) || 0)}</strong>
          </div>
          <div className="settings-kv-item">
            <span className="settings-label">Completed events</span>
            <strong>{Number((jobStats && jobStats.completed) || 0)}</strong>
          </div>
        </div>
        {jobActivity && jobActivity.length ? (
          <div className="settings-live-feed">
            <div className="settings-live-feed-list">
              {jobActivity.map((item) => (
                <div key={item.id} className="settings-live-feed-item">
                  <strong>{item.label}</strong>
                  <span>
                    {item.text}
                    {item.jobId ? ` (${item.jobId})` : ''}
                  </span>
                  <time>{new Date(item.timestamp).toLocaleTimeString()}</time>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <p className="settings-provider-note">No live job events yet.</p>
        )}
      </div>

      <div className="settings-provider-card">
        <div className="settings-provider-head">
          <strong>AI jobs</strong>
          <span className="settings-status">applies to server AI queue</span>
        </div>
        <div className="settings-field-grid">
          {[
            ['aiChatConcurrency', 'job-settings-ai-concurrency', 'Concurrency'],
            ['aiChatMaxAttempts', 'job-settings-ai-attempts', 'Max attempts'],
            ['aiChatRetryDelayMs', 'job-settings-ai-delay', 'Retry delay ms'],
            ['aiChatTimeoutMs', 'job-settings-ai-timeout', 'Timeout ms'],
            ['aiChatLeaseTimeoutMs', 'job-settings-ai-lease', 'Lease timeout ms'],
            ['aiChatHeartbeatIntervalMs', 'job-settings-ai-heartbeat', 'Heartbeat ms'],
          ].map(([key, id, label]) => (
            <div key={key} className="settings-field">
              <label className="settings-label" htmlFor={id}>
                {label}
              </label>
              <input
                id={id}
                className="settings-input"
                type="number"
                min="1"
                step={String(key).includes('Delay') ? '250' : String(key).includes('Heartbeat') ? '500' : String(key).includes('Timeout') || String(key).includes('Lease') ? '1000' : undefined}
                value={String(jobSettingsDraft[key])}
                onChange={(event) => handleJobSettingsDraftChange(key, event.target.value)}
              />
            </div>
          ))}
        </div>
      </div>

      <div className="settings-provider-card">
        <div className="settings-provider-head">
          <strong>File extraction jobs</strong>
          <span className="settings-status">applies to converter jobs</span>
        </div>
        <div className="settings-field-grid">
          {[
            ['fileExtractConcurrency', 'job-settings-file-concurrency', 'Concurrency'],
            ['fileExtractMaxAttempts', 'job-settings-file-attempts', 'Max attempts'],
            ['fileExtractRetryDelayMs', 'job-settings-file-delay', 'Retry delay ms'],
            ['fileExtractTimeoutMs', 'job-settings-file-timeout', 'Timeout ms'],
            ['fileExtractLeaseTimeoutMs', 'job-settings-file-lease', 'Lease timeout ms'],
            ['fileExtractHeartbeatIntervalMs', 'job-settings-file-heartbeat', 'Heartbeat ms'],
          ].map(([key, id, label]) => (
            <div key={key} className="settings-field">
              <label className="settings-label" htmlFor={id}>
                {label}
              </label>
              <input
                id={id}
                className="settings-input"
                type="number"
                min="1"
                step={String(key).includes('Delay') ? '250' : String(key).includes('Heartbeat') ? '500' : String(key).includes('Timeout') || String(key).includes('Lease') ? '1000' : undefined}
                value={String(jobSettingsDraft[key])}
                onChange={(event) => handleJobSettingsDraftChange(key, event.target.value)}
              />
            </div>
          ))}
        </div>
        <div className="settings-actions">
          <button type="button" onClick={handleSaveJobSettings} disabled={savingJobSettings}>
            {savingJobSettings ? 'Saving...' : 'Save job settings'}
          </button>
        </div>
      </div>
    </>
  );
}
