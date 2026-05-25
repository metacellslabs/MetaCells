import { useEffect, useRef, useState } from 'react';
import { rpc } from '../../../../lib/rpc-client.js';
import { subscribeServerEvents } from '../../../../lib/transport/ws-client.js';
import {
  canPublishToHub,
  getHubPublishBlockedReason,
  useAuth,
} from '../auth.jsx';
import {
  DEFAULT_AI_PROVIDERS,
  DEFAULT_BILLING_SETTINGS,
  DEFAULT_CHANNEL_CONNECTORS,
  DEFAULT_JOB_SETTINGS,
} from '../../../api/settings/client-defaults.js';
import {
  buildProviderTestSignature,
  providerHasMatchingTest,
  providerLooksConfigured,
} from '../../../api/settings/provider-status.js';
import {
  SettingsAIProvidersSection,
  SettingsCapabilitiesSection,
  SettingsChannelsSection,
  SettingsFormulasSection,
  SettingsGeneralSection,
  SettingsJobsSection,
  SettingsTabs,
} from '../components/settings/SettingsSections.jsx';
import {
  buildChannelDrafts,
  buildJobSettingsDraft,
  buildProviderDrafts,
} from './settings-page-utils.js';
import { Link, useNavigate, useSearchParam } from '../router.jsx';
import {
  buildInstalledFormulaRecords,
  fetchVirtualFormulasCached,
  invalidateVirtualFormulasCache,
} from './ui-data-cache.js';
import {
  DEFAULT_WORKBOOK_THEME,
  WORKBOOK_THEME_OPTIONS,
  applyWorkbookThemeFromSettings,
  fetchSettingsCached,
  invalidateSettingsCache,
} from './settings-data-cache.js';
import {
  buildDesktopOauthReturnUrl,
  checkDesktopUpdate,
  getCurrentDesktopDeepLinks,
  installDesktopUpdate,
  isTauriDesktopApp,
  openExternalUrl,
  subscribeDesktopDeepLinks,
} from '../../metacell/runtime/browser-runtime.js';
import { AccountDropdown } from '../components/AccountDropdown.jsx';
import { AppPageHeader } from '../components/AppPageHeader.jsx';
import { AppPageTemplate } from '../components/AppPageTemplate.jsx';
import { MetaCellsLogo } from '../components/MetaCellsLogo.jsx';
import {
  notifyAppError,
  notifyAppMessage,
} from '../notifications.js';
import { BillingSettingsSection } from './BillingPage.jsx';
import './settings-page.css';

const SETTINGS_TABS = [
  { id: 'capabilities', label: 'Capabilities' },
  { id: 'ai', label: 'AI Providers' },
  { id: 'channels', label: 'Channels' },
  { id: 'billing', label: 'Billing' },
  { id: 'general', label: 'General' },
  { id: 'account', label: 'Account' },
];
const SETTINGS_TAB_IDS = SETTINGS_TABS.map((tab) => tab.id);
const DESKTOP_SETTINGS_TABS = SETTINGS_TABS.filter((tab) => tab.id !== 'billing');
const DESKTOP_SETTINGS_TAB_IDS = DESKTOP_SETTINGS_TABS.map((tab) => tab.id);
const DEFAULT_CAPABILITY_DEFAULTS = {
  text2text: { providerId: '', modelId: '' },
  image2text: { providerId: '', modelId: '' },
  imageGeneration: { providerId: '', modelId: '' },
  videoGeneration: { providerId: '', modelId: '' },
  audioGeneration: { providerId: '', modelId: '' },
};
const CHANNEL_OAUTH_PROVIDERS = [
  { id: 'instagram', label: 'Instagram' },
  { id: 'googledrive', label: 'Google Drive' },
  { id: 'facebook', label: 'Facebook' },
  { id: 'tiktok', label: 'TikTok' },
  { id: 'linkedin', label: 'LinkedIn' },
  { id: 'twitter', label: 'X' },
  { id: 'reddit', label: 'Reddit' },
];

function AccountSettingsSection({
  user,
  deletingAccount = false,
  onStartDeleteAccount,
}) {
  return (
    <div className="settings-provider-card settings-general-card">
      <div className="settings-provider-head">
        <div>
          <h2>Account</h2>
          <p>Manage your MetaCells account and data.</p>
        </div>
      </div>
      <div className="settings-field-grid settings-general-summary">
        <div className="settings-kv-item">
          <span className="settings-label">Name</span>
          <strong>{String((user && user.name) || '').trim() || 'Signed in'}</strong>
        </div>
        <div className="settings-kv-item">
          <span className="settings-label">Email</span>
          <strong>{String((user && user.email) || '').trim() || 'No email on file'}</strong>
        </div>
      </div>
      <div className="settings-provider-card settings-account-danger">
        <div className="settings-provider-head">
          <div>
            <h3>Delete account</h3>
            <p>
              Permanently delete your account, workbooks, settings, connected channels,
              mobile push registrations, and related runtime data.
            </p>
          </div>
        </div>
        <div className="settings-actions">
          <button
            type="button"
            className="settings-secondary-button settings-danger-button"
            onClick={onStartDeleteAccount}
            disabled={deletingAccount}
          >
            {deletingAccount ? 'Deleting account...' : 'Delete account'}
          </button>
        </div>
      </div>
    </div>
  );
}

function notifyChannelOauthResult(providerResult) {
  const status = String((providerResult && providerResult.status) || '').trim();
  const label = String((providerResult && providerResult.label) || 'Channel').trim() || 'Channel';
  const message = String((providerResult && providerResult.message) || '').trim();
  const success = status === 'success';
  notifyAppMessage({
    tone: success ? 'success' : 'error',
    title: success ? `${label} account connected` : `${label} connection failed`,
    body: message || (success ? `${label} account connected.` : `${label} connection failed.`),
    technicalText: success ? '' : message,
  });
}

const PROVIDER_TEST_DEPENDENT_FIELDS = new Set([
  'baseUrl',
  'apiKey',
  'model',
  'type',
]);
const VISIBLE_AI_PROVIDER_ORDER = [
  'openai',
  'gemini',
  'grok',
  'nvidia',
  'lm-studio',
  'ollama',
];
const VISIBLE_AI_PROVIDER_IDS = new Set(VISIBLE_AI_PROVIDER_ORDER);

function filterVisibleAIProviders(providers) {
  const byId = new Map(
    (Array.isArray(providers) ? providers : [])
      .filter((provider) =>
        VISIBLE_AI_PROVIDER_IDS.has(String((provider && provider.id) || '').trim()),
      )
      .map((provider) => [String(provider.id || '').trim(), provider]),
  );
  return VISIBLE_AI_PROVIDER_ORDER.map((providerId) => byId.get(providerId)).filter(Boolean);
}

function getVisibleAIProvidersFromSettings(data) {
  if (!data || typeof data !== 'object') return [];
  const registered =
    Array.isArray(data && data.availableAIProviders) && data.availableAIProviders.length
      ? data.availableAIProviders
      : DEFAULT_AI_PROVIDERS;
  return filterVisibleAIProviders(registered);
}

function normalizeBillingSettings(value) {
  const source = value && typeof value === 'object' ? value : {};
  return {
    autoTopUpEnabled: source.autoTopUpEnabled === true,
    autoTopUpThresholdCents:
      Math.max(
        500,
        Number(source.autoTopUpThresholdCents) ||
          DEFAULT_BILLING_SETTINGS.autoTopUpThresholdCents,
      ),
    autoTopUpAmountCents:
      Math.max(
        500,
        Number(source.autoTopUpAmountCents) ||
          DEFAULT_BILLING_SETTINGS.autoTopUpAmountCents,
      ),
  };
}

function normalizeCapabilityDefaults(value) {
  const source = value && typeof value === 'object' ? value : {};
  return {
    text2text: {
      providerId: String(source.text2text?.providerId || '').trim(),
      modelId: String(source.text2text?.modelId || '').trim(),
    },
    image2text: {
      providerId: String(source.image2text?.providerId || '').trim(),
      modelId: String(source.image2text?.modelId || '').trim(),
    },
    imageGeneration: {
      providerId: String(source.imageGeneration?.providerId || '').trim(),
      modelId: String(source.imageGeneration?.modelId || '').trim(),
    },
    videoGeneration: {
      providerId: String(source.videoGeneration?.providerId || '').trim(),
      modelId: String(source.videoGeneration?.modelId || '').trim(),
    },
    audioGeneration: {
      providerId: String(source.audioGeneration?.providerId || '').trim(),
      modelId: String(source.audioGeneration?.modelId || '').trim(),
    },
  };
}

function normalizeProviderDraft(value) {
  return {
    id: String((value && value.id) || '').trim(),
    name: String((value && value.name) || '').trim(),
    type: String((value && value.type) || '').trim(),
    baseUrl: String((value && value.baseUrl) || '').trim(),
    model: String((value && value.model) || '').trim(),
    apiKey: String((value && value.apiKey) || '').trim(),
    inferVideoParamsFromPrompt:
      value && value.inferVideoParamsFromPrompt === true,
    enabled: value && value.enabled !== false,
    lastTestAt: (value && value.lastTestAt) || null,
    lastTestConfigSignature: String((value && value.lastTestConfigSignature) || '').trim(),
  };
}

