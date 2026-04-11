import { defineCardProviderAdapter } from '../card-provider/template.js';
import { revolutCardsProviderMetadata } from './metadata.js';
import { revolutCardsChannelFormulaDefinitions } from './formulas.js';
import {
  createRevolutCardsMiddleware,
  resolveRevolutCardsFormulaInvocation,
  testRevolutConnection,
} from './server.js';

export const revolutCardsProviderAdapter = defineCardProviderAdapter({
  ...revolutCardsProviderMetadata,
  formulaDefinitions: revolutCardsChannelFormulaDefinitions,
  testConnection: testRevolutConnection,
  resolveFormulaInvocation: resolveRevolutCardsFormulaInvocation,
  middlewareFactory: createRevolutCardsMiddleware,
});
