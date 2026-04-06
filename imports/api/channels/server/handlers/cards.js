import { defineChannelHandler } from '../handler-definition.js';
import {
  pollCardsTransactions,
  testCardsConnection,
} from '../../../cards/index.js';

export default defineChannelHandler({
  id: 'cards',
  name: 'CARDS',
  summary: 'Poll Leadtone card lifecycle and transactions into channel events.',
  docs: ['Leadtone Card Platform API'],
  popularMethods: ['GET /api/v1/users', 'GET /api/v1/cards/:id/transactions'],
  capabilities: {
    test: true,
    send: false,
    receive: true,
    subscribe: false,
    poll: true,
    normalizeEvent: true,
    search: true,
    attachments: false,
    oauth: false,
    actions: ['test', 'poll', 'search'],
    entities: ['card', 'transaction', 'kyc-session'],
  },
  async testConnection({ settings }) {
    return testCardsConnection(settings);
  },
  async poll({ channel, settings }) {
    return pollCardsTransactions(channel, settings);
  },
  async normalizeEvent({ channel, payload }) {
    const source = payload && typeof payload === 'object' ? payload : {};
    return {
      event: String(source.event || 'card.event'),
      message: {
        channelId: String((channel && channel.id) || ''),
        connectorId: 'cards',
        event: String(source.event || 'card.event'),
        label: String((channel && channel.label) || 'cards'),
        messageId: String(source.messageId || ''),
        subject: String(source.subject || ''),
        text: String(source.text || ''),
        date: String(source.date || ''),
        data: source.data && typeof source.data === 'object' ? source.data : {},
      },
    };
  },
});
