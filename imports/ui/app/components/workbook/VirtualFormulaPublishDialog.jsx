import { useEffect, useState } from 'react';

export function VirtualFormulaPublishDialog({
  isOpen,
  mode = 'publish',
  initialFormulaName,
  initialTitle,
  initialDescription,
  initialTags,
  initialInputs,
  initialOutputs,
  initialFileDependencies,
  submitting,
  onClose,
  onSubmit,
}) {
  const [formulaName, setFormulaName] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [inputs, setInputs] = useState([]);
  const [outputs, setOutputs] = useState([]);
  const [fileEntries, setFileEntries] = useState([]);
  const [fileModes, setFileModes] = useState({});
  const [forMeOnly, setForMeOnly] = useState(true);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose, submitting]);

  useEffect(() => {
    if (!isOpen) return;
    setFormulaName(String(initialFormulaName || '').trim());
    setTitle(String(initialTitle || '').trim());
    setDescription(String(initialDescription || '').trim());
    setTagsText(Array.isArray(initialTags) ? initialTags.join(', ') : '');
    setForMeOnly(true);
    setInputs(
      (Array.isArray(initialInputs) ? initialInputs : []).map((item, index) => ({
        id: String(item && item.id ? item.id : `input-${index + 1}`).trim(),
        name: String(item && item.name ? item.name : '').trim(),
        description: String(item && item.description ? item.description : '').trim(),
      })),
    );
    setOutputs(
      (Array.isArray(initialOutputs) ? initialOutputs : []).map((item, index) => ({
        id: String(item && item.id ? item.id : `output-${index + 1}`).trim(),
        name: String(item && item.name ? item.name : '').trim(),
        description: String(item && item.description ? item.description : '').trim(),
        type: String(item && item.type ? item.type : '').trim(),
      })),
    );
    setFileEntries(
      (Array.isArray(initialFileDependencies) ? initialFileDependencies : []).map((item, index) => ({
        id: String(item && item.id ? item.id : `file-${index + 1}`).trim(),
        name: String(item && item.name ? item.name : '').trim(),
        description: String(item && item.description ? item.description : '').trim(),
        mimeType: String(item && item.mimeType ? item.mimeType : '').trim(),
        cellId: String(item && item.cellId ? item.cellId : '').trim(),
      })),
    );
    const nextModes = {};
    (Array.isArray(initialFileDependencies) ? initialFileDependencies : []).forEach((item) => {
      const id = String(item && item.id ? item.id : '').trim();
      if (!id) return;
      nextModes[id] =
        String(item && item.defaultMode ? item.defaultMode : '').trim().toLowerCase() === 'install'
          ? 'install'
          : 'bundle';
    });
    setFileModes(nextModes);
  }, [
    initialDescription,
    initialFileDependencies,
    initialFormulaName,
    initialInputs,
    initialOutputs,
    initialTags,
    initialTitle,
    isOpen,
  ]);

  if (!isOpen) return null;

  const totalInputCount = inputs.length + fileEntries.length;

  const handleSubmit = async (event) => {
    event.preventDefault();
    await onSubmit({
      formulaName: String(formulaName || '').trim().toUpperCase(),
      title: String(title || '').trim(),
      description: String(description || '').trim(),
      tags: String(tagsText || '')
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
      inputs: inputs.map((item, index) => ({
        id: String(item && item.id ? item.id : `input-${index + 1}`).trim(),
        name: String(item && item.name ? item.name : '').trim(),
        description: String(item && item.description ? item.description : '').trim(),
      })),
      outputs: outputs.map((item, index) => ({
        id: String(item && item.id ? item.id : `output-${index + 1}`).trim(),
        name: String(item && item.name ? item.name : '').trim(),
        description: String(item && item.description ? item.description : '').trim(),
        type: String(item && item.type ? item.type : '').trim(),
      })),
      fileDependencies: fileEntries.map((item) => ({
        id: item.id,
        name: String(item.name || '').trim(),
        description: String(item.description || '').trim(),
        mode: fileModes[item.id] === 'install' ? 'install' : 'bundle',
      })),
      forMeOnly,
      visibility: forMeOnly ? 'private' : 'public',
    });
  };

  return (
    <div
      className="app-dialog-overlay"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <form
        className="app-dialog-modal workbook-publish-dialog"
        onClick={(event) => event.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="app-dialog-header">
          <h2 className="app-dialog-title">
            {mode === 'export' ? 'Export Formula Package' : 'Publish Formula to Hub'}
          </h2>
          <p className="app-dialog-description">
            {mode === 'export'
              ? 'Choose how connected files should travel with this formula package.'
              : 'Submit this virtual formula as a Hub package with clear metadata and explicit file handling.'}
          </p>
        </div>

        <div className="app-dialog-body">
          {mode === 'publish' ? (
            <div className="virtual-formula-publish-layout">
              <div className="virtual-formula-publish-column">
                <label className="workbook-publish-visibility">
                  <input
                    type="checkbox"
                    checked={forMeOnly}
                    onChange={(event) => setForMeOnly(event.target.checked)}
                  />
                  <span>
                    <strong>For me only</strong>
                    <small>Save this formula as a private Hub draft instead of submitting it to the public marketplace.</small>
                  </span>
                </label>

                <label className="workbook-publish-field">
                  <span>Formula Name</span>
                  <input
                    className="app-dialog-input"
                    type="text"
                    value={formulaName}
                    onChange={(event) => setFormulaName(event.target.value)}
                    placeholder="PRICES"
                    minLength={2}
                    required
                  />
                </label>

                <div className="workbook-publish-field">
                  <span>Inputs</span>
                  <div className="virtual-formula-schema-list">
                    {inputs.map((item, index) => (
                      <div key={item.id || `input-${index + 1}`} className="virtual-formula-schema-card">
                        <div className="virtual-formula-schema-index">{index + 1}</div>
                        <div className="virtual-formula-schema-fields">
                          <input
                            className="app-dialog-input"
                            type="text"
                            value={item.name}
                            onChange={(event) =>
                              setInputs((current) =>
                                current.map((entry, entryIndex) =>
                                  entryIndex === index
                                    ? { ...entry, name: event.target.value }
                                    : entry,
                                ),
                              )
                            }
                            placeholder={item.id || `Input ${index + 1}`}
                          />
                          <textarea
                            className="app-dialog-input virtual-formula-schema-textarea"
                            value={item.description}
                            onChange={(event) =>
                              setInputs((current) =>
                                current.map((entry, entryIndex) =>
                                  entryIndex === index
                                    ? { ...entry, description: event.target.value }
                                    : entry,
                                ),
                              )
                            }
                            placeholder="Hint shown in publish and mobile run UI"
                          />
                        </div>
                      </div>
                    ))}
                    {fileEntries.map((item, index) => {
                      const modeValue = fileModes[item.id] === 'install' ? 'install' : 'bundle';
                      const displayIndex = inputs.length + index + 1;
                      return (
                        <div
                          key={item.id || `file-${index + 1}`}
                          className="virtual-formula-schema-card virtual-formula-schema-card-file"
                        >
                          <div className="virtual-formula-schema-index">{displayIndex}</div>
                          <div className="virtual-formula-schema-fields">
                            <div className="virtual-formula-schema-meta">
                              <span className="virtual-formula-schema-kind">File Input</span>
                              {String(item.cellId || '').trim() ? (
                                <span className="virtual-formula-schema-cell">
                                  {String(item.cellId || '').trim()}
                                </span>
                              ) : null}
                              {String(item.mimeType || '').trim() ? (
                                <span className="virtual-formula-schema-mime">
                                  {String(item.mimeType || '').trim()}
                                </span>
                              ) : null}
                            </div>
                            <input
                              className="app-dialog-input"
                              type="text"
                              value={item.name}
                              onChange={(event) =>
                                setFileEntries((current) =>
                                  current.map((entry, entryIndex) =>
                                    entryIndex === index
                                      ? { ...entry, name: event.target.value }
                                      : entry,
                                  ),
                                )
                              }
                              placeholder={item.cellId || `File input ${displayIndex}`}
                            />
                            <textarea
                              className="app-dialog-input virtual-formula-schema-textarea"
                              value={item.description}
                              onChange={(event) =>
                                setFileEntries((current) =>
                                  current.map((entry, entryIndex) =>
                                    entryIndex === index
                                      ? { ...entry, description: event.target.value }
                                      : entry,
                                  ),
                                )
                              }
                              placeholder="Hint shown in install and mobile run UI"
                            />
                            <div className="virtual-formula-file-modes">
                              <label className="virtual-formula-file-mode">
                                <input
                                  type="radio"
                                  name={`file-mode-${item.id}`}
                                  checked={modeValue === 'bundle'}
                                  onChange={() =>
                                    setFileModes((current) => ({ ...current, [item.id]: 'bundle' }))
                                  }
                                />
                                <span>Bundle with package</span>
                              </label>
                              <label className="virtual-formula-file-mode">
                                <input
                                  type="radio"
                                  name={`file-mode-${item.id}`}
                                  checked={modeValue === 'install'}
                                  onChange={() =>
                                    setFileModes((current) => ({ ...current, [item.id]: 'install' }))
                                  }
                                />
                                <span>Ask on install</span>
                              </label>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                    {!totalInputCount ? (
                      <div className="virtual-formula-empty-note">No inputs detected.</div>
                    ) : null}
                  </div>
                </div>

                <div className="workbook-publish-field">
                  <span>Outputs</span>
                  <div className="virtual-formula-schema-list">
                    {outputs.map((item, index) => (
                      <div key={item.id || `output-${index + 1}`} className="virtual-formula-schema-card">
                        <div className="virtual-formula-schema-index">{index + 1}</div>
                        <div className="virtual-formula-schema-fields">
                          <input
                            className="app-dialog-input"
                            type="text"
                            value={item.name}
                            onChange={(event) =>
                              setOutputs((current) =>
                                current.map((entry, entryIndex) =>
                                  entryIndex === index
                                    ? { ...entry, name: event.target.value }
                                    : entry,
                                ),
                              )
                            }
                            placeholder={item.id || `Output ${index + 1}`}
                          />
                          <textarea
                            className="app-dialog-input virtual-formula-schema-textarea"
                            value={item.description}
                            onChange={(event) =>
                              setOutputs((current) =>
                                current.map((entry, entryIndex) =>
                                  entryIndex === index
                                    ? { ...entry, description: event.target.value }
                                    : entry,
                                ),
                              )
                            }
                            placeholder="What will appear in results"
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="virtual-formula-publish-column">
                <label className="workbook-publish-field">
                  <span>Title</span>
                  <input
                    className="app-dialog-input"
                    type="text"
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder="Formula title"
                    minLength={3}
                    required
                  />
                </label>

                <label className="workbook-publish-field">
                  <span>Description</span>
                  <textarea
                    className="app-dialog-input workbook-publish-textarea"
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    placeholder="What this formula does, what it expects, and what the reviewer should know."
                    minLength={20}
                    required
                  />
                </label>

                <label className="workbook-publish-field">
                  <span>Tags</span>
                  <input
                    className="app-dialog-input"
                    type="text"
                    value={tagsText}
                    onChange={(event) => setTagsText(event.target.value)}
                    placeholder="virtual-formula, translation, automation"
                  />
                </label>
              </div>
            </div>
          ) : null}

        </div>

        <div className="app-dialog-actions">
          <button
            type="button"
            className="app-dialog-button"
            onClick={onClose}
            disabled={submitting}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="app-dialog-button app-dialog-button-primary"
            disabled={submitting}
          >
            {submitting
              ? mode === 'export'
                ? 'Exporting...'
                : 'Saving...'
              : mode === 'export'
                ? 'Copy package'
                : forMeOnly
                  ? 'Save for me'
                  : 'Publish'}
          </button>
        </div>
      </form>
    </div>
  );
}
