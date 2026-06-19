import { validateAIProviderDefinition } from './definition.js';

import _AWS_BEDROCK from './AWS_BEDROCK.js';
import _CORPORATE_AI_MODEL from './CORPORATE_AI_MODEL.js';
import _DEEPSEEK from './DEEPSEEK.js';
import _GEMINI from './GEMINI.js';
import _GOOGLE_VERTEX_AI from './GOOGLE_VERTEX_AI.js';
import _GROK from './GROK.js';
import _IMAGE_GENERATOR from './IMAGE_GENERATOR.js';
import _LTX_VIDEO from './LTX_VIDEO.js';
import _METACELLS_MEDIA_SERVER from './METACELLS_MEDIA_SERVER.js';
import _LM_STUDIO from './LM_STUDIO.js';
import _OLLAMA from './OLLAMA.js';
import _OPENAI from './OPENAI.js';
import _NVIDIA from './NVIDIA.js';

const ALL_MODULES = {
  './AWS_BEDROCK.js': { default: _AWS_BEDROCK },
  './CORPORATE_AI_MODEL.js': { default: _CORPORATE_AI_MODEL },
  './DEEPSEEK.js': { default: _DEEPSEEK },
  './GEMINI.js': { default: _GEMINI },
  './GOOGLE_VERTEX_AI.js': { default: _GOOGLE_VERTEX_AI },
  './GROK.js': { default: _GROK },
  './IMAGE_GENERATOR.js': { default: _IMAGE_GENERATOR },
  './LTX_VIDEO.js': { default: _LTX_VIDEO },
  './METACELLS_MEDIA_SERVER.js': { default: _METACELLS_MEDIA_SERVER },
  './LM_STUDIO.js': { default: _LM_STUDIO },
  './OLLAMA.js': { default: _OLLAMA },
  './OPENAI.js': { default: _OPENAI },
  './NVIDIA.js': { default: _NVIDIA },
};

function shouldIgnoreProviderFile(key) {
  return /(?:^|\/)(?:index|definition)\.js$/i.test(String(key || ''));
}

function buildDiscoveryHash(key, definition) {
  const input = JSON.stringify({
    key: String(key || ''),
    id: String(definition.id || ''),
    name: String(definition.name || ''),
    type: String(definition.type || ''),
    baseUrl: String(definition.baseUrl || ''),
    model: String(definition.model || ''),
    availableModels: Array.isArray(definition.availableModels)
      ? definition.availableModels
      : [],
    capabilities:
      definition.capabilities && typeof definition.capabilities === 'object'
        ? definition.capabilities
        : {},
  });

  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function discoverAIProviders() {
  const providers = [];
  const manifest = [];
  const seenIds = {};

  Object.keys(ALL_MODULES)
    .sort()
    .forEach((key) => {
      if (shouldIgnoreProviderFile(key)) return;
      const moduleExports = ALL_MODULES[key];
      const definition = validateAIProviderDefinition(
        moduleExports && moduleExports.default,
        key,
      );
      const providerId = String(definition.id || '');

      if (seenIds[providerId]) {
        throw new Error(
          `Duplicate AI provider id "${providerId}" in ${key} and ${seenIds[providerId]}`,
        );
      }

      seenIds[providerId] = key;
      providers.push(definition);
      manifest.push({
        file: key.replace(/^\.\//, ''),
        id: providerId,
        discoveryHash: buildDiscoveryHash(key, definition),
      });
    });

  return { providers, manifest };
}

const DISCOVERED = discoverAIProviders();
const PROVIDERS = DISCOVERED.providers;
const PROVIDER_MANIFEST = DISCOVERED.manifest;

export function getRegisteredAIProviders() {
  return PROVIDERS.slice();
}

export function getRegisteredAIProviderManifest() {
  return PROVIDER_MANIFEST.slice();
}

export function getRegisteredAIProviderById(providerId) {
  const target = String(providerId || '');
  return PROVIDERS.find((item) => item && item.id === target) || null;
}
