import {
  applyFormulaAutocompleteSelection as applyFormulaAutocompleteSelectionRuntime,
  getFormulaAutocompleteContext as getFormulaAutocompleteContextRuntime,
  getFormulaAutocompleteItemByName as getFormulaAutocompleteItemByNameRuntime,
  getFormulaAutocompleteItems as getFormulaAutocompleteItemsRuntime,
  handleFormulaAutocompleteKeydown as handleFormulaAutocompleteKeydownRuntime,
  hideFormulaAutocomplete as hideFormulaAutocompleteRuntime,
  hideFormulaAutocompleteSoon as hideFormulaAutocompleteSoonRuntime,
  positionFormulaAutocomplete as positionFormulaAutocompleteRuntime,
  refreshInstalledFormulaAutocompleteItems as refreshInstalledFormulaAutocompleteItemsRuntime,
  renderFormulaAutocompleteList as renderFormulaAutocompleteListRuntime,
  setupFormulaAutocomplete as setupFormulaAutocompleteRuntime,
  updateFormulaAutocomplete as updateFormulaAutocompleteRuntime,
} from './formula-autocomplete-runtime.js';

export function installFormulaAutocompleteMethods(SpreadsheetApp) {
  SpreadsheetApp.prototype.setupFormulaAutocomplete = function () {
    setupFormulaAutocompleteRuntime(this);
  };

  SpreadsheetApp.prototype.hideFormulaAutocompleteSoon = function () {
    hideFormulaAutocompleteSoonRuntime(this);
  };

  SpreadsheetApp.prototype.hideFormulaAutocomplete = function () {
    hideFormulaAutocompleteRuntime(this);
  };

  SpreadsheetApp.prototype.updateFormulaAutocomplete = function (input) {
    updateFormulaAutocompleteRuntime(this, input);
  };

  SpreadsheetApp.prototype.getFormulaAutocompleteContext = function (input) {
    return getFormulaAutocompleteContextRuntime(this, input);
  };

  SpreadsheetApp.prototype.getFormulaAutocompleteItems = function (query) {
    return getFormulaAutocompleteItemsRuntime(this, query);
  };

  SpreadsheetApp.prototype.getFormulaAutocompleteItemByName = function (name) {
    return getFormulaAutocompleteItemByNameRuntime(this, name);
  };

  SpreadsheetApp.prototype.refreshInstalledFormulaAutocompleteItems = function () {
    return refreshInstalledFormulaAutocompleteItemsRuntime(this);
  };

  SpreadsheetApp.prototype.renderFormulaAutocompleteList = function () {
    renderFormulaAutocompleteListRuntime(this);
  };

  SpreadsheetApp.prototype.positionFormulaAutocomplete = function (input) {
    positionFormulaAutocompleteRuntime(this, input);
  };

  SpreadsheetApp.prototype.handleFormulaAutocompleteKeydown = function (e, input) {
    return handleFormulaAutocompleteKeydownRuntime(this, e, input);
  };

  SpreadsheetApp.prototype.applyFormulaAutocompleteSelection = function (
    index,
    input,
  ) {
    applyFormulaAutocompleteSelectionRuntime(this, index, input);
  };
}
