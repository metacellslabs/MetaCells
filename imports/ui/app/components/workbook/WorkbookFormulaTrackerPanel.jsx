import { useState } from 'react';
import { rpc } from '../../../../../lib/rpc-client.js';
import {
  canPublishToHub,
  getHubPublishBlockedReason,
  useAuth,
} from '../../auth.jsx';
import {
  notifyAppError,
  notifyAppMessage,
} from '../../notifications.js';
import { VirtualFormulaPublishDialog } from './VirtualFormulaPublishDialog.jsx';
import './workbook-formula-tracker-panel.css';

function getAppInstance(appRef) {
  return appRef && appRef.current ? appRef.current : null;
}

function setTrackerNotice(app, kind, message) {
  if (!app) return;
  app.formulaTrackerNotice = {
    kind: String(kind || 'info'),
    message: String(message || '').trim(),
    updatedAt: Date.now(),
  };
  if (typeof app.publishUiState === 'function') {
    app.publishUiState();
  }
}

function reportTrackerError(app, error, fallbackMessage = 'Failed to prepare formula publish dialog') {
  const message = String(
    (error && (error.reason || error.message)) || fallbackMessage,
  ).trim();
  setTrackerNotice(app, 'error', message);
  notifyAppError(message);
}

async function exportRuntimeVirtualFormulaEntry(app, sheetId, cellId) {
  const pkg = await rpc(
    'sheets.exportRuntimeVirtualFormulaPackage',
    String(app && app.sheetDocumentId ? app.sheetDocumentId : ''),
    String(sheetId || ''),
    String(cellId || '').toUpperCase(),
  );
  if (app) {
    app.formulaTrackerLastExportedPackage = pkg;
  }
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      await navigator.clipboard.writeText(JSON.stringify(pkg, null, 2));
      setTrackerNotice(app, 'success', 'Formula package copied to clipboard');
    } else {
      setTrackerNotice(app, 'success', 'Formula package exported in memory');
    }
  } catch (_error) {
    setTrackerNotice(app, 'success', 'Formula package exported in memory');
  }
  return pkg;
}

async function previewRuntimeVirtualFormulaEntry(app, sheetId, cellId) {
  return rpc(
    'sheets.previewRuntimeVirtualFormulaPackageExport',
    String(app && app.sheetDocumentId ? app.sheetDocumentId : ''),
    String(sheetId || ''),
    String(cellId || '').toUpperCase(),
  );
}

async function publishRuntimeVirtualFormulaEntry(app, sheetId, cellId) {
  return previewRuntimeVirtualFormulaEntry(app, sheetId, cellId);
}

async function submitRuntimeVirtualFormulaPublish(app, pkg, values) {
  const manifest =
    pkg && typeof pkg === 'object' && pkg.manifest && typeof pkg.manifest === 'object'
      ? pkg.manifest
      : {};
  const title = String(
    values && values.title ? values.title : manifest.title || manifest.id || '',
  ).trim();
  if (!title) return null;
  const description = String(
    values && values.description
      ? values.description
      : 'Virtual formula package exported from the current workbook.',
  ).trim();
  if (!description) return null;
  const tags = Array.isArray(values && values.tags)
    ? values.tags.map((item) => String(item || '').trim()).filter(Boolean)
    : Array.isArray(manifest.tags)
      ? manifest.tags
      : ['virtual-formula'];
  const result = await rpc('hub.publishVirtualFormulaPackage', {
    package: pkg,
    title,
    description,
    tags,
    images: [],
    visibility: values && values.forMeOnly ? 'private' : 'public',
    forMeOnly: values && values.forMeOnly === true,
  });
  setTrackerNotice(
    app,
    'success',
    result && String(result.visibility || '').toLowerCase() === 'private'
      ? `Saved to Hub drafts: ${String((result && result.slug) || title)}`
      : `Published to Hub: ${String((result && result.slug) || title)}`,
  );
  return result;
}

