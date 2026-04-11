import { getRegisteredChannelHandlerById } from './server/handlers/index.js';

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

export async function resolveChannelFormulaInvocation(input) {
  const source = asPlainObject(input);
  const connectorId = normalizeText(source.connectorId);
  if (!connectorId) {
    throw new Error('Channel formula invocation is missing connectorId');
  }
  const handler = getRegisteredChannelHandlerById(connectorId);
  if (!handler || typeof handler.resolveFormulaInvocation !== 'function') {
    throw new Error(`Channel ${connectorId} does not support formula invocations`);
  }
  return handler.resolveFormulaInvocation(source);
}

export function applyChannelFormulaRuntimeMeta(
  result,
  runtimeMeta,
  fallbackConnectorId = '',
) {
  const output = asPlainObject(result);
  const target = runtimeMeta && typeof runtimeMeta === 'object' ? runtimeMeta : null;
  if (!target) return output;

  if (Object.prototype.hasOwnProperty.call(output, 'displayValue')) {
    target.displayValue = normalizeText(output.displayValue);
  }
  if (Object.prototype.hasOwnProperty.call(output, 'spillMatrix')) {
    target.spillMatrix = Array.isArray(output.spillMatrix) ? output.spillMatrix : [];
  }
  if (output.pending) {
    const previous = asPlainObject(target.channelFormulaInvocation);
    const record = asPlainObject(output.record);
    target.channelFormulaInvocation = {
      pending: true,
      connectorId:
        normalizeText(output.connectorId) ||
        normalizeText(previous.connectorId) ||
        normalizeText(fallbackConnectorId),
      kind:
        normalizeText(output.kind) ||
        normalizeText(previous.kind) ||
        (Object.keys(record).length ? 'issue' : ''),
      channelLabel:
        normalizeText(output.channelLabel) ||
        normalizeText(record.channelLabel) ||
        normalizeText(previous.channelLabel),
      cardName:
        normalizeText(output.cardName) ||
        normalizeText(record.cardName) ||
        normalizeText(previous.cardName),
      cardId:
        normalizeText(output.cardId) ||
        normalizeText(record.cardId) ||
        normalizeText(previous.cardId),
      issuanceId:
        normalizeText(output.issuanceId) ||
        normalizeText(record._id) ||
        normalizeText(previous.issuanceId),
      statusText: normalizeText(output.displayValue),
    };
  }
  return output;
}

