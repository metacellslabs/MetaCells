import { cardsProviderAdapter } from '../cards/adapter.js';
import { revolutCardsProviderAdapter } from '../revolut-cards/adapter.js';
import { wiseCardsProviderAdapter } from '../wise-cards/adapter.js';
import {
  getAvailableCardProviderBlueprints,
  getCardProviderBlueprintById,
} from './catalog.js';

const REGISTERED_CARD_PROVIDER_ADAPTERS = [
  cardsProviderAdapter,
  wiseCardsProviderAdapter,
  revolutCardsProviderAdapter,
];

export function getRegisteredCardProviderAdapters() {
  return REGISTERED_CARD_PROVIDER_ADAPTERS.slice();
}

export function getRegisteredCardProviderAdapterByConnectorId(connectorId) {
  const target = String(connectorId || '').trim();
  return REGISTERED_CARD_PROVIDER_ADAPTERS.find((item) => item.connectorId === target) || null;
}

export {
  getAvailableCardProviderBlueprints,
  getCardProviderBlueprintById,
};
