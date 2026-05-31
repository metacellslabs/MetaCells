import { t } from "../../../i18n/index.js";
import { LucideIcon } from '../icons/LucideIcon.jsx';
import { ActionRequestCard } from '../actions/ActionRequestCard.jsx';
import {
  ACTION_REQUEST_STATUSES,
  APPROVAL_SIDEBAR_MODES,
  RUNTIME_STATUS_CODES,
  runtimeStatusText,
} from '../../../../lib/cell-state.js';
import { InteractRequestThread, buildInteractRequestCardSummary, buildInteractRequestSourceLabel, normalizeInteractReviewText } from '../actions/InteractRequestThread.jsx';
export function SheetApprovalsSidebar({
  isOpen,
  mode,
  activeInteractionRequest,
  visibleApprovalRequests,
  isLoadingVisibleApprovalRequests,
  visibleApprovalErrorText,
  busyApprovalRequestId,
  interactionDraft,
  interactionErrorText,
  approvalArchiveHasMore,
  isLoadingMoreApprovalArchive,
  approvalListRef,
  approvalCardRefs,
  setInteractionDraft,
  setActiveInteractionRequestId,
  onSendInteractionMessage,
  onRespondToApprovalRequest,
  onOpenApprovalOrigin,
  onToggleApprovalArchive,
  onLoadMoreApprovalArchive,
  onClose,
  onBackFromInteraction
}) {
  const isArchiveMode = mode === APPROVAL_SIDEBAR_MODES.ARCHIVE;
  const approvalSidebarSubtitle = activeInteractionRequest ? buildInteractRequestSourceLabel(activeInteractionRequest) : isArchiveMode ? visibleApprovalRequests.length ? `${visibleApprovalRequests.length} archived` : 'No archived approvals' : visibleApprovalRequests.length ? `${visibleApprovalRequests.length} to decide` : 'No requests';
  return <>
      <aside className={`sheet-approvals-sidebar${isOpen ? ' is-open' : ''}`} aria-hidden={isOpen ? 'false' : 'true'}>
        <div className="sheet-approvals-sidebar__header">
          <div>
            <h2 className="sheet-approvals-sidebar__title">
              {activeInteractionRequest ? 'Generated result' : 'Requests'}
            </h2>
            <p className="sheet-approvals-sidebar__subtitle">
              {approvalSidebarSubtitle}
            </p>
          </div>
          <div className="sheet-approvals-sidebar__header-actions">
            {activeInteractionRequest ? <button type="button" className="sheet-approvals-sidebar__archive" onClick={onBackFromInteraction}>{t("action.back")}</button> : <button type="button" className="sheet-approvals-sidebar__archive" onClick={onToggleApprovalArchive}>
                {isArchiveMode ? 'Pending' : 'Archive'}
              </button>}
            <button type="button" className="sheet-approvals-sidebar__close" aria-label={t("action.closeApprovals")} onClick={onClose}>
              <LucideIcon size={18}>
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </LucideIcon>
            </button>
          </div>
        </div>
        <div className={`sheet-approvals-sidebar__body${activeInteractionRequest ? ' sheet-approvals-sidebar__body--interact' : ''}`}>
          {visibleApprovalErrorText ? <div className="sheet-approvals-sidebar__error">
              {visibleApprovalErrorText}
            </div> : null}
          {isLoadingVisibleApprovalRequests ? <div className="sheet-approvals-sidebar__empty">{t("state.loading")}</div> : activeInteractionRequest ? <InteractRequestThread request={activeInteractionRequest} draft={interactionDraft} onDraftChange={setInteractionDraft} onSend={() => onSendInteractionMessage(activeInteractionRequest)} onResolve={decision => onRespondToApprovalRequest(activeInteractionRequest, decision)} onOpenOrigin={onOpenApprovalOrigin} busy={busyApprovalRequestId === String(activeInteractionRequest._id || '')} errorText={interactionErrorText} /> : visibleApprovalRequests.length ? <div className="sheet-approvals-sidebar__list" ref={approvalListRef}>
              {visibleApprovalRequests.map(request => <div key={String(request && request._id ? request._id : '')} ref={node => {
            const requestId = String(request && request._id ? request._id : '');
            if (!requestId) return;
            if (node) {
              approvalCardRefs.current[requestId] = node;
              return;
            }
            delete approvalCardRefs.current[requestId];
          }}>
                  {!isArchiveMode && request && request.payload && request.payload.interaction ? (() => {
              const summary = buildInteractRequestCardSummary(request);
              return <button type="button" className={`interact-panel__request-item${summary.thumbnailUrl ? ' has-preview' : ''}`} onClick={() => setActiveInteractionRequestId(String(request && request._id ? request._id : ''))}>
                          {summary.thumbnailUrl ? <div className="interact-panel__request-preview" aria-hidden="true">
                              {summary.thumbnailKind === 'video' ? <video className="interact-panel__request-preview-media" src={summary.thumbnailUrl} muted playsInline preload="metadata" /> : <img className="interact-panel__request-preview-media" src={summary.thumbnailUrl} alt="" />}
                            </div> : null}
                          <div className="interact-panel__request-main">
                            <div className="interact-panel__request-top">
                              <div className="interact-panel__request-title">
                                {summary.title || 'Generated result'}
                              </div>
                              {summary.kindLabel ? <span className="interact-panel__request-kind">
                                  {summary.kindLabel}
                                </span> : null}
                            </div>
                            <div className="interact-panel__request-headline">
                              {summary.headline ||
                                runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT)}
                            </div>
                            {summary.detail ? <div className="interact-panel__request-detail">
                                {summary.detail}
                              </div> : null}
                          </div>
                        </button>;
            })() : <ActionRequestCard request={request} busy={busyApprovalRequestId === String(request._id || '')} onRespond={onRespondToApprovalRequest} onOpenOrigin={onOpenApprovalOrigin} showRespondActions={!isArchiveMode || request.status === ACTION_REQUEST_STATUSES.CANCELLED} showCancelAction={!isArchiveMode} />}
                </div>)}
              {isArchiveMode && approvalArchiveHasMore ? <button type="button" className="sheet-approvals-sidebar__load-more" onClick={onLoadMoreApprovalArchive} disabled={isLoadingMoreApprovalArchive}>
                  {isLoadingMoreApprovalArchive ? 'Loading...' : 'Load more'}
                </button> : null}
            </div> : <div className="sheet-approvals-sidebar__empty">
              {isArchiveMode ? 'No archived approvals.' : 'No requests.'}
            </div>}
        </div>
      </aside>
      {isOpen ? <button type="button" className="sheet-approvals-sidebar__backdrop" aria-label={t("action.closeApprovals")} onClick={onClose}></button> : null}
    </>;
}