function buildChannelOauthClientContext(providerId) {
  if (typeof window === 'undefined') {
    return {
      clientType: 'web',
      returnTo: '/settings?tab=channels',
    };
  }
  if (isTauriDesktopApp()) {
    return {
      clientType: 'desktop',
      returnTo: buildDesktopOauthReturnUrl(providerId),
    };
  }
  const returnUrl = new URL(window.location.href);
  returnUrl.searchParams.set('tab', 'channels');
  CHANNEL_OAUTH_PROVIDERS.forEach((provider) => {
    returnUrl.searchParams.delete(`${provider.id}_oauth`);
    returnUrl.searchParams.delete(`${provider.id}_channel_id`);
    returnUrl.searchParams.delete(`${provider.id}_oauth_message`);
  });
  returnUrl.searchParams.delete('oauth');
  returnUrl.searchParams.delete('channel_id');
  returnUrl.searchParams.delete('oauth_message');
  return {
    clientType: 'web',
    returnTo: returnUrl.toString(),
  };
}

function buildSettingsUrlFromDesktopDeepLink(value) {
  if (typeof window === 'undefined') return '';
  const text = String(value == null ? '' : value).trim();
  if (!text) return '';
  let url = null;
  try {
    url = new URL(text);
  } catch (e) {
    return '';
  }
  if (String(url.protocol || '').toLowerCase() !== 'metacells:') return '';
  const target = `${String(url.hostname || '')}${String(url.pathname || '')}`.replace(/^\/+/, '');
  if (target && target !== 'oauth') return '';
  const nextUrl = new URL(window.location.href);
  nextUrl.search = url.search;
  nextUrl.searchParams.set('tab', 'channels');
  return nextUrl.toString();
}

