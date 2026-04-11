import { createGenericCardProviderFormulaDefinitions } from '../card-provider/template.js';

const CARDS_CONNECTOR_ID = 'cards';

function scalarText(args, helpers, index) {
  return String(
    helpers.firstScalar(args[index]) == null ? '' : helpers.firstScalar(args[index]),
  ).trim();
}

function scalarNumber(args, helpers, index) {
  return Number(helpers.firstScalar(args[index])) || 0;
}

const FORMULA_SPECS = [
  {
    name: 'CARD',
    signature: 'CARD(name)',
    summary:
      'Starts or resumes Leadtone KYC and card issuance for the configured CARDS Default user ID and uses the formula argument as the card name.',
    examples: ['`=CARD("John Doe")`', '`=CARD("Travel Card")`'],
    buildPayload: ({ args, helpers }) => {
      const cardName = scalarText(args, helpers, 0);
      if (!cardName) return null;
      return {
        kind: 'issue',
        cardName,
        channelLabel: CARDS_CONNECTOR_ID,
        statusText: 'Preparing card KYC...',
      };
    },
  },
  {
    name: 'CARDS',
    signature: 'CARDS()',
    summary: 'Lists CARDS channel cards as a spill range.',
    examples: ['`=CARDS()`'],
    buildPayload: () => ({
      kind: 'list',
      channelLabel: CARDS_CONNECTOR_ID,
      statusText: 'Loading cards...',
    }),
  },
  {
    name: 'CARD_DETAILS',
    signature: 'CARD_DETAILS(cardId)',
    summary: 'Shows full CARDS card details as a spill range.',
    examples: ['`=CARD_DETAILS("8b8848b0-0cf3-41d1-a7ee-61e90d67fac8")`', '`=CARD_DETAILS(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'details', cardId, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Loading card details...' };
    },
  },
  {
    name: 'CARD_PAN',
    signature: 'CARD_PAN(cardId)',
    summary: 'Returns the secure provider URL for revealing full card PAN details.',
    examples: ['`=CARD_PAN("8b8848b0-0cf3-41d1-a7ee-61e90d67fac8")`', '`=CARD_PAN(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'pan', cardId, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Loading PAN reveal URL...' };
    },
  },
  {
    name: 'CARD_REVEAL',
    signature: 'CARD_REVEAL(cardId)',
    summary: 'Returns a clickable local preview link for full card PAN details.',
    examples: ['`=CARD_REVEAL("8b8848b0-0cf3-41d1-a7ee-61e90d67fac8")`', '`=CARD_REVEAL(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'reveal', cardId, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Preparing PAN preview...' };
    },
  },
  {
    name: 'CARD_OPS',
    signature: 'CARD_OPS(cardId)',
    summary: 'Returns a clickable local operator page link for card management.',
    examples: ['`=CARD_OPS("8b8848b0-0cf3-41d1-a7ee-61e90d67fac8")`', '`=CARD_OPS(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'ops', cardId, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Preparing card ops page...' };
    },
  },
  {
    name: 'TRANSACTIONS',
    signature: 'TRANSACTIONS(cardId)',
    summary: 'Lists transaction history for a CARDS card as a spill range.',
    examples: ['`=TRANSACTIONS("8b8848b0-0cf3-41d1-a7ee-61e90d67fac8")`', '`=TRANSACTIONS(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'transactions', cardId, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Loading transactions...' };
    },
  },
  {
    name: 'TOPUP_DETAILS',
    signature: 'TOPUP_DETAILS(cardId)',
    summary: 'Lists crypto top-up methods and deposit details for a CARDS card.',
    examples: ['`=TOPUP_DETAILS("8b8848b0-0cf3-41d1-a7ee-61e90d67fac8")`', '`=TOPUP_DETAILS(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'topup-details', cardId, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Loading top-up details...' };
    },
  },
  {
    name: 'USER_CARDS',
    signature: 'USER_CARDS(user)',
    summary: 'Lists cards for a user as a spill range.',
    examples: ['`=USER_CARDS("Iurii Zubarovskii")`', '`=USER_CARDS(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const userLookup = scalarText(args, helpers, 0);
      if (!userLookup) return null;
      return { kind: 'user-cards', userLookup, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Loading user cards...' };
    },
  },
  {
    name: 'CARD_STATUS',
    signature: 'CARD_STATUS(cardId)',
    summary: 'Shows compact status details for a card.',
    examples: ['`=CARD_STATUS("card-id")`', '`=CARD_STATUS(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'card-status', cardId, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Loading card status...' };
    },
  },
  {
    name: 'KYC_STATUS',
    signature: 'KYC_STATUS(userId)',
    summary: 'Shows KYC status for a user.',
    examples: ['`=KYC_STATUS(36)`', '`=KYC_STATUS(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const userId = scalarNumber(args, helpers, 0);
      if (!userId) return null;
      return { kind: 'kyc-status', userId, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Loading KYC status...' };
    },
  },
  {
    name: 'TRANSACTION_SUMMARY',
    signature: 'TRANSACTION_SUMMARY(cardId, [period])',
    summary: 'Shows transaction aggregates for a card.',
    examples: ['`=TRANSACTION_SUMMARY("card-id")`', '`=TRANSACTION_SUMMARY(A2, "30d")`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      const period = scalarText(args, helpers, 1);
      if (!cardId) return null;
      return { kind: 'transaction-summary', cardId, period, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Loading transaction summary...' };
    },
  },
  {
    name: 'ACCOUNT_HOLDER',
    signature: 'ACCOUNT_HOLDER()',
    summary: 'Shows company account holder limits and statistics.',
    examples: ['`=ACCOUNT_HOLDER()`'],
    buildPayload: () => ({
      kind: 'account-holder',
      channelLabel: CARDS_CONNECTOR_ID,
      statusText: 'Loading account holder...',
    }),
  },
  {
    name: 'TOPUP_CURRENCIES',
    signature: 'TOPUP_CURRENCIES()',
    summary: 'Lists supported crypto top-up currencies.',
    examples: ['`=TOPUP_CURRENCIES()`'],
    buildPayload: () => ({
      kind: 'topup-currencies',
      channelLabel: CARDS_CONNECTOR_ID,
      statusText: 'Loading top-up currencies...',
    }),
  },
  {
    name: 'CARD_BALANCE',
    signature: 'CARD_BALANCE(cardId)',
    summary: 'Shows real-time card balance.',
    examples: ['`=CARD_BALANCE("card-id")`', '`=CARD_BALANCE(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'card-balance', cardId, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Loading card balance...' };
    },
  },
  {
    name: 'CARD_3DS_STATUS',
    signature: 'CARD_3DS_STATUS(cardId)',
    summary: 'Shows 3DS forwarding status and OTP metadata for a card.',
    examples: ['`=CARD_3DS_STATUS("card-id")`', '`=CARD_3DS_STATUS(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'card-3ds-status', cardId, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Loading 3DS status...' };
    },
  },
  {
    name: 'CARD_LIMITS',
    signature: 'CARD_LIMITS(cardId)',
    summary: 'Shows configured limits for a card.',
    examples: ['`=CARD_LIMITS("card-id")`', '`=CARD_LIMITS(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'card-limits', cardId, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Loading card limits...' };
    },
  },
  {
    name: 'ACTIVATION_CODE',
    signature: 'ACTIVATION_CODE(cardId)',
    summary: 'Returns the activation code for a physical card.',
    examples: ['`=ACTIVATION_CODE("card-id")`', '`=ACTIVATION_CODE(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'activation-code', cardId, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Loading activation code...' };
    },
  },
  {
    name: 'ACTIVATE_CARD',
    signature: 'ACTIVATE_CARD(cardId, code)',
    summary: 'Activates a card using its activation code.',
    examples: ['`=ACTIVATE_CARD("card-id", "123456")`', '`=ACTIVATE_CARD(A2, B2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      const code = scalarText(args, helpers, 1);
      if (!cardId || !code) return null;
      return { kind: 'activate-card', cardId, code, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Activating card...' };
    },
  },
  {
    name: 'BLOCK_CARD',
    signature: 'BLOCK_CARD(cardId, [reason])',
    summary: 'Blocks a card.',
    examples: ['`=BLOCK_CARD("card-id", "Security review")`', '`=BLOCK_CARD(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      const reason = scalarText(args, helpers, 1);
      if (!cardId) return null;
      return { kind: 'block-card', cardId, reason, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Blocking card...' };
    },
  },
  {
    name: 'UNBLOCK_CARD',
    signature: 'UNBLOCK_CARD(cardId)',
    summary: 'Unblocks a card.',
    examples: ['`=UNBLOCK_CARD("card-id")`', '`=UNBLOCK_CARD(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'unblock-card', cardId, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Unblocking card...' };
    },
  },
  {
    name: 'FREEZE_CARD',
    signature: 'FREEZE_CARD(cardId)',
    summary: 'Freezes a card.',
    examples: ['`=FREEZE_CARD("card-id")`', '`=FREEZE_CARD(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'freeze-card', cardId, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Freezing card...' };
    },
  },
  {
    name: 'UNFREEZE_CARD',
    signature: 'UNFREEZE_CARD(cardId)',
    summary: 'Unfreezes a card.',
    examples: ['`=UNFREEZE_CARD("card-id")`', '`=UNFREEZE_CARD(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'unfreeze-card', cardId, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Unfreezing card...' };
    },
  },
  {
    name: 'UPDATE_3DS_PHONE',
    signature: 'UPDATE_3DS_PHONE(cardId, dialCode, phoneNumber)',
    summary: 'Updates OTP phone metadata used by 3DS forwarding.',
    examples: ['`=UPDATE_3DS_PHONE("card-id", "+852", "91234567")`', '`=UPDATE_3DS_PHONE(A2, B2, C2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      const dialCode = scalarText(args, helpers, 1);
      const phoneNumber = scalarText(args, helpers, 2);
      if (!cardId || !dialCode || !phoneNumber) return null;
      return {
        kind: 'update-3ds-phone',
        cardId,
        otpPhoneNumberDialCode: dialCode,
        otpPhoneNumberNumber: phoneNumber,
        channelLabel: CARDS_CONNECTOR_ID,
        statusText: 'Updating 3DS phone...',
      };
    },
  },
  {
    name: 'UPDATE_CARD_NAME',
    signature: 'UPDATE_CARD_NAME(cardId, name)',
    summary: 'Updates mutable card display name.',
    examples: ['`=UPDATE_CARD_NAME("card-id", "Team Travel Card")`', '`=UPDATE_CARD_NAME(A2, B2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      const name = scalarText(args, helpers, 1);
      if (!cardId || !name) return null;
      return { kind: 'update-card-name', cardId, name, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Updating card name...' };
    },
  },
  {
    name: 'DELETE_CARD',
    signature: 'DELETE_CARD(cardId)',
    summary: 'Deletes a card.',
    examples: ['`=DELETE_CARD("card-id")`', '`=DELETE_CARD(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'delete-card', cardId, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Deleting card...' };
    },
  },
  {
    name: 'UPDATE_CARD_PIN',
    signature: 'UPDATE_CARD_PIN(cardId, pin)',
    summary: 'Updates PIN for a physical card.',
    examples: ['`=UPDATE_CARD_PIN("card-id", "1234")`', '`=UPDATE_CARD_PIN(A2, B2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      const pin = scalarText(args, helpers, 1);
      if (!cardId || !pin) return null;
      return { kind: 'update-card-pin', cardId, pin, channelLabel: CARDS_CONNECTOR_ID, statusText: 'Updating card PIN...' };
    },
  },
  {
    name: 'PENDING_REVIEW',
    signature: 'PENDING_REVIEW([days])',
    summary: 'Lists non-final card events that may require operator review.',
    examples: ['`=PENDING_REVIEW()`', '`=PENDING_REVIEW(30)`'],
    buildPayload: ({ args, helpers }) => ({
      kind: 'pending-review',
      days: scalarNumber(args, helpers, 0) || 30,
      channelLabel: CARDS_CONNECTOR_ID,
      statusText: 'Loading review queue...',
    }),
  },
];

export const cardsChannelFormulaDefinitions = createGenericCardProviderFormulaDefinitions({
  connectorId: CARDS_CONNECTOR_ID,
  formulas: FORMULA_SPECS,
});
