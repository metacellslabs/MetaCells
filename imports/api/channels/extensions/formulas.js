import { cardsChannelFormulaDefinitions } from './cards/formulas.js';
import { googleDriveChannelFormulaDefinitions } from './googledrive/formulas.js';
import { googlePlacesChannelFormulaDefinitions } from './google-places/formulas.js';
import { instagramChannelFormulaDefinitions } from './instagram/formulas.js';
import { linkedinChannelFormulaDefinitions } from './linkedin/formulas.js';
import { revolutCardsChannelFormulaDefinitions } from './revolut-cards/formulas.js';
import { voiceChannelFormulaDefinitions } from './voice/formulas.js';
import { wiseCardsChannelFormulaDefinitions } from './wise-cards/formulas.js';
import { isChannelFormulaDefinitionAvailable } from '../../extensions/availability.js';

const CHANNEL_FORMULAS = [
  ...cardsChannelFormulaDefinitions,
  ...googleDriveChannelFormulaDefinitions,
  ...googlePlacesChannelFormulaDefinitions,
  ...instagramChannelFormulaDefinitions,
  ...linkedinChannelFormulaDefinitions,
  ...revolutCardsChannelFormulaDefinitions,
  ...voiceChannelFormulaDefinitions,
  ...wiseCardsChannelFormulaDefinitions,
];

export function getRegisteredChannelFormulaDefinitions() {
  return CHANNEL_FORMULAS.filter((definition) =>
    isChannelFormulaDefinitionAvailable(definition),
  );
}
