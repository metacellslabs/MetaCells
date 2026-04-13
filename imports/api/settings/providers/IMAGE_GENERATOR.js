import { defineAIProvider } from './definition.js';

export default defineAIProvider({
  id: 'image-generator',
  name: 'Local Image Generator',
  type: 'image_generator',
  baseUrl: 'http://127.0.0.1:5500',
  model: 'comfyui-local',
  apiKey: '',
  enabled: true,
  availableModels: ['comfyui-local'],
  credentialLinks: [],
  credentialSteps: [
    'Open /Users/zentelechia/projects/MetaCells/image_generator.',
    'Start the local HTTP server with `./bin/python server.py`.',
    'Make sure the underlying ComfyUI instance is reachable at http://127.0.0.1:8188.',
    'Keep the base URL as http://127.0.0.1:5500 unless you expose it on another host or port.',
  ],
  capabilities: {
    imageGeneration: {
      enabled: true,
      apiStyle: 'local-image-generator',
      model: 'comfyui-local',
      models: ['comfyui-local'],
      mimeType: 'image/png',
      fileExtension: 'png',
    },
  },
  fields: [
    {
      key: 'baseUrl',
      label: 'Base URL',
      type: 'text',
      placeholder: 'http://127.0.0.1:5500',
    },
    {
      key: 'model',
      label: 'Model label',
      type: 'text',
      placeholder: 'comfyui-local',
    },
  ],
});
