import { t } from "../i18n/index.js";
import { buildFormulaHelpSection } from '../../engine/formulas/index.js';
export function buildHelpSections() {
  return [{
    title: t("help.shortcuts"),
    items: [t("help.enterCommitsEditMovesDownShift"), t("help.tabCommitsEditMovesRightShift"), t("help.f2StartsEditingActiveCellCtrl"), t("help.escCancelsEditClosesTransientOverlays"), t("help.altOptionEnterInsertsLineBreak"), t("help.cmdCtrlCCopiesActiveCell"), t("help.cmdCtrlXCutSelection"), t("help.cmdCtrlVPastesClipboardText"), t("help.deleteBackspaceClearsSelectedCells"), t("help.cmdCtrlZUndoCommittedWorkbook"), t("help.cmdCtrlShiftZCtrlY"), t("help.cmdCtrlCtrlBackquoteTogglesBetween"), t("help.cmdCtrlKRunsActiveManual"), t("help.cmdCtrl1SetsActiveCell"), t("help.cmdCtrl2SetsActiveCell"), t("help.cmdCtrl3SetsActiveCell"), t("help.cmdCtrl4SetsActiveCell"), t("help.cmdCtrl5OpensFileSelection"), t("help.cmdCtrlBTogglesBoldSelected"), t("help.cmdCtrl7TogglesTrimmedDisplay"), t("help.cmdCtrl8RerunsSelectedAI"), t("help.cmdCtrlSelectsRegionThenFull"), t("help.shiftSpaceSelectsActiveRowCmd"), t("help.homeEndMoveStartEndCurrent"), t("help.arrowKeysMoveActiveCellShift"), t("help.cmdCtrlArrowJumpsNextFilled"), t("help.cmdCtrlDFillsSelectedCells"), t("help.reportViewSupportsInputCellFile")]
  }, {
    title: t("help.cellTypes"),
    items: [t("help.formulaCalculations"), t("help.promptModeNoneKeepsCellRegular"), t("help.promptModeValueReturnsOneGenerated"), t("help.promptModeListReturnsGeneratedItems"), t("help.promptModeTableReturnsGeneratedRows"), t("help.waitingMeansCellQueuedWaitingAI"), t("help.askingMeansCellActivelySendingProcessing"), t("help.fileCellStoresUploadedFileShows")]
  }, {
    title: t("help.aIWorkflows"),
    items: [t("help.pERSONDescriptionMaterialsCreatesReusableAssistant"), t("help.bRAINSTORMGoalMaterialsParticipantsConfigRuns"), t("help.bRAINSTORMGoalParticipantsConfigAcceptedYou"), t("help.bRAINSTORMMaterialsParticipantsComeRangesNamed"), t("help.viewSessionBRAINSTORMCellOpensLatest"), t("help.liveBRAINSTORMProgressAppearsAIAssistant"), t("help.brainstormTranscriptArtifact"), t("help.promptModeAICellsStillBest")]
  }, {
    title: t("nav.media"),
    items: [t("help.fileCellHintReportViewCreates"), t("help.fileCellMediaStoredAttachmentImages"), t("help.imageAttachmentCellsRecognizedMediaType"), t("help.videoAttachmentCellsRecognizedMediaType"), t("help.vIDEOPromptDurationSecondsAcceptedYouDo"), t("help.documentAttachmentCellsUseExtractedText"), t("help.xLSReportXlsxA1D12Creates"), t("help.xLSWritesEachContentArgumentA1"), t("help.mediaCellFormulaResolvesAccordingFormulaRegular"), t("help.imageCellInsideAIPromptPassedImage"), t("help.fileCellInsideAIPromptPassedAttached"), t("help.mediaCellHiddenAIContextTreatedText"), t("help.mediaCellSendsRawAttachmentSourceMetadata"), t("help.a1B5RegionMentionsSerializeValues"), t("help.visionModelRequiredMeansImageMentions"), t("help.localHostedArtifactsReadServerSide")]
  }, {
    title: t("help.commands"),
    items: [t("help.recalcConditionCellRefForcesTargetCell"), t("help.updateCellRefNewValueChangesAnotherCell"), t("help.appendCellRefTextAppendsTextEnd"), t("help.vECSEARCHRegionValueReturnsClosestSemantic"), t("help.veclookupsRanksRows")]
  }, {
    title: t("nav.billing"),
    items: [t("help.billingShowsPrepaidBalanceTopUp"), t("help.topUpOpensStripeCheckoutAdd"), t("help.balanceLowWorkbookCellAssistantMessage"), t("help.autoTopUpEnabledBillingSettings"), t("help.usageListsPerCallAIProvider"), t("help.bYOLocalProvidersMayOutsideManaged")]
  }, buildFormulaHelpSection(), {
    title: t("help.mentioning"),
    items: [t("help.a1Sheet1A1A1B5"), t("help.sheet1A1Sheet1A1"), t("help.a1Sheet1A1A1B5SheetAlt"), t("help.a110ExpandsA1A10Row"), t("help.ideaInsertsValueNamedCellIdea"), t("help.ideaInsertsNamedCellHiddenAI"), t("help.a1Sheet1A1IdeaInsert"), t("help.a1Sheet1A1AddHidden"), t("help.ideaCreatesInternalReportLinkNamed"), t("help.sheet1A1AndSheet1A1Alt"), t("help.fileCellInsertsExtractedFileContentReferenced"), t("help.imageCellAIPromptsAttachesImageItself"), t("help.inputCellPlaceholderRendersReportText"), t("help.fileCellHintRendersReportFile")]
  }];
}
export const HELP_SECTIONS = buildHelpSections();