async function importVirtualFormulaFromHub(app) {
  let query = window.prompt('Search Hub formulas', '');
  if (query == null) return null;
  query = String(query || '').trim();
  const matches = await rpc('hub.listMarketplaceVirtualFormulas', query);
  if (!Array.isArray(matches) || !matches.length) {
    setTrackerNotice(app, 'info', 'No matching Hub formulas found');
    return null;
  }

  let selected = null;
  if (matches.length === 1) {
    selected = matches[0];
  } else {
    const choice = window.prompt(
      'Choose formula number:\n' +
        matches
          .slice(0, 9)
          .map(
            (item, index) =>
              `${String(index + 1)}. ${String(item.title || item.slug || item.id || '')}`,
          )
          .join('\n'),
      '1',
    );
    if (choice == null) return null;
    const index = parseInt(choice, 10);
    if (Number.isNaN(index) || index < 1 || index > Math.min(matches.length, 9)) {
      setTrackerNotice(app, 'error', 'Invalid formula selection');
      return null;
    }
    selected = matches[index - 1];
  }
  if (!selected) return null;

  const preview = await rpc('hub.importMarketplaceVirtualFormula', {
    solution: {
      id: String(selected.id || ''),
      slug: String(selected.slug || ''),
      title: String(selected.title || ''),
    },
  });
  const requirements =
    preview && preview.requirements && typeof preview.requirements === 'object'
      ? preview.requirements
      : {};
  const bindingRequirements = Array.isArray(requirements.bindingRequirements)
    ? requirements.bindingRequirements
    : [];
  const configurableCells = Array.isArray(requirements.configurableCells)
    ? requirements.configurableCells
    : [];
  const requiredConfigCount = configurableCells.filter(
    (item) =>
      item &&
      item.required === true &&
      !Object.prototype.hasOwnProperty.call(item, 'defaultValue'),
  ).length;

  if (!bindingRequirements.length && requiredConfigCount === 0) {
    const installed = await rpc('hub.importMarketplaceVirtualFormula', {
      solution: {
        id: String(selected.id || ''),
        slug: String(selected.slug || ''),
        title: String(selected.title || ''),
      },
      ownerId: 'local-runtime',
      bindingEntries: [],
      configurableCellOverrides: [],
    });
    setTrackerNotice(
      app,
      'success',
      'Installed Hub formula: ' +
        String(
          installed &&
            installed.definition &&
            installed.definition.definition &&
            installed.definition.definition.name
            ? installed.definition.definition.name
            : selected.title || selected.slug || selected.id || 'formula',
        ) +
        (() => {
          const activated = Array.isArray(
            installed &&
              installed.channelSetup &&
              installed.channelSetup.activatedChannels,
          )
            ? installed.channelSetup.activatedChannels.length
            : 0;
          return activated ? ` | activated channel packages: ${String(activated)}` : '';
        })(),
    );
    if (typeof app.refreshFormulaTrackerPanel === 'function') {
      app.refreshFormulaTrackerPanel();
    }
    if (typeof app.refreshInstalledFormulaAutocompleteItems === 'function') {
      app.refreshInstalledFormulaAutocompleteItems();
    }
    return installed;
  }

  setTrackerNotice(
    app,
    'info',
    `Imported formula definition. Installation still needs ${String(
      bindingRequirements.length,
    )} binding(s) and ${String(requiredConfigCount)} required configurable value(s).` +
      (() => {
        const activated = Array.isArray(
          preview &&
            preview.channelSetup &&
            preview.channelSetup.activatedChannels,
        )
          ? preview.channelSetup.activatedChannels.length
          : 0;
        return activated ? ` Activated channel packages: ${String(activated)}.` : '';
      })(),
  );
  return preview;
}

