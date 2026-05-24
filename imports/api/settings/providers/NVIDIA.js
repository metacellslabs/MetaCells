import { defineAIProvider } from './definition.js';

export default defineAIProvider({
  id: 'nvidia',
  name: 'NVIDIA',
  type: 'nvidia',
  auth: {
    apiKeyMode: 'required',
  },
  baseUrl: 'https://integrate.api.nvidia.com/v1',
  model: 'meta/llama-3.1-70b-instruct',
  apiKey: '',
  enabled: true,
  availableModels: [
    'meta/llama-3.1-70b-instruct',
    'meta/llama-3.1-8b-instruct',
    'mistralai/mixtral-8x7b-instruct-v0.1',
    'nvidia/llama-3.1-nemotron-70b-instruct',
  ],
  credentialLinks: [
    { label: 'Docs', url: 'https://docs.api.nvidia.com/' },
    { label: 'API Keys', url: 'https://build.nvidia.com/' },
  ],
  credentialSteps: [
    'Sign in to NVIDIA API Catalog.',
    'Create or copy an API key from your account.',
    'Paste the key here and keep the base URL as https://integrate.api.nvidia.com/v1.',
    'Use a model id from NVIDIA API Catalog, for example meta/llama-3.1-70b-instruct.',
  ],
  fields: [
    {
      key: 'baseUrl',
      label: 'Base URL',
      type: 'text',
      placeholder: 'https://integrate.api.nvidia.com/v1',
    },
    {
      key: 'model',
      label: 'Model',
      type: 'text',
      placeholder: 'meta/llama-3.1-70b-instruct',
    },
    {
      key: 'apiKey',
      label: 'API key',
      type: 'password',
      placeholder: 'nvapi-...',
    },
  ],
});
