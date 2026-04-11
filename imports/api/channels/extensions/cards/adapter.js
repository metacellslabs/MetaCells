import {
  createCardsKycMiddleware,
  pollCardsTransactions,
  resolveCardsFormulaInvocation,
  testCardsConnection,
} from './server.js';
import { defineCardProviderAdapter } from '../card-provider/template.js';
import { cardsProviderMetadata } from './metadata.js';
import { cardsChannelFormulaDefinitions } from './formulas.js';

export const cardsProviderAdapter = defineCardProviderAdapter({
  ...cardsProviderMetadata,
  formulaDefinitions: cardsChannelFormulaDefinitions,
  testConnection: testCardsConnection,
  poll: pollCardsTransactions,
  resolveFormulaInvocation: resolveCardsFormulaInvocation,
  middlewareFactory: createCardsKycMiddleware,
});
