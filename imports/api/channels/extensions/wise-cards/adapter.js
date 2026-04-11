import { defineCardProviderAdapter } from '../card-provider/template.js';
import { wiseCardsProviderMetadata } from './metadata.js';
import { wiseCardsChannelFormulaDefinitions } from './formulas.js';
import {
  createWiseCardsMiddleware,
  resolveWiseCardsFormulaInvocation,
  testWiseConnection,
} from './server.js';

export const wiseCardsProviderAdapter = defineCardProviderAdapter({
  ...wiseCardsProviderMetadata,
  formulaDefinitions: wiseCardsChannelFormulaDefinitions,
  testConnection: testWiseConnection,
  resolveFormulaInvocation: resolveWiseCardsFormulaInvocation,
  middlewareFactory: createWiseCardsMiddleware,
});
