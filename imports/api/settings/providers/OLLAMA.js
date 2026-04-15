import { defineAIProvider } from './definition.js';
import { getDefaultOllamaBaseUrl } from '../../../../lib/service-defaults.js';

export default defineAIProvider({
  id: 'ollama',
  name: 'Ollama',
  type: 'openai',
  baseUrl: getDefaultOllamaBaseUrl(),
  model: 'llama3.2',
  apiKey: '',
  enabled: true,
  availableModels: ['llama3.2', 'qwen2.5', 'mistral', 'phi4'],
  credentialLinks: [
    { label: 'OpenAI compatibility docs', url: 'https://docs.ollama.com/openai' },
    { label: 'Download', url: 'https://ollama.com/download' },
  ],
  credentialSteps: [
    'Install Ollama and start the local server.',
    'Pull at least one model, for example with ollama pull llama3.2.',
    `Use ${getDefaultOllamaBaseUrl()} as the base URL, or replace it with a host reachable from Docker if needed.`,
    'Leave API key empty because local Ollama does not require one by default.',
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
      placeholder: getDefaultOllamaBaseUrl(),
    },
    {
      key: 'model',
      label: 'Model',
      type: 'text',
      placeholder: 'llama3.2',
    },
    {
      key: 'apiKey',
      label: 'API key',
      type: 'password',
      placeholder: 'Leave empty for local Ollama',
    },
  ],
});
