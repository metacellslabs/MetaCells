import { rpc } from '../../../../lib/rpc-client.js';
import {
  buildSelectiveTargetCellIds,
  requestRecompute,
} from './command-recompute-facade.js';

function ensureAttachmentArtifactHydrationState(app) {
  if (!app.attachmentArtifactTextCache) {
    app.attachmentArtifactTextCache = Object.create(null);
  }
  if (!app.attachmentArtifactTextPending) {
    app.attachmentArtifactTextPending = Object.create(null);
  }
  if (!app.attachmentArtifactHydrationTargets) {
    app.attachmentArtifactHydrationTargets = Object.create(null);
  }
  return {
    cache: app.attachmentArtifactTextCache,
    pending: app.attachmentArtifactTextPending,
    targets: app.attachmentArtifactHydrationTargets,
  };
}

function recordHydrationTarget(targets, artifactId, context) {
  var source = context && typeof context === 'object' ? context : null;
  if (!source) return;
  var sheetId = String(source.sheetId || '').trim();
  var cellId = String(source.cellId || '').trim().toUpperCase();
  if (!sheetId || !cellId) return;
  if (!Array.isArray(targets[artifactId])) {
    targets[artifactId] = [];
  }
  var list = targets[artifactId];
  for (var i = 0; i < list.length; i++) {
    var existing = list[i];
    if (!existing) continue;
    if (
      String(existing.sheetId || '') === sheetId &&
      String(existing.cellId || '').toUpperCase() === cellId
    ) {
      return;
    }
  }
  list.push({
    sheetId: sheetId,
    cellId: cellId,
  });
}

function recomputeHydratedAttachmentTargets(app, targets) {
  var source = Array.isArray(targets) ? targets : [];
  if (!source.length) return;
  var cellIdsBySheet = Object.create(null);
  for (var i = 0; i < source.length; i++) {
    var target = source[i] && typeof source[i] === 'object' ? source[i] : null;
    if (!target) continue;
    var sheetId = String(target.sheetId || '').trim();
    var cellId = String(target.cellId || '').trim().toUpperCase();
    if (!sheetId || !cellId) continue;
    if (!Array.isArray(cellIdsBySheet[sheetId])) {
      cellIdsBySheet[sheetId] = [];
    }
    if (cellIdsBySheet[sheetId].indexOf(cellId) === -1) {
      cellIdsBySheet[sheetId].push(cellId);
    }
  }

  var sheetIds = Object.keys(cellIdsBySheet);
  for (var s = 0; s < sheetIds.length; s++) {
    var targetSheetId = sheetIds[s];
    requestRecompute(app, {
      reason: 'attachment-artifact-hydrated',
      localMutation: false,
      computeOptions: {
        bypassPendingEdit: true,
        skipExpectedRevision: true,
        forceRefreshAI: false,
        targetCellIds: buildSelectiveTargetCellIds(
          app,
          cellIdsBySheet[targetSheetId],
          {
            sheetId: targetSheetId,
          },
        ),
      },
    });
  }
}

export function installAttachmentArtifactTextResolver(app) {
  if (!app || !app.formulaEngine) return;
  ensureAttachmentArtifactHydrationState(app);
  app.formulaEngine.resolveAttachmentArtifactText =
    function resolveAttachmentArtifactText(artifactId, context) {
      var normalizedArtifactId = String(artifactId || '').trim();
      if (!normalizedArtifactId) return '';
      var state = ensureAttachmentArtifactHydrationState(app);
      if (
        Object.prototype.hasOwnProperty.call(
          state.cache,
          normalizedArtifactId,
        )
      ) {
        return String(state.cache[normalizedArtifactId] || '');
      }
      recordHydrationTarget(state.targets, normalizedArtifactId, context);
      if (state.pending[normalizedArtifactId]) return '';
      state.pending[normalizedArtifactId] = true;
      rpc('artifacts.get', normalizedArtifactId)
        .then(function (artifact) {
          delete state.pending[normalizedArtifactId];
          state.cache[normalizedArtifactId] =
            artifact && String(artifact.kind || '') === 'text'
              ? String(artifact.text || '')
              : '';
          if (state.cache[normalizedArtifactId]) {
            recomputeHydratedAttachmentTargets(
              app,
              state.targets[normalizedArtifactId],
            );
          }
          delete state.targets[normalizedArtifactId];
        })
        .catch(function () {
          delete state.pending[normalizedArtifactId];
          delete state.targets[normalizedArtifactId];
        });
      return '';
    };
}
