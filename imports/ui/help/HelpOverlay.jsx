import { t } from "../i18n/index.js";
import { useEffect, useMemo, useState } from 'react';
import { buildHelpSections } from './helpContent.js';
function renderHelpItem(text) {
  const lines = String(text || '').split('\n');
  return lines.map((line, lineIndex) => {
    const parts = line.split(/(`[^`]+`)/g).filter(Boolean);
    return <span key={`${line}-${lineIndex}`} className="help-line">
        {parts.map((part, index) => {
        if (part.charAt(0) === '`' && part.charAt(part.length - 1) === '`') {
          return <strong key={`${part}-${index}`}>{part.slice(1, -1)}</strong>;
        }
        return <span key={`${part}-${index}`}>{part}</span>;
      })}
      </span>;
  });
}
export function HelpOverlay({
  isOpen,
  onClose
}) {
  const [query, setQuery] = useState('');
  const [activeSectionTitle, setActiveSectionTitle] = useState('');
  const helpSections = useMemo(() => buildHelpSections(), []);
  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = event => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);
  useEffect(() => {
    if (!isOpen) {
      setQuery('');
      setActiveSectionTitle('');
    }
  }, [isOpen]);
  const filteredSections = useMemo(() => {
    const normalizedQuery = String(query || '').trim().toLowerCase();
    if (!normalizedQuery) return helpSections;
    return helpSections.map(section => {
      const titleMatches = section.title.toLowerCase().includes(normalizedQuery);
      const items = titleMatches ? section.items : section.items.filter(item => String(item).toLowerCase().includes(normalizedQuery));
      return {
        ...section,
        items
      };
    }).filter(section => section.items.length > 0);
  }, [helpSections, query]);
  useEffect(() => {
    if (!filteredSections.length) {
      setActiveSectionTitle('');
      return;
    }
    const hasActive = filteredSections.some(section => section.title === activeSectionTitle);
    if (!hasActive) {
      setActiveSectionTitle(filteredSections[0].title);
    }
  }, [filteredSections, activeSectionTitle]);
  const activeSection = filteredSections.find(section => section.title === activeSectionTitle) || null;
  if (!isOpen) return null;
  return <div className="help-overlay" onClick={onClose}>
      <div className="help-modal" onClick={event => event.stopPropagation()}>
        <div className="help-modal-head">
          <div>
            <h2>{t("help.help")}</h2>
            <p>{t("help.commandsShortcutsFormulasMediaReportPatterns")}</p>
          </div>
          <button type="button" className="help-close" onClick={onClose} aria-label={t("help.closeHelp")}>{t("action.closeSymbol")}</button>
        </div>
        <div className="help-search-row">
          <input className="help-search-input" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={t("help.searchFormulasMentionsReportsFiles")} />
        </div>
        <div className="help-layout">
          {filteredSections.length ? <>
              <aside className="help-sidebar" aria-label={t("help.helpSections")}>
                <div className="help-tabs">
                  {filteredSections.map(section => <button key={section.title} type="button" className={`help-tab${section.title === activeSectionTitle ? ' active' : ''}`} onClick={() => setActiveSectionTitle(section.title)}>
                      {section.title}
                    </button>)}
                </div>
              </aside>
              {activeSection ? <section className={`help-card help-panel help-card-${activeSection.title.toLowerCase().replace(/\s+/g, '-')}`}>
                  <h3>{activeSection.title}</h3>
                  <ul>
                    {activeSection.items.map(item => <li key={item}>{renderHelpItem(item)}</li>)}
                  </ul>
                </section> : null}
            </> : <section className="help-card help-card-empty help-panel">
              <h3>{t("help.noMatches")}</h3>
              <p>{t("help.tryBroaderSearchLike")}<strong>{t("help.file")}</strong>{t("punct.comma")}{' '}
                <strong>{t("help.report")}</strong>{t("punct.comma")}<strong>{t("help.update")}</strong>{t("help.or")}{' '}
                <strong>{t("help.idea")}</strong>{t("punct.period")}</p>
            </section>}
        </div>
      </div>
    </div>;
}
