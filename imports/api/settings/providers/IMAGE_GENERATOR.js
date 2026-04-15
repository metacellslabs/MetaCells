import { defineAIProvider } from './definition.js';
import {
  getDefaultComfyUiBaseUrl,
  getDefaultImageGeneratorBaseUrl,
} from '../../../../lib/service-defaults.js';

export default defineAIProvider({
  id: 'image-generator',
  name: 'Local Image Generator',
  type: 'image_generator',
  baseUrl: getDefaultImageGeneratorBaseUrl(),
  model: 'comfyui-local',
  apiKey: '',
  enabled: true,
  availableModels: ['comfyui-local'],
  credentialLinks: [],
  credentialSteps: [
    'Open /Users/zentelechia/projects/MetaCells/image_generator.',
    'Start the local HTTP server with `./bin/python server.py`.',
    `Make sure the underlying ComfyUI instance is reachable at ${getDefaultComfyUiBaseUrl()}.`,
    `Keep the base URL as ${getDefaultImageGeneratorBaseUrl()} unless you expose it on another host or port.`,
    'If General settings include a public backend URL, MetaCells sends a webhook callback URL to avoid polling the image service.',
    'The provider queues `POST /create` and otherwise falls back to `GET /job/{jobId}` plus `GET /file/{jobId}`.',
  ],
  capabilities: {
    imageGeneration: {
      enabled: true,
      apiStyle: 'local-image-generator',
      model: 'comfyui-local',
      models: ['comfyui-local'],
      mimeType: 'image/png',
      fileExtension: 'png',
      size: '1024x1024',
      pollIntervalMs: 1000,
    },
  },
  fields: [
    {
      key: 'baseUrl',
      label: 'Base URL',
      type: 'text',
      placeholder: getDefaultImageGeneratorBaseUrl(),
    },
  ],
});
