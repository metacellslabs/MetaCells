function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function firstFiniteNumber(values) {
  const list = Array.isArray(values) ? values : [];
  for (let index = 0; index < list.length; index += 1) {
    const numeric = Number(list[index]);
    if (Number.isFinite(numeric) && numeric >= 0) return Math.round(numeric);
  }
  return 0;
}

function normalizeProviderType(value) {
  return String(value || '').trim().toLowerCase();
}

export function normalizeAIProviderUsage(providerType, data) {
  const type = normalizeProviderType(providerType);
  const source = asObject(data);
  if (type === 'gemini') {
    const usage = asObject(source.usageMetadata);
    const inputTokens = firstFiniteNumber([
      usage.promptTokenCount,
      usage.inputTokenCount,
    ]);
    const outputTokens = firstFiniteNumber([
      usage.candidatesTokenCount,
      usage.outputTokenCount,
    ]);
    const totalTokens = firstFiniteNumber([
      usage.totalTokenCount,
      inputTokens + outputTokens,
    ]);
    return {
      inputTokens,
      outputTokens,
      totalTokens,
      usageSource: totalTokens || inputTokens || outputTokens ? 'provider_reported' : 'none',
      rawUsage: usage,
    };
  }

  const usage = asObject(source.usage);
  const inputDetails = asObject(usage.input_token_details);
  const outputDetails = asObject(usage.output_token_details);
  const inputTokens = firstFiniteNumber([
    usage.prompt_tokens,
    usage.input_tokens,
    usage.inputTokens,
  ]);
  const outputTokens = firstFiniteNumber([
    usage.completion_tokens,
    usage.output_tokens,
    usage.outputTokens,
  ]);
  const totalTokens = firstFiniteNumber([
    usage.total_tokens,
    usage.totalTokens,
    inputTokens + outputTokens,
  ]);
  const inputCachedTokens = firstFiniteNumber([
    inputDetails.cached_tokens,
    inputDetails.cachedTokens,
    usage.cached_input_tokens,
  ]);
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    inputCachedTokens,
    usageSource: totalTokens || inputTokens || outputTokens ? 'provider_reported' : 'none',
    rawUsage: usage,
    outputReasoningTokens: firstFiniteNumber([
      outputDetails.reasoning_tokens,
      outputDetails.reasoningTokens,
    ]),
  };
}
