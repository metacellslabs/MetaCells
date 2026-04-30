import { defineAIProvider } from './definition.js';

export default defineAIProvider({
  id: 'grok',
  name: 'Grok',
  type: 'grok',
  auth: {
    apiKeyMode: 'required',
  },
  baseUrl: 'https://api.x.ai/v1',
  model: 'grok-3-mini',
  apiKey: '',
  enabled: true,
  availableModels: ['grok-3', 'grok-3-mini', 'grok-4'],
  credentialLinks: [
    { label: 'Docs', url: 'https://docs.x.ai/docs' },
    { label: 'API Keys', url: 'https://console.x.ai/' },
  ],
  credentialSteps: [
    'Sign in to the xAI console.',
    'Create an API key.',
    'Paste the key here and keep the base URL as https://api.x.ai/v1.',
    'Use a Grok model such as grok-3-mini.',
  ],
  capabilities: {
    imageGeneration: {
      enabled: false,
    },
  },
  fields: [
    {
      key: 'baseUrl',
      label: 'Base URL',
      type: 'text',
      placeholder: 'https://api.x.ai/v1',
    },
    { key: 'model', label: 'Model', type: 'text', placeholder: 'grok-3-mini' },
    {
      key: 'apiKey',
      label: 'API key',
      type: 'password',
      placeholder: 'xai-...',
    },
  ],
});
