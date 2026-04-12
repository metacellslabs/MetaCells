import { useEffect, useMemo, useState } from 'react';
import { Link } from '../../router.jsx';
import { ServiceBadge } from '../icons/ServiceBadge.jsx';

const INSTAGRAM_VISIBLE_CHANNEL_SETTING_KEYS = new Set([
  'instagramAppId',
  'instagramAppSecret',
  'publicBaseUrl',
]);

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
  return String(value || '').trim().toLowerCase();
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
    fetchedModels,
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
  const models = selectedProvider ? fetchedModels[selectedProvider.id] || [] : [];
  const isFetching = selectedProvider && fetchingModelsForId === selectedProvider.id;
  const isTesting = selectedProvider && testingProviderId === selectedProvider.id;
  const isActive = selectedProvider && activeProviderId === selectedProvider.id;
  const isDirty = !!(
    selectedProvider &&
    providerDraftDirtyById &&
    providerDraftDirtyById[selectedProvider.id]
  );
  const suggestedModels =
    selectedProvider && Array.isArray(selectedProvider.availableModels)
      ? selectedProvider.availableModels
      : [];
  const hasCredentialHelp =
    selectedProvider &&
    ((Array.isArray(selectedProvider.credentialSteps) &&
      selectedProvider.credentialSteps.length > 0) ||
      (Array.isArray(selectedProvider.credentialLinks) &&
        selectedProvider.credentialLinks.length > 0));

  return (
    <>
      <div className="home-section-head">
        <h2>AI Provider</h2>
      </div>
      <div className="settings-section-copy">
        <p>
          Select your AI provider, enter credentials, load available models,
          and activate.
        </p>
      </div>

      <div className="settings-provider-chips">
        {registeredProviders.map((provider) => (
          <button
            key={provider.id}
            type="button"
            className={`settings-provider-chip${selectedChipId === provider.id ? ' active' : ''}`}
            onClick={() => setSelectedChipId(provider.id)}
          >
            <span className="settings-chip-name-wrap">
              <ServiceBadge
                kind="provider"
                id={provider.id}
                name={provider.name}
                size="sm"
              />
              <span className="settings-chip-name">{provider.name}</span>
            </span>
            {activeProviderId === provider.id ? (
              <span className="settings-chip-check" aria-label="Active">
                ✓
              </span>
            ) : null}
          </button>
        ))}
      </div>

      {selectedProvider && draft ? (
        <div className="settings-provider-config">
          <div className="settings-provider-config-head">
            <div className="settings-provider-title">
              <ServiceBadge
                kind="provider"
                id={selectedProvider.id}
                name={selectedProvider.name}
              />
              <strong>{selectedProvider.name}</strong>
            </div>
            {isActive ? (
              <span className="settings-chip-active-badge">Active provider</span>
            ) : null}
          </div>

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
            </div>
          ) : null}

          <div className="settings-field">
            <label
              className="settings-label"
              htmlFor={`provider-${selectedProvider.id}-model`}
            >
              Model
              {models.length ? (
                <>
                  {' '}
                  <span className="settings-models-count">{models.length} available</span>
                </>
              ) : null}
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
                      {m.owned_by ? ` (${m.owned_by})` : ''}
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
                  placeholder="Click 'Load models' or type a model ID"
                />
              )}
              <button
                type="button"
                className="settings-fetch-models-button"
                onClick={() => handleFetchModels(selectedProvider.id)}
                disabled={!!isFetching || !String(draft.baseUrl || '').trim()}
              >
                {isFetching ? 'Loading…' : 'Load models'}
              </button>
              <button
                type="button"
                className="settings-fetch-models-button"
                onClick={() => handleTestProvider(selectedProvider.id)}
                disabled={
                  !!isTesting ||
                  !!savingProviderId ||
                  !String(draft.baseUrl || '').trim() ||
                  !String(draft.model || '').trim()
                }
              >
                {isTesting ? 'Testing…' : 'Test'}
              </button>
            </div>
            {suggestedModels.length > 0 && !models.length ? (
              <p className="settings-provider-note">
                Suggested: {suggestedModels.join(', ')}
              </p>
            ) : null}
          </div>

          <div className="settings-actions">
            {isActive ? (
              <button
                type="button"
                className="settings-save-activate-button"
                onClick={() => handleSaveProvider(selectedProvider.id)}
                disabled={!!savingProviderId || !isDirty}
              >
                {savingProviderId === selectedProvider.id ? 'Saving…' : 'Save'}
              </button>
            ) : (
              <button
                type="button"
                className="settings-save-activate-button"
                onClick={() => handleSaveAndActivate(selectedProvider.id)}
                disabled={!!savingProviderId}
              >
                {savingProviderId === selectedProvider.id ? 'Saving…' : 'Save & activate'}
              </button>
            )}
            {!isActive ? (
              <button
                type="button"
                onClick={() => handleSaveProvider(selectedProvider.id)}
                disabled={!!savingProviderId || !isDirty}
              >
                {savingProviderId === selectedProvider.id ? 'Saving…' : 'Save only'}
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="settings-provider-config settings-provider-config-empty">
          <p>Select a provider above to configure it.</p>
        </div>
      )}
    </>
  );
}