export function WorkbookFormulaTrackerPanel({ workbookUiState, appRef }) {
  const auth = useAuth();
  const [publishDialogState, setPublishDialogState] = useState(null);
  const [isDialogSubmitting, setIsDialogSubmitting] = useState(false);
  const trackerUi =
    workbookUiState && workbookUiState.formulaTrackerUi
      ? workbookUiState.formulaTrackerUi
      : null;
  const entries =
    trackerUi && Array.isArray(trackerUi.entries) ? trackerUi.entries : [];
  const isOpen = trackerUi ? trackerUi.open === true : false;
  const activeSheetId = trackerUi ? String(trackerUi.activeSheetId || '') : '';
  const activeCellId = trackerUi ? String(trackerUi.activeCellId || '') : '';
  const withAssistantOffset =
    trackerUi ? trackerUi.withAssistantOffset === true : false;
  const notice =
    trackerUi && trackerUi.notice && typeof trackerUi.notice === 'object'
      ? trackerUi.notice
      : null;
  const canPublishCurrentSessionToHub = canPublishToHub(auth);
  const hubPublishBlockedReason = getHubPublishBlockedReason(auth);

  const redirectToHubSignIn = () => {
    notifyAppMessage({
      tone: 'info',
      title: 'Hub sign-in required',
      body: hubPublishBlockedReason,
    });
    if (typeof window !== 'undefined') window.location.assign('/hub');
  };

  const handleClose = () => {
    const app = getAppInstance(appRef);
    if (!app || typeof app.hideFormulaTrackerPanel !== 'function') return;
    app.hideFormulaTrackerPanel();
  };

  const handleSelect = (sheetId, cellId) => {
    const app = getAppInstance(appRef);
    if (!app) return;
    const targetSheetId = String(sheetId || '');
    const targetCellId = String(cellId || '').toUpperCase();
    if (!targetSheetId || !targetCellId) return;
    if (
      targetSheetId !== String(app.activeSheetId || '') &&
      typeof app.switchToSheet === 'function'
    ) {
      app.switchToSheet(targetSheetId);
    }
    window.requestAnimationFrame(() => {
      const input =
        typeof app.getCellInput === 'function'
          ? app.getCellInput(targetCellId)
          : app.inputById
            ? app.inputById[targetCellId]
            : null;
      if (!input) return;
      app.setActiveInput(input);
      if (typeof input.focus === 'function') input.focus();
      if (typeof app.refreshFormulaTrackerPanel === 'function') {
        app.refreshFormulaTrackerPanel();
      }
    });
  };

  const handleImport = async () => {
    const app = getAppInstance(appRef);
    if (!app) return;
    try {
      await importVirtualFormulaFromHub(app);
    } catch (error) {
      reportTrackerError(app, error, 'Failed to import formula from Hub');
    }
  };

  const handleExport = async (event, sheetId, cellId) => {
    event.preventDefault();
    event.stopPropagation();
    const app = getAppInstance(appRef);
    if (!app) return;
    try {
      const preview = await previewRuntimeVirtualFormulaEntry(app, sheetId, cellId);
      const fileDependencies = Array.isArray(preview && preview.fileDependencies)
        ? preview.fileDependencies
        : [];
      if (!fileDependencies.length) {
        await exportRuntimeVirtualFormulaEntry(app, sheetId, cellId);
        return;
      }
      setPublishDialogState({
        mode: 'export',
        sheetId: String(sheetId || ''),
        cellId: String(cellId || '').toUpperCase(),
        fileDependencies,
      });
    } catch (error) {
      reportTrackerError(app, error, 'Failed to prepare formula package export');
    }
  };

  const handlePublish = async (event, sheetId, cellId) => {
    event.preventDefault();
    event.stopPropagation();
    const app = getAppInstance(appRef);
    if (!app) return;
    if (!canPublishCurrentSessionToHub) {
      redirectToHubSignIn();
      return;
    }
    try {
      const preview = await publishRuntimeVirtualFormulaEntry(app, sheetId, cellId);
      const pkg = preview && preview.package ? preview.package : null;
      const manifest =
        pkg && typeof pkg === 'object' && pkg.manifest && typeof pkg.manifest === 'object'
          ? pkg.manifest
          : {};
      const definition =
        pkg && typeof pkg === 'object' && pkg.definition && typeof pkg.definition === 'object'
          ? pkg.definition
          : {};
      setPublishDialogState({
        mode: 'publish',
        sheetId: String(sheetId || ''),
        cellId: String(cellId || '').toUpperCase(),
        initialFormulaName: String(definition.name || '').trim(),
        initialTitle: String(
          manifest.title || manifest.id || cellId || '',
        ).trim(),
        initialDescription: String(
          manifest.description || definition.description || '',
        ).trim(),
        initialTags: Array.isArray(manifest.tags) && manifest.tags.length
          ? manifest.tags
          : ['virtual-formula'],
        initialInputs: Array.isArray(definition.inputs) ? definition.inputs : [],
        initialOutputs: Array.isArray(definition.outputs) ? definition.outputs : [],
        fileDependencies: Array.isArray(preview && preview.fileDependencies)
          ? preview.fileDependencies
          : [],
      });
    } catch (error) {
      reportTrackerError(app, error, 'Failed to prepare formula publish dialog');
    }
  };

  const handlePublishDialogSubmit = async (values) => {
    const app = getAppInstance(appRef);
    if (!app || !publishDialogState) return;
    if (publishDialogState.mode === 'publish' && !canPublishCurrentSessionToHub) {
      redirectToHubSignIn();
      return;
    }
    setIsDialogSubmitting(true);
    try {
      if (publishDialogState.mode === 'export') {
        await rpc(
          'sheets.exportRuntimeVirtualFormulaPackage',
          String(app && app.sheetDocumentId ? app.sheetDocumentId : ''),
          String(publishDialogState.sheetId || ''),
          String(publishDialogState.cellId || '').toUpperCase(),
          {
            fileDependencies: Array.isArray(values && values.fileDependencies)
              ? values.fileDependencies
              : [],
            publishMetadata: {
              formulaName: String((values && values.formulaName) || '').trim().toUpperCase(),
              title: String((values && values.title) || '').trim(),
              description: String((values && values.description) || '').trim(),
              inputs: Array.isArray(values && values.inputs) ? values.inputs : [],
              outputs: Array.isArray(values && values.outputs) ? values.outputs : [],
            },
          },
        ).then(async (pkg) => {
          if (app) {
            app.formulaTrackerLastExportedPackage = pkg;
          }
          if (
            typeof navigator !== 'undefined' &&
            navigator.clipboard &&
            typeof navigator.clipboard.writeText === 'function'
          ) {
            await navigator.clipboard.writeText(JSON.stringify(pkg, null, 2));
          }
        });
        setTrackerNotice(app, 'success', 'Formula package copied to clipboard');
      } else {
        const pkg = await rpc(
          'sheets.exportRuntimeVirtualFormulaPackage',
          String(app && app.sheetDocumentId ? app.sheetDocumentId : ''),
          String(publishDialogState.sheetId || ''),
          String(publishDialogState.cellId || '').toUpperCase(),
          {
            fileDependencies: Array.isArray(values && values.fileDependencies)
              ? values.fileDependencies
              : [],
            publishMetadata: {
              formulaName: String((values && values.formulaName) || '').trim().toUpperCase(),
              title: String((values && values.title) || '').trim(),
              description: String((values && values.description) || '').trim(),
              inputs: Array.isArray(values && values.inputs) ? values.inputs : [],
              outputs: Array.isArray(values && values.outputs) ? values.outputs : [],
            },
          },
        );
        await submitRuntimeVirtualFormulaPublish(app, pkg, values);
      }
      setPublishDialogState(null);
    } catch (error) {
      reportTrackerError(
        app,
        error,
        publishDialogState.mode === 'export'
          ? 'Failed to export formula package'
          : 'Failed to publish formula to Hub',
      );
    } finally {
      setIsDialogSubmitting(false);
    }
  };

  return (
    <>
      <aside
        className={`formula-tracker-panel${
          withAssistantOffset ? ' with-assistant-offset' : ''
        }`}
        hidden={!isOpen}
        style={{ display: isOpen ? 'flex' : 'none' }}
      >
        <div className="formula-tracker-head">
          <div className="formula-tracker-title-wrap">
            <div className="formula-tracker-title">Automation</div>
            <div className="formula-tracker-subtitle">Channels, schedules, and virtual formulas</div>
          </div>
          <button
            type="button"
            className="formula-tracker-close"
            aria-label="Close"
            onClick={handleClose}
          >
            ×
          </button>
        </div>
        <div className="formula-tracker-list">
          <button
            type="button"
            className="formula-tracker-import"
            onClick={handleImport}
          >
            <span className="formula-tracker-import-title">Import formula from Hub</span>
            <span className="formula-tracker-import-subtitle">
              Search published formula packages and install simple ones directly.
            </span>
          </button>
          {notice && String(notice.message || '').trim() ? (
            <div
              className={`formula-tracker-notice is-${String(
                notice.kind || 'info',
              ).toLowerCase()}`}
            >
              {String(notice.message || '').trim()}
            </div>
          ) : null}
          {entries.length ? (
            entries.map((entry) => {
              const isVirtualFormula =
                !!(
                  entry &&
                  entry.virtualFormulaDefinition &&
                  typeof entry.virtualFormulaDefinition === 'object'
                );
              const title = isVirtualFormula
                ? String(
                    entry.virtualFormulaDefinition.name || entry.cellId || '',
                  )
                : `${String(entry.sheetName || '')} · ${String(entry.cellId || '')}`;
              const subtitle = isVirtualFormula
                ? String(
                    entry.virtualFormulaDefinition.description ||
                      `${String(entry.sheetName || '')}!${String(entry.cellId || '')}`,
                  ).trim()
                : String(entry.raw || '').trim() ||
                  `${String(entry.sheetName || '')}!${String(entry.cellId || '')}`;
              return (
                <div
                  key={`${entry.sheetId}:${entry.cellId}`}
                  className={`formula-tracker-item${
                    String(entry.sheetId || '') === activeSheetId &&
                    String(entry.cellId || '').toUpperCase() === activeCellId
                      ? ' active'
                      : ''
                  }`}
                  role="button"
                  tabIndex={0}
                  onClick={() => handleSelect(entry.sheetId, entry.cellId)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      handleSelect(entry.sheetId, entry.cellId);
                    }
                  }}
                >
                  <div className="formula-tracker-item-title">{title}</div>
                  <div className="formula-tracker-item-subtitle">{subtitle}</div>
                  {Array.isArray(entry.tags) && entry.tags.length ? (
                    <div className="formula-tracker-item-tags">
                      {entry.tags.map((tag, index) => (
                        <span
                          key={`${entry.sheetId}:${entry.cellId}:tag:${index}`}
                          className="formula-tracker-tag"
                        >
                          {String(tag || '')}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  {isVirtualFormula ? (
                    <div className="formula-tracker-actions">
                      <button
                        type="button"
                        className="formula-tracker-action"
                        onClick={(event) => handleExport(event, entry.sheetId, entry.cellId)}
                      >
                        Export package
                      </button>
                      <button
                        type="button"
                        className="formula-tracker-action"
                        onClick={(event) => handlePublish(event, entry.sheetId, entry.cellId)}
                      >
                        Publish to Hub
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })
          ) : (
            <div className="formula-tracker-empty">
              No tracked formulas, channels, or schedules.
            </div>
          )}
        </div>
      </aside>
      <VirtualFormulaPublishDialog
        isOpen={!!publishDialogState}
        mode={publishDialogState ? publishDialogState.mode : 'publish'}
        initialFormulaName={publishDialogState ? publishDialogState.initialFormulaName : ''}
        initialTitle={publishDialogState ? publishDialogState.initialTitle : ''}
        initialDescription={
          publishDialogState ? publishDialogState.initialDescription : ''
        }
        initialTags={publishDialogState ? publishDialogState.initialTags : []}
        initialInputs={publishDialogState ? publishDialogState.initialInputs : []}
        initialOutputs={publishDialogState ? publishDialogState.initialOutputs : []}
        initialFileDependencies={
          publishDialogState ? publishDialogState.fileDependencies : []
        }
        submitting={isDialogSubmitting}
        onClose={() => {
          if (!isDialogSubmitting) setPublishDialogState(null);
        }}
        onSubmit={handlePublishDialogSubmit}
      />
    </>
  );
}