export function SettingsPage() {
  const auth = useAuth();
  const navigate = useNavigate();
  const handledChannelOauthResultRef = useRef('');
  const [tabParam, setTabParam] = useSearchParam('tab');
  const isDesktopApp = isTauriDesktopApp();
  const [registeredProviders, setRegisteredProviders] = useState(() =>
    filterVisibleAIProviders([]),
  );
  const registeredChannelConnectors = DEFAULT_CHANNEL_CONNECTORS;
  const visibleSettingsTabs = isDesktopApp ? DESKTOP_SETTINGS_TABS : SETTINGS_TABS;
  const visibleSettingsTabIds = isDesktopApp ? DESKTOP_SETTINGS_TAB_IDS : SETTINGS_TAB_IDS;
  const defaultProviderId = String(
    (registeredProviders[0] && registeredProviders[0].id) || '',
  );
  const initialTab = String(tabParam || '').trim();
  const [activeSettingsTab, setActiveSettingsTab] = useState(
    visibleSettingsTabIds.includes(initialTab) ? initialTab : visibleSettingsTabIds[0],
  );
  const [activeProviderId, setActiveProviderId] = useState(defaultProviderId);
  const [selectedChipId, setSelectedChipId] = useState(() => defaultProviderId);
  const [fetchingModelsForId, setFetchingModelsForId] = useState('');
  const [providerDrafts, setProviderDrafts] = useState(() =>
    buildProviderDrafts(registeredProviders),
  );
  const [savingProviderId, setSavingProviderId] = useState('');
  const [testingProviderId, setTestingProviderId] = useState('');
  const [addingChannel, setAddingChannel] = useState('');
  const [channelDrafts, setChannelDrafts] = useState({});
  const [savingChannelId, setSavingChannelId] = useState('');
  const [testingChannelId, setTestingChannelId] = useState('');
  const [removingChannelId, setRemovingChannelId] = useState('');
  const [removeChannelDialog, setRemoveChannelDialog] = useState(null);
  const [connectingOauthChannelId, setConnectingOauthChannelId] = useState('');
  const [pollingNow, setPollingNow] = useState(false);
  const [jobSettingsDraft, setJobSettingsDraft] = useState(() =>
    buildJobSettingsDraft(DEFAULT_JOB_SETTINGS, DEFAULT_JOB_SETTINGS),
  );
  const [generalDraft, setGeneralDraft] = useState({
    publicBaseUrl: '',
  });
  const [shortenerDraft, setShortenerDraft] = useState({
    apiBaseUrl: '',
    token: '',
  });
  const [workbookUiDraft, setWorkbookUiDraft] = useState({
    theme: DEFAULT_WORKBOOK_THEME,
    showTechnicalNotifications: false,
  });
  const [billingDraft, setBillingDraft] = useState(
    normalizeBillingSettings(DEFAULT_BILLING_SETTINGS),
  );
  const [handoffPhoneDraft, setHandoffPhoneDraft] = useState('');
  const [handoffCodeDraft, setHandoffCodeDraft] = useState('');
  const [sendingHandoffCode, setSendingHandoffCode] = useState(false);
  const [verifyingHandoffCode, setVerifyingHandoffCode] = useState(false);
  const [clearingHandoffPhone, setClearingHandoffPhone] = useState(false);
  const [savingShortenerSettings, setSavingShortenerSettings] = useState(false);
  const [savingWorkbookUiSettings, setSavingWorkbookUiSettings] = useState(false);
  const [savingBillingSettings, setSavingBillingSettings] = useState(false);
  const [savingGeneralSettings, setSavingGeneralSettings] = useState(false);
  const [savingJobSettings, setSavingJobSettings] = useState(false);
  const [desktopUpdateState, setDesktopUpdateState] = useState(() => ({
    supported: false,
    checking: false,
    installing: false,
    status: '',
    error: '',
    update: null,
  }));
  const [capabilityDefaultsDraft, setCapabilityDefaultsDraft] = useState(
    DEFAULT_CAPABILITY_DEFAULTS,
  );
  const [savingCapabilityDefaults, setSavingCapabilityDefaults] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [settings, setSettings] = useState(null);
  const [communicationChannels, setCommunicationChannels] = useState([]);
  const [jobActivity, setJobActivity] = useState([]);
  const [installedFormulas, setInstalledFormulas] = useState([]);
  const [installedChannelPackages, setInstalledChannelPackages] = useState([]);
  const [availableChannelBlueprints, setAvailableChannelBlueprints] = useState([]);
  const [removingInstallationId, setRemovingInstallationId] = useState('');
  const [formulaUninstallDialog, setFormulaUninstallDialog] = useState(null);
  const [removingChannelPackageId, setRemovingChannelPackageId] = useState('');
  const [removeChannelPackageDialog, setRemoveChannelPackageDialog] = useState(null);
  const [accountDeletionDialog, setAccountDeletionDialog] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [installingBlueprintId, setInstallingBlueprintId] = useState('');
  const [publishingBlueprintId, setPublishingBlueprintId] = useState('');
  const canPublishCurrentSessionToHub = canPublishToHub(auth);
  const hubPublishBlockedReason = getHubPublishBlockedReason(auth);
  const [jobStats, setJobStats] = useState({
    queued: 0,
    running: 0,
    retrying: 0,
    failed: 0,
    completed: 0,
  });

  const reloadSettings = () =>
    fetchSettingsCached({ force: true }).then((data) => {
      setRegisteredProviders(getVisibleAIProvidersFromSettings(data));
      setSettings(data);
      setCommunicationChannels(
        Array.isArray(data && data.communicationChannels) ? data.communicationChannels : [],
      );
      return data;
    });

  const reloadInstalledFormulas = () =>
    fetchVirtualFormulasCached({ force: true }).then((bundle) => {
      const nextInstalled = buildInstalledFormulaRecords(bundle);
      setInstalledFormulas(nextInstalled);
      return nextInstalled;
    });

  const reloadInstalledChannelPackages = () =>
    rpc('channelPackages.listLocalPackages').then((items) => {
      const nextInstalled = Array.isArray(items) ? items : [];
      setInstalledChannelPackages(nextInstalled);
      return nextInstalled;
    });

  const reloadAvailableChannelBlueprints = () =>
    rpc('channelPackages.listAvailableBlueprints').then((items) => {
      const nextItems = Array.isArray(items) ? items : [];
      setAvailableChannelBlueprints(nextItems);
      return nextItems;
    });

  useEffect(() => {
    document.body.classList.add('route-home');
    document.body.classList.remove('route-sheet');
    setDesktopUpdateState((current) => ({
      ...current,
      supported: isTauriDesktopApp(),
    }));
    return () => {
      document.body.classList.remove('route-home');
    };
  }, []);

  useEffect(() => {
    if (!formulaUninstallDialog) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && !removingInstallationId) {
        setFormulaUninstallDialog(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [formulaUninstallDialog, removingInstallationId]);

  useEffect(() => {
    const nextTab = String(tabParam || '').trim();
    setActiveSettingsTab(
      visibleSettingsTabIds.includes(nextTab) ? nextTab : visibleSettingsTabIds[0],
    );
  }, [tabParam, visibleSettingsTabIds]);

  useEffect(() => {
    const nextTab = visibleSettingsTabIds.includes(activeSettingsTab)
      ? activeSettingsTab
      : visibleSettingsTabIds[0];
    if (tabParam === nextTab) return;
    setTabParam(nextTab, { replace: true });
  }, [activeSettingsTab, setTabParam, tabParam, visibleSettingsTabIds]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search || '');
    const providerResult = CHANNEL_OAUTH_PROVIDERS.map((provider) => ({
      ...provider,
      status: String(params.get(`${provider.id}_oauth`) || '').trim(),
      channelId: String(params.get(`${provider.id}_channel_id`) || '').trim(),
      message: String(params.get(`${provider.id}_oauth_message`) || '').trim(),
    })).find((provider) => provider.status) || {
      id: 'generic',
      label: 'Channel',
      status: String(params.get('oauth') || '').trim(),
      channelId: String(params.get('channel_id') || '').trim(),
      message: String(params.get('oauth_message') || '').trim(),
    };
    if (!providerResult) return;
    if (!providerResult.status) return;
    const handledKey = [
      providerResult.id,
      providerResult.status,
      providerResult.channelId,
      providerResult.message,
    ].join(':');
    if (handledChannelOauthResultRef.current === handledKey) return;
    handledChannelOauthResultRef.current = handledKey;
    invalidateSettingsCache();
    reloadSettings().catch((error) => {
      console.error('Failed to reload settings after channel OAuth', error);
    });
    window.setTimeout(() => {
      notifyChannelOauthResult(providerResult);
    }, 0);
    setConnectingOauthChannelId('');
    const nextUrl = new URL(window.location.href);
    if (providerResult.id === 'generic') {
      nextUrl.searchParams.delete('oauth');
      nextUrl.searchParams.delete('channel_id');
      nextUrl.searchParams.delete('oauth_message');
    } else {
      nextUrl.searchParams.delete(`${providerResult.id}_oauth`);
      nextUrl.searchParams.delete(`${providerResult.id}_channel_id`);
      nextUrl.searchParams.delete(`${providerResult.id}_oauth_message`);
    }
    window.history.replaceState({}, '', nextUrl.toString());
  }, [reloadSettings]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search || '');
    const hasPendingOauthStatus = CHANNEL_OAUTH_PROVIDERS.some((provider) =>
      String(params.get(`${provider.id}_oauth`) || '').trim(),
    ) || String(params.get('oauth') || '').trim();
    if (hasPendingOauthStatus) return;
    handledChannelOauthResultRef.current = '';
  });

  useEffect(() => {
    if (!isTauriDesktopApp()) return undefined;
    let redirected = false;
    const handleUrls = (urls) => {
      if (redirected) return;
      const items = Array.isArray(urls) ? urls : [];
      for (let index = 0; index < items.length; index += 1) {
        const nextUrl = buildSettingsUrlFromDesktopDeepLink(items[index]);
        if (!nextUrl) continue;
        redirected = true;
        window.location.assign(nextUrl);
        break;
      }
    };
    const unsubscribe = subscribeDesktopDeepLinks(handleUrls);
    getCurrentDesktopDeepLinks().then(handleUrls).catch(() => {});
    return unsubscribe;
  }, []);

  useEffect(() => {
    fetchSettingsCached()
      .then((data) => {
        setRegisteredProviders(getVisibleAIProvidersFromSettings(data));
        setSettings(data);
        setCommunicationChannels(
          Array.isArray(data && data.communicationChannels) ? data.communicationChannels : [],
        );
        setIsLoading(false);
      })
      .catch((err) => {
        console.error('Failed to load settings', err);
        setIsLoading(false);
      });
    fetchVirtualFormulasCached()
      .then((bundle) => {
        setInstalledFormulas(buildInstalledFormulaRecords(bundle));
      })
      .catch((err) => {
        console.error('Failed to load installed formulas', err);
      });
    rpc('channelPackages.listLocalPackages')
      .then((items) => {
        setInstalledChannelPackages(Array.isArray(items) ? items : []);
      })
      .catch((err) => {
        console.error('Failed to load installed channel packages', err);
      });
    rpc('channelPackages.listAvailableBlueprints')
      .then((items) => {
        setAvailableChannelBlueprints(Array.isArray(items) ? items : []);
      })
      .catch((err) => {
        console.error('Failed to load available channel blueprints', err);
      });
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeServerEvents((message) => {
      const event =
        message &&
        message.type === 'server.event' &&
        message.event &&
        typeof message.event === 'object'
          ? message.event
          : null;
      if (!event || String(event.scope || '') !== 'channels') return;

      const eventType = String(event.type || '');
      const channelId = String(event.channelId || '');
      const payload =
        event.payload && typeof event.payload === 'object' ? event.payload : {};
      const eventTimestamp = Number(event.timestamp) || Date.now();
      const isoTimestamp = new Date(eventTimestamp).toISOString();

      if (eventType === 'channels.poll.summary') {
        setPollingNow(false);
      }

      if (!channelId) return;

      setCommunicationChannels((current) => {
        if (!Array.isArray(current) || !current.length) {
          return current;
        }
        let changed = false;
        const nextChannels = current.map((channel) => {
          if (!channel || String(channel.id || '') !== channelId) return channel;
          const nextChannel = { ...channel };
          if (Object.prototype.hasOwnProperty.call(payload, 'status')) {
            nextChannel.status = String(payload.status || nextChannel.status || '');
            changed = true;
          }
          if (Object.prototype.hasOwnProperty.call(payload, 'watchError')) {
            nextChannel.watchError = String(payload.watchError || '');
            changed = true;
          }
          if (Object.prototype.hasOwnProperty.call(payload, 'lastSeenUid')) {
            nextChannel.lastSeenUid = Number(payload.lastSeenUid) || 0;
            changed = true;
          }
          if (Object.prototype.hasOwnProperty.call(payload, 'lastPolledAt')) {
            nextChannel.lastPolledAt = payload.lastPolledAt || isoTimestamp;
            changed = true;
          }
          if (Object.prototype.hasOwnProperty.call(payload, 'lastEventId')) {
            nextChannel.lastEventId = String(payload.lastEventId || '');
            changed = true;
          }
          if (Object.prototype.hasOwnProperty.call(payload, 'lastEventAt')) {
            nextChannel.lastEventAt = payload.lastEventAt || isoTimestamp;
            changed = true;
          }
          if (Object.prototype.hasOwnProperty.call(payload, 'preview')) {
            nextChannel.lastEventPreview =
              payload.preview && typeof payload.preview === 'object'
                ? payload.preview
                : nextChannel.lastEventPreview || null;
            changed = true;
          }
          return nextChannel;
        });
        if (!changed) return current;
        return nextChannels;
      });

      setChannelDrafts((current) => {
        if (!current || !current[channelId]) return current;
        const nextDraft = { ...current[channelId] };
        let changed = false;
        if (Object.prototype.hasOwnProperty.call(payload, 'status')) {
          nextDraft.status = String(payload.status || nextDraft.status || '');
          changed = true;
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'watchError')) {
          nextDraft.watchError = String(payload.watchError || '');
          changed = true;
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'lastSeenUid')) {
          nextDraft.lastSeenUid = Number(payload.lastSeenUid) || 0;
          changed = true;
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'lastPolledAt')) {
          nextDraft.lastPolledAt = payload.lastPolledAt || isoTimestamp;
          changed = true;
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'lastEventId')) {
          nextDraft.lastEventId = String(payload.lastEventId || '');
          changed = true;
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'lastEventAt')) {
          nextDraft.lastEventAt = payload.lastEventAt || isoTimestamp;
          changed = true;
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'preview')) {
          nextDraft.lastEventPreview =
            payload.preview && typeof payload.preview === 'object'
              ? payload.preview
              : nextDraft.lastEventPreview || null;
          changed = true;
        }
        if (!changed) return current;
        return {
          ...current,
          [channelId]: nextDraft,
        };
      });

    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeServerEvents((message) => {
      const event =
        message &&
        message.type === 'server.event' &&
        message.event &&
        typeof message.event === 'object'
          ? message.event
          : null;
      if (!event || String(event.scope || '') !== 'jobs') return;

      const eventType = String(event.type || '');
      const jobId = String(event.jobId || '');
      const jobType = String(event.jobType || '');
      const jobStatus = String(
        event.jobStatus ||
          (event.payload && event.payload.status) ||
          '',
      ).toLowerCase();
      const payload =
        event.payload && typeof event.payload === 'object' ? event.payload : {};
      const eventTimestamp = Number(event.timestamp) || Date.now();

      const text =
        eventType === 'jobs.failed'
          ? String(payload.message || 'Job failed')
          : eventType === 'jobs.completed'
            ? 'Completed'
            : eventType === 'jobs.running'
              ? 'Started running'
              : eventType === 'jobs.queued'
                ? 'Queued'
                : eventType === 'jobs.retrying'
                  ? `Retrying${payload.delayMs ? ` in ${payload.delayMs}ms` : ''}`
                  : eventType === 'jobs.deferred'
                    ? `Deferred${payload.delayMs ? ` for ${payload.delayMs}ms` : ''}`
                    : eventType === 'jobs.cancelled'
                      ? 'Cancelled'
                      : eventType === 'jobs.heartbeat'
                        ? 'Heartbeat'
                        : eventType === 'jobs.claimed'
                          ? 'Claimed by worker'
                          : `State: ${jobStatus || 'updated'}`;

      setJobActivity((current) =>
        [
          {
            id: `${eventTimestamp}:${event.sequence || 0}:${eventType}:${jobId}`,
            timestamp: eventTimestamp,
            label: jobType || 'job',
            jobId,
            type: eventType,
            status: jobStatus,
            text,
          },
          ...current,
        ].slice(0, 20),
      );

      if (
        eventType === 'jobs.state' ||
        eventType === 'jobs.queued' ||
        eventType === 'jobs.running' ||
        eventType === 'jobs.retrying' ||
        eventType === 'jobs.failed' ||
        eventType === 'jobs.completed' ||
        eventType === 'jobs.cancelled'
      ) {
        setJobStats((current) => {
          const next = { ...current };
          if (eventType === 'jobs.queued') next.queued += 1;
          if (eventType === 'jobs.running') next.running += 1;
          if (eventType === 'jobs.retrying') next.retrying += 1;
          if (eventType === 'jobs.failed') next.failed += 1;
          if (eventType === 'jobs.completed') next.completed += 1;
          if (eventType === 'jobs.cancelled') {
            next.running = Math.max(0, next.running - 1);
          }
          if (eventType === 'jobs.state') {
            if (jobStatus === 'queued') next.queued += 1;
            if (jobStatus === 'running') next.running += 1;
            if (jobStatus === 'retrying') next.retrying += 1;
            if (jobStatus === 'failed') next.failed += 1;
            if (jobStatus === 'completed') next.completed += 1;
          }
          return next;
        });
      }
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    const nextRegisteredProviders = getVisibleAIProvidersFromSettings(settings);
    setRegisteredProviders(nextRegisteredProviders);
    const providers = filterVisibleAIProviders(
      Array.isArray(settings && settings.aiProviders) ? settings.aiProviders : [],
    );
    const configuredActiveId = String((settings && settings.activeAIProviderId) || '');
    const visibleProviderIds = new Set(
      nextRegisteredProviders.map((provider) => String((provider && provider.id) || '')),
    );
    const nextActiveId =
      visibleProviderIds.has(configuredActiveId)
        ? configuredActiveId
        : String((nextRegisteredProviders[0] && nextRegisteredProviders[0].id) || '');
    setActiveProviderId(nextActiveId);
    setSelectedChipId(nextActiveId);
    setProviderDrafts(buildProviderDrafts(nextRegisteredProviders, providers));
    setJobSettingsDraft(
      buildJobSettingsDraft(settings && settings.jobSettings, DEFAULT_JOB_SETTINGS),
    );
    setGeneralDraft({
      publicBaseUrl: String(
        (settings && settings.general && settings.general.publicBaseUrl) || '',
      ),
    });
    setShortenerDraft({
      apiBaseUrl: String(
        (settings && settings.shortener && settings.shortener.apiBaseUrl) || '',
      ),
      token: String(
        (settings && settings.shortener && settings.shortener.token) || '',
      ),
    });
    setWorkbookUiDraft({
      theme: String(
        (settings && settings.workbookUi && settings.workbookUi.theme) ||
          DEFAULT_WORKBOOK_THEME,
      ),
      showTechnicalNotifications:
        settings &&
        settings.workbookUi &&
        settings.workbookUi.showTechnicalNotifications === true,
    });
    setBillingDraft(normalizeBillingSettings(settings && settings.billing));
    setHandoffPhoneDraft(String((settings && settings.handoffPhone && settings.handoffPhone.phoneNumber) || ''));
    setHandoffCodeDraft('');
    setCapabilityDefaultsDraft(
      normalizeCapabilityDefaults(settings && settings.defaultAIProviders),
    );
  }, [settings]);

  useEffect(() => {
    setChannelDrafts(
      buildChannelDrafts(
        registeredChannelConnectors,
        Array.isArray(communicationChannels) ? communicationChannels : [],
      ),
    );
  }, [communicationChannels, registeredChannelConnectors]);

  const handleProviderDraftChange = (providerId, fieldKey, value) => {
    setProviderDrafts((current) => {
      const existingDraft = current[providerId] || {};
      const nextDraft = {
        ...existingDraft,
        [fieldKey]: value,
      };
      if (
        PROVIDER_TEST_DEPENDENT_FIELDS.has(String(fieldKey || '')) &&
        existingDraft[fieldKey] !== value
      ) {
        nextDraft.lastTestAt = null;
        nextDraft.lastTestConfigSignature = '';
      }
      return {
        ...current,
        [providerId]: nextDraft,
      };
    });
  };

  const handleFetchModels = (providerId) => {
    if (fetchingModelsForId) return;
    const draft = providerDrafts[providerId];
    if (!draft || !String(draft.baseUrl || '').trim()) {
      notifyAppMessage({
        tone: 'info',
        title: 'Base URL required',
        body: 'Please enter a Base URL first.',
      });
      return;
    }
    setFetchingModelsForId(providerId);
    rpc(
      'settings.refreshAIProviderModelCatalog',
      String(providerId || '').trim(),
      String(draft.type || '').trim(),
      String(draft.baseUrl || '').trim(),
      String(draft.apiKey || '').trim() || null,
    )
      .then((nextSettings) => {
        setFetchingModelsForId('');
        invalidateSettingsCache();
        setSettings(nextSettings && typeof nextSettings === 'object' ? nextSettings : null);
      })
      .catch((error) => {
        setFetchingModelsForId('');
        notifyAppError(error.reason || error.message || 'Failed to fetch models');
      });
  };

  const handleTestProvider = (providerId) => {
    if (testingProviderId) return;
    const draft = providerDrafts[providerId];
    if (!draft || !String(draft.baseUrl || '').trim()) {
      notifyAppMessage({
        tone: 'info',
        title: 'Base URL required',
        body: 'Please enter a Base URL first.',
      });
      return;
    }
    setTestingProviderId(providerId);
    rpc(
      'ai.testProviderConnection',
      String(draft.type || '').trim(),
      String(draft.baseUrl || '').trim(),
      String(draft.apiKey || '').trim() || null,
      String(draft.model || '').trim() || null,
    )
      .then(() => {
        const lastTestAt = new Date().toISOString();
        const lastTestConfigSignature = buildProviderTestSignature(draft);
        setProviderDrafts((current) => ({
          ...current,
          [providerId]: {
            ...(current[providerId] || {}),
            lastTestAt,
            lastTestConfigSignature,
          },
        }));
        setTestingProviderId('');
        notifyAppMessage({
          tone: 'success',
          title: 'Provider connection OK',
          body: 'Provider connection OK',
        });
      })
      .catch((error) => {
        setTestingProviderId('');
        notifyAppError(error.reason || error.message || 'Failed to test AI provider');
      });
  };

  const handleSaveAndActivate = (providerId) => {
    if (savingProviderId) return;
    const draft = providerDrafts[providerId];
    if (!draft) return;
    const nextProvider = normalizeProviderDraft(draft);
    if (!providerHasMatchingTest(nextProvider) && !providerLooksConfigured(nextProvider)) {
      notifyAppMessage({
        tone: 'info',
        title: 'Provider test required',
        body: 'Run Test successfully or complete the provider configuration before saving this provider.',
      });
      return;
    }
    setSavingProviderId(providerId);
    rpc('settings.upsertAIProvider', nextProvider)
      .then(() => rpc('settings.setActiveAIProvider', providerId))
      .then(() => reloadSettings())
      .then(() => {
        invalidateSettingsCache();
        setSavingProviderId('');
        setActiveProviderId(providerId);
      })
      .catch((error) => {
        setSavingProviderId('');
        notifyAppError(error.reason || error.message || 'Failed to save AI provider');
      });
  };

  const handleSaveProvider = (providerId) => {
    if (savingProviderId) return;
    const draft = providerDrafts[providerId];
    if (!draft) return;
    const nextProvider = normalizeProviderDraft(draft);
    if (!providerHasMatchingTest(nextProvider) && !providerLooksConfigured(nextProvider)) {
      notifyAppMessage({
        tone: 'info',
        title: 'Provider test required',
        body: 'Run Test successfully or complete the provider configuration before saving this provider.',
      });
      return;
    }
    setSavingProviderId(providerId);
    rpc('settings.upsertAIProvider', nextProvider)
      .then(() => reloadSettings())
      .then(() => {
        invalidateSettingsCache();
        setSavingProviderId('');
      })
      .catch((error) => {
        setSavingProviderId('');
        notifyAppError(error.reason || error.message || 'Failed to save AI provider');
      });
  };

  const savedProviders = filterVisibleAIProviders(
    Array.isArray(settings && settings.aiProviders) ? settings.aiProviders : [],
  );
  const providerDraftDirtyById = Object.fromEntries(
    registeredProviders.map((provider) => {
      const providerId = String((provider && provider.id) || '');
      const draft = providerDrafts[providerId] || provider || {};
      const saved =
        savedProviders.find(
          (item) => String((item && item.id) || '') === providerId,
        ) || provider || {};
      return [
        providerId,
        JSON.stringify(normalizeProviderDraft(draft)) !==
          JSON.stringify(normalizeProviderDraft(saved)),
      ];
    }),
  );
  const configuredCapabilityProviders = Array.isArray(settings && settings.aiProviders)
    ? filterVisibleAIProviders(settings.aiProviders).filter(
        (provider) =>
          provider &&
          provider.enabled !== false &&
          (providerHasMatchingTest(provider) || providerLooksConfigured(provider)),
      )
    : [];

  const handleAddChannel = (connectorId) => {
    if (addingChannel) return;
    setAddingChannel(connectorId);
    rpc('settings.addCommunicationChannel', connectorId)
      .then(() => {
        invalidateSettingsCache();
        return reloadSettings();
      })
      .then(() => setAddingChannel(''))
      .catch((error) => {
        setAddingChannel('');
        notifyAppError(error.reason || error.message || 'Failed to add communication channel');
      });
  };

  const handleAddChannelFromPackage = (packageId) => {
    if (addingChannel) return;
    const normalizedPackageId = String(packageId || '').trim();
    if (!normalizedPackageId) return;
    setAddingChannel(normalizedPackageId);
    rpc('settings.addCommunicationChannelPackage', normalizedPackageId)
      .then(() => {
        invalidateSettingsCache();
        return reloadSettings();
      })
      .then(() => setAddingChannel(''))
      .catch((error) => {
        setAddingChannel('');
        notifyAppError(
          error.reason || error.message || 'Failed to add communication channel from package',
        );
      });
  };

  const handleChannelDraftChange = (channelId, fieldKey, value, nestedKey) => {
    setChannelDrafts((current) => ({
      ...current,
      [channelId]: {
        ...(current[channelId] || {}),
        ...(nestedKey
          ? {
              [fieldKey]: {
                ...((current[channelId] && current[channelId][fieldKey]) || {}),
                [nestedKey]: value,
              },
            }
          : { [fieldKey]: value }),
      },
    }));
  };

  const handleSaveChannel = (channelId) => {
    if (savingChannelId) return;
    const draft = channelDrafts[channelId];
    if (!draft) return;
    setSavingChannelId(channelId);
    rpc('settings.upsertCommunicationChannel', {
      id: String(draft.id || ''),
      connectorId: String(draft.connectorId || ''),
      label: String(draft.label || '').trim(),
      enabled: draft.enabled !== false,
      settings: draft.settings || {},
    })
      .then(() => {
        invalidateSettingsCache();
        setSavingChannelId('');
      })
      .catch((error) => {
        setSavingChannelId('');
        notifyAppError(error.reason || error.message || 'Failed to save communication channel');
      });
  };

  const handleTestChannel = (channelId) => {
    if (testingChannelId) return;
    setTestingChannelId(channelId);
    rpc('settings.testCommunicationChannel', channelId)
      .then((result) => {
        setTestingChannelId('');
        if (result && result.message) {
          notifyAppMessage({
            tone: 'success',
            title: 'Channel test complete',
            body: result.message,
          });
        }
      })
      .catch((error) => {
        setTestingChannelId('');
        notifyAppError(error.reason || error.message || 'Failed to test communication channel');
      });
  };

  const handleConnectChannel = (channelId) => {
    if (connectingOauthChannelId) return;
    const draft = channelDrafts[channelId];
    if (!draft) return;
    const oauthClient = buildChannelOauthClientContext(draft.connectorId || draft.type || '');
    setConnectingOauthChannelId(channelId);
    rpc('channels.oauth.getConnectUrl', {
      channelId: String(draft.id || channelId || ''),
      label: String(draft.label || '').trim(),
      enabled: draft.enabled !== false,
      settings: draft.settings || {},
      clientType: oauthClient.clientType,
      returnTo: oauthClient.returnTo,
    })
      .then((result) => {
        const authUrl = String((result && result.authUrl) || '').trim();
        console.info('[channels.oauth] connect.begin', {
          channelId: String(draft.id || channelId || ''),
          authUrl,
          clientType: oauthClient.clientType,
          returnTo: oauthClient.returnTo,
        });
        if (!authUrl) {
          throw new Error('Channel OAuth URL was not returned by the server');
        }
        if (oauthClient.clientType === 'desktop') {
          return openExternalUrl(authUrl).then(() => {
            setConnectingOauthChannelId('');
          });
        }
        window.location.assign(authUrl);
        return null;
      })
      .catch((error) => {
        setConnectingOauthChannelId('');
        notifyAppError(error.reason || error.message || 'Failed to start channel connect flow');
      });
  };

  const handleRemoveChannel = (channelId, label) => {
    const normalizedChannelId = String(channelId || '').trim();
    if (!normalizedChannelId || removingChannelId) return;
    const displayLabel = String(label || '').trim() || normalizedChannelId;
    setRemoveChannelDialog({
      channelId: normalizedChannelId,
      label: displayLabel,
    });
  };

  const confirmRemoveChannel = () => {
    if (!removeChannelDialog || removingChannelId) return;
    const normalizedChannelId = String(removeChannelDialog.channelId || '').trim();
    if (!normalizedChannelId) return;
    setRemovingChannelId(normalizedChannelId);
    rpc('settings.removeCommunicationChannel', normalizedChannelId)
      .then(() => {
        invalidateSettingsCache();
        return reloadSettings();
      })
      .then(() => {
        setRemovingChannelId('');
        setRemoveChannelDialog(null);
      })
      .catch((error) => {
        setRemovingChannelId('');
        notifyAppError(
          error.reason || error.message || 'Failed to disconnect communication channel',
        );
      });
  };

  const handlePollNow = () => {
    if (pollingNow) return;
    setPollingNow(true);
    rpc('channels.pollNow')
      .then((result) => {
        setPollingNow(false);
        const summary = result && typeof result === 'object' ? result : {};
        const total = Number(summary.total) || 0;
        const events = Number(summary.events) || 0;
        const failed = Number(summary.failed) || 0;
        const polled = Number(summary.polled) || 0;
        const details = Array.isArray(summary.results)
          ? summary.results
              .map((item) => {
                if (!item) return '';
                const label = String(item.label || item.channelId || 'channel');
                if (item.error) return `${label}: ${item.error}`;
                if (item.skipped) return `${label}: ${String(item.reason || 'skipped')}`;
                return `${label}: ${Number(item.events) || 0} event(s)`;
              })
              .filter(Boolean)
              .join('\n')
          : '';
        notifyAppMessage({
          tone: failed ? 'warning' : 'success',
          title: 'Poll complete',
          body:
            `Channels: ${total}\nPolled: ${polled}\nNew events: ${events}\nFailed: ${failed}` +
            (details ? `\n\n${details}` : ''),
        });
      })
      .catch((error) => {
        setPollingNow(false);
        notifyAppError(error.reason || error.message || 'Failed to poll channels');
      });
  };

  const handleJobSettingsDraftChange = (fieldKey, value) => {
    setJobSettingsDraft((current) => ({
      ...current,
      [fieldKey]: value,
    }));
  };

  const handleGeneralDraftChange = (fieldKey, value) => {
    setGeneralDraft((current) => ({
      ...current,
      [fieldKey]: value,
    }));
  };

  const handleSaveGeneralSettings = () => {
    if (savingGeneralSettings) return;
    setSavingGeneralSettings(true);
    rpc('settings.updateGeneralSettings', {
      publicBaseUrl: String(generalDraft.publicBaseUrl || '').trim(),
    })
      .then((nextGeneral) => {
        invalidateSettingsCache();
        setSavingGeneralSettings(false);
        setSettings((current) => ({
          ...(current || {}),
          general: nextGeneral,
          updatedAt: new Date(),
        }));
      })
      .catch((error) => {
        setSavingGeneralSettings(false);
        notifyAppError(error.reason || error.message || 'Failed to save public base URL');
      });
  };

  const handleShortenerDraftChange = (fieldKey, value) => {
    setShortenerDraft((current) => ({
      ...current,
      [fieldKey]: value,
    }));
  };

  const handleSaveShortenerSettings = () => {
    if (savingShortenerSettings) return;
    setSavingShortenerSettings(true);
    rpc('settings.updateShortenerSettings', {
      apiBaseUrl: String(shortenerDraft.apiBaseUrl || '').trim(),
      token: String(shortenerDraft.token || '').trim(),
    })
      .then((nextShortener) => {
        invalidateSettingsCache();
        setSavingShortenerSettings(false);
        setSettings((current) => ({
          ...(current || {}),
          shortener: nextShortener,
          updatedAt: new Date(),
        }));
      })
      .catch((error) => {
        setSavingShortenerSettings(false);
        notifyAppError(error.reason || error.message || 'Failed to save shortener settings');
      });
  };

  const handleWorkbookUiDraftChange = (fieldKey, value) => {
    setWorkbookUiDraft((current) => ({
      ...current,
      [fieldKey]: value,
    }));
  };

  const handleSaveWorkbookUiSettings = () => {
    if (savingWorkbookUiSettings) return;
    setSavingWorkbookUiSettings(true);
    rpc('settings.updateWorkbookUiSettings', {
      theme: String(workbookUiDraft.theme || DEFAULT_WORKBOOK_THEME),
      showTechnicalNotifications:
        workbookUiDraft.showTechnicalNotifications === true,
    })
      .then((nextWorkbookUi) => {
        invalidateSettingsCache();
        applyWorkbookThemeFromSettings({ workbookUi: nextWorkbookUi });
        setSavingWorkbookUiSettings(false);
        setSettings((current) => ({
          ...(current || {}),
          workbookUi: nextWorkbookUi,
          updatedAt: new Date(),
        }));
      })
      .catch((error) => {
        setSavingWorkbookUiSettings(false);
        notifyAppError(error.reason || error.message || 'Failed to save workbook UI settings');
      });
  };

  const handleBillingDraftChange = (fieldKey, value) => {
    setBillingDraft((current) => ({
      ...normalizeBillingSettings(current),
      [fieldKey]: value,
    }));
  };

  const handleSaveBillingSettings = () => {
    if (savingBillingSettings) return;
    const normalized = normalizeBillingSettings(billingDraft);
    setSavingBillingSettings(true);
    rpc('settings.updateBillingSettings', normalized)
      .then((nextBilling) => {
        const saved = normalizeBillingSettings(nextBilling);
        invalidateSettingsCache();
        setSavingBillingSettings(false);
        setBillingDraft(saved);
        setSettings((current) => ({
          ...(current || {}),
          billing: saved,
          updatedAt: new Date(),
        }));
      })
      .catch((error) => {
        setSavingBillingSettings(false);
        notifyAppError(error.reason || error.message || 'Failed to save billing settings');
      });
  };

  const handleSendHandoffPhoneCode = () => {
    if (sendingHandoffCode) return;
    setSendingHandoffCode(true);
    rpc('settings.sendHandoffPhoneVerification', String(handoffPhoneDraft || '').trim())
      .then(() => reloadSettings())
      .then(() => {
        setSendingHandoffCode(false);
        notifyAppMessage({
          tone: 'success',
          title: 'Verification code sent',
          body: 'Enter the SMS code to enable call handoff.',
        });
      })
      .catch((error) => {
        setSendingHandoffCode(false);
        notifyAppError(error.reason || error.message || 'Failed to send verification code');
      });
  };

  const handleVerifyHandoffPhoneCode = () => {
    if (verifyingHandoffCode) return;
    setVerifyingHandoffCode(true);
    rpc('settings.verifyHandoffPhoneCode', String(handoffCodeDraft || '').trim())
      .then(() => reloadSettings())
      .then(() => {
        setVerifyingHandoffCode(false);
        setHandoffCodeDraft('');
        notifyAppMessage({
          tone: 'success',
          title: 'Phone verified',
          body: 'AI calls can now transfer to this phone when handoff is requested.',
        });
      })
      .catch((error) => {
        setVerifyingHandoffCode(false);
        notifyAppError(error.reason || error.message || 'Failed to verify phone');
      });
  };

  const handleClearHandoffPhone = () => {
    if (clearingHandoffPhone) return;
    setClearingHandoffPhone(true);
    rpc('settings.clearHandoffPhone')
      .then(() => reloadSettings())
      .then(() => {
        setClearingHandoffPhone(false);
        setHandoffPhoneDraft('');
        setHandoffCodeDraft('');
      })
      .catch((error) => {
        setClearingHandoffPhone(false);
        notifyAppError(error.reason || error.message || 'Failed to remove handoff phone');
      });
  };

  const handleCapabilityDefaultChange = (capabilityKey, fieldKey, value) => {
    const normalizedCapabilityKey = String(capabilityKey || '').trim();
    setCapabilityDefaultsDraft((current) => {
      const next = normalizeCapabilityDefaults(current);
      if (!next[normalizedCapabilityKey]) return next;
      next[normalizedCapabilityKey] = {
        ...next[normalizedCapabilityKey],
        [fieldKey]: String(value || '').trim(),
      };
      if (fieldKey === 'providerId') {
        next[normalizedCapabilityKey].modelId = '';
      }
      return next;
    });
  };

  const handleSaveCapabilityDefaults = () => {
    if (savingCapabilityDefaults) return;
    const nextDefaults = normalizeCapabilityDefaults(capabilityDefaultsDraft);
    setSavingCapabilityDefaults(true);
    rpc('settings.updateDefaultAIProviders', nextDefaults)
      .then((savedDefaults) => {
        const normalized = normalizeCapabilityDefaults(savedDefaults);
        invalidateSettingsCache();
        setSavingCapabilityDefaults(false);
        setCapabilityDefaultsDraft(normalized);
        setSettings((current) => ({
          ...(current || {}),
          defaultAIProviders: normalized,
          updatedAt: new Date(),
        }));
      })
      .catch((error) => {
        setSavingCapabilityDefaults(false);
        notifyAppError(error.reason || error.message || 'Failed to save capability defaults');
      });
  };

  const handleSaveJobSettings = () => {
    if (savingJobSettings) return;
    setSavingJobSettings(true);
    rpc('settings.updateJobSettings', {
      workerEnabled: jobSettingsDraft.workerEnabled !== false,
      aiChatConcurrency:
        Number(jobSettingsDraft.aiChatConcurrency) || DEFAULT_JOB_SETTINGS.aiChatConcurrency,
      aiChatMaxAttempts:
        Number(jobSettingsDraft.aiChatMaxAttempts) || DEFAULT_JOB_SETTINGS.aiChatMaxAttempts,
      aiChatRetryDelayMs:
        Number(jobSettingsDraft.aiChatRetryDelayMs) || DEFAULT_JOB_SETTINGS.aiChatRetryDelayMs,
      aiChatTimeoutMs:
        Number(jobSettingsDraft.aiChatTimeoutMs) || DEFAULT_JOB_SETTINGS.aiChatTimeoutMs,
      aiChatLeaseTimeoutMs:
        Number(jobSettingsDraft.aiChatLeaseTimeoutMs) ||
        DEFAULT_JOB_SETTINGS.aiChatLeaseTimeoutMs,
      aiChatHeartbeatIntervalMs:
        Number(jobSettingsDraft.aiChatHeartbeatIntervalMs) ||
        DEFAULT_JOB_SETTINGS.aiChatHeartbeatIntervalMs,
      fileExtractConcurrency:
        Number(jobSettingsDraft.fileExtractConcurrency) ||
        DEFAULT_JOB_SETTINGS.fileExtractConcurrency,
      fileExtractMaxAttempts:
        Number(jobSettingsDraft.fileExtractMaxAttempts) ||
        DEFAULT_JOB_SETTINGS.fileExtractMaxAttempts,
      fileExtractRetryDelayMs:
        Number(jobSettingsDraft.fileExtractRetryDelayMs) ||
        DEFAULT_JOB_SETTINGS.fileExtractRetryDelayMs,
      fileExtractTimeoutMs:
        Number(jobSettingsDraft.fileExtractTimeoutMs) ||
        DEFAULT_JOB_SETTINGS.fileExtractTimeoutMs,
      fileExtractLeaseTimeoutMs:
        Number(jobSettingsDraft.fileExtractLeaseTimeoutMs) ||
        DEFAULT_JOB_SETTINGS.fileExtractLeaseTimeoutMs,
      fileExtractHeartbeatIntervalMs:
        Number(jobSettingsDraft.fileExtractHeartbeatIntervalMs) ||
        DEFAULT_JOB_SETTINGS.fileExtractHeartbeatIntervalMs,
    })
      .then(() => {
        invalidateSettingsCache();
        setSavingJobSettings(false);
      })
      .catch((error) => {
        setSavingJobSettings(false);
        notifyAppError(error.reason || error.message || 'Failed to save job settings');
      });
  };

  const handleCheckDesktopUpdate = () => {
    if (desktopUpdateState.checking || desktopUpdateState.installing) return;
    setDesktopUpdateState((current) => ({
      ...current,
      checking: true,
      status: 'Checking for updates...',
      error: '',
    }));
    checkDesktopUpdate()
      .then((result) => {
        setDesktopUpdateState((current) => ({
          ...current,
          checking: false,
          status: result && result.available
            ? `Version ${result.version} is available.`
            : 'MetaCells is up to date.',
          error: '',
          update: result && result.available ? result : null,
        }));
      })
      .catch((error) => {
        setDesktopUpdateState((current) => ({
          ...current,
          checking: false,
          status: '',
          error: error && error.message ? error.message : 'Failed to check for updates',
        }));
      });
  };

  const handleInstallDesktopUpdate = () => {
    if (desktopUpdateState.checking || desktopUpdateState.installing) return;
    setDesktopUpdateState((current) => ({
      ...current,
      installing: true,
      status: 'Downloading and installing update...',
      error: '',
    }));
    installDesktopUpdate().catch((error) => {
      setDesktopUpdateState((current) => ({
        ...current,
        installing: false,
        status: '',
        error: error && error.message ? error.message : 'Failed to install update',
      }));
    });
  };

  const handleUninstallInstallation = (installationId, formulaName) => {
    const normalizedInstallationId = String(installationId || '').trim();
    if (!normalizedInstallationId || removingInstallationId) return;
    const label = String(formulaName || 'this formula').trim() || 'this formula';
    setFormulaUninstallDialog({
      installationId: normalizedInstallationId,
      formulaName: label,
    });
  };

  const confirmUninstallInstallation = () => {
    if (!formulaUninstallDialog || removingInstallationId) return;
    const normalizedInstallationId = String(
      formulaUninstallDialog.installationId || '',
    ).trim();
    if (!normalizedInstallationId) return;
    setRemovingInstallationId(normalizedInstallationId);
    rpc('virtualFormulas.uninstallInstallation', normalizedInstallationId)
      .then(() => {
        invalidateVirtualFormulasCache();
        return reloadInstalledFormulas();
      })
      .then(() => {
        setRemovingInstallationId('');
        setFormulaUninstallDialog(null);
      })
      .catch((error) => {
        setRemovingInstallationId('');
        notifyAppError(error.reason || error.message || 'Failed to uninstall formula');
      });
  };

  const handleRemoveChannelPackage = (packageId, packageName) => {
    const normalizedPackageId = String(packageId || '').trim();
    if (!normalizedPackageId || removingChannelPackageId) return;
    const label = String(packageName || 'this channel package').trim() || 'this channel package';
    setRemoveChannelPackageDialog({
      packageId: normalizedPackageId,
      label,
    });
  };

  const confirmRemoveChannelPackage = () => {
    if (!removeChannelPackageDialog || removingChannelPackageId) return;
    const normalizedPackageId = String(removeChannelPackageDialog.packageId || '').trim();
    if (!normalizedPackageId) return;
    setRemovingChannelPackageId(normalizedPackageId);
    rpc('channelPackages.removePackage', normalizedPackageId)
      .then(() => reloadInstalledChannelPackages())
      .then(() => {
        setRemovingChannelPackageId('');
        setRemoveChannelPackageDialog(null);
      })
      .catch((error) => {
        setRemovingChannelPackageId('');
        notifyAppError(
          error.reason || error.message || 'Failed to remove installed channel package',
        );
      });
  };

  const handleInstallChannelBlueprint = (blueprintId) => {
    const normalizedBlueprintId = String(blueprintId || '').trim();
    if (!normalizedBlueprintId || installingBlueprintId) return;
    setInstallingBlueprintId(normalizedBlueprintId);
    rpc('channelPackages.exportBlueprintPackage', normalizedBlueprintId)
      .then((pkg) =>
        rpc('channelPackages.importPackage', {
          package: pkg,
          publishState: 'installed',
        }),
      )
      .then(() => reloadInstalledChannelPackages())
      .then(() => {
        setInstallingBlueprintId('');
      })
      .catch((error) => {
        setInstallingBlueprintId('');
        notifyAppError(
          error.reason || error.message || 'Failed to install channel blueprint locally',
        );
      });
  };

  const handlePublishChannelBlueprint = (blueprintId, blueprint) => {
    const normalizedBlueprintId = String(blueprintId || '').trim();
    if (!normalizedBlueprintId || publishingBlueprintId) return;
    if (!canPublishCurrentSessionToHub) {
      notifyAppMessage({
        tone: 'info',
        title: 'Hub sign-in required',
        body: hubPublishBlockedReason,
      });
      navigate('/hub');
      return;
    }
    const defaultTitle =
      String((blueprint && blueprint.name) || normalizedBlueprintId).trim() ||
      normalizedBlueprintId;
    const title = window.prompt('Hub title', defaultTitle);
    if (!title || !String(title).trim()) return;
    const description = window.prompt(
      'Hub description',
      String((blueprint && blueprint.summary) || '').trim(),
    );
    if (!description || !String(description).trim()) return;
    const tagsText = window.prompt(
      'Hub tags (comma separated)',
      [
        'channel',
        'card-provider',
        String((blueprint && blueprint.providerKey) || '').trim(),
      ]
        .filter(Boolean)
        .join(', '),
    );
    setPublishingBlueprintId(normalizedBlueprintId);
    rpc('hub.publishChannelBlueprint', {
      providerId: normalizedBlueprintId,
      title: String(title).trim(),
      description: String(description).trim(),
      tags: String(tagsText || '')
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
      images: [],
    })
      .then((result) => {
        setPublishingBlueprintId('');
        notifyAppMessage({
          tone: 'success',
          title: 'Published to Hub',
          body: `Published to Hub: ${String((result && result.slug) || title).trim() || title}`,
        });
      })
      .catch((error) => {
        setPublishingBlueprintId('');
        notifyAppError(
          error.reason || error.message || 'Failed to publish channel blueprint to Hub',
        );
      });
  };

  const confirmDeleteAccount = () => {
    if (deletingAccount) return;
    setDeletingAccount(true);
    auth.deleteAccount()
      .then(() => {
        setDeletingAccount(false);
        setAccountDeletionDialog(false);
        invalidateSettingsCache();
        invalidateVirtualFormulasCache();
        notifyAppMessage({
          tone: 'success',
          title: 'Account deleted',
          body: 'Your MetaCells account has been deleted.',
        });
        navigate('/');
      })
      .catch((error) => {
        setDeletingAccount(false);
        notifyAppError(error.reason || error.message || 'Failed to delete account');
      });
  };

  const aiProviders = filterVisibleAIProviders(
    Array.isArray(settings && settings.aiProviders) ? settings.aiProviders : [],
  );
  const activeProviderLabel = (
    aiProviders.find((provider) => provider && provider.id === activeProviderId) ||
    registeredProviders.find((provider) => provider && provider.id === activeProviderId) ||
    registeredProviders[0] || { name: 'None' }
  ).name;
  const configuredChannelsCount = communicationChannels.length;
  const configuredSecretsCount = Object.values(providerDrafts).filter((provider) =>
    String((provider && provider.apiKey) || '').trim(),
  ).length;
  const savedGeneral = {
    publicBaseUrl: String(
      (settings && settings.general && settings.general.publicBaseUrl) || '',
    ),
  };
  const generalDirty =
    JSON.stringify(savedGeneral) !== JSON.stringify(generalDraft);
  const savedShortener = {
    apiBaseUrl: String(
      (settings && settings.shortener && settings.shortener.apiBaseUrl) || '',
    ),
    token: String(
      (settings && settings.shortener && settings.shortener.token) || '',
    ),
  };
  const shortenerDirty =
    JSON.stringify(savedShortener) !== JSON.stringify(shortenerDraft);
  const savedWorkbookUi = {
    theme: String(
      (settings && settings.workbookUi && settings.workbookUi.theme) ||
        DEFAULT_WORKBOOK_THEME,
    ),
    showTechnicalNotifications:
      settings &&
      settings.workbookUi &&
      settings.workbookUi.showTechnicalNotifications === true,
  };
  const workbookUiDirty =
    JSON.stringify(savedWorkbookUi) !== JSON.stringify(workbookUiDraft);
  const savedBilling = normalizeBillingSettings(settings && settings.billing);
  const billingDirty =
    JSON.stringify(savedBilling) !==
    JSON.stringify(normalizeBillingSettings(billingDraft));
  const savedCapabilityDefaults = normalizeCapabilityDefaults(
    settings && settings.defaultAIProviders,
  );
  const capabilityDefaultsDirty =
    JSON.stringify(normalizeCapabilityDefaults(capabilityDefaultsDraft)) !==
    JSON.stringify(savedCapabilityDefaults);

  const renderSettingsPanel = () => {
    if (activeSettingsTab === 'channels') {
      return (
        <SettingsChannelsSection
          communicationChannels={communicationChannels}
          registeredChannelConnectors={registeredChannelConnectors}
          pollingNow={pollingNow}
          handlePollNow={handlePollNow}
          addingChannel={addingChannel}
          handleAddChannel={handleAddChannel}
          channelDrafts={channelDrafts}
          handleChannelDraftChange={handleChannelDraftChange}
          handleSaveChannel={handleSaveChannel}
          savingChannelId={savingChannelId}
          handleTestChannel={handleTestChannel}
          testingChannelId={testingChannelId}
          removingChannelId={removingChannelId}
          handleRemoveChannel={handleRemoveChannel}
          connectingOauthChannelId={connectingOauthChannelId}
          handleConnectChannel={handleConnectChannel}
        />
      );
    }
    if (activeSettingsTab === 'general') {
      return (
        <SettingsGeneralSection
          activeProviderLabel={activeProviderLabel}
          registeredProviders={registeredProviders}
          configuredChannelsCount={configuredChannelsCount}
          configuredSecretsCount={configuredSecretsCount}
          generalDraft={generalDraft}
          onGeneralDraftChange={handleGeneralDraftChange}
          onSaveGeneralSettings={handleSaveGeneralSettings}
          savingGeneralSettings={savingGeneralSettings}
          generalDirty={generalDirty}
          shortenerDraft={shortenerDraft}
          onShortenerDraftChange={handleShortenerDraftChange}
          onSaveShortenerSettings={handleSaveShortenerSettings}
          savingShortenerSettings={savingShortenerSettings}
          shortenerDirty={shortenerDirty}
          workbookUiDraft={workbookUiDraft}
          workbookThemeOptions={WORKBOOK_THEME_OPTIONS}
          onWorkbookUiDraftChange={handleWorkbookUiDraftChange}
          onSaveWorkbookUiSettings={handleSaveWorkbookUiSettings}
          savingWorkbookUiSettings={savingWorkbookUiSettings}
          workbookUiDirty={workbookUiDirty}
          desktopUpdateState={desktopUpdateState}
          onCheckDesktopUpdate={handleCheckDesktopUpdate}
          onInstallDesktopUpdate={handleInstallDesktopUpdate}
          voiceCallsEnabled={settings && settings.voiceCallsEnabled === true}
          handoffPhone={settings && settings.handoffPhone}
          handoffPhoneDraft={handoffPhoneDraft}
          onHandoffPhoneDraftChange={setHandoffPhoneDraft}
          handoffCodeDraft={handoffCodeDraft}
          onHandoffCodeDraftChange={setHandoffCodeDraft}
          onSendHandoffPhoneCode={handleSendHandoffPhoneCode}
          sendingHandoffCode={sendingHandoffCode}
          onVerifyHandoffPhoneCode={handleVerifyHandoffPhoneCode}
          verifyingHandoffCode={verifyingHandoffCode}
          onClearHandoffPhone={handleClearHandoffPhone}
          clearingHandoffPhone={clearingHandoffPhone}
        />
      );
    }
    if (activeSettingsTab === 'account') {
      return (
        <AccountSettingsSection
          user={auth.user}
          deletingAccount={deletingAccount}
          onStartDeleteAccount={() => setAccountDeletionDialog(true)}
        />
      );
    }
    if (activeSettingsTab === 'jobs') {
      return (
        <SettingsJobsSection
          jobSettingsDraft={jobSettingsDraft}
          handleJobSettingsDraftChange={handleJobSettingsDraftChange}
          handleSaveJobSettings={handleSaveJobSettings}
          savingJobSettings={savingJobSettings}
          jobActivity={jobActivity}
          jobStats={jobStats}
        />
      );
    }
    if (activeSettingsTab === 'billing') {
      return (
        <BillingSettingsSection
          billingDraft={billingDraft}
          onBillingDraftChange={handleBillingDraftChange}
          onSaveBillingSettings={handleSaveBillingSettings}
          savingBillingSettings={savingBillingSettings}
          billingDirty={billingDirty}
        />
      );
    }
    if (activeSettingsTab === 'formulas') {
      return (
        <SettingsFormulasSection
          installedFormulas={installedFormulas}
          removingInstallationId={removingInstallationId}
          onUninstallInstallation={handleUninstallInstallation}
          installedChannelPackages={installedChannelPackages}
          removingChannelPackageId={removingChannelPackageId}
          onRemoveChannelPackage={handleRemoveChannelPackage}
          onAddChannelFromPackage={handleAddChannelFromPackage}
          availableChannelBlueprints={availableChannelBlueprints}
          installingBlueprintId={installingBlueprintId}
          publishingBlueprintId={publishingBlueprintId}
          onInstallChannelBlueprint={handleInstallChannelBlueprint}
          onPublishChannelBlueprint={handlePublishChannelBlueprint}
          addingChannel={addingChannel}
        />
      );
    }
    if (activeSettingsTab === 'capabilities') {
      return (
        <SettingsCapabilitiesSection
          configuredProviders={configuredCapabilityProviders}
          capabilityDefaultsDraft={capabilityDefaultsDraft}
          capabilityDefaultsDirty={capabilityDefaultsDirty}
          savingCapabilityDefaults={savingCapabilityDefaults}
          onCapabilityDefaultChange={handleCapabilityDefaultChange}
          onSaveCapabilityDefaults={handleSaveCapabilityDefaults}
        />
      );
    }
    return (
      <SettingsAIProvidersSection
        registeredProviders={registeredProviders}
        selectedChipId={selectedChipId}
        setSelectedChipId={setSelectedChipId}
        providerDrafts={providerDrafts}
        providerDraftDirtyById={providerDraftDirtyById}
        fetchingModelsForId={fetchingModelsForId}
        activeProviderId={activeProviderId}
        handleProviderDraftChange={handleProviderDraftChange}
        handleFetchModels={handleFetchModels}
        handleTestProvider={handleTestProvider}
        handleSaveProvider={handleSaveProvider}
        handleSaveAndActivate={handleSaveAndActivate}
        savingProviderId={savingProviderId}
        testingProviderId={testingProviderId}
      />
    );
  };

  return (
    <>
      <AppPageTemplate
        className="home-page settings-page"
        headerClassName="home-card app-page-shell-header"
        bodyClassName="home-card app-page-shell-body settings-card settings-layout"
        sidebarClassName="settings-shell-sidebar"
        contentClassName="app-page-shell-content settings-shell-content"
        header={
          <AppPageHeader
            className="settings-page__header"
            showLogo={false}
            showAccountMenu={false}
            top={
              <div className="settings-page__topbar">
                <Link className="app-page-header__brand settings-page__brand" to="/" aria-label="Go to home">
                  <MetaCellsLogo
                    className="app-page-header__logo settings-page__logo"
                    decorative
                  />
                </Link>
                <div className="settings-page__actions">
                  <Link className="home-secondary-link app-page-back-link" to="/">
                    ← Back
                  </Link>
                  <AccountDropdown />
                </div>
              </div>
            }
            title="Settings"
            subtitle="Manage AI providers and communication channel connections."
          />
        }
        sidebar={
          <SettingsTabs
            tabs={visibleSettingsTabs}
            activeTab={activeSettingsTab}
            onSelect={setActiveSettingsTab}
          />
        }
        content={
          <div
            className={`settings-panel${activeSettingsTab === 'channels' ? ' settings-panel--channels' : ''}`}
            role="tabpanel"
          >
            {isLoading ? (
              <p className="home-empty-note">Loading settings...</p>
            ) : (
              renderSettingsPanel()
            )}
          </div>
        }
      />
      {formulaUninstallDialog ? (
        <div
          className="app-dialog-overlay"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget && !removingInstallationId) {
              setFormulaUninstallDialog(null);
            }
          }}
        >
          <div
            className="app-dialog-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="uninstall-formula-dialog-title"
          >
            <div className="app-dialog-header">
              <h2 id="uninstall-formula-dialog-title" className="app-dialog-title">
                Uninstall formula?
              </h2>
              <p className="app-dialog-description">
                This will uninstall "
                {formulaUninstallDialog.formulaName}
                " from the local runtime. It will disappear from autocomplete and
                new invocations will stop resolving.
              </p>
            </div>
            <div className="app-dialog-actions">
              <button
                type="button"
                className="app-dialog-button"
                onClick={() => setFormulaUninstallDialog(null)}
                disabled={!!removingInstallationId}
              >
                Cancel
              </button>
              <button
                type="button"
                className="app-dialog-button app-dialog-button-primary is-danger"
                onClick={confirmUninstallInstallation}
                disabled={!!removingInstallationId}
              >
                {removingInstallationId ? 'Uninstalling...' : 'Uninstall'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {removeChannelDialog ? (
        <div
          className="app-dialog-overlay"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget && !removingChannelId) {
              setRemoveChannelDialog(null);
            }
          }}
        >
          <div
            className="app-dialog-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="remove-channel-dialog-title"
          >
            <div className="app-dialog-header">
              <h2 id="remove-channel-dialog-title" className="app-dialog-title">
                Disconnect channel?
              </h2>
              <p className="app-dialog-description">
                This will disconnect "
                {removeChannelDialog.label}
                " from this workspace. Existing workbook formulas that use it may stop resolving until a channel is connected again.
              </p>
            </div>
            <div className="app-dialog-actions">
              <button
                type="button"
                className="app-dialog-button"
                onClick={() => setRemoveChannelDialog(null)}
                disabled={!!removingChannelId}
              >
                Cancel
              </button>
              <button
                type="button"
                className="app-dialog-button app-dialog-button-primary is-danger"
                onClick={confirmRemoveChannel}
                disabled={!!removingChannelId}
              >
                {removingChannelId ? 'Disconnecting...' : 'Disconnect'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {removeChannelPackageDialog ? (
        <div
          className="app-dialog-overlay"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget && !removingChannelPackageId) {
              setRemoveChannelPackageDialog(null);
            }
          }}
        >
          <div
            className="app-dialog-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="remove-channel-package-dialog-title"
          >
            <div className="app-dialog-header">
              <h2 id="remove-channel-package-dialog-title" className="app-dialog-title">
                Remove channel package?
              </h2>
              <p className="app-dialog-description">
                This will remove "
                {removeChannelPackageDialog.label}
                " from local installed channel packages. Installed channels created from it will stay in your settings.
              </p>
            </div>
            <div className="app-dialog-actions">
              <button
                type="button"
                className="app-dialog-button"
                onClick={() => setRemoveChannelPackageDialog(null)}
                disabled={!!removingChannelPackageId}
              >
                Cancel
              </button>
              <button
                type="button"
                className="app-dialog-button app-dialog-button-primary is-danger"
                onClick={confirmRemoveChannelPackage}
                disabled={!!removingChannelPackageId}
              >
                {removingChannelPackageId ? 'Removing...' : 'Remove'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {accountDeletionDialog ? (
        <div
          className="app-dialog-overlay"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget && !deletingAccount) {
              setAccountDeletionDialog(false);
            }
          }}
        >
          <div
            className="app-dialog-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-account-dialog-title"
          >
            <div className="app-dialog-header">
              <h2 id="delete-account-dialog-title" className="app-dialog-title">
                Delete account?
              </h2>
              <p className="app-dialog-description">
                This permanently deletes your MetaCells account and removes your
                workbooks, settings, connected channels, and mobile registrations.
                This cannot be undone.
              </p>
            </div>
            <div className="app-dialog-actions">
              <button
                type="button"
                className="app-dialog-button"
                onClick={() => setAccountDeletionDialog(false)}
                disabled={deletingAccount}
              >
                Cancel
              </button>
              <button
                type="button"
                className="app-dialog-button app-dialog-button-primary is-danger"
                onClick={confirmDeleteAccount}
                disabled={deletingAccount}
              >
                {deletingAccount ? 'Deleting...' : 'Delete account'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
