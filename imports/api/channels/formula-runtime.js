import { getRegisteredChannelHandlerById } from './server/handlers/index.js';
import { getRegisteredChannelConnectorById } from './connectors/index.js';
import { CELL_STATUSES, isRuntimeInvocationPending } from '../../lib/cell-state.js';
import { buildFormulaRuntimeResult } from '../../lib/runtime-results.js';

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function isChannelNotConfiguredMessage(value) {
  const message = normalizeText(value).toLowerCase();
  if (!message) return false;
  return (
    message.includes('channel is not configured') ||
    message.includes('communication channel is not configured') ||
    /^no enabled .+ channel is configured$/.test(message)
  );
}

function getConnectorDisplayName(connectorId) {
  const connector = getRegisteredChannelConnectorById(connectorId);
  return normalizeText(connector && connector.name) || connectorId;
}

function buildChannelConnectPromptResult(source, error) {
  const connectorId = normalizeText(source.connectorId);
  const connectorName = getConnectorDisplayName(connectorId);
  const connector = getRegisteredChannelConnectorById(connectorId);
  const isOauth = !!(connector && connector.capabilities && connector.capabilities.oauth);
  const actionLabel = isOauth
    ? `Connect ${connectorName} account`
    : `Configure ${connectorName} channel`;
  const actionHref = '/settings?tab=channels';
  return buildFormulaRuntimeResult({
    pending: true,
    statusCode: CELL_STATUSES.PENDING,
    computedValue: '',
    displayValue: `${actionLabel}\n\n[Open channel settings](${actionHref})`,
    connectorId,
    kind: normalizeText(source.kind),
    channelLabel: normalizeText(source.channelLabel),
    record: {
      connectorId,
      channelLabel: normalizeText(source.channelLabel),
      actionLabel,
      actionHref,
      reason: 'channel_not_configured',
      error: normalizeText(error),
    },
  });
}

function normalizeChannelFormulaResult(result, source) {
  const output = asPlainObject(result);
  if (isChannelNotConfiguredMessage(output.error)) {
    return buildChannelConnectPromptResult(source, output.error);
  }
  return result;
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
  try {
    return normalizeChannelFormulaResult(
      await handler.resolveFormulaInvocation(source),
      source,
    );
  } catch (error) {
    const message = error && error.message ? error.message : error;
    if (isChannelNotConfiguredMessage(message)) {
      return buildChannelConnectPromptResult(source, message);
    }
    throw error;
  }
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
  if (isRuntimeInvocationPending(output)) {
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
