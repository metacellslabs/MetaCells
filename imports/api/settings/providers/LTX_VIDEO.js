import { defineAIProvider } from './definition.js';

export default defineAIProvider({
  id: 'ltx-video',
  name: 'LTX Video',
  type: 'ltx_video',
  auth: {
    apiKeyMode: 'required',
  },
  baseUrl: 'https://api.ltx.video/v1',
  model: 'ltx-2-3-pro',
  apiKey: '',
  enabled: true,
  availableModels: [
    'ltx-2-fast',
    'ltx-2-pro',
    'ltx-2-3-fast',
    'ltx-2-3-pro',
  ],
  credentialLinks: [
    {
      label: 'Docs',
      url: 'https://docs.ltx.video/api-documentation/api-reference/video-generation/text-to-video',
    },
    { label: 'API Console', url: 'https://console.ltx.video' },
  ],
  credentialSteps: [
    'Create an LTX API key in the LTX API Console.',
    'Paste the key here or set METACELLS_AI_PROVIDER_LTX_VIDEO_API_KEY.',
    'Keep the base URL as https://api.ltx.video/v1 unless you use a proxy.',
    'Use `=VIDEO(...)` to queue hosted LTX text-to-video jobs.',
  ],
  capabilities: {
    videoGeneration: {
      enabled: true,
      apiStyle: 'ltx-video',
      model: 'ltx-2-3-pro',
      models: [
        'ltx-2-fast',
        'ltx-2-pro',
        'ltx-2-3-fast',
        'ltx-2-3-pro',
      ],
      mimeType: 'video/mp4',
      fileExtension: 'mp4',
      duration: 8,
      resolution: '1920x1080',
      fps: 24,
      generateAudio: true,
    },
  },
  fields: [
    {
      key: 'baseUrl',
      label: 'Base URL',
      type: 'text',
      placeholder: 'https://api.ltx.video/v1',
    },
    {
      key: 'model',
      label: 'Model',
      type: 'select',
      placeholder: 'ltx-2-3-pro',
      options: [
        { value: 'ltx-2-fast', label: 'LTX 2 Fast' },
        { value: 'ltx-2-pro', label: 'LTX 2 Pro' },
        { value: 'ltx-2-3-fast', label: 'LTX 2.3 Fast' },
        { value: 'ltx-2-3-pro', label: 'LTX 2.3 Pro' },
      ],
    },
    {
      key: 'apiKey',
      label: 'API key',
      type: 'password',
      placeholder: 'ltxv_...',
    },
  ],
});
