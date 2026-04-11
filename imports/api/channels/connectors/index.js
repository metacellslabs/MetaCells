import { validateChannelConnectorDefinition } from './definition.js';

import _CLAUDE_CODE from './CLAUDE_CODE.js';
import _CARDS from './CARDS.js';
import _DEEPSEEK from './DEEPSEEK.js';
import _FACEBOOK from './FACEBOOK.js';
import _GITHUB from './GITHUB.js';
import _GMAIL from './GMAIL.js';
import _GOOGLEDRIVE from './GOOGLEDRIVE.js';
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
import _TWITTER from './TWITTER.js';
import _WISE_CARDS from './WISE_CARDS.js';

const ALL_MODULES = {
  './CLAUDE_CODE.js': { default: _CLAUDE_CODE },
  './CARDS.js': { default: _CARDS },
  './DEEPSEEK.js': { default: _DEEPSEEK },
  './FACEBOOK.js': { default: _FACEBOOK },
  './GITHUB.js': { default: _GITHUB },
  './GMAIL.js': { default: _GMAIL },
  './GOOGLEDRIVE.js': { default: _GOOGLEDRIVE },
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
  './TWITTER.js': { default: _TWITTER },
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
      connectors.push(definition);
      manifest.push({
        file: key.replace(/^\.\//, ''),
        id: connectorId,
        discoveryHash: buildDiscoveryHash(key, definition),
      });
    });

  return { connectors, manifest };
}

const DISCOVERED = discoverChannelConnectors();
const CONNECTORS = DISCOVERED.connectors;
const CONNECTOR_MANIFEST = DISCOVERED.manifest;

export function getRegisteredChannelConnectors() {
  return CONNECTORS.slice();
}

export function getRegisteredChannelConnectorManifest() {
  return CONNECTOR_MANIFEST.slice();
}

export function getRegisteredChannelConnectorById(connectorId) {
  const target = String(connectorId || '');
  return CONNECTORS.find((item) => item && item.id === target) || null;
}

export function buildChannelHelpSection() {
  const connectorItems = CONNECTORS.map((connector) => {
    const examples = Array.isArray(connector.mentioningFormulas)
      ? connector.mentioningFormulas.slice(0, 2)
      : [];
    const exampleText = examples.length
      ? ` Examples: ${examples.map((item) => `\`${item}\``).join(', ')}`
      : '';
    return `\`${connector.name}\` - ${String(
      connector.description || 'Channel connector',
    )}${exampleText}`;
  });

  return {
    title: 'Channels',
    items: [
      'Add and configure channels in `Settings -> Communication Channels`.',
      '`Connect to channel` in the toolbar binds the active cell to a configured channel in `Incoming` or `Send` mode.',
      "`Incoming` is for prompts that read channel events. Use the `' /label prompt` form and let the selected `Prompt mode` decide whether results stay in one cell, spill as a list, or spill as a table.",
      '`Send` is for outbound delivery. Some connectors support direct send commands like `/label:send:...` or `/label ...`.',
      "`' /label prompt` processes matching channel events. In list/table prompt modes it can spill one result per event.",
      'If a send command references workbook file cells, connectors with attachment support send the real files, not just the filenames.',
    ].concat(connectorItems),
  };
}
