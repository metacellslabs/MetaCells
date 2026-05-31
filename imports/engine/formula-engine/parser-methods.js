import {
  CELL_REFERENCE_SOURCE,
  normalizeCellReference,
} from '../../lib/cell-reference.js';
import { getRegisteredChannelFormulaDefinitions } from '../../api/channels/extensions/formulas.js';

var SHEET_CELL_REFERENCE_PATTERN = new RegExp(
  `^(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE})$`,
);
var SHEET_REGION_REFERENCE_PATTERN = new RegExp(
  `(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE}):(${CELL_REFERENCE_SOURCE})`,
  'g',
);
var LOCAL_REGION_REFERENCE_PATTERN = new RegExp(
  `(${CELL_REFERENCE_SOURCE}):(${CELL_REFERENCE_SOURCE})`,
  'g',
);
var RAW_SHEET_REGION_MENTION_PATTERN = new RegExp(
  `_@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE}):@?(${CELL_REFERENCE_SOURCE})`,
  'g',
);
var SHEET_REGION_MENTION_PATTERN = new RegExp(
  `@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE}):@?(${CELL_REFERENCE_SOURCE})`,
  'g',
);
var RAW_LOCAL_REGION_MENTION_PATTERN = new RegExp(
  `_@(${CELL_REFERENCE_SOURCE}):@?(${CELL_REFERENCE_SOURCE})`,
  'g',
);
var LOCAL_REGION_MENTION_PATTERN = new RegExp(
  `@(${CELL_REFERENCE_SOURCE}):@?(${CELL_REFERENCE_SOURCE})`,
  'g',
);
var SHEET_REFERENCE_PATTERN = new RegExp(
  `(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE})`,
  'g',
);
var RAW_SHEET_MENTION_PATTERN = new RegExp(
  `_@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE})`,
  'g',
);
var SHEET_MENTION_PATTERN = new RegExp(
  `@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE})`,
  'g',
);
var PLAIN_MENTION_PATTERN = new RegExp(
  `(_)?@(${CELL_REFERENCE_SOURCE})|(_)?@([A-Za-z_][A-Za-z0-9_]*)`,
  'g',
);
var STRING_MENTION_PATTERN = new RegExp(
  `(_)?@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE})|(_)?@(${CELL_REFERENCE_SOURCE})|(_)?@([A-Za-z_][A-Za-z0-9_]*)`,
  'g',
);
var QUOTED_LOCAL_CELL_REFERENCE_PATTERN = new RegExp(
  `^["'](${CELL_REFERENCE_SOURCE})["']$`,
);
var LOCAL_CELL_REFERENCE_PATTERN = new RegExp(`^(${CELL_REFERENCE_SOURCE})$`);
var CHANNEL_FORMULA_NAMES = new Set(
  getRegisteredChannelFormulaDefinitions().map((definition) =>
    String(definition && definition.name ? definition.name : '').trim().toUpperCase(),
  ),
);
var SET_NAME_SHEET_REGION_TARGET_PATTERN = new RegExp(
  `^@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE}):(${CELL_REFERENCE_SOURCE})$`,
);
var SET_NAME_LOCAL_REGION_TARGET_PATTERN = new RegExp(
  `^@(${CELL_REFERENCE_SOURCE}):(${CELL_REFERENCE_SOURCE})$`,
);
var SET_NAME_SHEET_CELL_TARGET_PATTERN = new RegExp(
  `^@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE})$`,
);
var SET_NAME_LOCAL_CELL_TARGET_PATTERN = new RegExp(
  `^@(${CELL_REFERENCE_SOURCE})$`,
);
var XLS_SHEET_SINGLE_MENTION_PATTERN = new RegExp(
  `(^|[^_@])@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE})(?!\\s*:)`,
  'g',
);
var XLS_LOCAL_SINGLE_MENTION_PATTERN = new RegExp(
  `(^|[^_@])@(${CELL_REFERENCE_SOURCE})(?!\\s*:)`,
  'g',
);

