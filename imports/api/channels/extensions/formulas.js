import { cardsChannelFormulaDefinitions } from './cards/formulas.js';
import { googleDriveChannelFormulaDefinitions } from './googledrive/formulas.js';
import { instagramChannelFormulaDefinitions } from './instagram/formulas.js';
import { revolutCardsChannelFormulaDefinitions } from './revolut-cards/formulas.js';
import { wiseCardsChannelFormulaDefinitions } from './wise-cards/formulas.js';

const CHANNEL_FORMULAS = [
  ...cardsChannelFormulaDefinitions,
  ...googleDriveChannelFormulaDefinitions,
  ...instagramChannelFormulaDefinitions,
  ...revolutCardsChannelFormulaDefinitions,
  ...wiseCardsChannelFormulaDefinitions,
];

export function getRegisteredChannelFormulaDefinitions() {
  return CHANNEL_FORMULAS.slice();
}
