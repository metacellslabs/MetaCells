import { defineAIProvider } from './definition.js';

export default defineAIProvider({
  id: 'deepseek',
  name: 'DeepSeek',
  type: 'deepseek',
  auth: {
    apiKeyMode: 'required',
  },
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  apiKey: '',
  enabled: true,
  availableModels: ['deepseek-chat', 'deepseek-reasoner'],
  credentialLinks: [
    { label: 'Docs', url: 'https://api-docs.deepseek.com/' },
    { label: 'API Keys', url: 'https://platform.deepseek.com/api_keys' },
  ],
  credentialSteps: [
    'Sign in to the DeepSeek platform.',
    'Create an API key in the API Keys section.',
    'Paste the key here and keep the base URL as https://api.deepseek.com unless you use a proxy.',
    'Use deepseek-chat for general tasks or deepseek-reasoner for reasoning-heavy work.',
  ],
  fields: [
    {
      key: 'baseUrl',
      label: 'Base URL',
      type: 'text',
      placeholder: 'https://api.deepseek.com',
    },
    {
      key: 'model',
      label: 'Model',
      type: 'text',
      placeholder: 'deepseek-chat',
    },
    {
      key: 'apiKey',
      label: 'API key',
      type: 'password',
      placeholder: 'sk-...',
    },
  ],
});
