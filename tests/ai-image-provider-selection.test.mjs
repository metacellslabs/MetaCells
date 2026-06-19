import test from 'node:test';
import assert from 'node:assert/strict';
import { withPostgresTestDatabase } from './helpers/postgres-test-db.mjs';
import {
  AppSettings,
  buildSettingsDocumentId,
  getAIProviderForCapability,
  getSettingsDoc,
} from '../imports/api/settings/index.js';
import { describeImageWithAI } from '../imports/api/ai/index.js';
import { collectAttachmentProviderUi } from '../imports/ui/metacell/runtime/attachment-provider-runtime.js';
import { invokeMethod } from '../lib/rpc.js';
import { providerLooksConfigured } from '../imports/api/settings/provider-status.js';

async function withTempDatabase(fn) {
  return withPostgresTestDatabase(fn);
}

async function withEnv(values, fn) {
  const previous = Object.fromEntries(
    Object.keys(values).map((key) => [key, process.env[key]]),
  );
  Object.entries(values).forEach(([key, value]) => {
    if (value == null) {
      delete process.env[key];
    } else {
      process.env[key] = String(value);
    }
  });
  try {
    await fn();
  } finally {
    Object.entries(previous).forEach(([key, value]) => {
      if (typeof value === 'undefined') {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    });
  }
}

test('image provider selection honors user-scoped LM Studio defaults', async () => {
  await withTempDatabase(async () => {
    const userId = 'user-lm-studio-image-default';
    const modelId = 'qwen2-vl-7b-instruct';
    await getSettingsDoc({ userId });
    await AppSettings.updateAsync(
      { _id: buildSettingsDocumentId(userId) },
      {
        $set: {
          activeAIProviderId: 'openai',
          aiProviderModelCatalogs: {
            'lm-studio': {
              providerId: 'lm-studio',
              providerType: 'lm_studio',
              baseUrl: 'http://127.0.0.1:1234/v1',
              fetchedAt: '2026-04-25T00:00:00.000Z',
              models: [
                {
                  id: modelId,
                  name: modelId,
                  inputModalities: ['text', 'image'],
                  outputModalities: ['text'],
                  capabilities: {
                    text2text: true,
                    image2text: true,
                  },
                },
              ],
            },
          },
          aiProviders: [
            {
              id: 'lm-studio',
              name: 'LM Studio',
              type: 'lm_studio',
              baseUrl: 'http://127.0.0.1:1234/v1',
              model: modelId,
              apiKey: '',
              enabled: true,
            },
          ],
          defaultAIProviders: {
            image2text: {
              providerId: 'lm-studio',
              modelId,
            },
          },
        },
      },
    );

    const provider = await getAIProviderForCapability('image2text', null, { userId });

    assert.equal(provider.id, 'lm-studio');
    assert.equal(provider.model, modelId);
  });
});

test('operator-managed provider keys are usable server-side but redacted from settings RPC', async () => {
  const previousOpenAIKey = process.env.METACELLS_AI_PROVIDER_OPENAI_API_KEY;
  process.env.METACELLS_AI_PROVIDER_OPENAI_API_KEY = 'sk_operator_test';
  try {
    await withTempDatabase(async () => {
      const userId = 'user-operator-managed-openai';
      await getSettingsDoc({ userId });

      const provider = await getAIProviderForCapability('text2text', null, { userId });

      assert.equal(provider.id, 'openai');
      assert.equal(provider.apiKey, 'sk_operator_test');
      assert.equal(provider.operatorManaged, true);
      assert.equal(provider.apiKeyConfigured, true);
      assert.equal(providerLooksConfigured(provider), true);

      const settings = await invokeMethod('settings.get');
      const openai = settings.aiProviders.find((item) => item && item.id === 'openai');

      assert.ok(openai);
      assert.equal(openai.operatorManaged, true);
      assert.equal(openai.apiKeyConfigured, true);
      assert.equal(openai.apiKey, '');
      assert.equal(providerLooksConfigured(openai), true);
    });
  } finally {
    if (previousOpenAIKey == null) delete process.env.METACELLS_AI_PROVIDER_OPENAI_API_KEY;
    else process.env.METACELLS_AI_PROVIDER_OPENAI_API_KEY = previousOpenAIKey;
  }
});

test('capability provider selection honors user-scoped defaults across all capabilities', async () => {
  await withTempDatabase(async () => {
    const userId = 'user-all-capability-defaults';
    const textVisionModelId = 'qwen2-vl-7b-instruct';
    await getSettingsDoc({ userId });
    await AppSettings.updateAsync(
      { _id: buildSettingsDocumentId(userId) },
      {
        $set: {
          activeAIProviderId: 'openai',
          aiProviderModelCatalogs: {
            'lm-studio': {
              providerId: 'lm-studio',
              providerType: 'lm_studio',
              baseUrl: 'http://127.0.0.1:1234/v1',
              fetchedAt: '2026-04-25T00:00:00.000Z',
              models: [
                {
                  id: textVisionModelId,
                  name: textVisionModelId,
                  inputModalities: ['text', 'image'],
                  outputModalities: ['text'],
                  capabilities: {
                    text2text: true,
                    image2text: true,
                  },
                },
              ],
            },
          },
          aiProviders: [
            {
              id: 'lm-studio',
              name: 'LM Studio',
              type: 'lm_studio',
              baseUrl: 'http://127.0.0.1:1234/v1',
              model: textVisionModelId,
              apiKey: '',
              enabled: true,
            },
            {
              id: 'image-generator',
              name: 'Local Image Generator',
              type: 'image_generator',
              baseUrl: 'http://127.0.0.1:8188',
              model: 'comfyui-local',
              apiKey: '',
              enabled: true,
              capabilities: {
                imageGeneration: {
                  enabled: true,
                  apiStyle: 'local-image-generator',
                  model: 'comfyui-local',
                  models: ['comfyui-local'],
                },
              },
            },
            {
              id: 'metacells-media-server',
              name: 'MetaCells Media Server',
              type: 'metacells_media_server',
              baseUrl: 'http://127.0.0.1:8420',
              model: 'ltx2_unified',
              apiKey: '',
              enabled: true,
              capabilities: {
                videoGeneration: {
                  enabled: true,
                  apiStyle: 'metacells-media-server-video',
                  model: 'ltx2_unified',
                  models: ['ltx2_unified'],
                },
              },
            },
            {
              id: 'local-tts',
              name: 'Local TTS',
              type: 'local_tts',
              baseUrl: 'http://127.0.0.1:8555',
              model: 'tts-local',
              apiKey: '',
              enabled: true,
              capabilities: {
                audioGeneration: {
                  enabled: true,
                  apiStyle: 'local-tts',
                  model: 'tts-local',
                  models: ['tts-local'],
                },
              },
            },
          ],
          defaultAIProviders: {
            text2text: {
              providerId: 'lm-studio',
              modelId: textVisionModelId,
            },
            image2text: {
              providerId: 'lm-studio',
              modelId: textVisionModelId,
            },
            imageGeneration: {
              providerId: 'image-generator',
              modelId: 'comfyui-local',
            },
            videoGeneration: {
              providerId: 'metacells-media-server',
              modelId: 'ltx2_unified',
            },
            audioGeneration: {
              providerId: 'local-tts',
              modelId: 'tts-local',
            },
          },
        },
      },
    );

    const selections = await Promise.all(
      ['text2text', 'image2text', 'imageGeneration', 'videoGeneration', 'audioGeneration']
        .map(async (capabilityKey) => [
          capabilityKey,
          await getAIProviderForCapability(capabilityKey, null, { userId }),
        ]),
    );
    const byCapability = Object.fromEntries(selections);

    assert.equal(byCapability.text2text.id, 'lm-studio');
    assert.equal(byCapability.text2text.model, textVisionModelId);
    assert.equal(byCapability.image2text.id, 'lm-studio');
    assert.equal(byCapability.image2text.model, textVisionModelId);
    assert.equal(byCapability.imageGeneration.id, 'image-generator');
    assert.equal(byCapability.imageGeneration.model, 'comfyui-local');
    assert.equal(byCapability.videoGeneration.id, 'metacells-media-server');
    assert.equal(byCapability.videoGeneration.model, 'ltx2_unified');
    assert.equal(byCapability.audioGeneration.id, 'local-tts');
    assert.equal(byCapability.audioGeneration.model, 'tts-local');
  });
});

test('workbook provider picker matches text and vision capability defaults', () => {
  const app = {
    activeAIProviderId: 'openai',
    defaultAIProviders: {
      text2text: { providerId: 'openai', modelId: 'gpt-4.1-mini' },
      image2text: { providerId: 'lm-studio', modelId: 'qwen2-vl-7b-instruct' },
    },
    availableAIProviders: [
      {
        id: 'openai',
        name: 'OpenAI',
        type: 'openai',
        model: 'gpt-4.1-mini',
        defaultModelId: 'gpt-4.1-mini',
        availableModels: ['gpt-4.1-mini'],
        capabilities: {},
      },
      {
        id: 'lm-studio',
        name: 'LM Studio',
        type: 'lm_studio',
        model: 'qwen2-vl-7b-instruct',
        defaultModelId: 'qwen2-vl-7b-instruct',
        availableModels: ['qwen2-vl-7b-instruct'],
        liveModelCatalog: {
          models: [
            {
              id: 'qwen2-vl-7b-instruct',
              name: 'qwen2-vl-7b-instruct',
              capabilities: {
                text2text: true,
                image2text: true,
              },
            },
          ],
        },
        capabilities: {
          image2text: {
            enabled: true,
            model: 'qwen2-vl-7b-instruct',
            models: ['qwen2-vl-7b-instruct'],
          },
        },
      },
    ],
    getCellMeta() {
      return {};
    },
    parseAttachmentSource(value) {
      if (!String(value || '').includes('binary-1')) return null;
      return {
        type: 'image/png',
        binaryArtifactId: 'binary-1',
      };
    },
  };

  const textUi = collectAttachmentProviderUi(app, 'A1', '=TEXT("hello")', false);
  assert.equal(textUi.visible, true);
  assert.equal(textUi.currentProviderId, 'openai');

  const visionUi = collectAttachmentProviderUi(app, 'A1', '=ATTACHMENT("binary-1")', false);
  assert.equal(visionUi.visible, true);
  assert.equal(visionUi.currentProviderId, 'lm-studio');
  assert.deepEqual(
    visionUi.modelOptions.map((item) => item.id),
    ['qwen2-vl-7b-instruct'],
  );
});

test('saving provider model preserves selected live catalog model', async () => {
  await withEnv({ METACELLS_DESKTOP_RUNTIME: 'true' }, async () => withTempDatabase(async () => {
    await getSettingsDoc();
    await AppSettings.updateAsync(
      { _id: 'default' },
      {
        $set: {
          aiProviderModelCatalogs: {
            'lm-studio': {
              providerId: 'lm-studio',
              providerType: 'lm_studio',
              baseUrl: 'http://127.0.0.1:1234/v1',
              fetchedAt: '2026-04-25T00:00:00.000Z',
              models: [
                {
                  id: 'first-model',
                  name: 'first-model',
                  capabilities: {
                    text2text: true,
                  },
                },
                {
                  id: 'second-model',
                  name: 'second-model',
                  capabilities: {
                    text2text: true,
                  },
                },
              ],
            },
          },
        },
      },
    );

    await invokeMethod('settings.upsertAIProvider', {
      id: 'lm-studio',
      name: 'LM Studio',
      type: 'lm_studio',
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'second-model',
      apiKey: '',
      enabled: true,
    });

    const settings = await invokeMethod('settings.get');
    const lmStudio = settings.aiProviders.find((provider) => provider.id === 'lm-studio');

    assert.equal(lmStudio.model, 'second-model');
    assert.equal(lmStudio.defaultModelId, 'second-model');
  }));
});

test('settings payload exposes local AI providers only in desktop or local web runtime', async () => {
  await withTempDatabase(async () => {
    await getSettingsDoc();

    await withEnv({ METACELLS_DESKTOP_RUNTIME: null, METACELLS_LOCAL_WEB_RUNTIME: null }, async () => {
      const webSettings = await invokeMethod('settings.get');
      assert.equal(
        webSettings.availableAIProviders.some((provider) => provider.id === 'lm-studio'),
        false,
      );
      assert.equal(
        webSettings.availableAIProviders.some((provider) => provider.id === 'ollama'),
        false,
      );
      assert.equal(
        webSettings.aiProviders.some((provider) => provider.id === 'lm-studio'),
        false,
      );
      assert.equal(
        webSettings.availableAIProviders.some((provider) => provider.id === 'metacells-media-server'),
        false,
      );
    });

    await withEnv({ METACELLS_DESKTOP_RUNTIME: null, METACELLS_LOCAL_WEB_RUNTIME: 'true' }, async () => {
      const localWebSettings = await invokeMethod('settings.get');
      assert.equal(
        localWebSettings.availableAIProviders.some((provider) => provider.id === 'metacells-media-server'),
        true,
      );
      assert.equal(
        localWebSettings.aiProviders.some((provider) => provider.id === 'metacells-media-server'),
        true,
      );
      assert.equal(
        localWebSettings.availableAIProviders.some((provider) => provider.id === 'lm-studio'),
        false,
      );
    });

    await withEnv({ METACELLS_DESKTOP_RUNTIME: 'true', METACELLS_LOCAL_WEB_RUNTIME: null }, async () => {
      const desktopSettings = await invokeMethod('settings.get');
      assert.equal(
        desktopSettings.availableAIProviders.some((provider) => provider.id === 'lm-studio'),
        true,
      );
      assert.equal(
        desktopSettings.availableAIProviders.some((provider) => provider.id === 'ollama'),
        true,
      );
      assert.equal(
        desktopSettings.aiProviders.some((provider) => provider.id === 'lm-studio'),
        true,
      );
      assert.equal(
        desktopSettings.availableAIProviders.some((provider) => provider.id === 'metacells-media-server'),
        true,
      );
    });
  });
});

test('image description does not call required-key providers without an API key', async () => {
  await withTempDatabase(async () => {
    const originalFetch = global.fetch;
    let fetchCalled = false;
    global.fetch = async () => {
      fetchCalled = true;
      throw new Error('fetch should not be called');
    };

    try {
      const result = await describeImageWithAI(
        {
          mimeType: 'image/png',
          buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
        },
        {
          providerId: 'openai',
          modelId: 'gpt-4o-mini',
        },
      );

      assert.equal(fetchCalled, false);
      assert.equal(result.ok, false);
      assert.equal(result.reason, 'provider_not_configured');
    } finally {
      global.fetch = originalFetch;
    }
  });
});
