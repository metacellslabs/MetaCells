import { cardsProviderMetadata } from '../cards/metadata.js';
import { revolutCardsProviderMetadata } from '../revolut-cards/metadata.js';
import { wiseCardsProviderMetadata } from '../wise-cards/metadata.js';
import { BLUEPRINT_STATUSES } from '../../../../lib/cell-state.js';

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeList(values) {
  return Array.isArray(values)
    ? values.map((item) => normalizeText(item)).filter(Boolean)
    : [];
}

function normalizeFeatures(features) {
  const source = asPlainObject(features);
  const output = {};
  Object.keys(source).forEach((key) => {
    output[String(key)] = !!source[key];
  });
  return output;
}

function appendBlueprintNotes(notes, note) {
  const normalizedNote = normalizeText(note);
  if (!normalizedNote) return normalizeList(notes);
  const output = normalizeList(notes);
  if (!output.includes(normalizedNote)) {
    output.push(normalizedNote);
  }
  return output;
}

export function defineCardProviderBlueprint(definition) {
  const source = asPlainObject(definition);
  return {
    id: normalizeText(source.id || source.connectorId),
    connectorId: normalizeText(source.connectorId),
    providerKey: normalizeText(source.providerKey || source.id || source.connectorId),
    name: normalizeText(source.name || source.provider || source.connectorId),
    provider: normalizeText(source.provider || source.name || source.connectorId),
    providerTemplate: 'card-provider',
    status: normalizeText(source.status || BLUEPRINT_STATUSES.PLANNED),
    maturity: normalizeText(source.maturity || source.status || BLUEPRINT_STATUSES.PLANNED),
    docs: normalizeList(source.docs),
    summary: normalizeText(source.summary),
    popularMethods: normalizeList(source.popularMethods),
    entities: normalizeList(source.entities),
    features: normalizeFeatures(source.features),
    notes: appendBlueprintNotes(
      source.notes,
      'Large statement exports, sensitive reveal payloads, generated content, and fetched provider payloads must stay outside workbook/runtimeWorkbook; keep only metadata plus artifact/cache refs in cells.',
    ),
  };
}

export const leadtoneCardsBlueprint = defineCardProviderBlueprint({
  ...cardsProviderMetadata,
  id: 'leadtone-cards',
  providerKey: 'leadtone',
  status: BLUEPRINT_STATUSES.IMPLEMENTED,
  maturity: 'production',
  notes: [
    'Implements KYC-driven issuance, PAN reveal preview, top-up details, operator page, and review queue.',
    'Acts as the reference implementation for the generic card-provider template.',
  ],
});

export const wisePlatformCardsBlueprint = defineCardProviderBlueprint({
  ...wiseCardsProviderMetadata,
  id: 'wise-platform-cards',
  providerKey: 'wise',
  status: BLUEPRINT_STATUSES.IMPLEMENTED,
  maturity: 'alpha',
  notes: [
    'Implements cards, card order listing, card programs, permissions, transactions, and basic card status actions.',
    'Sensitive card details remain a separate JWE/SCA flow and are not yet exposed through a MetaCells reveal page.',
    'Wise models issuance through card orders and card programs rather than a single create-card call.',
  ],
});

export const revolutBusinessCardsBlueprint = defineCardProviderBlueprint({
  ...revolutCardsProviderMetadata,
  id: 'revolut-business-cards',
  providerKey: 'revolut',
  status: BLUEPRINT_STATUSES.IMPLEMENTED,
  maturity: 'alpha',
  notes: [
    'Implements card listing, details, sensitive details, create/update settings, contacts, references, and core card-state actions.',
    'Revolut supports references and contacts, which map cleanly into generic company-card ownership and spend attribution concepts.',
    'Cards API is not available in sandbox and may require explicit enablement from Revolut support.',
  ],
});

const CARD_PROVIDER_BLUEPRINTS = [
  leadtoneCardsBlueprint,
  wisePlatformCardsBlueprint,
  revolutBusinessCardsBlueprint,
];

export function getAvailableCardProviderBlueprints() {
  return CARD_PROVIDER_BLUEPRINTS.slice();
}

export function getCardProviderBlueprintById(providerId) {
  const target = normalizeText(providerId);
  return (
    CARD_PROVIDER_BLUEPRINTS.find((item) => item.id === target || item.connectorId === target) ||
    null
  );
}