// Description: parser methods extracted from FormulaEngine for smaller logical modules.
export const parserMethods = {
  buildConfirmMediaRawArgument(argumentText) {
    var source = String(argumentText == null ? '' : argumentText).trim();
    if (!source) return '""';
    if (source.indexOf('_@') === 0) return source;
    if (source.charAt(0) === '@') return '_' + source;
    return source;
  },

  buildConfirmDeferredActionRawArgument(argumentText) {
    var source = String(argumentText == null ? '' : argumentText).trim();
    var encoded = '';
    for (var i = 0; i < source.length; i += 1) {
      encoded += source.charCodeAt(i).toString(16).padStart(4, '0');
    }
    return '"__CONFIRM_DEFERRED__:' + encoded + '"';
  },

  isConfirmDeferredActionArgument(argumentText) {
    var source = String(argumentText == null ? '' : argumentText).trim();
    if (!source) return false;
    var match = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(source.replace(/^=\s*/, ''));
    if (!match) return false;
    return CHANNEL_FORMULA_NAMES.has(String(match[1] || '').trim().toUpperCase());
  },

  buildRunAtTargetRawArgument(argumentText) {
    var source = String(argumentText == null ? '' : argumentText).trim();
    if (!source) return '""';
    if (source.indexOf('_@') === 0) return source;
    if (source.charAt(0) === '@') return '_' + source;
    var encoded = '';
    for (var i = 0; i < source.length; i += 1) {
      encoded += source.charCodeAt(i).toString(16).padStart(4, '0');
    }
    return '"__RUN_AT_TARGET__:' + encoded + '"';
  },

  buildRunOnTargetRawArgument(argumentText) {
    return this.buildRunAtTargetRawArgument(argumentText);
  },

  buildSetNameTargetArgument(argumentText) {
    var source = String(argumentText == null ? '' : argumentText).trim();
    if (!source) return source;

    var sheetRegionMatch = SET_NAME_SHEET_REGION_TARGET_PATTERN.exec(source);
    if (sheetRegionMatch) {
      var sheetRegionName = sheetRegionMatch[1] || sheetRegionMatch[2] || '';
      return (
        'setNameTargetSheetRegionRef("' +
        this.escapeForDoubleQuotedString(sheetRegionName) +
        '","' +
        normalizeCellReference(sheetRegionMatch[3]) +
        '","' +
        normalizeCellReference(sheetRegionMatch[4]) +
        '")'
      );
    }

    var localRegionMatch = SET_NAME_LOCAL_REGION_TARGET_PATTERN.exec(source);
    if (localRegionMatch) {
      return (
        'setNameTargetRegionRef("' +
        normalizeCellReference(localRegionMatch[1]) +
        '","' +
        normalizeCellReference(localRegionMatch[2]) +
        '")'
      );
    }

    var sheetCellMatch = SET_NAME_SHEET_CELL_TARGET_PATTERN.exec(source);
    if (sheetCellMatch) {
      var sheetCellName = sheetCellMatch[1] || sheetCellMatch[2] || '';
      return (
        'setNameTargetSheetRef("' +
        this.escapeForDoubleQuotedString(sheetCellName) +
        '","' +
        normalizeCellReference(sheetCellMatch[3]) +
        '")'
      );
    }

    var localCellMatch = SET_NAME_LOCAL_CELL_TARGET_PATTERN.exec(source);
    if (localCellMatch) {
      return (
        'setNameTargetRef("' +
        normalizeCellReference(localCellMatch[1]) +
        '")'
      );
    }

    return source;
  },

  preprocessSetNameCalls(formula) {
    var source = String(formula == null ? '' : formula);
    if (!source) return source;
    var out = '';
    var i = 0;
    var quote = '';

    while (i < source.length) {
      var ch = source.charAt(i);
      var prev = i > 0 ? source.charAt(i - 1) : '';
      if (quote) {
        out += ch;
        if (ch === quote && prev !== '\\') quote = '';
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        out += ch;
        i += 1;
        continue;
      }

      var slice = source.slice(i);
      var match = /^(SET_NAME)\s*\(/i.exec(slice);
      if (!match) {
        out += ch;
        i += 1;
        continue;
      }

      var openParenIndex = i + match[0].lastIndexOf('(');
      var depth = 0;
      var innerQuote = '';
      var endIndex = -1;
      for (var j = openParenIndex; j < source.length; j += 1) {
        var currentCh = source.charAt(j);
        var currentPrev = j > 0 ? source.charAt(j - 1) : '';
        if (innerQuote) {
          if (currentCh === innerQuote && currentPrev !== '\\') innerQuote = '';
          continue;
        }
        if (currentCh === '"' || currentCh === "'") {
          innerQuote = currentCh;
          continue;
        }
        if (currentCh === '(') {
          depth += 1;
          continue;
        }
        if (currentCh === ')') {
          depth -= 1;
          if (depth === 0) {
            endIndex = j;
            break;
          }
        }
      }
      if (endIndex === -1) {
        out += ch;
        i += 1;
        continue;
      }

      var body = source.substring(openParenIndex + 1, endIndex);
      var args = this.splitFormulaArgumentList(body);
      if (args.length >= 2) {
        args[0] = this.buildSetNameTargetArgument(args[0]);
        out += match[1] + '(' + args.join(', ') + ')';
        i = endIndex + 1;
        continue;
      }

      out += ch;
      i += 1;
    }

    return out;
  },

  preprocessConfirmCalls(formula) {
    var source = String(formula == null ? '' : formula);
    if (!source) return source;
    var out = '';
    var i = 0;
    var quote = '';

    while (i < source.length) {
      var ch = source.charAt(i);
      var prev = i > 0 ? source.charAt(i - 1) : '';
      if (quote) {
        out += ch;
        if (ch === quote && prev !== '\\') quote = '';
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        out += ch;
        i += 1;
        continue;
      }

      var upperRest = source.substring(i).toUpperCase();
      if (
        upperRest.indexOf('CONFIRM(') === 0 &&
        (i === 0 || !/[A-Za-z0-9_]/.test(source.charAt(i - 1)))
      ) {
        var openIndex = i + 'CONFIRM'.length;
        var depth = 0;
        var innerQuote = '';
        var endIndex = openIndex;
        for (; endIndex < source.length; endIndex += 1) {
          var innerCh = source.charAt(endIndex);
          var innerPrev = endIndex > openIndex ? source.charAt(endIndex - 1) : '';
          if (innerQuote) {
            if (innerCh === innerQuote && innerPrev !== '\\') innerQuote = '';
            continue;
          }
          if (innerCh === '"' || innerCh === "'") {
            innerQuote = innerCh;
            continue;
          }
          if (innerCh === '(') {
            depth += 1;
            continue;
          }
          if (innerCh === ')') {
            depth -= 1;
            if (depth === 0) break;
          }
        }
        if (endIndex < source.length && source.charAt(openIndex) === '(') {
          var body = source.substring(openIndex + 1, endIndex);
          var args = this.splitFormulaArgumentList(body);
          if (args.length === 2) {
            if (this.isConfirmDeferredActionArgument(args[1])) {
              out +=
                'CONFIRM(' +
                args[0] +
                ', "", "", ' +
                this.buildConfirmDeferredActionRawArgument(args[1]) +
                ')';
            } else {
              out +=
                'CONFIRM(' +
                args[0] +
                ', ' +
                args[1] +
                ', ' +
                this.buildConfirmMediaRawArgument(args[1]) +
                ')';
            }
            i = endIndex + 1;
            continue;
          }
          if (args.length === 3) {
            if (this.isConfirmDeferredActionArgument(args[1])) {
              out +=
                'CONFIRM(' +
                args[0] +
                ', "", "", ' +
                this.buildConfirmDeferredActionRawArgument(args[1]) +
                ', ' +
                args[2] +
                ')';
              i = endIndex + 1;
              continue;
            }
            if (!this.isConfirmDeferredActionArgument(args[2])) {
              out +=
                'CONFIRM(' +
                args[0] +
                ', ' +
                args[1] +
                ', ' +
                this.buildConfirmMediaRawArgument(args[1]) +
                ', "", ' +
                args[2] +
                ')';
              i = endIndex + 1;
              continue;
            }
            out +=
              'CONFIRM(' +
              args[0] +
              ', ' +
              args[1] +
              ', ' +
              this.buildConfirmMediaRawArgument(args[1]) +
              ', ' +
              this.buildConfirmDeferredActionRawArgument(args[2]) +
              ')';
            i = endIndex + 1;
            continue;
          }
          if (args.length === 4) {
            out +=
              'CONFIRM(' +
              args[0] +
              ', ' +
              args[1] +
              ', ' +
              this.buildConfirmMediaRawArgument(args[1]) +
              ', ' +
              this.buildConfirmDeferredActionRawArgument(args[2]) +
              ', ' +
              args[3] +
              ')';
            i = endIndex + 1;
            continue;
          }
        }
      }

      out += ch;
      i += 1;
    }

    return out;
  },

  preprocessInteractCalls(formula) {
    var source = String(formula == null ? '' : formula);
    if (!source) return source;
    var out = '';
    var i = 0;
    var quote = '';

    while (i < source.length) {
      var ch = source.charAt(i);
      var prev = i > 0 ? source.charAt(i - 1) : '';
      if (quote) {
        out += ch;
        if (ch === quote && prev !== '\\') quote = '';
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        out += ch;
        i += 1;
        continue;
      }

      var slice = source.slice(i);
      var match = /^(INTERACT)\s*\(/i.exec(slice);
      if (!match) {
        out += ch;
        i += 1;
        continue;
      }

      var openParenIndex = i + match[0].lastIndexOf('(');
      var depth = 0;
      var innerQuote = '';
      var endIndex = -1;
      for (var j = openParenIndex; j < source.length; j += 1) {
        var currentCh = source.charAt(j);
        var currentPrev = j > 0 ? source.charAt(j - 1) : '';
        if (innerQuote) {
          if (currentCh === innerQuote && currentPrev !== '\\') innerQuote = '';
          continue;
        }
        if (currentCh === '"' || currentCh === "'") {
          innerQuote = currentCh;
          continue;
        }
        if (currentCh === '(') {
          depth += 1;
          continue;
        }
        if (currentCh === ')') {
          depth -= 1;
          if (depth === 0) {
            endIndex = j;
            break;
          }
        }
      }
      if (endIndex === -1) {
        out += ch;
        i += 1;
        continue;
      }

      out += match[1] + '()';
      i = endIndex + 1;
    }

    return out;
  },

  preprocessRunAtCalls(formula) {
    var source = String(formula == null ? '' : formula);
    if (!source) return source;
    var out = '';
    var i = 0;
    var quote = '';

    while (i < source.length) {
      var ch = source.charAt(i);
      var prev = i > 0 ? source.charAt(i - 1) : '';
      if (quote) {
        out += ch;
        if (ch === quote && prev !== '\\') quote = '';
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        out += ch;
        i += 1;
        continue;
      }

      var upperRest = source.substring(i).toUpperCase();
      if (
        upperRest.indexOf('RUN_AT(') === 0 &&
        (i === 0 || !/[A-Za-z0-9_]/.test(source.charAt(i - 1)))
      ) {
        var openIndex = i + 'RUN_AT'.length;
        var depth = 0;
        var innerQuote = '';
        var endIndex = openIndex;
        for (; endIndex < source.length; endIndex += 1) {
          var innerCh = source.charAt(endIndex);
          var innerPrev = endIndex > openIndex ? source.charAt(endIndex - 1) : '';
          if (innerQuote) {
            if (innerCh === innerQuote && innerPrev !== '\\') innerQuote = '';
            continue;
          }
          if (innerCh === '"' || innerCh === "'") {
            innerQuote = innerCh;
            continue;
          }
          if (innerCh === '(') {
            depth += 1;
            continue;
          }
          if (innerCh === ')') {
            depth -= 1;
            if (depth === 0) break;
          }
        }
        if (endIndex < source.length && source.charAt(openIndex) === '(') {
          var body = source.substring(openIndex + 1, endIndex);
          var args = this.splitFormulaArgumentList(body);
          if (args.length >= 2) {
            out +=
              'RUN_AT(' +
              args[0] +
              ', ' +
              this.buildRunAtTargetRawArgument(args[1]) +
              (args.length >= 3 ? ', ' + args[2] : '') +
              ')';
            i = endIndex + 1;
            continue;
          }
        }
      }

      out += ch;
      i += 1;
    }

    return out;
  },

  preprocessRunOnCalls(formula) {
    var source = String(formula == null ? '' : formula);
    if (!source) return source;
    var out = '';
    var i = 0;
    var quote = '';

    while (i < source.length) {
      var ch = source.charAt(i);
      var prev = i > 0 ? source.charAt(i - 1) : '';
      if (quote) {
        out += ch;
        if (ch === quote && prev !== '\\') quote = '';
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        out += ch;
        i += 1;
        continue;
      }

      var upperRest = source.substring(i).toUpperCase();
      if (
        upperRest.indexOf('RUN_ON(') === 0 &&
        (i === 0 || !/[A-Za-z0-9_]/.test(source.charAt(i - 1)))
      ) {
        var openIndex = i + 'RUN_ON'.length;
        var depth = 0;
        var innerQuote = '';
        var endIndex = openIndex;
        for (; endIndex < source.length; endIndex += 1) {
          var innerCh = source.charAt(endIndex);
          var innerPrev = endIndex > openIndex ? source.charAt(endIndex - 1) : '';
          if (innerQuote) {
            if (innerCh === innerQuote && innerPrev !== '\\') innerQuote = '';
            continue;
          }
          if (innerCh === '"' || innerCh === "'") {
            innerQuote = innerCh;
            continue;
          }
          if (innerCh === '(') {
            depth += 1;
            continue;
          }
          if (innerCh === ')') {
            depth -= 1;
            if (depth === 0) break;
          }
        }
        if (endIndex < source.length && source.charAt(openIndex) === '(') {
          var body = source.substring(openIndex + 1, endIndex);
          var args = this.splitFormulaArgumentList(body);
          if (args.length >= 2) {
            out +=
              'RUN_ON(' +
              args[0] +
              ', ' +
              this.buildRunOnTargetRawArgument(args[1]) +
              (args.length >= 3 ? ', ' + args[2] : '') +
              ')';
            i = endIndex + 1;
            continue;
          }
        }
      }

      out += ch;
      i += 1;
    }

    return out;
  },

  stripOptionalFormulaQuestionMarker(text) {
    var source = String(text == null ? '' : text);
    if (source.charAt(0) !== '?') return source;
    return source.substring(1).replace(/^\s+/, '');
  },

  normalizeQueuedPromptTemplate(text) {
    return String(
      this.stripOptionalFormulaQuestionMarker(text == null ? '' : text),
    ).trim();
  },

  preprocessXlsSingleCellMentions(formula) {
    var source = String(formula == null ? '' : formula);
    if (!/^\s*=?\s*(?:XLS|XSL)\s*\(/i.test(source)) return source;
    var withSheetCells = source.replace(
      XLS_SHEET_SINGLE_MENTION_PATTERN,
      function (_, prefix, quoted, plain, cellId) {
        var sheetName = quoted || plain || '';
        var sheetToken = quoted ? "'" + sheetName + "'" : sheetName;
        var normalizedCellId = normalizeCellReference(cellId);
        return prefix + '@' + sheetToken + '!' + normalizedCellId + ':' + normalizedCellId;
      },
    );
    return withSheetCells.replace(
      XLS_LOCAL_SINGLE_MENTION_PATTERN,
      function (_, prefix, cellId) {
        var normalizedCellId = normalizeCellReference(cellId);
        return prefix + '@' + normalizedCellId + ':' + normalizedCellId;
      },
    );
  },

  parseFormulaDisplayPlaceholder(text) {
    var source = String(text == null ? '' : text);
    var match = /^(.*?)(?:\s*:\[([^\]]*)\]\s*)$/.exec(source);
    if (!match) {
      return {
        content: source,
        placeholder: '',
      };
    }
    return {
      content: String(match[1] == null ? '' : match[1]),
      placeholder: String(match[2] == null ? '' : match[2]),
    };
  },

  findSheetIdByName(name) {
    var tabs = this.getTabs();

    for (var i = 0; i < tabs.length; i++) {
      if (tabs[i].name === name) return tabs[i].id;
    }

    var target = String(name).toLowerCase();
    for (var j = 0; j < tabs.length; j++) {
      if (tabs[j].name.toLowerCase() === target) return tabs[j].id;
    }
  },

  preprocessFormula(formula, sourceCellId) {
    var withConfirmCalls = this.preprocessConfirmCalls(formula);
    var withInteractCalls = this.preprocessInteractCalls(withConfirmCalls);
    var withRunAtCalls = this.preprocessRunAtCalls(withInteractCalls);
    var withRunOnCalls = this.preprocessRunOnCalls(withRunAtCalls);
    var withNewFormulaCalls = this.preprocessNewFormulaCalls(withRunOnCalls);
    var withInlineAsk = this.preprocessInlineAskCalls(withNewFormulaCalls);
    var withStrippedDollars = this.stripAbsoluteReferenceMarkers(withInlineAsk);
    var withXlsSingleCellMentions =
      this.preprocessXlsSingleCellMentions(withStrippedDollars);
    var withSetNameCalls = this.preprocessSetNameCalls(withXlsSingleCellMentions);
    var withUpdateTargets = this.preprocessUpdateTargets(
      withSetNameCalls,
      sourceCellId,
    );
    var withAppendTargets = this.preprocessAppendTargets(
      withUpdateTargets,
      sourceCellId,
    );
    var withRecalcTargets = this.preprocessRecalcTargets(
      withAppendTargets,
      sourceCellId,
    );
    var withRawAtSheetRegionRefs = withRecalcTargets.replace(
      RAW_SHEET_REGION_MENTION_PATTERN,
      (_, quoted, plain, startCellId, endCellId) => {
        var sheetName = quoted || plain || '';
        return (
          'mentionRawSheetRegionRef("' +
          this.escapeForDoubleQuotedString(sheetName) +
          '","' +
          normalizeCellReference(startCellId) +
          '","' +
          normalizeCellReference(endCellId) +
          '")'
        );
      },
    );
    var withAtSheetRegionRefs = withRawAtSheetRegionRefs.replace(
      SHEET_REGION_MENTION_PATTERN,
      (_, quoted, plain, startCellId, endCellId) => {
        var sheetName = quoted || plain || '';
        return (
          'mentionSheetRegionRef("' +
          this.escapeForDoubleQuotedString(sheetName) +
          '","' +
          normalizeCellReference(startCellId) +
          '","' +
          normalizeCellReference(endCellId) +
          '")'
        );
      },
    );
    var withRawAtRegionRefs = withAtSheetRegionRefs.replace(
      RAW_LOCAL_REGION_MENTION_PATTERN,
      (_, startCellId, endCellId) => {
        return (
          'mentionRawRegionRef("' +
          normalizeCellReference(startCellId) +
          '","' +
          normalizeCellReference(endCellId) +
          '")'
        );
      },
    );
    var withAtRegionRefs = withRawAtRegionRefs.replace(
      LOCAL_REGION_MENTION_PATTERN,
      (_, startCellId, endCellId) => {
        return (
          'mentionRegionRef("' +
          normalizeCellReference(startCellId) +
          '","' +
          normalizeCellReference(endCellId) +
          '")'
        );
      },
    );
    var withRawAtSheetRefs = withAtRegionRefs.replace(
      RAW_SHEET_MENTION_PATTERN,
      (_, quoted, plain, cellId) => {
        var sheetName = quoted || plain || '';
        return (
          'mentionRawSheetRef("' +
          this.escapeForDoubleQuotedString(sheetName) +
          '","' +
          normalizeCellReference(cellId) +
          '")'
        );
      },
    );
    var withAtSheetRefs = withRawAtSheetRefs.replace(
      SHEET_MENTION_PATTERN,
      (_, quoted, plain, cellId) => {
        var sheetName = quoted || plain || '';
        return (
          'mentionSheetRef("' +
          this.escapeForDoubleQuotedString(sheetName) +
          '","' +
          normalizeCellReference(cellId) +
          '")'
        );
      },
    );
    var withSheetRegionRefs = withAtSheetRefs.replace(
      SHEET_REGION_REFERENCE_PATTERN,
      (_, quoted, plain, startCellId, endCellId) => {
        var sheetName = quoted || plain || '';
        return (
          'sheetRegionRef("' +
          this.escapeForDoubleQuotedString(sheetName) +
          '","' +
          normalizeCellReference(startCellId) +
          '","' +
          normalizeCellReference(endCellId) +
          '")'
        );
      },
    );
    var withRegionRefs = withSheetRegionRefs.replace(
      LOCAL_REGION_REFERENCE_PATTERN,
      (_, startCellId, endCellId) => {
        return (
          'regionRef("' +
          normalizeCellReference(startCellId) +
          '","' +
          normalizeCellReference(endCellId) +
          '")'
        );
      },
    );
    var withSheetRefs = withRegionRefs.replace(
      SHEET_REFERENCE_PATTERN,
      (_, quoted, plain, cellId) => {
        var sheetName = quoted || plain || '';
        return (
          'sheetRef("' +
          this.escapeForDoubleQuotedString(sheetName) +
          '","' +
          normalizeCellReference(cellId) +
          '")'
        );
      },
    );
    var withStringMentions =
      this.interpolateMentionsInStringLiterals(withSheetRefs);
    var withPlainMentions = withStringMentions.replace(
      PLAIN_MENTION_PATTERN,
      (_, cellRawPrefix, cellToken, nameRawPrefix, nameToken) => {
        if (cellToken) {
          var normalizedCellToken = normalizeCellReference(cellToken);
          return cellRawPrefix === '_'
            ? 'mentionRawRef("' + normalizedCellToken + '")'
            : 'mentionRef("' + normalizedCellToken + '")';
        }
        var rawMode = nameRawPrefix === '_';
        var token = String(nameToken || '').trim();
        if (this.isExistingCellId(token)) {
          return rawMode
            ? 'mentionRawRef("' + normalizeCellReference(token) + '")'
            : 'mentionRef("' + normalizeCellReference(token) + '")';
        }
        return rawMode
          ? 'mentionRawNamedRef("' +
              this.escapeForDoubleQuotedString(token) +
              '")'
          : 'mentionNamedRef("' +
              this.escapeForDoubleQuotedString(token) +
              '")';
      },
    );
    return this.decodeDeferredTargetReferences(
      this.preprocessComparisonOperators(
        this.preprocessConcatenationOperators(withPlainMentions),
      ),
    );
  },

  splitFormulaArgumentList(text) {
    var source = String(text == null ? '' : text);
    var parts = [];
    var current = '';
    var depth = 0;
    var quote = '';

    for (var i = 0; i < source.length; i += 1) {
      var ch = source.charAt(i);
      var prev = i > 0 ? source.charAt(i - 1) : '';
      if (quote) {
        current += ch;
        if (ch === quote && prev !== '\\') quote = '';
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        current += ch;
        continue;
      }
      if (ch === '(' || ch === '[' || ch === '{') {
        depth += 1;
        current += ch;
        continue;
      }
      if (ch === ')' || ch === ']' || ch === '}') {
        if (depth > 0) depth -= 1;
        current += ch;
        continue;
      }
      if (ch === ',' && depth === 0) {
        parts.push(current.trim());
        current = '';
        continue;
      }
      current += ch;
    }
    parts.push(current.trim());
    return parts;
  },

  normalizeNewFormulaLiteral(text) {
    var source = String(text == null ? '' : text).trim();
    if (!source) return '';
    if (
      (source.charAt(0) === '"' && source.charAt(source.length - 1) === '"') ||
      (source.charAt(0) === "'" && source.charAt(source.length - 1) === "'")
    ) {
      return source.substring(1, source.length - 1);
    }
    return source;
  },

  preprocessNewFormulaCalls(formula) {
    var source = String(formula == null ? '' : formula);
    if (!source) return source;
    var out = '';
    var i = 0;
    var quote = '';

    while (i < source.length) {
      var ch = source.charAt(i);
      var prev = i > 0 ? source.charAt(i - 1) : '';
      if (quote) {
        out += ch;
        if (ch === quote && prev !== '\\') quote = '';
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        out += ch;
        i += 1;
        continue;
      }

      var slice = source.slice(i);
      var match = /^(NEWFORMULA)\s*\(/i.exec(slice);
      if (!match) {
        out += ch;
        i += 1;
        continue;
      }

      var openParenIndex = i + match[0].lastIndexOf('(');
      var depth = 0;
      var innerQuote = '';
      var endIndex = -1;
      for (var j = openParenIndex; j < source.length; j += 1) {
        var currentCh = source.charAt(j);
        var currentPrev = j > 0 ? source.charAt(j - 1) : '';
        if (innerQuote) {
          if (currentCh === innerQuote && currentPrev !== '\\') innerQuote = '';
          continue;
        }
        if (currentCh === '"' || currentCh === "'") {
          innerQuote = currentCh;
          continue;
        }
        if (currentCh === '(') {
          depth += 1;
          continue;
        }
        if (currentCh === ')') {
          depth -= 1;
          if (depth === 0) {
            endIndex = j;
            break;
          }
        }
      }
      if (endIndex === -1) {
        out += ch;
        i += 1;
        continue;
      }

      out += match[1] + '()';
      i = endIndex + 1;
    }

    return out;
  },

  preprocessConcatenationOperators(formula) {
    var text = String(formula || '');
    var out = '';
    var i = 0;
    var quote = '';

    while (i < text.length) {
      var ch = text.charAt(i);
      var prev = i > 0 ? text.charAt(i - 1) : '';

      if (quote) {
        out += ch;
        if (ch === quote && prev !== '\\') quote = '';
        i++;
        continue;
      }

      if (ch === '"' || ch === "'") {
        quote = ch;
        out += ch;
        i++;
        continue;
      }

      out += ch === '&' ? '+' : ch;
      i++;
    }

    return out;
  },

  findTopLevelAdditiveOperator(expression) {
    var text = String(expression == null ? '' : expression);
    var depth = 0;
    var quote = '';
    for (var i = text.length - 1; i >= 0; i -= 1) {
      var ch = text.charAt(i);
      var prev = i > 0 ? text.charAt(i - 1) : '';
      if (quote) {
        if (ch === quote && prev !== '\\') quote = '';
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === ')') {
        depth += 1;
        continue;
      }
      if (ch === '(') {
        depth -= 1;
        continue;
      }
      if (depth !== 0 || (ch !== '+' && ch !== '-')) continue;

      var prevIndex = i - 1;
      while (prevIndex >= 0 && /\s/.test(text.charAt(prevIndex))) prevIndex -= 1;
      var nextIndex = i + 1;
      while (nextIndex < text.length && /\s/.test(text.charAt(nextIndex))) nextIndex += 1;
      if (prevIndex < 0 || nextIndex >= text.length) continue;
      var prevNonSpace = text.charAt(prevIndex);
      if (/[(,+\-*/?:<>=!]/.test(prevNonSpace)) continue;
      return i;
    }
    return -1;
  },

  preprocessDateArithmeticOperators(formula) {
    var text = String(formula == null ? '' : formula).trim();
    if (!text) return text;
    var operatorIndex = this.findTopLevelAdditiveOperator(text);
    if (operatorIndex < 0) return text;
    var op = text.charAt(operatorIndex);
    var left = this.preprocessDateArithmeticOperators(text.slice(0, operatorIndex));
    var right = this.preprocessDateArithmeticOperators(text.slice(operatorIndex + 1));
    return '__formulaBinaryOp("' + op + '", ' + left + ', ' + right + ')';
  },

  findTopLevelComparisonOperator(expression) {
    var text = String(expression == null ? '' : expression);
    var depth = 0;
    var quote = '';
    var operators = ['<>', '>=', '<=', '==', '!=', '=', '>', '<'];
    for (var i = 0; i < text.length; i += 1) {
      var ch = text.charAt(i);
      var prev = i > 0 ? text.charAt(i - 1) : '';
      if (quote) {
        if (ch === quote && prev !== '\\') quote = '';
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === '(') {
        depth += 1;
        continue;
      }
      if (ch === ')') {
        depth -= 1;
        continue;
      }
      if (depth !== 0) continue;
      for (var opIndex = 0; opIndex < operators.length; opIndex += 1) {
        var op = operators[opIndex];
        if (text.slice(i, i + op.length) !== op) continue;
        if (
          op === '=' &&
          (text.charAt(i - 1) === '<' ||
            text.charAt(i - 1) === '>' ||
            text.charAt(i - 1) === '!' ||
            text.charAt(i + 1) === '=')
        ) {
          continue;
        }
        return { index: i, op: op };
      }
    }
    return null;
  },

  preprocessComparisonOperators(formula) {
    var text = String(formula == null ? '' : formula).trim();
    if (!text) return text;
    var match = this.findTopLevelComparisonOperator(text);
    if (!match) return this.preprocessDateArithmeticOperators(text);
    var left = text.slice(0, match.index).trim();
    var right = text.slice(match.index + match.op.length).trim();
    if (!left || !right) return text;
    return (
      '__formulaCompareOp("' +
      match.op +
      '", ' +
      this.preprocessComparisonOperators(left) +
      ', ' +
      this.preprocessComparisonOperators(right) +
      ')'
    );
  },

  stripAbsoluteReferenceMarkers(formula) {
    var text = String(formula || '');
    var out = '';
    var i = 0;
    while (i < text.length) {
      var ch = text.charAt(i);
      if (ch === '"' || ch === "'") {
        var quote = ch;
        out += ch;
        i++;
        while (i < text.length) {
          var c = text.charAt(i);
          out += c;
          i++;
          if (c === quote) {
            var bCount = 0;
            var pos = i - 2;
            while (pos >= 0 && text.charAt(pos) === '\\') {
              bCount++;
              pos--;
            }
            if (bCount % 2 === 0) break;
          }
        }
        continue;
      }
      if (ch === '$') {
        var next = text.charAt(i + 1);
        if (/[A-Za-z0-9]/.test(next)) {
          i++;
          continue;
        }
      }
      out += ch;
      i++;
    }
    return out;
  },

  preprocessInlineAskCalls(formula) {
    var text = String(formula || '');
    var out = '';
    var i = 0;

    while (i < text.length) {
      if (text.charAt(i) === "'" && text.charAt(i + 1) === '(') {
        var start = i + 2;
        var depth = 1;
        var j = start;
        var quote = '';
        while (j < text.length) {
          var ch = text.charAt(j);
          var prev = j > start ? text.charAt(j - 1) : '';
          if (quote) {
            if (ch === quote && prev !== '\\') quote = '';
            j++;
            continue;
          }
          if (ch === '"' || ch === "'") {
            quote = ch;
            j++;
            continue;
          }
          if (ch === '(') depth++;
          else if (ch === ')') {
            depth--;
            if (depth === 0) break;
          }
          j++;
        }
        if (j >= text.length || depth !== 0) {
          out += text.slice(i);
          break;
        }
        var prompt = text.slice(start, j).trim();
        out += 'askAI("' + this.escapeForDoubleQuotedString(prompt) + '")';
        i = j + 1;
        continue;
      }
      out += text.charAt(i);
      i++;
    }

    return out;
  },

  interpolateMentionsInStringLiterals(formula) {
    var text = String(formula || '');
    var out = '';
    var i = 0;

    while (i < text.length) {
      var ch = text.charAt(i);
      if (ch !== '"' && ch !== "'") {
        out += ch;
        i++;
        continue;
      }

      var quote = ch;
      var j = i + 1;
      var content = '';
      while (j < text.length) {
        var c = text.charAt(j);
        var prev = j > i + 1 ? text.charAt(j - 1) : '';
        if (c === quote && prev !== '\\') break;
        content += c;
        j++;
      }

      if (j >= text.length) {
        out += text.slice(i);
        break;
      }

      out += this.interpolateMentionsInStringContent(content);
      i = j + 1;
    }

    return out;
  },

  interpolateMentionsInStringContent(content) {
    var text = String(content || '');
    var pattern = STRING_MENTION_PATTERN;
    var parts = [];
    var cursor = 0;
    var m;

    while ((m = pattern.exec(text))) {
      var idx = m.index;
      if (idx > 0 && text.charAt(idx - 1) === '@') {
        continue;
      }
      if (idx > cursor) {
        parts.push({ kind: 'text', value: text.slice(cursor, idx) });
      }

      var sheetRawPrefix = m[1];
      var sheetQuoted = m[2];
      var sheetPlain = m[3];
      var sheetCell = m[4];
      var localCellRawPrefix = m[5];
      var localCell = m[6];
      var plainRawPrefix = m[7];
      var plainToken = m[8];

      if (sheetCell) {
        var sheetName = sheetQuoted || sheetPlain || '';
        parts.push({
          kind: 'expr',
          value:
            sheetRawPrefix === '_'
              ? 'mentionRawSheetRef("' +
                this.escapeForDoubleQuotedString(sheetName) +
                '","' +
                normalizeCellReference(sheetCell) +
                '")'
              : 'mentionSheetRef("' +
                this.escapeForDoubleQuotedString(sheetName) +
                '","' +
                normalizeCellReference(sheetCell) +
                '")',
        });
      } else if (localCell) {
        var normalizedLocalCell = normalizeCellReference(localCell);
        parts.push({
          kind: 'expr',
          value:
            localCellRawPrefix === '_'
              ? 'mentionRawRef("' + normalizedLocalCell + '")'
              : 'mentionRef("' + normalizedLocalCell + '")',
        });
      } else if (plainToken) {
        var rawMode = plainRawPrefix === '_';
        if (this.isExistingCellId(plainToken)) {
          parts.push({
            kind: 'expr',
            value: rawMode
              ? 'mentionRawRef("' + normalizeCellReference(plainToken) + '")'
              : 'mentionRef("' + normalizeCellReference(plainToken) + '")',
          });
        } else {
          parts.push({
            kind: 'expr',
            value: rawMode
              ? 'mentionRawNamedRef("' +
                this.escapeForDoubleQuotedString(plainToken) +
                '")'
              : 'mentionNamedRef("' +
                this.escapeForDoubleQuotedString(plainToken) +
                '")',
          });
        }
      }

      cursor = idx + m[0].length;
    }

    if (cursor < text.length) {
      parts.push({ kind: 'text', value: text.slice(cursor) });
    }

    if (!parts.length) return '""';

    var hasExpr = false;
    for (var i = 0; i < parts.length; i++) {
      if (parts[i].kind === 'expr') {
        hasExpr = true;
        break;
      }
    }
    if (!hasExpr) {
      return '"' + this.escapeForDoubleQuotedString(text) + '"';
    }

    return (
      '(' +
      parts
        .map((part) => {
          if (part.kind === 'expr') return 'String(' + part.value + ')';
          return '"' + this.escapeForDoubleQuotedString(part.value) + '"';
        })
        .join('+') +
      ')'
    );
  },

  preprocessUpdateTargets(formula, sourceCellId) {
    var text = String(formula || '');
    var source = String(sourceCellId || '').toUpperCase();
    var result = '';
    var cursor = 0;
    var token = 'update(';

    while (cursor < text.length) {
      var idx = text.toLowerCase().indexOf(token, cursor);
      if (idx === -1) {
        result += text.slice(cursor);
        break;
      }
      var prev = idx > 0 ? text.charAt(idx - 1) : '';
      if (/[A-Za-z0-9_.$]/.test(prev)) {
        result += text.slice(cursor, idx + 1);
        cursor = idx + 1;
        continue;
      }

      result += text.slice(cursor, idx);
      var argsStart = idx + token.length;
      var argsEnd = this.findClosingParen(text, argsStart - 1);
      if (argsEnd === -1) {
        result += text.slice(idx);
        break;
      }

      var argsText = text.slice(argsStart, argsEnd);
      var args = this.splitTopLevelArgs(argsText);
      if (args.length >= 1) {
        args[0] = this.preprocessUpdateTargetArg(args[0], source);
      }

      result += 'update(' + args.join(',') + ')';
      cursor = argsEnd + 1;
    }

    return result;
  },

  encodeDeferredTargetReference(value) {
    var source = String(value == null ? '' : value);
    if (!source) return '""';
    var encoded = '';
    for (var i = 0; i < source.length; i += 1) {
      encoded += source.charCodeAt(i).toString(16).padStart(4, '0');
    }
    return '"__TARGET_REF__:' + encoded + '"';
  },

  decodeDeferredTargetReferences(formula) {
    var source = String(formula == null ? '' : formula);
    return source.replace(/"__TARGET_REF__:([0-9a-f]+)"/gi, (_, encoded) => {
      var decoded = '';
      for (var i = 0; i + 3 < encoded.length; i += 4) {
        decoded += String.fromCharCode(parseInt(encoded.slice(i, i + 4), 16));
      }
      return '"' + this.escapeForDoubleQuotedString(decoded) + '"';
    });
  },

  normalizeDeferredTargetReference(rawArg, sourceCellId) {
    var value = String(rawArg || '').trim();
    if (!value || /^cell$/i.test(value)) {
      return String(sourceCellId || '').toUpperCase();
    }

    var plain = value.charAt(0) === '@' ? value.substring(1).trim() : value;

    var quotedCell =
      new RegExp(
        `^["']((?:'[^']+'|[A-Za-z][A-Za-z0-9 _-]*)!${CELL_REFERENCE_SOURCE})["']$`,
      ).exec(
        value,
      );
    if (quotedCell) return quotedCell[1];

    var quotedLocal = QUOTED_LOCAL_CELL_REFERENCE_PATTERN.exec(value);
    if (quotedLocal) return normalizeCellReference(quotedLocal[1]);

    var sheetCell = SHEET_CELL_REFERENCE_PATTERN.exec(plain);
    if (sheetCell) {
      var sheetName = sheetCell[1] || sheetCell[2] || '';
      var cellId = normalizeCellReference(sheetCell[3]);
      var shouldQuoteSheetName =
        !!sheetCell[1] || /[^A-Za-z0-9_-]/.test(sheetName);
      return shouldQuoteSheetName
        ? "'" + sheetName + "'!" + cellId
        : sheetName + '!' + cellId;
    }

    var localCell = LOCAL_CELL_REFERENCE_PATTERN.exec(plain);
    if (localCell) return normalizeCellReference(localCell[1]);

    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(plain)) return plain;
    return '';
  },

  preprocessUpdateTargetArg(rawArg, sourceCellId) {
    var normalized = this.normalizeDeferredTargetReference(rawArg, sourceCellId);
    if (normalized) {
      return this.encodeDeferredTargetReference(normalized);
    }
    return rawArg;
  },

  preprocessAppendTargets(formula, sourceCellId) {
    var text = String(formula || '');
    var source = String(sourceCellId || '').toUpperCase();
    var result = '';
    var cursor = 0;
    var token = 'append(';

    while (cursor < text.length) {
      var idx = text.toLowerCase().indexOf(token, cursor);
      if (idx === -1) {
        result += text.slice(cursor);
        break;
      }
      var prev = idx > 0 ? text.charAt(idx - 1) : '';
      if (/[A-Za-z0-9_.$]/.test(prev)) {
        result += text.slice(cursor, idx + 1);
        cursor = idx + 1;
        continue;
      }

      result += text.slice(cursor, idx);
      var argsStart = idx + token.length;
      var argsEnd = this.findClosingParen(text, argsStart - 1);
      if (argsEnd === -1) {
        result += text.slice(idx);
        break;
      }

      var argsText = text.slice(argsStart, argsEnd);
      var args = this.splitTopLevelArgs(argsText);
      if (args.length >= 1) {
        args[0] = this.preprocessUpdateTargetArg(args[0], source);
      }

      result += 'append(' + args.join(',') + ')';
      cursor = argsEnd + 1;
    }

    return result;
  },

  preprocessRecalcTargets(formula, sourceCellId) {
    var text = String(formula || '');
    var source = String(sourceCellId || '').toUpperCase();
    var result = '';
    var cursor = 0;
    var token = 'recalc(';

    while (cursor < text.length) {
      var idx = text.toLowerCase().indexOf(token, cursor);
      if (idx === -1) {
        result += text.slice(cursor);
        break;
      }
      var prev = idx > 0 ? text.charAt(idx - 1) : '';
      if (/[A-Za-z0-9_.$]/.test(prev)) {
        result += text.slice(cursor, idx + 1);
        cursor = idx + 1;
        continue;
      }

      result += text.slice(cursor, idx);
      var argsStart = idx + token.length;
      var argsEnd = this.findClosingParen(text, argsStart - 1);
      if (argsEnd === -1) {
        result += text.slice(idx);
        break;
      }

      var argsText = text.slice(argsStart, argsEnd);
      var args = this.splitTopLevelArgs(argsText);
      if (args.length >= 2) {
        args[1] = this.preprocessRecalcTargetArg(args[1], source);
      }

      result += 'recalc(' + args.join(',') + ')';
      cursor = argsEnd + 1;
    }

    return result;
  },

  preprocessRecalcTargetArg(rawArg, sourceCellId) {
    var value = String(rawArg || '').trim();
    if (!value || /^cell$/i.test(value)) {
      return '"' + sourceCellId + '"';
    }

    var quotedMatch = QUOTED_LOCAL_CELL_REFERENCE_PATTERN.exec(value);
    if (quotedMatch) {
      return '"' + normalizeCellReference(quotedMatch[1]) + '"';
    }

    var cellMatch = LOCAL_CELL_REFERENCE_PATTERN.exec(value);
    if (cellMatch) {
      return '"' + normalizeCellReference(cellMatch[1]) + '"';
    }

    return rawArg;
  },

  splitTopLevelArgs(argsText) {
    var text = String(argsText || '');
    var args = [];
    var current = '';
    var depth = 0;
    var quote = '';

    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      var prev = i > 0 ? text.charAt(i - 1) : '';

      if (quote) {
        current += ch;
        if (ch === quote && prev !== '\\') quote = '';
        continue;
      }

      if (ch === '"' || ch === "'") {
        quote = ch;
        current += ch;
        continue;
      }

      if (ch === '(') {
        depth++;
        current += ch;
        continue;
      }
      if (ch === ')') {
        if (depth > 0) depth--;
        current += ch;
        continue;
      }
      if (ch === ',' && depth === 0) {
        args.push(current);
        current = '';
        continue;
      }

      current += ch;
    }

    args.push(current);
    return args;
  },

  findClosingParen(text, openParenIndex) {
    var content = String(text || '');
    if (
      openParenIndex < 0 ||
      openParenIndex >= content.length ||
      content.charAt(openParenIndex) !== '('
    )
      return -1;

    var depth = 0;
    var quote = '';
    for (var i = openParenIndex; i < content.length; i++) {
      var ch = content.charAt(i);
      var prev = i > 0 ? content.charAt(i - 1) : '';

      if (quote) {
        if (ch === quote && prev !== '\\') quote = '';
        continue;
      }

      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }

      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) return i;
      }
    }

    return -1;
  },
};
