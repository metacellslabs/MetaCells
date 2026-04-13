export {
  buildCapabilityMap,
  buildOperationResult,
  normalizeChannelCapability,
  normalizeChannelComment,
  normalizeChannelConnectionField,
  normalizeChannelConnectionSchema,
  normalizeChannelConnectionStatus,
  normalizeChannelDescription,
  normalizeChannelEvent,
  normalizeChannelFile,
  normalizeChannelObject,
  normalizeChannelThread,
  normalizeChannelUser,
  UNIVERSAL_EVENT_TYPES,
} from './models.js';

export {
  buildApiKeyConnectionSchema,
  buildOAuthConnectionSchema,
  buildSshConnectionSchema,
  buildTokenConnectionSchema,
  field,
} from './connection-schemas.js';

export { UniversalChannel } from './base.js';
export {
  createUniversalChannelAdapter,
  createUniversalChannelFromRecord,
  listUniversalChannelDefinitions,
  normalizeEventType,
} from './adapters.js';
export { ChannelFactory, createChannel } from './factory.js';