export function SettingsChannelsSection(props) {
  const {
    communicationChannels,
    registeredChannelConnectors,
    pollingNow,
    handlePollNow,
    addingChannel,
    handleAddChannel,
    channelDrafts,
    handleChannelDraftChange,
    handleSaveChannel,
    savingChannelId,
    handleTestChannel,
    testingChannelId,
    channelActivity,
    connectingInstagramChannelId,
    handleConnectInstagram,
  } = props;

  const [channelSearchQuery, setChannelSearchQuery] = useState('');
  const [selectedChannelEntryKey, setSelectedChannelEntryKey] = useState('');

  const channelBrowserEntries = useMemo(() => {
    const installedEntries = (Array.isArray(communicationChannels) ? communicationChannels : []).map(
      (channel) => {
        const connector = registeredChannelConnectors.find(
          (item) => item.id === channel.connectorId,
        );
        const draft = channelDrafts[channel.id] || {};
        const label = String(draft.label || channel.label || connector?.name || channel.connectorId || '')
          .trim();
        const connectorName = String(connector?.name || channel.connectorId || '').trim();
        return {
          key: `channel:${channel.id}`,
          kind: 'installed',
          installed: true,
          channel,
          connector,
          label,
          connectorName,
          status: String(draft.status || channel.status || 'pending').trim(),
          searchText: normalizeSettingsSearchText(
            [label, connectorName, channel.connectorId, draftSettingsToText(draft.settings)].join(' '),
          ),
        };
      },
    );
    const installedConnectorIds = new Set(
      installedEntries.map((entry) => String(entry.connector?.id || entry.channel?.connectorId || '')),
    );
    const availableEntries = registeredChannelConnectors
      .filter((connector) => !installedConnectorIds.has(String(connector.id || '')))
      .map((connector) => ({
        key: `connector:${connector.id}`,
        kind: 'available',
        installed: false,
        channel: null,
        connector,
        label: String(connector.name || connector.id || '').trim(),
        connectorName: String(connector.name || connector.id || '').trim(),
        status: 'available',
        searchText: normalizeSettingsSearchText(
          [
            connector.name,
            connector.id,
            connector.description,
            ...(Array.isArray(connector.mentioningFormulas) ? connector.mentioningFormulas : []),
          ].join(' '),
        ),
      }));
    return installedEntries.concat(availableEntries);
  }, [channelDrafts, communicationChannels, registeredChannelConnectors]);

  const filteredChannelEntries = useMemo(() => {
    const query = normalizeSettingsSearchText(channelSearchQuery);
    if (!query) return channelBrowserEntries;
    return channelBrowserEntries.filter((entry) => entry.searchText.includes(query));
  }, [channelBrowserEntries, channelSearchQuery]);

  useEffect(() => {
    if (!filteredChannelEntries.length) {
      setSelectedChannelEntryKey('');
      return;
    }
    const hasSelected = filteredChannelEntries.some((entry) => entry.key === selectedChannelEntryKey);
    if (hasSelected) return;
    setSelectedChannelEntryKey(filteredChannelEntries[0].key);
  }, [filteredChannelEntries, selectedChannelEntryKey]);

  const selectedEntry =
    filteredChannelEntries.find((entry) => entry.key === selectedChannelEntryKey) ||
    filteredChannelEntries[0] ||
    null;

  const selectedChannel = selectedEntry && selectedEntry.kind === 'installed'
    ? selectedEntry.channel
    : null;
  const selectedConnector = selectedEntry
    ? selectedEntry.connector
    : null;
  const selectedDraft = selectedChannel ? channelDrafts[selectedChannel.id] || {} : {};
  const selectedDraftSettings = selectedDraft.settings || {};

  return (
    <>
      <div className="home-section-head">
        <h2>Communication Channels</h2>
      </div>
      <div className="settings-section-copy">
        <p>
          Connector files define settings schema, test/send behavior, event
          hooks, and formula mention patterns for each channel type.
        </p>
      </div>
      <div className="settings-channel-actions">
        <button
          type="button"
          onClick={handlePollNow}
          disabled={pollingNow || !communicationChannels.length}
        >
          {pollingNow ? 'Polling...' : 'Poll now'}
        </button>
      </div>

      {channelActivity && channelActivity.length ? (
        <div className="settings-live-feed">
          <div className="settings-live-feed-head">Live activity</div>
          <div className="settings-live-feed-list">
            {channelActivity.map((item) => (
              <div key={item.id} className="settings-live-feed-item">
                <strong>{item.label}</strong>
                <span>{item.text}</span>
                <time>{new Date(item.timestamp).toLocaleTimeString()}</time>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="settings-channel-browser">
        <aside className="settings-channel-sidebar">
          <div className="settings-channel-sidebar-head">
            <div>
              <div className="settings-live-feed-head">Channels</div>
              <p className="settings-provider-note">
                Installed channels stay pinned on top.
              </p>
            </div>
            <span className="settings-channel-count">
              {Array.isArray(communicationChannels) ? communicationChannels.length : 0}
            </span>
          </div>
          <div className="settings-field">
            <input
              className="settings-input"
              type="search"
              value={channelSearchQuery}
              onChange={(event) => setChannelSearchQuery(event.target.value)}
              placeholder="Search channels"
            />
          </div>
          <div className="settings-channel-browser-list">
            {filteredChannelEntries.length ? (
              filteredChannelEntries.map((entry) => {
                const chips = buildCapabilityChips(entry.connector?.providerFeatures || {});
                const isSelected = selectedEntry && selectedEntry.key === entry.key;
                return (
                  <button
                    key={entry.key}
                    type="button"
                    className={`settings-channel-browser-item${isSelected ? ' active' : ''}`}
                    onClick={() => setSelectedChannelEntryKey(entry.key)}
                  >
                    <div className="settings-channel-browser-item-head">
                      <ServiceBadge
                        kind="channel"
                        id={entry.connector?.id || entry.channel?.connectorId}
                        name={entry.connector?.name || entry.channel?.connectorId}
                        size="sm"
                      />
                      {entry.installed ? (
                        <span className="settings-channel-browser-badge">Installed</span>
                      ) : null}
                    </div>
                    <div className="settings-channel-browser-item-copy">
                      <strong>{entry.label || entry.connectorName}</strong>
                      {entry.connectorName &&
                      normalizeSettingsSearchText(entry.connectorName) !==
                        normalizeSettingsSearchText(entry.label) ? (
                        <span className="settings-provider-subtitle">{entry.connectorName}</span>
                      ) : null}
                      {chips.length ? (
                        <span className="settings-channel-browser-meta">{chips.join(' · ')}</span>
                      ) : null}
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
          {!selectedEntry ? (
            <div className="settings-provider-card settings-provider-config-empty">
              <p>Select a channel on the left to configure it.</p>
            </div>
          ) : selectedEntry.kind === 'available' ? (
            <div className="settings-provider-card">
              <div className="settings-provider-head">
                <div className="settings-provider-title">
                  <ServiceBadge
                    kind="channel"
                    id={selectedConnector?.id}
                    name={selectedConnector?.name}
                  />
                  <div className="settings-provider-title-copy">
                    <strong>{selectedConnector?.name || selectedConnector?.id}</strong>
                    <span className="settings-provider-subtitle">
                      {selectedConnector?.description || 'Available channel connector'}
                    </span>
                  </div>
                </div>
                <span className="settings-status settings-status-pending">Available</span>
              </div>
              <div className="settings-provider-chips">
                {buildCapabilityChips(selectedConnector?.providerFeatures || {}).map((chip) => (
                  <span key={chip} className="settings-item-chip">
                    {chip}
                  </span>
                ))}
              </div>
              {selectedConnector?.help?.length ? (
                <div className="settings-help-panel">
                  {selectedConnector.help.map((item) => (
                    <p key={item}>{item}</p>
                  ))}
                </div>
              ) : null}
              <div className="settings-actions">
                <button
                  type="button"
                  onClick={() => handleAddChannel(selectedConnector.id)}
                  disabled={addingChannel === selectedConnector.id}
                >
                  {addingChannel === selectedConnector.id ? 'Adding...' : `Add ${selectedConnector.name}`}
                </button>
              </div>
            </div>
          ) : (
            <div className="settings-provider-card">
              <div className="settings-provider-head">
                <div className="settings-provider-title">
                  <ServiceBadge
                    kind="channel"
                    id={selectedConnector?.id || selectedChannel.connectorId}
                    name={selectedConnector?.name || selectedChannel.connectorId}
                  />
                  <div className="settings-provider-title-copy">
                    <strong>{selectedDraft.label || selectedChannel.label}</strong>
                    {selectedConnector ? (
                      <span className="settings-provider-subtitle">
                        {selectedConnector.name}
                      </span>
                    ) : null}
                  </div>
                </div>
                <span
                  className={`settings-status settings-status-${String(
                    selectedDraft.status || selectedChannel.status || 'pending',
                  ).toLowerCase()}`}
                >
                  {selectedDraft.status || selectedChannel.status}
                </span>
              </div>
              <div className="settings-checkbox-row">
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
                  Channel label
                </label>
                <input
                  id={`channel-${selectedChannel.id}-label`}
                  className="settings-input"
                  type="text"
                  value={String(selectedDraft.label || selectedChannel.label || '')}
                  onChange={(event) =>
                    handleChannelDraftChange(selectedChannel.id, 'label', event.target.value)
                  }
                  placeholder="Channel label"
                />
              </div>
              {(selectedConnector?.settingsFields || []).map((field) =>
                field.key === 'label' ||
                field.hidden ||
                (String(selectedChannel.connectorId || '') === 'instagram' &&
                  !INSTAGRAM_VISIBLE_CHANNEL_SETTING_KEYS.has(String(field.key || '')))
                  ? null
                  : (
                  <div key={field.key} className="settings-field">
                    <label
                      className="settings-label"
                      htmlFor={`channel-${selectedChannel.id}-${field.key}`}
                    >
                      {String(selectedChannel.connectorId || '') === 'instagram' &&
                      String(field.key || '') === 'publicBaseUrl'
                        ? 'Instagram OAuth callback base URL'
                        : field.label}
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
                          field.type === 'password'
                            ? 'password'
                            : field.type === 'number'
                              ? 'number'
                              : 'text'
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
                    {field.helpText ? (
                      <p className="settings-provider-note">{field.helpText}</p>
                    ) : null}
                    {String(selectedChannel.connectorId || '') === 'instagram' &&
                    String(field.key || '') === 'publicBaseUrl' ? (
                      <p className="settings-provider-note">
                        Callback URI: {String(selectedDraftSettings.publicBaseUrl || '').trim()
                          ? `${String(selectedDraftSettings.publicBaseUrl || '').trim().replace(/\/+$/, '')}/channels/instagram/oauth/callback`
                          : '{your-public-backend-url}/channels/instagram/oauth/callback'}
                      </p>
                    ) : null}
                  </div>
                ),
              )}
              {selectedConnector ? (
                <p className="settings-provider-note">
                  Mentioning: {selectedConnector.mentioningFormulas.join(' | ')}
                </p>
              ) : null}
              {String(selectedChannel.connectorId || '') === 'instagram' ? (
                <div className="settings-kv-list settings-kv-list-compact">
                  <div className="settings-kv-item">
                    <span className="settings-label">Instagram status</span>
                    <strong>{String(selectedDraft.status || selectedChannel.status || 'pending')}</strong>
                  </div>
                  <div className="settings-kv-item">
                    <span className="settings-label">Connected account</span>
                    <strong>
                      {String(selectedDraftSettings.connectedUsername || '').trim()
                        ? `@${String(selectedDraftSettings.connectedUsername || '').trim()}`
                        : 'Not connected'}
                    </strong>
                  </div>
                  <div className="settings-kv-item">
                    <span className="settings-label">Channel enabled</span>
                    <strong>{selectedDraft.enabled !== false ? 'On' : 'Off'}</strong>
                  </div>
                </div>
              ) : null}
              <div className="settings-kv-list settings-kv-list-compact">
                <div className="settings-kv-item">
                  <span className="settings-label">Last seen UID</span>
                  <strong>{selectedDraft.lastSeenUid || 0}</strong>
                </div>
                <div className="settings-kv-item">
                  <span className="settings-label">Last event at</span>
                  <strong>
                    {selectedDraft.lastEventAt
                      ? new Date(selectedDraft.lastEventAt).toLocaleString()
                      : 'Never'}
                  </strong>
                </div>
                <div className="settings-kv-item">
                  <span className="settings-label">Last polled at</span>
                  <strong>
                    {selectedDraft.lastPolledAt
                      ? new Date(selectedDraft.lastPolledAt).toLocaleString()
                      : 'Never'}
                  </strong>
                </div>
              </div>
              {selectedDraft.lastEventPreview ? (
                <div className="settings-channel-event">
                  <div className="settings-channel-event-head">Latest event</div>
                  {selectedDraft.lastEventId ? (
                    <p className="settings-provider-note">
                      Event ID: {selectedDraft.lastEventId}
                    </p>
                  ) : null}
                  <pre className="settings-channel-event-body">
                    {JSON.stringify(selectedDraft.lastEventPreview, null, 2)}
                  </pre>
                </div>
              ) : (
                <p className="settings-provider-note">No event received yet.</p>
              )}
              {selectedDraft.lastTestMessage ? (
                <p className="settings-provider-note">{selectedDraft.lastTestMessage}</p>
              ) : null}
              {selectedDraft.watchError ? (
                <p className="settings-provider-note settings-provider-note-error">
                  {selectedDraft.watchError}
                </p>
              ) : null}
              <div className="settings-actions">
                {String(selectedChannel.connectorId || '') === 'instagram' ? (
                  <button
                    type="button"
                    onClick={() => handleConnectInstagram(selectedChannel.id)}
                    disabled={connectingInstagramChannelId === selectedChannel.id}
                  >
                    {connectingInstagramChannelId === selectedChannel.id
                      ? 'Redirecting...'
                      : 'Connect Instagram'}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => handleSaveChannel(selectedChannel.id)}
                      disabled={savingChannelId === selectedChannel.id}
                    >
                      {savingChannelId === selectedChannel.id ? 'Saving...' : 'Save channel'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTestChannel(selectedChannel.id)}
                      disabled={testingChannelId === selectedChannel.id}
                    >
                      {testingChannelId === selectedChannel.id ? 'Testing...' : 'Test connection'}
                    </button>
                  </>
                )}
              </div>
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
  onRemoveInstallation,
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
          Manage formulas installed from Hub into the local runtime. Removing an
          installation hides it from autocomplete and stops new invocations from resolving.
        </p>
      </div>

      <div className="settings-formulas-summary">
        <div className="settings-formulas-summary-card">
          <span className="settings-label">Installed</span>
          <strong>{items.length}</strong>
        </div>
        <div className="settings-formulas-summary-card">
          <span className="settings-label">Active</span>
          <strong>{activeCount}</strong>
        </div>
      </div>

      {!items.length ? (
        <p className="home-empty-note">No Hub formulas installed yet.</p>
      ) : (
        <div className="settings-formulas-grid">
          {items.map((item) => {
            const installationId = String(item.installationId || '');
            const isRemoving = removingInstallationId === installationId;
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
                    <span
                      className={`settings-status settings-status-${
                        item.active === false ? 'pending' : 'resolved'
                      }`}
                    >
                      {item.active === false ? 'Inactive' : 'Installed'}
                    </span>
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
                  <span className="settings-formula-chip">
                    owner: {item.ownerId || '—'}
                  </span>
                </div>

                <div className="settings-formula-detail-grid">
                  <div className="settings-formula-detail">
                    <span className="settings-label">Definition ID</span>
                    <strong>{item.definitionId || '—'}</strong>
                  </div>
                  <div className="settings-formula-detail">
                    <span className="settings-label">Installation ID</span>
                    <strong>{installationId || '—'}</strong>
                  </div>
                  <div className="settings-formula-detail">
                    <span className="settings-label">Updated</span>
                    <strong>
                      {item.updatedAt ? new Date(item.updatedAt).toLocaleString() : '—'}
                    </strong>
                  </div>
                </div>

                <div className="settings-actions settings-formula-actions">
                  <button
                    type="button"
                    className="settings-formula-remove-button"
                    onClick={() => onRemoveInstallation(installationId, item.name)}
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

      <div className="home-section-head" style={{ marginTop: 32 }}>
        <h2>Channel Packages</h2>
      </div>
      <div className="settings-section-copy">
        <p>
          Manage installed Hub channel packages. Built-in packages activate bundled
          connectors, while blueprint-only packages stay as metadata for future installation.
        </p>
      </div>

      {!channelPackages.length ? (
        <p className="home-empty-note">No Hub channel packages installed yet.</p>
      ) : (
        <div className="settings-formulas-grid">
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
                    <div className="settings-formula-badge">
                      @{String(blueprint.connectorId || manifest.connectorId || 'CHANNEL')}
                    </div>
                    <div className="settings-provider-title-copy">
                      <strong className="settings-formula-title">
                        {blueprint.name || manifest.title || packageId || 'Unnamed channel'}
                      </strong>
                      <span className="settings-provider-subtitle">
                        {blueprint.summary || manifest.description || 'Installed Hub channel package'}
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
                    {blueprint.maturity || blueprint.status || 'planned'}
                  </span>
                  <span className="settings-formula-chip">
                    {isBuiltIn ? 'activate-built-in' : 'metadata-only'}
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

                <div className="settings-formula-detail-grid">
                  <div className="settings-formula-detail">
                    <span className="settings-label">Package ID</span>
                    <strong>{packageId || '—'}</strong>
                  </div>
                  <div className="settings-formula-detail">
                    <span className="settings-label">Connector ID</span>
                    <strong>{blueprint.connectorId || manifest.connectorId || '—'}</strong>
                  </div>
                  <div className="settings-formula-detail">
                    <span className="settings-label">Updated</span>
                    <strong>
                      {item && item.updatedAt ? new Date(item.updatedAt).toLocaleString() : '—'}
                    </strong>
                  </div>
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
                    onClick={() => onRemoveChannelPackage(packageId, blueprint.name || manifest.title)}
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

      <div className="home-section-head" style={{ marginTop: 32 }}>
        <h2>Available Blueprints</h2>
      </div>
      <div className="settings-section-copy">
        <p>
          Built-in channel blueprints that can be installed locally as channel packages
          or published to Hub as `CHANNEL` packages.
        </p>
      </div>

      {!blueprints.length ? (
        <p className="home-empty-note">No channel blueprints available.</p>
      ) : (
        <div className="settings-formulas-grid">
          {blueprints.map((item) => {
            const blueprintId = String(item.id || '');
            const isInstalling = installingBlueprintId === blueprintId;
            const isPublishing = publishingBlueprintId === blueprintId;
            return (
              <div key={blueprintId} className="settings-provider-card settings-formula-card">
                <div className="settings-formula-card-head">
                  <div className="settings-formula-card-head-main">
                    <div className="settings-formula-badge">
                      @{String(item.connectorId || 'CHANNEL')}
                    </div>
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
                    {item.maturity || 'planned'}
                  </span>
                  {buildCapabilityChips(item.features).map((label) => (
                    <span key={`${blueprintId}-${label}`} className="settings-formula-chip">
                      {label}
                    </span>
                  ))}
                </div>

                <div className="settings-formula-detail-grid">
                  <div className="settings-formula-detail">
                    <span className="settings-label">Blueprint ID</span>
                    <strong>{blueprintId || '—'}</strong>
                  </div>
                  <div className="settings-formula-detail">
                    <span className="settings-label">Connector ID</span>
                    <strong>{item.connectorId || '—'}</strong>
                  </div>
                  <div className="settings-formula-detail">
                    <span className="settings-label">Docs</span>
                    <strong>{Array.isArray(item.docs) ? item.docs.length : 0}</strong>
                  </div>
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
    </>
  );
}

export function SettingsGeneralSection({
  activeProviderLabel,
  registeredProviders,
  configuredChannelsCount,
  configuredSecretsCount,
  hubPublishDraft,
  onHubPublishDraftChange,
  onSaveHubPublishSettings,
  savingHubPublishSettings,
  hubPublishDirty,
  workbookUiDraft,
  workbookThemeOptions,
  onWorkbookUiDraftChange,
  onSaveWorkbookUiSettings,
  savingWorkbookUiSettings,
  workbookUiDirty,
}) {
  return (
    <>
      <div className="home-section-head">
        <h2>General</h2>
      </div>
      <div className="settings-section-copy">
        <p>Overview of the current AI and communication setup stored in .</p>
      </div>
      <div className="settings-kv-list">
        <div className="settings-kv-item">
          <span className="settings-label">Default AI provider</span>
          <strong>{activeProviderLabel}</strong>
        </div>
        <div className="settings-kv-item">
          <span className="settings-label">Configured providers</span>
          <strong>{registeredProviders.length}</strong>
        </div>
        <div className="settings-kv-item">
          <span className="settings-label">Connected channels</span>
          <strong>{configuredChannelsCount}</strong>
        </div>
        <div className="settings-kv-item">
          <span className="settings-label">Providers with API keys</span>
          <strong>{configuredSecretsCount}</strong>
        </div>
      </div>

      <div className="settings-provider-card">
        <div className="settings-provider-head">
          <strong>Workbook UI</strong>
          <span className="settings-status">local editing tools</span>
        </div>
        <div className="settings-checkbox-row">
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
        <div className="settings-checkbox-row">
          <label
            className="settings-checkbox-label"
            htmlFor="workbook-ui-show-debug-console"
          >
            <input
              id="workbook-ui-show-debug-console"
              type="checkbox"
              checked={!!(workbookUiDraft && workbookUiDraft.showDebugConsole)}
              onChange={(event) =>
                onWorkbookUiDraftChange('showDebugConsole', event.target.checked)
              }
            />
            <span>Show workbook debug console</span>
          </label>
        </div>
        <p className="settings-provider-note">
          Off by default. Enable only when you need low-level workbook/socket event diagnostics.
        </p>
        <div className="settings-actions">
          <button
            type="button"
            onClick={onSaveWorkbookUiSettings}
            disabled={!!savingWorkbookUiSettings || !workbookUiDirty}
          >
            {savingWorkbookUiSettings ? 'Saving...' : 'Save workbook UI settings'}
          </button>
        </div>
      </div>

      <div className="settings-provider-card">
        <div className="settings-provider-head">
          <strong>Hub Publishing</strong>
          <span className="settings-status">used by workbook publish dialog</span>
        </div>
        <div className="settings-field">
          <label className="settings-label" htmlFor="hub-publish-api-base-url">
            Marketplace URL
          </label>
          <input
            id="hub-publish-api-base-url"
            className="settings-input"
            type="text"
            value={String((hubPublishDraft && hubPublishDraft.apiBaseUrl) || '')}
            onChange={(event) =>
              onHubPublishDraftChange('apiBaseUrl', event.target.value)
            }
            placeholder="https://hub.metacells.dev or http://localhost:4001"
          />
        </div>
        <div className="settings-field-grid">
          <div className="settings-field">
            <label className="settings-label" htmlFor="hub-publish-username">
              Hub username
            </label>
            <input
              id="hub-publish-username"
              className="settings-input"
              type="text"
              value={String((hubPublishDraft && hubPublishDraft.username) || '')}
              onChange={(event) =>
                onHubPublishDraftChange('username', event.target.value)
              }
              placeholder="Name"
            />
          </div>
          <div className="settings-field">
            <label className="settings-label" htmlFor="hub-publish-password">
              Hub password
            </label>
            <input
              id="hub-publish-password"
              className="settings-input"
              type="password"
              value={String((hubPublishDraft && hubPublishDraft.password) || '')}
              onChange={(event) =>
                onHubPublishDraftChange('password', event.target.value)
              }
              placeholder="Password"
            />
          </div>
        </div>
        <div className="settings-field">
          <label className="settings-label" htmlFor="hub-publish-token">
            Bearer token override
          </label>
          <input
            id="hub-publish-token"
            className="settings-input"
            type="password"
            value={String((hubPublishDraft && hubPublishDraft.token) || '')}
            onChange={(event) =>
              onHubPublishDraftChange('token', event.target.value)
            }
            placeholder="Optional. If set, username/password are ignored."
          />
        </div>
        <p className="settings-provider-note">
          Use `https://hub.metacells.dev` normally, or your local hub URL during development.
        </p>
        <div className="settings-actions">
          <button
            type="button"
            onClick={onSaveHubPublishSettings}
            disabled={!!savingHubPublishSettings || !hubPublishDirty}
          >
            {savingHubPublishSettings ? 'Saving...' : 'Save hub settings'}
          </button>
        </div>
      </div>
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
          <strong>Live job activity</strong>
          <span className="settings-status">websocket events</span>
        </div>
        <div className="settings-kv-list settings-kv-list-compact">
          <div className="settings-kv-item">
            <span className="settings-label">Queued</span>
            <strong>{Number((jobStats && jobStats.queued) || 0)}</strong>
          </div>
          <div className="settings-kv-item">
            <span className="settings-label">Running</span>
            <strong>{Number((jobStats && jobStats.running) || 0)}</strong>
          </div>
          <div className="settings-kv-item">
            <span className="settings-label">Retrying</span>
            <strong>{Number((jobStats && jobStats.retrying) || 0)}</strong>
          </div>
          <div className="settings-kv-item">
            <span className="settings-label">Failed</span>
            <strong>{Number((jobStats && jobStats.failed) || 0)}</strong>
          </div>
          <div className="settings-kv-item">
            <span className="settings-label">Completed</span>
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

export function SettingsAdvancedSection({ registeredProviders, providerDrafts }) {
  return (
    <>
      <div className="home-section-head">
        <h2>Advanced</h2>
      </div>
      <div className="settings-section-copy">
        <p>
          Raw provider diagnostics and saved endpoints for debugging server-side AI
          calls.
        </p>
      </div>
      <div className="settings-actions">
        <Link className="home-secondary-link" to="/stats">
          Stats
        </Link>
      </div>
      <div className="settings-kv-list">
        {registeredProviders.map((provider) => {
          const draft = providerDrafts[provider.id] || provider;
          return (
            <div key={provider.id} className="settings-kv-item">
              <span className="settings-provider-title settings-provider-title-compact">
                <ServiceBadge
                  kind="provider"
                  id={provider.id}
                  name={provider.name}
                  size="sm"
                />
                <span className="settings-provider-name-inline">{provider.name}</span>
              </span>
              <strong>{draft.baseUrl || draft.model || 'Not configured'}</strong>
            </div>
          );
        })}
      </div>
    </>
  );
}
