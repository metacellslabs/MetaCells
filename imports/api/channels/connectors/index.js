import { validateChannelConnectorDefinition } from './definition.js';
import { isChannelConnectorAvailable } from '../../extensions/availability.js';
import { CHANNEL_STATUSES } from '../../../lib/cell-state.js';

import _CLAUDE_CODE from './CLAUDE_CODE.js';
import _CARDS from './CARDS.js';
import _FACEBOOK from './FACEBOOK.js';
import _GITHUB from './GITHUB.js';
import _GMAIL from './GMAIL.js';
import _GOOGLEDRIVE from './GOOGLEDRIVE.js';
import _GOOGLE_PLACES from './GOOGLE_PLACES.js';
import _IMAP from './IMAP.js';
import _INSTAGRAM from './INSTAGRAM.js';
import _LINKEDIN from './LINKEDIN.js';
import _ONEDRIVE from './ONEDRIVE.js';
import _REDDIT from './REDDIT.js';
import _REVOLUT_CARDS from './REVOLUT_CARDS.js';
import _SAS_INSTITUTE from './SAS_INSTITUTE.js';
import _SHELL from './SHELL.js';
import _SHAREPOINT from './SHAREPOINT.js';
import _TELEGRAM from './TELEGRAM.js';
import _TIKTOK from './TIKTOK.js';
import _TWITTER from './TWITTER.js';
import _VOICE from './VOICE.js';
import _WISE_CARDS from './WISE_CARDS.js';

const ALL_MODULES = {
  './CLAUDE_CODE.js': { default: _CLAUDE_CODE },
  './CARDS.js': { default: _CARDS },
  './FACEBOOK.js': { default: _FACEBOOK },
  './GITHUB.js': { default: _GITHUB },
  './GMAIL.js': { default: _GMAIL },
  './GOOGLEDRIVE.js': { default: _GOOGLEDRIVE },
  './GOOGLE_PLACES.js': { default: _GOOGLE_PLACES },
  './IMAP.js': { default: _IMAP },
  './INSTAGRAM.js': { default: _INSTAGRAM },
  './LINKEDIN.js': { default: _LINKEDIN },
  './ONEDRIVE.js': { default: _ONEDRIVE },
  './REDDIT.js': { default: _REDDIT },
  './REVOLUT_CARDS.js': { default: _REVOLUT_CARDS },
  './SAS_INSTITUTE.js': { default: _SAS_INSTITUTE },
  './SHELL.js': { default: _SHELL },
  './SHAREPOINT.js': { default: _SHAREPOINT },
  './TELEGRAM.js': { default: _TELEGRAM },
  './TIKTOK.js': { default: _TIKTOK },
  './TWITTER.js': { default: _TWITTER },
  './VOICE.js': { default: _VOICE },
  './WISE_CARDS.js': { default: _WISE_CARDS },
};

function shouldIgnoreConnectorFile(key) {
  return /(?:^|\/)(?:index|definition)\.js$/i.test(String(key || ''));
}

