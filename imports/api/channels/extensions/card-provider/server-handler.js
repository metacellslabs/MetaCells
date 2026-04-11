import { defineChannelHandler } from '../../server/handler-definition.js';
import { defineCardProviderAdapter } from './template.js';

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

export function createCardProviderChannelHandler(adapterInput) {
  const adapter = defineCardProviderAdapter(adapterInput);
  return defineChannelHandler({
    id: adapter.connectorId,
    name: adapter.name,
    summary: adapter.summary,
    docs: adapter.docs,
    providerTemplate: 'card-provider',
    providerFeatures: adapter.features,
    popularMethods: adapter.popularMethods,
    capabilities: adapter.capabilities,
    async testConnection({ settings }) {
      if (!adapter.testConnection) return { ok: true };
      return adapter.testConnection(settings);
    },
    async poll({ channel, settings }) {
      if (!adapter.poll) return { ok: true, items: [] };
      return adapter.poll(channel, settings);
    },
    async resolveFormulaInvocation(input) {
      if (!adapter.resolveFormulaInvocation) {
        throw new Error(`${adapter.name} does not support formula invocations`);
      }
      return adapter.resolveFormulaInvocation(input);
    },
    createMiddleware() {
      return adapter.middlewareFactory ? adapter.middlewareFactory() : null;
    },
    async normalizeEvent({ channel, payload }) {
      if (adapter.normalizeEvent) {
        return adapter.normalizeEvent({ channel, payload, adapter });
      }
      const source = asPlainObject(payload);
      return {
        event: normalizeText(source.event || 'card.event'),
        message: {
          channelId: normalizeText(channel && channel.id),
          connectorId: adapter.connectorId,
          event: normalizeText(source.event || 'card.event'),
          label: normalizeText((channel && channel.label) || adapter.connectorId),
          messageId: normalizeText(source.messageId),
          subject: normalizeText(source.subject),
          text: normalizeText(source.text),
          date: normalizeText(source.date),
          data: asPlainObject(source.data),
        },
      };
    },
  });
}
