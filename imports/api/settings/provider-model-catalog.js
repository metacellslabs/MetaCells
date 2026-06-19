import { AppError } from '../../../lib/app-error.js';

function appendApiKeyQuery(url, apiKey) {
  const nextUrl = String(url || '').trim();
  const key = String(apiKey || '').trim();
  if (!nextUrl || !key) return nextUrl;
  const separator = nextUrl.includes('?') ? '&' : '?';
  return `${nextUrl}${separator}key=${encodeURIComponent(key)}`;
}

function normalizeBaseUrl(baseUrl) {
  let effectiveUrl = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!effectiveUrl) {
    throw new AppError('invalid-url', 'Base URL is required');
  }

  const alias = String(
    process.env.METACELLS_CONTAINER_HOST_ALIAS || '',
  ).trim();
  if (!alias) return effectiveUrl;

  try {
    const parsed = new URL(effectiveUrl);
    const host = String(parsed.hostname || '').trim().toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') {
      parsed.hostname = alias;
      effectiveUrl = parsed.toString().replace(/\/$/, '');
    }
  } catch (_error) {}

  return effectiveUrl;
}

function normalizeStringList(value) {
  return Array.from(
    new Set(
      (Array.isArray(value) ? value : [])
        .map((item) => String(item || '').trim())
        .filter(Boolean),
    ),
  );
}

function extractModalities(rawModel) {
  const source = rawModel && typeof rawModel === 'object' ? rawModel : {};
  return {
    input: normalizeStringList(
      []
        .concat(source.input_modalities || [])
        .concat(source.inputModalities || [])
        .concat((source.architecture && source.architecture.input_modalities) || [])
        .concat((source.architecture && source.architecture.inputModalities) || []),
    ).map((item) => item.toLowerCase()),
    output: normalizeStringList(
      []
        .concat(source.output_modalities || [])
        .concat(source.outputModalities || [])
        .concat(source.modalities || [])
        .concat((source.architecture && source.architecture.output_modalities) || [])
        .concat((source.architecture && source.architecture.outputModalities) || []),
    ).map((item) => item.toLowerCase()),
    methods: normalizeStringList(
      []
        .concat(source.supportedGenerationMethods || [])
        .concat(source.supported_generation_methods || [])
        .concat(source.supportedActions || []),
    ),
  };
}

function hasAnyToken(values, tokens) {
  const haystack = normalizeStringList(values).join(' ').toLowerCase();
  return tokens.some((token) => haystack.includes(String(token || '').trim().toLowerCase()));
}

function inferModelCapabilities(providerType, model, rawModel) {
  const normalizedType = String(providerType || '').trim().toLowerCase();
  const modelId = String(model && model.id ? model.id : '').trim().toLowerCase();
  const modalities = extractModalities(rawModel);
  const methodText = modalities.methods.join(' ').toLowerCase();
  const inputText = modalities.input.join(' ');
  const outputText = modalities.output.join(' ');

  const isImageGeneratorProvider = normalizedType === 'image_generator';
  const hasImageInput =
    inputText.includes('image') ||
    inputText.includes('vision') ||
    /(?:^|[-_./])(?:vl|vision|llava|vlm|smolvlm)(?:$|[-_./])/.test(modelId) ||
    /(gemini|claude|gpt-4o|gpt-4\.1|pixtral|qwen.*vl|glm.*\d+v|smolvlm)/.test(modelId);
  const hasImageOutput =
    outputText.includes('image') ||
    methodText.includes('generateimages') ||
    /(?:gpt-image|image|sdxl|stable-diffusion|flux|imagen)/.test(modelId);
  const hasVideoOutput =
    outputText.includes('video') ||
    methodText.includes('generatevideos') ||
    /(?:veo|sora|video)/.test(modelId);
  const hasAudioOutput =
    outputText.includes('audio') ||
    outputText.includes('speech') ||
    methodText.includes('generateaudio') ||
    methodText.includes('speech') ||
    /(?:tts|speech|audio)/.test(modelId);
  const textCapableByName =
    !/(?:embedding|embed|rerank|moderation|whisper|tts|transcription|speech)/.test(modelId);
  const hasTextOutput =
    outputText.includes('text') ||
    methodText.includes('generatecontent') ||
    methodText.includes('chat') ||
    (!hasImageOutput && !hasVideoOutput && textCapableByName);

  return {
    text2text: isImageGeneratorProvider ? false : hasTextOutput,
    image2text: isImageGeneratorProvider ? false : hasImageInput,
    imageGeneration:
      normalizedType === 'gemini'
        ? hasImageOutput
        : normalizedType === 'openai' || normalizedType === 'grok'
          ? hasImageOutput
          : isImageGeneratorProvider,
    videoGeneration:
      normalizedType === 'gemini'
        ? hasVideoOutput
        : false,
    audioGeneration: hasAudioOutput,
  };
}

