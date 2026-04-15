import { defineChannelConnector } from './definition.js';
import {
  buildGenericCardProviderHelp,
  buildGenericCardProviderSettingsFields,
} from '../extensions/card-provider/template.js';
import { cardsProviderMetadata } from '../extensions/cards/metadata.js';
import { getPublicAppBaseUrl } from '../../../../lib/service-defaults.js';

export default defineChannelConnector({
  id: 'cards',
  type: 'cards',
  name: 'CARDS',
  providerTemplate: 'card-provider',
  providerFeatures: cardsProviderMetadata.features,
  description:
    'Leadtone card issuance and transaction feed integration for KYC-driven card provisioning.',
  packageName: 'Leadtone Card Platform API',
  supportsReceive: true,
  supportsSend: false,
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
  settingsFields: buildGenericCardProviderSettingsFields({
    providerName: 'Leadtone',
    defaultLabel: 'cards',
    sandboxApiBaseUrl: 'https://partner-api.staging.portal.leadtonegroup.com/v1',
    publicBaseUrl: getPublicAppBaseUrl(),
    extraFields: [
      {
        key: 'sandboxDefaultUserId',
        label: 'Sandbox default user ID',
        type: 'number',
        placeholder: '42',
        defaultValue: '',
      },
      {
        key: 'sandboxDefaultOtpPhoneNumberDialCode',
        label: 'Sandbox default OTP dial code',
        type: 'text',
        placeholder: '1',
        defaultValue: '',
      },
      {
        key: 'sandboxDefaultOtpPhoneNumberNumber',
        label: 'Sandbox default OTP phone number',
        type: 'password',
        placeholder: '5551234567',
        defaultValue: '',
      },
      {
        key: 'prodDefaultUserId',
        label: 'Production default user ID',
        type: 'number',
        placeholder: '42',
        defaultValue: '',
      },
      {
        key: 'prodDefaultOtpPhoneNumberDialCode',
        label: 'Production default OTP dial code',
        type: 'text',
        placeholder: '1',
        defaultValue: '',
      },
      {
        key: 'prodDefaultOtpPhoneNumberNumber',
        label: 'Production default OTP phone number',
        type: 'password',
        placeholder: '5551234567',
        defaultValue: '',
      },
      {
        key: 'sumsubSdkUrl',
        label: 'Sumsub SDK script URL',
        type: 'text',
        placeholder: 'https://static.sumsub.com/idensic/static/sns-websdk-builder.js',
        defaultValue: 'https://static.sumsub.com/idensic/static/sns-websdk-builder.js',
      },
    ],
  }),
  searchParams: ['query', 'limit'],
  mentioningFormulas: [
    '`=CARD("John Doe")`',
    '`=TRANSACTIONS("card-id")`',
    '`=TOPUP_DETAILS("card-id")`',
    '# /cards include one row per new card transaction',
  ],
  help: buildGenericCardProviderHelp({
    providerName: 'Leadtone',
    extraHelp: [
      'MetaCells keeps backward compatibility with the old single-environment CARDS fields, but new setups should use the separate sandbox/production credentials.',
      '`=CARD("John Doe")` starts or resumes KYC/card issuance for a matching Leadtone user and eventually stores card data in the formula cell.',
      '`=TRANSACTIONS(cardId)` spills the card transaction history.',
      '`=TOPUP_DETAILS(cardId)` spills crypto top-up details for all supported currencies visible to the current environment credentials.',
      'The formula returns a MetaCells KYC handoff link that launches an embedded Sumsub WebSDK using the token returned by the provider KYC start endpoint.',
      'Configure `sumsubSdkUrl` only if you need to override the default Sumsub WebSDK script URL.',
      'After KYC reaches `PASSED`, MetaCells can call card creation immediately; there is no extra intermediate wait state in the current provider flow.',
      'When a cell is bound to the `cards` channel in incoming mode, `/cards/webhook` can trigger an immediate transaction refresh after balance webhooks, and polling remains enabled as a fallback.',
      'OTP phone values are not expected from `GET /api/v1/users`. Provide the phone number your product binds to the card, either per issuance or through the channel defaults.',
      'The provider currently emits webhooks for balance changes, not dedicated transaction-status events, so MetaCells follows the webhook-then-fetch-transactions pattern.',
      '3DS approval is not handled through the provider API in the current flow, and `GET /api/v1/cards/{id}/3ds-forwarding` is not required for sandbox testing.',
      'MetaCells still avoids reissuing a card once a provider card ID has already been stored for the issuance record.',
    ],
  }),
});
