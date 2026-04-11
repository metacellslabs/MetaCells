import { createCardProviderChannelHandler } from '../../extensions/card-provider/template.js';
import { cardsProviderAdapter } from '../../extensions/cards/adapter.js';

export default createCardProviderChannelHandler(cardsProviderAdapter);