function normalizeModelRecord(providerType, rawModel) {
  const source = rawModel && typeof rawModel === 'object' ? rawModel : {};
  const normalizedType = String(providerType || '').trim().toLowerCase();
  let modelId = '';
  let modelName = '';
  let ownedBy = '';

  if (normalizedType === 'gemini') {
    const rawName = String(source.name || '').trim();
    modelId = rawName.replace(/^models\//, '');
    modelName = String(source.displayName || modelId || rawName).trim();
    ownedBy = 'google';
  } else {
    modelId = String(source.id || '').trim();
    modelName = String(source.name || source.id || '').trim();
    ownedBy = String(source.owned_by || source.ownedBy || '').trim();
  }

  if (!modelId) return null;

  const modalities = extractModalities(source);
  return {
    id: modelId,
    name: modelName || modelId,
    ownedBy,
    inputModalities: modalities.input,
    outputModalities: modalities.output,
    supportedGenerationMethods: modalities.methods,
    capabilities: inferModelCapabilities(
      normalizedType,
      { id: modelId, name: modelName, ownedBy },
      source,
    ),
  };
}

export async function fetchProviderModelCatalog(providerType, baseUrl, apiKey) {
  const normalizedType = String(providerType || '').trim().toLowerCase();
  const effectiveUrl = normalizeBaseUrl(baseUrl);
  const headers = { 'Content-Type': 'application/json' };

  if (
    (
      normalizedType === 'openai' ||
      normalizedType === 'grok' ||
      normalizedType === 'nvidia' ||
      normalizedType === 'deepseek' ||
      normalizedType === 'bedrock' ||
      normalizedType === 'vertex' ||
      normalizedType === 'corporate' ||
      normalizedType === 'lm_studio' ||
      normalizedType === 'ollama'
    ) &&
    apiKey
  ) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  if (normalizedType === 'gemini' && apiKey) {
    headers['X-goog-api-key'] = apiKey;
  }

  if (normalizedType === 'image_generator') {
    return {
      providerType: normalizedType,
      baseUrl: effectiveUrl,
      fetchedAt: new Date().toISOString(),
      models: [
        {
          id: 'comfyui-local',
          name: 'ComfyUI Local',
          ownedBy: 'local',
          inputModalities: ['text'],
          outputModalities: ['image'],
          supportedGenerationMethods: [],
          capabilities: {
            text2text: false,
            image2text: false,
            imageGeneration: true,
            videoGeneration: false,
            audioGeneration: false,
          },
        },
      ],
    };
  }

  if (normalizedType === 'metacells_media_server') {
    return {
      providerType: normalizedType,
      baseUrl: effectiveUrl,
      fetchedAt: new Date().toISOString(),
      models: [
        {
          id: 'ltx2_unified',
          name: 'LTX-2 Unified',
          ownedBy: 'local',
          inputModalities: ['text', 'image'],
          outputModalities: ['video'],
          supportedGenerationMethods: [],
          capabilities: {
            text2text: false,
            image2text: false,
            imageGeneration: false,
            videoGeneration: true,
            audioGeneration: false,
          },
        },
      ],
    };
  }

  if (normalizedType === 'ltx_video') {
    return {
      providerType: normalizedType,
      baseUrl: effectiveUrl,
      fetchedAt: new Date().toISOString(),
      models: [
        {
          id: 'ltx-2-fast',
          name: 'LTX 2 Fast',
          ownedBy: 'ltx',
          inputModalities: ['text'],
          outputModalities: ['video'],
          supportedGenerationMethods: ['text-to-video'],
          capabilities: {
            text2text: false,
            image2text: false,
            imageGeneration: false,
            videoGeneration: true,
            audioGeneration: false,
          },
        },
        {
          id: 'ltx-2-pro',
          name: 'LTX 2 Pro',
          ownedBy: 'ltx',
          inputModalities: ['text'],
          outputModalities: ['video'],
          supportedGenerationMethods: ['text-to-video'],
          capabilities: {
            text2text: false,
            image2text: false,
            imageGeneration: false,
            videoGeneration: true,
            audioGeneration: false,
          },
        },
        {
          id: 'ltx-2-3-fast',
          name: 'LTX 2.3 Fast',
          ownedBy: 'ltx',
          inputModalities: ['text'],
          outputModalities: ['video'],
          supportedGenerationMethods: ['text-to-video'],
          capabilities: {
            text2text: false,
            image2text: false,
            imageGeneration: false,
            videoGeneration: true,
            audioGeneration: false,
          },
        },
        {
          id: 'ltx-2-3-pro',
          name: 'LTX 2.3 Pro',
          ownedBy: 'ltx',
          inputModalities: ['text'],
          outputModalities: ['video'],
          supportedGenerationMethods: ['text-to-video'],
          capabilities: {
            text2text: false,
            image2text: false,
            imageGeneration: false,
            videoGeneration: true,
            audioGeneration: false,
          },
        },
      ],
    };
  }

  const modelsUrl =
    normalizedType === 'gemini' && apiKey
      ? appendApiKeyQuery(`${effectiveUrl}/models`, apiKey)
      : `${effectiveUrl}/models`;
  const response = await fetch(modelsUrl, {
    method: 'GET',
    headers,
  });

  if (!response.ok) {
    const body = await response.text();
    throw new AppError(
      'fetch-models-error',
      `HTTP ${response.status}: ${body.slice(0, 200)}`,
    );
  }

  const data = await response.json();
  const rawModels =
    normalizedType === 'gemini'
      ? data && Array.isArray(data.models)
        ? data.models
        : []
      : data && Array.isArray(data.data)
        ? data.data
        : [];

  const models = rawModels
    .map((item) => normalizeModelRecord(normalizedType, item))
    .filter(Boolean)
    .sort((a, b) => a.id.localeCompare(b.id));

  return {
    providerType: normalizedType,
    baseUrl: effectiveUrl,
    fetchedAt: new Date().toISOString(),
    models,
  };
}
