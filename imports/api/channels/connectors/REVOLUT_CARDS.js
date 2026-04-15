import { defineChannelConnector } from './definition.js';
import { buildGenericCardProviderHelp } from '../extensions/card-provider/template.js';
import { revolutCardsProviderMetadata } from '../extensions/revolut-cards/metadata.js';
import { getPublicAppBaseUrl } from '../../../../lib/service-defaults.js';

export default defineChannelConnector({
  id: 'revolut-cards',
  type: 'revolut-cards',
  name: 'REVOLUT_CARDS',
  providerTemplate: 'card-provider',
  providerFeatures: revolutCardsProviderMetadata.features,
  description:
    'Revolut Business card integration for business cards, settings, contacts, references, and sensitive details.',
  packageName: 'Revolut Business Cards',
  supportsReceive: true,
  supportsSend: false,
  capabilities: revolutCardsProviderMetadata.capabilities,
  settingsFields: [
    {
      key: 'label',
      label: 'Channel label',
      type: 'text',
      placeholder: 'revolut-cards',
      defaultValue: 'revolut-cards',
    },
    { key: 'enabled', label: 'Enabled', type: 'checkbox', defaultValue: true },
    {
      key: 'environment',
      label: 'Environment',
      type: 'select',
      defaultValue: 'prod',
      options: [
        { value: 'prod', label: 'Production' },
        { value: 'sandbox', label: 'Sandbox' },
      ],
    },
    {
      key: 'sandboxApiBaseUrl',
      label: 'Sandbox API base URL',
      type: 'text',
      placeholder: 'https://sandbox-b2b.revolut.com/api/1.0',
      defaultValue: 'https://sandbox-b2b.revolut.com/api/1.0',
      helpText: 'Revolut Cards API is documented as unavailable in sandbox. Keep this only for completeness.',
    },
    {
      key: 'sandboxApiToken',
      label: 'Sandbox client token',
      type: 'password',
      placeholder: 'sandbox bearer token',
      defaultValue: '',
      helpText: 'Use a Revolut Business client token with Cards scopes.',
    },
    {
      key: 'prodApiBaseUrl',
      label: 'Production API base URL',
      type: 'text',
      placeholder: 'https://b2b.revolut.com/api/1.0',
      defaultValue: 'https://b2b.revolut.com/api/1.0',
    },
    {
      key: 'prodApiToken',
      label: 'Production client token',
      type: 'password',
      placeholder: 'production bearer token',
      defaultValue: '',
      helpText: 'Use a Revolut Business client token with WRITE and READ_SENSITIVE_CARD_DATA scopes as needed.',
    },
    {
      key: 'publicBaseUrl',
      label: 'Public app base URL',
      type: 'text',
      placeholder: getPublicAppBaseUrl(),
      defaultValue: getPublicAppBaseUrl(),
    },
  ],
  searchParams: ['query', 'limit'],
  mentioningFormulas: [
    '`=REVOLUT_CARDS()`',
    '`=REVOLUT_CARD_DETAILS("card-id")`',
    '`=REVOLUT_CARD_REVEAL("card-id")`',
    '`=REVOLUT_CREATE_CARD("{...}")`',
  ],
  help: buildGenericCardProviderHelp({
    providerName: 'Revolut Business',
    extraHelp: [
      '`REVOLUT_*` uses a provider-specific namespace to avoid collisions with other card providers in MetaCells.',
      'Revolut Cards API is officially not available in sandbox and may require explicit enablement from Revolut support.',
      '`=REVOLUT_CREATE_CARD(payloadJson)` expects a JSON object matching Revolut create-card fields such as `request_id`, `virtual`, `holder_id`, `contact_ids`, `label`, `references`, and `spending_limits`.',
      '`=REVOLUT_UPDATE_CARD(cardId, payloadJson)` is the generic settings update primitive for label, accounts, categories, spending limits, merchant locks, and spending period.',
      '`=REVOLUT_UPDATE_CARD_CONTACTS(cardId, contactIdsJson)` replaces the full contacts list.',
      '`=REVOLUT_UPDATE_CARD_REFERENCES(cardId, referencesJson)` replaces the full references list.',
      '`=REVOLUT_CARD_SENSITIVE(cardId)` and `REVOLUT_CARD_REVEAL(cardId)` require a token with `READ_SENSITIVE_CARD_DATA` scope.',
    ],
  }),
});
