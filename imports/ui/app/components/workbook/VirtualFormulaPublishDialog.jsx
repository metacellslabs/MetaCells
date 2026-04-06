import { useEffect, useState } from 'react';

export function VirtualFormulaPublishDialog({
  isOpen,
  mode = 'publish',
  initialTitle,
  initialDescription,
  initialTags,
  initialFileDependencies,
  submitting,
  onClose,
  onSubmit,
}) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [fileModes, setFileModes] = useState({});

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
    setTitle(String(initialTitle || '').trim());
    setDescription(String(initialDescription || '').trim());
    setTagsText(Array.isArray(initialTags) ? initialTags.join(', ') : '');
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
  }, [initialDescription, initialFileDependencies, initialTags, initialTitle, isOpen]);

  if (!isOpen) return null;

  const handleSubmit = async (event) => {
    event.preventDefault();
    await onSubmit({
      title: String(title || '').trim(),
      description: String(description || '').trim(),
      tags: String(tagsText || '')
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
      fileDependencies: Object.keys(fileModes).map((id) => ({
        id,
        mode: fileModes[id] === 'install' ? 'install' : 'bundle',
      })),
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
            <>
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
            </>
          ) : null}

          {Array.isArray(initialFileDependencies) && initialFileDependencies.length ? (
            <div className="workbook-publish-field">
              <span>Connected Files</span>
              <div className="virtual-formula-file-list">
                {initialFileDependencies.map((item) => {
                  const id = String(item && item.id ? item.id : '').trim();
                  if (!id) return null;
                  const modeValue = fileModes[id] === 'install' ? 'install' : 'bundle';
                  return (
                    <div key={id} className="virtual-formula-file-card">
                      <div className="virtual-formula-file-head">
                        <strong>{String(item.name || item.cellId || 'File').trim()}</strong>
                        <span>{String(item.description || '').trim()}</span>
                      </div>
                      {String(item.mimeType || '').trim() ? (
                        <div className="virtual-formula-file-meta">{String(item.mimeType || '').trim()}</div>
                      ) : null}
                      <div className="virtual-formula-file-modes">
                        <label className="virtual-formula-file-mode">
                          <input
                            type="radio"
                            name={`file-mode-${id}`}
                            checked={modeValue === 'bundle'}
                            onChange={() =>
                              setFileModes((current) => ({ ...current, [id]: 'bundle' }))
                            }
                          />
                          <span>Bundle with package</span>
                        </label>
                        <label className="virtual-formula-file-mode">
                          <input
                            type="radio"
                            name={`file-mode-${id}`}
                            checked={modeValue === 'install'}
                            onChange={() =>
                              setFileModes((current) => ({ ...current, [id]: 'install' }))
                            }
                          />
                          <span>Ask on install</span>
                        </label>
                      </div>
                    </div>
                  );
                })}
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
                : 'Publishing...'
              : mode === 'export'
                ? 'Copy package'
                : 'Publish'}
          </button>
        </div>
      </form>
    </div>
  );
}