function buildDiscoveryHash(key, definition) {
  const input = JSON.stringify({
    key: String(key || ''),
    id: String(definition.id || ''),
    name: String(definition.name || ''),
    type: String(definition.type || ''),
    packageName: String(definition.packageName || ''),
  });

  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function discoverChannelConnectors() {
  const connectors = [];
  const manifest = [];
  const discoveredManifest = [];
  const seenIds = {};

  Object.keys(ALL_MODULES)
    .sort()
    .forEach((key) => {
      if (shouldIgnoreConnectorFile(key)) return;
      const moduleExports = ALL_MODULES[key];
      const definition = validateChannelConnectorDefinition(
        moduleExports && moduleExports.default,
        key,
      );
      const connectorId = String(definition.id || '');

      if (seenIds[connectorId]) {
        throw new Error(
          `Duplicate channel connector id "${connectorId}" in ${key} and ${seenIds[connectorId]}`,
        );
      }

      seenIds[connectorId] = key;
      const manifestEntry = {
        file: key.replace(/^\.\//, ''),
        id: connectorId,
        discoveryHash: buildDiscoveryHash(key, definition),
      };
      discoveredManifest.push(manifestEntry);
      if (isChannelConnectorAvailable(definition)) {
        connectors.push(definition);
        manifest.push(manifestEntry);
      }
    });

  return { connectors, manifest, discoveredManifest };
}

const DISCOVERED = discoverChannelConnectors();
const CONNECTORS = DISCOVERED.connectors;
const CONNECTOR_MANIFEST = DISCOVERED.manifest;
const DISCOVERED_CONNECTOR_MANIFEST = DISCOVERED.discoveredManifest;

export function getRegisteredChannelConnectors() {
  return CONNECTORS.slice();
}

export function getRegisteredChannelConnectorManifest() {
  return CONNECTOR_MANIFEST.slice();
}

export function getDiscoveredChannelConnectorManifest() {
  return DISCOVERED_CONNECTOR_MANIFEST.slice();
}

export function getRegisteredChannelConnectorById(connectorId) {
  const target = String(connectorId || '');
  return CONNECTORS.find((item) => item && item.id === target) || null;
}

function replaceFormulaChannelLabel(formula, label) {
  const normalizedLabel = String(label || '').trim();
  if (!normalizedLabel) return String(formula || '');
  return String(formula || '').replace(
    /(^|[\s'"])\/([A-Za-z][A-Za-z0-9_-]*)(?=[:\s"'`]|$)/g,
    (_, prefix) => `${prefix}/${normalizedLabel}`,
  );
}

function pushUnique(bucket, seen, value) {
  const text = String(value || '').trim();
  if (!text || seen.has(text)) return;
  seen.add(text);
  bucket.push(text);
}

function buildCapabilityDrivenFormulas(connector, channel) {
  const formulas = [];
  const seen = new Set();
  const label = String(channel && channel.label ? channel.label : '').trim();
  const normalizedConnectorName = String(connector && connector.name ? connector.name : 'channel').trim();
  const connectorType = String(connector && connector.type ? connector.type : '').trim().toLowerCase();
  const sendParams = Array.isArray(connector && connector.sendParams)
    ? connector.sendParams
    : [];
  const supportsReceive = !!(
    connector &&
    connector.capabilities &&
    connector.capabilities.receive
  );
  const supportsSend = !!(
    connector &&
    connector.capabilities &&
    connector.capabilities.send
  );
  const supportsSearch = !!(
    connector &&
    connector.capabilities &&
    connector.capabilities.search
  );
  const actions =
    connector &&
    connector.capabilities &&
    Array.isArray(connector.capabilities.actions)
      ? connector.capabilities.actions
      : [];

  if (supportsReceive) {
    pushUnique(
      formulas,
      seen,
      `' /${label} summarise each incoming ${normalizedConnectorName.toLowerCase()} event in one line`,
    );
    pushUnique(
      formulas,
      seen,
      `# /${label} extract structured rows from each incoming event`,
    );
  }

  if (supportsSearch) {
    pushUnique(
      formulas,
      seen,
      `' /${label} include only events matching the current request`,
    );
  }

  if (supportsSend) {
    if (
      connectorType === 'gmail' ||
      connectorType === 'imap-email' ||
      sendParams.includes('to') ||
      sendParams.includes('subj') ||
      sendParams.includes('smtp')
    ) {
      pushUnique(
        formulas,
        seen,
        `/${label}:send:{"to":"user@example.com","subj":"Hi","body":"hello"}`,
      );
    } else if (
      sendParams.includes('prompt')
    ) {
      pushUnique(
        formulas,
        seen,
        `/${label}:send:{"prompt":"Review the last diff and summarize risks."}`,
      );
    } else if (
      sendParams.includes('imageUrl') ||
      sendParams.includes('videoUrl') ||
      actions.includes('publish')
    ) {
      pushUnique(
        formulas,
        seen,
        `/${label}:send:{"caption":"New post","imageUrl":"https://example.com/post.jpg"}`,
      );
      if (actions.includes('reply') || sendParams.includes('commentId') || sendParams.includes('parentCommentId')) {
        pushUnique(
          formulas,
          seen,
          `/${label}:send:{"commentId":"123456789","body":"Thanks for the feedback"}`,
        );
      }
    } else if (
      sendParams.includes('body') &&
      !sendParams.includes('to') &&
      !sendParams.includes('subj')
    ) {
      pushUnique(
        formulas,
        seen,
        `/${label}:send:hello from MetaCells`,
      );
    } else if (
      sendParams.includes('action') ||
      actions.includes('pull') ||
      actions.includes('push')
    ) {
      pushUnique(
        formulas,
        seen,
        `/${label}:send:{"action":"${actions.includes('pull') ? 'pull' : 'run'}"}`,
      );
    } else if (
      sendParams.includes('name') ||
      sendParams.includes('mimeType')
    ) {
      pushUnique(
        formulas,
        seen,
        `/${label}:send:{"name":"notes.txt","body":"hello","mimeType":"text/plain"}`,
      );
    } else if (sendParams.includes('command')) {
      pushUnique(
        formulas,
        seen,
        `/${label}:send:{"command":"pwd"}`,
      );
    } else {
      pushUnique(formulas, seen, `/${label}:send:hello from MetaCells`);
    }
  }

  if (supportsSend) {
    actions.forEach((action) => {
      const normalizedAction = String(action || '').trim();
      if (
        !normalizedAction ||
        normalizedAction === 'send' ||
        normalizedAction === 'test' ||
        normalizedAction === 'publish' ||
        normalizedAction === 'reply'
      ) {
        return;
      }
      pushUnique(
        formulas,
        seen,
        `/${label}:send:{"action":"${normalizedAction}"}`,
      );
    });
  }

  const connectorExamples = Array.isArray(connector && connector.mentioningFormulas)
    ? connector.mentioningFormulas
    : [];
  connectorExamples.forEach((formula) => {
    const normalizedFormula = replaceFormulaChannelLabel(formula, label);
    if (!/^\s*(?:'?\s*\/|#\s*\/|\/)/.test(normalizedFormula)) return;
    pushUnique(formulas, seen, normalizedFormula);
  });

  return formulas;
}

function buildConnectedChannelFormulaItems(configuredChannels) {
  const connected = Array.isArray(configuredChannels) ? configuredChannels : [];
  const items = [];

  connected.forEach((channel) => {
    const connector = getRegisteredChannelConnectorById(channel && channel.connectorId);
    if (!connector) return;
    const label = String(channel && channel.label ? channel.label : '').trim();
    if (!label) return;
    const status = String(channel && channel.status ? channel.status : '').trim() || CHANNEL_STATUSES.PENDING;
    const formulas = buildCapabilityDrivenFormulas(connector, channel);

    items.push(
      `Connected channel \`/${label}\` - ${String(connector.name || channel.connectorId || 'Channel')} (${status})`,
    );
    if (formulas.length) {
      formulas.forEach((formula) => {
        items.push(`Formula: \`${formula}\``);
      });
    } else {
      items.push('No direct slash-formula examples are available for this connected channel yet.');
    }
  });

  return items;
}

export function buildChannelHelpSection(configuredChannels = []) {
  const connectedChannelItems = buildConnectedChannelFormulaItems(configuredChannels);

  return {
    title: 'Channels',
    items: [
      'Add and configure channels in `Settings -> Communication Channels`.',
      '`Connect to channel` in the toolbar binds the active cell to a configured channel in `Incoming` or `Send` mode.',
      '`Incoming` reads channel events into the active cell. Pair it with `Prompt mode` to keep one value, spill a list, or spill a table.',
      '`Send` delivers outbound messages or actions through the connected channel.',
      'If a send action references workbook file cells, connectors with attachment support send the real files, not just the filenames.',
    ].concat(
      connectedChannelItems.length
        ? connectedChannelItems
        : ['No connected channels yet. After you connect one, this section will group it here and list formulas discovered from its live capabilities.'],
    ),
  };
}
