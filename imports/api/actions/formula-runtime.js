function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function isInteractionRequestKind(value) {
  const kind = normalizeText(value).toLowerCase();
  return (
    kind === 'interact' ||
    kind === 'runtime-interaction' ||
    kind === 'review' ||
    kind === 'conversation'
  );
}

function normalizeActionDisplayText(value, fallback = '') {
  const text = normalizeText(value);
  if (!text) return fallback;
  if (/^Waiting for review$/i.test(text)) return 'Check result';
  if (/^Waiting for file attachment$/i.test(text)) return 'Add file';
  if (/^Waiting for confirmation(?:\s*\(.+\))?$/i.test(text)) return 'Confirm or cancel';
  return text;
}

function getRequestPayloadTitle(request) {
  const payload = asPlainObject(asPlainObject(request).payload);
  return normalizeText(payload.title);
}

export function isConfirmFormulaRaw(rawValue) {
  return /^\s*=\s*CONFIRM\s*\(/i.test(String(rawValue || ''));
}

export function isInteractFormulaRaw(rawValue) {
  return /^\s*=\s*INTERACT\s*\(/i.test(String(rawValue || ''));
}

function getResolvedActionRequestValue(request) {
  const source = asPlainObject(request);
  const result = asPlainObject(source.result);
  if (Object.prototype.hasOwnProperty.call(result, 'finalRawValue')) {
    return result.finalRawValue;
  }
  if (Object.prototype.hasOwnProperty.call(result, 'finalValue')) {
    return result.finalValue;
  }
  if (result.booleanValue === true) return true;
  if (result.booleanValue === false) return false;
  return '';
}

function getResolvedActionRequestDisplayValue(request) {
  const source = asPlainObject(request);
  const result = asPlainObject(source.result);
  const status = normalizeText(source.status).toLowerCase();
  if (status === 'confirmed') return 'Confirmed';
  if (status === 'cancelled') return 'Rejected';
  return (
    normalizeText(result.finalDisplayValue) ||
    normalizeText(source.statusText) ||
    ''
  );
}

export async function resolveActionFormulaInvocation(input) {
  const source = asPlainObject(input);
  const ensureRequest = source.ensureRequest;
  if (typeof ensureRequest !== 'function') {
    return {
      pending: true,
      computedValue: '',
      displayValue: normalizeActionDisplayText(source.statusText, 'Check result'),
    };
  }

  const request = await ensureRequest(source);
  const normalizedRequest = asPlainObject(request);
  const kind = normalizeText(normalizedRequest.kind || source.kind).toLowerCase() || 'confirm';
  const status = normalizeText(normalizedRequest.status).toLowerCase();
  if (status === 'confirmed') {
    return {
      pending: false,
      computedValue: getResolvedActionRequestValue(normalizedRequest),
      displayValue: getResolvedActionRequestDisplayValue(normalizedRequest),
      request: normalizedRequest,
    };
  }
  if (status === 'cancelled') {
    return {
      pending: false,
      computedValue: kind === 'confirm' ? false : '',
      displayValue: getResolvedActionRequestDisplayValue(normalizedRequest),
      request: normalizedRequest,
    };
  }
  return {
    pending: true,
    computedValue: kind === 'confirm' ? false : '',
    displayValue:
      normalizeActionDisplayText(
        getRequestPayloadTitle(normalizedRequest) ||
          normalizedRequest.statusText ||
          source.title ||
          source.actionTitle ||
          source.statusText,
        isInteractionRequestKind(kind) ? 'Check result' : 'Confirm or cancel',
      ),
    request: normalizedRequest,
  };
}

export function applyActionFormulaRuntimeMeta(result, runtimeMeta) {
  const output = asPlainObject(result);
  const target = runtimeMeta && typeof runtimeMeta === 'object' ? runtimeMeta : null;
  if (!target) return output;

  if (Object.prototype.hasOwnProperty.call(output, 'displayValue')) {
    target.displayValue = normalizeText(output.displayValue);
  }
  if (output.pending) {
    const previous = asPlainObject(target.actionFormulaInvocation);
    const request = asPlainObject(output.request);
    target.actionFormulaInvocation = {
      ...previous,
      pending: true,
      kind: normalizeText(request.kind) || normalizeText(previous.kind) || 'confirm',
      actionRequestId:
        normalizeText(request._id) || normalizeText(previous.actionRequestId),
      requestKey:
        normalizeText(request.requestKey) || normalizeText(previous.requestKey),
      inputFingerprint:
        normalizeText(request.inputFingerprint) ||
        normalizeText(previous.inputFingerprint),
      statusText:
        normalizeActionDisplayText(
          output.displayValue || previous.statusText,
          'Check result',
        ),
      title:
        normalizeText(request.payload && request.payload.title) ||
        normalizeText(previous.title) ||
        normalizeText(previous.actionTitle),
      actionTitle:
        normalizeText(request.payload && request.payload.title) ||
        normalizeText(previous.actionTitle) ||
        normalizeText(previous.title),
      interactionSpec:
        request.payload && request.payload.interaction
          ? request.payload.interaction
          : previous.interactionSpec,
    };
  } else if (Object.prototype.hasOwnProperty.call(target, 'actionFormulaInvocation')) {
    delete target.actionFormulaInvocation;
  }
  return output;
}
