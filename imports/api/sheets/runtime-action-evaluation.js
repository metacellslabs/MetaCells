import {
  applyActionFormulaRuntimeMeta,
  resolveActionFormulaInvocation,
} from '../actions/formula-runtime.js';
import { isRuntimeInvocationPending } from '../../lib/cell-state.js';

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

export async function resolvePendingRuntimeActionInvocation(runtimeMeta, context = {}) {
  const target = runtimeMeta && typeof runtimeMeta === 'object' ? runtimeMeta : null;
  if (
    !target ||
    !isRuntimeInvocationPending(target.actionFormulaInvocation)
  ) {
    return null;
  }

  const source = asPlainObject(context);
  const ensureRequest =
    typeof source.ensureRequest === 'function' ? source.ensureRequest : null;
  const actionResult = await resolveActionFormulaInvocation({
    ...asPlainObject(target.actionFormulaInvocation),
    actorId: normalizeText(source.actorId),
    runId: normalizeText(source.runId),
    stepId: normalizeText(source.stepId),
    sheetDocumentId: normalizeText(source.sheetDocumentId),
    sheetId: normalizeText(source.sheetId),
    cellId: normalizeText(source.cellId).toUpperCase(),
    ensureRequest,
  });
  applyActionFormulaRuntimeMeta(actionResult, target);
  return actionResult;
}
