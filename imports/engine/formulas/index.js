import { formulaHelpers } from './helpers.js';
import { validateFormulaDefinition } from './definition.js';
import { getRegisteredChannelFormulaDefinitions } from '../../api/channels/extensions/formulas.js';
import { isFormulaDefinitionAvailable } from '../../api/extensions/availability.js';
import {
  RUNTIME_STATUS_CODES,
  runtimeStatusText,
} from '../../lib/cell-state.js';

import _ABS from './ABS.js';
import _AND from './AND.js';
import _AUDIO from './AUDIO.js';
import _AVERAGE from './AVERAGE.js';
import _BRAINSTORM from './BRAINSTORM.js';
import _COUNT from './COUNT.js';
import _COUNTA from './COUNTA.js';
import _COUNTIF from './COUNTIF.js';
import _CONFIRM from './CONFIRM.js';
import _CREATE_CONTENT from './CREATE_CONTENT.js';
import _DATE from './DATE.js';
import _DATEVALUE from './DATEVALUE.js';
import _DATEDIF from './DATEDIF.js';
import _DAY from './DAY.js';
import _DOCX from './DOCX.js';
import _EDATE from './EDATE.js';
import _EOMONTH from './EOMONTH.js';
import _FILE from './FILE.js';
import _FILTER from './FILTER.js';
import _HOUR from './HOUR.js';
import _IF from './IF.js';
import _IFERROR from './IFERROR.js';
import _IMAGE from './IMAGE.js';
import _INTERACT from './INTERACT.js';
import _INDEX_FORMULA from './INDEX_FORMULA.js';
import _LEFT from './LEFT.js';
import _LEN from './LEN.js';
import _LOWER from './LOWER.js';
import _MATCH from './MATCH.js';
import _MAX from './MAX.js';
import _MIN from './MIN.js';
import _MINUTE from './MINUTE.js';
import _MONTH from './MONTH.js';
import _MUSIC from './MUSIC.js';
import _NEWFORMULA from './NEWFORMULA.js';
import _NOW from './NOW.js';
import _OR from './OR.js';
import _PDF from './PDF.js';
import _PERSON from './PERSON.js';
import _RIGHT from './RIGHT.js';
import _ROUND from './ROUND.js';
import _RUN_AT from './RUN_AT.js';
import _RUN_ON from './RUN_ON.js';
import _SAY from './SAY.js';
import _SECOND from './SECOND.js';
import _SET_NAME from './SET_NAME.js';
import _SHORT from './SHORT.js';
import _SELECT from './SELECT.js';
import _SPEAK from './SPEAK.js';
import _STATS from './STATS.js';
import _SUM from './SUM.js';
import _SUMIF from './SUMIF.js';
import _TIME from './TIME.js';
import _TIMEVALUE from './TIMEVALUE.js';
import _TODAY from './TODAY.js';
import _TRIM from './TRIM.js';
import _UPPER from './UPPER.js';
import _VIDEO from './VIDEO.js';
import _VECLOOKUPS from './VECLOOKUPS.js';
import _VECSEARCH from './VECSEARCH.js';
import _VLOOKUP from './VLOOKUP.js';
import _WEEKDAY from './WEEKDAY.js';
import _WEEKNUM from './WEEKNUM.js';
import _WEBSITE from './WEBSITE.js';
import _XLOOKUP from './XLOOKUP.js';
import _XLS from './XLS.js';
import _YEAR from './YEAR.js';

