function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

export function isConfirmFormulaRaw(rawValue) {
  return /^\s*=\s*CONFIRM\s*\(/i.test(String(rawValue || ''));
}

export async function resolveActionFormulaInvocation(input) {
  const source = asPlainObject(input);
  const ensureRequest = source.ensureRequest;
  if (typeof ensureRequest !== 'function') {
    return {
      pending: true,
      computedValue: false,
      displayValue: normalizeText(source.statusText) || 'Waiting for confirmation',
    };
  }

  const request = await ensureRequest(source);
  const status = normalizeText(request && request.status).toLowerCase();
  const result =
    request && request.result && typeof request.result === 'object'
      ? request.result
      : {};
  if (status === 'confirmed') {
    return {
      pending: false,
      computedValue: true,
      displayValue: '',
      request,
    };
  }
  if (status === 'cancelled') {
    return {
      pending: false,
      computedValue: false,
      displayValue: '',
      request,
    };
  }
  return {
    pending: true,
    computedValue: false,
    displayValue:
      normalizeText(request && request.statusText) ||
      normalizeText(source.statusText) ||
      'Waiting for confirmation',
    request,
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
      pending: true,
      kind: 'confirm',
      actionRequestId:
        normalizeText(request._id) || normalizeText(previous.actionRequestId),
      requestKey:
        normalizeText(request.requestKey) || normalizeText(previous.requestKey),
      inputFingerprint:
        normalizeText(request.inputFingerprint) ||
        normalizeText(previous.inputFingerprint),
      statusText:
        normalizeText(output.displayValue) ||
        normalizeText(previous.statusText) ||
        'Waiting for confirmation',
    };
  } else if (Object.prototype.hasOwnProperty.call(target, 'actionFormulaInvocation')) {
    delete target.actionFormulaInvocation;
  }
  return output;
}
