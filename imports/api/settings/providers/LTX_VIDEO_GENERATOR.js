import { defineAIProvider } from './definition.js';
import { getDefaultLtxVideoGeneratorBaseUrl } from '../../../../lib/service-defaults.js';

export default defineAIProvider({
  id: 'ltx-video-generator',
  name: 'Local Video Generator',
  type: 'ltx_video_generator',
  auth: {
    apiKeyMode: 'optional',
  },
  baseUrl: getDefaultLtxVideoGeneratorBaseUrl(),
  model: 'ltx2_unified',
  apiKey: '',
  inferVideoParamsFromPrompt: false,
  enabled: true,
  availableModels: ['ltx2_unified'],
  credentialLinks: [],
  credentialSteps: [
    'Open the LTX Video Generator macOS app.',
    'Enable the API Server toggle in the sidebar.',
    'Keep the base URL as http://127.0.0.1:8420 unless you changed the port in the app.',
    'If Require bearer token is enabled in the LTX app, paste that token here.',
    'Use `=VIDEO(...)` to queue local text-to-video or first-frame image-to-video jobs.',
  ],
  capabilities: {
    videoGeneration: {
      enabled: true,
      apiStyle: 'local-ltx-video-generator',
      model: 'ltx2_unified',
      models: ['ltx2_unified'],
      mimeType: 'video/mp4',
      fileExtension: 'mp4',
      pollIntervalMs: 2500,
      width: 768,
      height: 512,
      fps: 24,
      numFrames: 121,
      numInferenceSteps: 30,
      guidanceScale: 3.0,
      imageStrength: 1.0,
    },
  },
  fields: [
    {
      key: 'baseUrl',
      label: 'Base URL',
      type: 'text',
      placeholder: getDefaultLtxVideoGeneratorBaseUrl(),
    },
    {
      key: 'model',
      label: 'Model',
      type: 'text',
      placeholder: 'ltx2_unified',
    },
    {
      key: 'apiKey',
      label: 'Bearer token',
      type: 'password',
      placeholder: 'ltx_...',
    },
    {
      key: 'inferVideoParamsFromPrompt',
      label: 'Infer generation params from prompt',
      type: 'checkbox',
      description:
        'Use the active text provider to choose LTX /generate parameters from the prompt and /templates.',
    },
  ],
});