const ALL_MODULES = {
  './ABS.js': { default: _ABS },
  './AND.js': { default: _AND },
  './AUDIO.js': { default: _AUDIO },
  './AVERAGE.js': { default: _AVERAGE },
  './BRAINSTORM.js': { default: _BRAINSTORM },
  './COUNT.js': { default: _COUNT },
  './COUNTA.js': { default: _COUNTA },
  './COUNTIF.js': { default: _COUNTIF },
  './CONFIRM.js': { default: _CONFIRM },
  './CREATE_CONTENT.js': { default: _CREATE_CONTENT },
  './DATE.js': { default: _DATE },
  './DATEVALUE.js': { default: _DATEVALUE },
  './DATEDIF.js': { default: _DATEDIF },
  './DAY.js': { default: _DAY },
  './DOCX.js': { default: _DOCX },
  './EDATE.js': { default: _EDATE },
  './EOMONTH.js': { default: _EOMONTH },
  './FILE.js': { default: _FILE },
  './FILTER.js': { default: _FILTER },
  './HOUR.js': { default: _HOUR },
  './IF.js': { default: _IF },
  './IFERROR.js': { default: _IFERROR },
  './IMAGE.js': { default: _IMAGE },
  './INTERACT.js': { default: _INTERACT },
  './INDEX_FORMULA.js': { default: _INDEX_FORMULA },
  './LEFT.js': { default: _LEFT },
  './LEN.js': { default: _LEN },
  './LOWER.js': { default: _LOWER },
  './MATCH.js': { default: _MATCH },
  './MAX.js': { default: _MAX },
  './MIN.js': { default: _MIN },
  './MINUTE.js': { default: _MINUTE },
  './MONTH.js': { default: _MONTH },
  './MUSIC.js': { default: _MUSIC },
  './NEWFORMULA.js': { default: _NEWFORMULA },
  './NOW.js': { default: _NOW },
  './OR.js': { default: _OR },
  './PDF.js': { default: _PDF },
  './PERSON.js': { default: _PERSON },
  './RIGHT.js': { default: _RIGHT },
  './ROUND.js': { default: _ROUND },
  './RUN_AT.js': { default: _RUN_AT },
  './RUN_ON.js': { default: _RUN_ON },
  './SAY.js': { default: _SAY },
  './SECOND.js': { default: _SECOND },
  './SET_NAME.js': { default: _SET_NAME },
  './SHORT.js': { default: _SHORT },
  './SELECT.js': { default: _SELECT },
  './SPEAK.js': { default: _SPEAK },
  './STATS.js': { default: _STATS },
  './SUM.js': { default: _SUM },
  './SUMIF.js': { default: _SUMIF },
  './TIME.js': { default: _TIME },
  './TIMEVALUE.js': { default: _TIMEVALUE },
  './TODAY.js': { default: _TODAY },
  './TRIM.js': { default: _TRIM },
  './UPPER.js': { default: _UPPER },
  './VIDEO.js': { default: _VIDEO },
  './VECLOOKUPS.js': { default: _VECLOOKUPS },
  './VECSEARCH.js': { default: _VECSEARCH },
  './VLOOKUP.js': { default: _VLOOKUP },
  './WEEKDAY.js': { default: _WEEKDAY },
  './WEEKNUM.js': { default: _WEEKNUM },
  './WEBSITE.js': { default: _WEBSITE },
  './XLOOKUP.js': { default: _XLOOKUP },
  './XLS.js': { default: _XLS },
  './YEAR.js': { default: _YEAR },
};

function shouldIgnoreFormulaFile(key) {
  return /(?:^|\/)(?:index|definition|helpers|prompt-file-name)\.js$/i.test(String(key || ''));
}

function buildDiscoveryHash(key, definition) {
  const input = JSON.stringify({
    key: String(key || ''),
    name: String(definition.name || ''),
    signature: String(definition.signature || ''),
    summary: String(definition.summary || ''),
    examples: Array.isArray(definition.examples) ? definition.examples : [],
  });

  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function hashFormulaEffectPayload(value) {
  let input = '';
  try {
    input = JSON.stringify(value == null ? null : value);
  } catch (_error) {
    input = String(value == null ? '' : value);
  }
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function discoverFormulaModules() {
  const formulas = [];
  const manifest = [];
  const discoveredManifest = [];
  const seenNames = {};

  Object.keys(ALL_MODULES)
    .sort()
    .forEach((key) => {
      if (shouldIgnoreFormulaFile(key)) return;

      const moduleExports = ALL_MODULES[key];
      const definition = validateFormulaDefinition(
        moduleExports && moduleExports.default,
        key,
      );
      const formulaName = String(definition.name || '').toUpperCase();

      if (seenNames[formulaName]) {
        throw new Error(
          `Duplicate formula name "${formulaName}" in ${key} and ${seenNames[formulaName]}`,
        );
      }

      seenNames[formulaName] = key;
      const manifestEntry = {
        file: key.replace(/^\.\//, ''),
        name: formulaName,
        discoveryHash: buildDiscoveryHash(key, definition),
      };
      discoveredManifest.push(manifestEntry);
      if (isFormulaDefinitionAvailable(definition)) {
        formulas.push(definition);
        manifest.push(manifestEntry);
      }
    });

  getRegisteredChannelFormulaDefinitions().forEach((definition) => {
    const key = `channel/${String(definition && definition.name || 'UNKNOWN')}.js`;
    const validated = validateFormulaDefinition(definition, key);
    const formulaName = String(validated.name || '').toUpperCase();

    if (seenNames[formulaName]) {
      throw new Error(
        `Duplicate formula name "${formulaName}" in ${key} and ${seenNames[formulaName]}`,
      );
    }

    seenNames[formulaName] = key;
    formulas.push(validated);
    manifest.push({
      file: key,
      name: formulaName,
      discoveryHash: buildDiscoveryHash(key, validated),
    });
  });

  return { formulas, manifest, discoveredManifest };
}

const DISCOVERED = discoverFormulaModules();
const FORMULAS = DISCOVERED.formulas;
const FORMULA_MANIFEST = DISCOVERED.manifest;
const DISCOVERED_FORMULA_MANIFEST = DISCOVERED.discoveredManifest;

export function getRegisteredFormulas() {
  return FORMULAS.slice();
}

export function isEffectfulFormulaName(name) {
  const normalizedName = String(name || '').trim().toUpperCase();
  if (!normalizedName) return false;
  return FORMULAS.some((definition) => {
    const formulaName = String(definition && definition.name || '').toUpperCase();
    const effectPolicy =
      definition && definition.effectPolicy && typeof definition.effectPolicy === 'object'
        ? definition.effectPolicy
        : null;
    return formulaName === normalizedName && !!effectPolicy;
  });
}

export function getRegisteredFormulaManifest() {
  return FORMULA_MANIFEST.slice();
}

export function getDiscoveredFormulaManifest() {
  return DISCOVERED_FORMULA_MANIFEST.slice();
}

export function buildFormulaContext(engine, executionContext) {
  const context = {};
  const formulas = getRegisteredFormulas();
  const runtimeContext =
    executionContext && typeof executionContext === 'object'
      ? executionContext
      : {};
  const sheetId = String(runtimeContext.sheetId || '');
  const cellId = String(runtimeContext.cellId || '').toUpperCase();
  const options =
    runtimeContext.options && typeof runtimeContext.options === 'object'
      ? runtimeContext.options
      : {};

  formulas.forEach((definition) => {
    const handler = (...args) => {
      try {
        if (options && options.pendingFormulaDependency) {
          const statusText = String(
            options.pendingFormulaDependencyMessage ||
              runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_FORMULA_RESULT),
          );
          if (engine && typeof engine.setDisplayPlaceholder === 'function') {
            engine.setDisplayPlaceholder(options, statusText);
          }
          return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
        }
        const effectPolicy =
          definition.effectPolicy && typeof definition.effectPolicy === 'object'
            ? definition.effectPolicy
            : null;
        let effectClaim = null;
        if (
          effectPolicy &&
          effectPolicy.oncePerInput !== false &&
          !(options && options.collectDependenciesOnly) &&
          !(options && options.forceFormulaEffects)
        ) {
          const operationName =
            String(effectPolicy.operation || '').trim() ||
            `formula:${definition.name}`;
          const payloadHash = hashFormulaEffectPayload({
            formula: definition.name,
            args,
          });
          effectClaim =
            engine && typeof engine.claimEffectfulFormulaOperation === 'function'
              ? engine.claimEffectfulFormulaOperation(
                  sheetId,
                  cellId,
                  operationName,
                  { sheetId, cellId },
                  payloadHash,
                )
              : { claimed: true };
          if (cellId === 'H1') {
            console.info('[effectful-formula] claim', {
              formula: definition.name,
              sheetId,
              cellId,
              claimed: !!(effectClaim && effectClaim.claimed),
              status: effectClaim && effectClaim.operation && effectClaim.operation.status,
              operationName,
            });
          }
          if (!effectClaim.claimed) {
            const cachedResult =
              engine &&
              typeof engine.getEffectfulFormulaCachedResult === 'function'
                ? engine.getEffectfulFormulaCachedResult(sheetId, cellId)
                : '';
            if (cellId === 'H1') {
              console.info('[effectful-formula] cached-result', {
                formula: definition.name,
                sheetId,
                cellId,
                cachedResult: String(cachedResult || '').slice(0, 120),
              });
            }
            if (
              engine &&
              typeof engine.shouldRetryEffectfulFormulaCachedResult === 'function' &&
              engine.shouldRetryEffectfulFormulaCachedResult(
                sheetId,
                cellId,
                cachedResult,
              )
            ) {
              if (typeof engine.releaseEffectfulFormulaOperation === 'function') {
                engine.releaseEffectfulFormulaOperation(
                  sheetId,
                  cellId,
                  effectClaim.key,
                  effectClaim.token,
                );
              }
              effectClaim =
                typeof engine.claimEffectfulFormulaOperation === 'function'
                  ? engine.claimEffectfulFormulaOperation(
                      sheetId,
                      cellId,
                      operationName,
                      { sheetId, cellId },
                      payloadHash,
                    )
                  : { claimed: true };
              if (cellId === 'H1') {
                console.info('[effectful-formula] retry-claim', {
                  formula: definition.name,
                  sheetId,
                  cellId,
                  claimed: !!(effectClaim && effectClaim.claimed),
                  status:
                    effectClaim && effectClaim.operation && effectClaim.operation.status,
                });
              }
            } else {
              return cachedResult;
            }
          }
        }
        try {
          if (cellId === 'H1') {
            console.info('[effectful-formula] execute', {
              formula: definition.name,
              sheetId,
              cellId,
            });
          }
          return definition.execute({
            args,
            engine,
            helpers: formulaHelpers,
            ...runtimeContext,
          });
        } catch (error) {
          if (
            effectClaim &&
            effectClaim.claimed &&
            engine &&
            typeof engine.releaseEffectfulFormulaOperation === 'function'
          ) {
            engine.releaseEffectfulFormulaOperation(
              sheetId,
              cellId,
              effectClaim.key,
              effectClaim.token,
            );
          }
          throw error;
        }
      } catch (error) {
        throw new Error(
          `${definition.name}: ${error && error.message ? error.message : error}`,
        );
      }
    };

    context[definition.name] = handler;
    context[definition.name.toLowerCase()] = handler;
    definition.aliases.forEach((alias) => {
      context[alias] = handler;
      context[alias.toLowerCase()] = handler;
    });
  });

  return context;
}

export function buildFormulaHelpSection() {
  const builtInFormulaItems = getRegisteredFormulas().filter((_, index) => {
    const manifestEntry = FORMULA_MANIFEST[index];
    return !String((manifestEntry && manifestEntry.file) || '').startsWith('channel/');
  });

  return {
    title: 'Built-in formulas',
    items: builtInFormulaItems.map((formula) => {
      return `\`${formula.signature}\` ${formula.summary}`;
    }),
  };
}
