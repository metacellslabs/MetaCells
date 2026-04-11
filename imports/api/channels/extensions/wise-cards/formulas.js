import { createGenericCardProviderFormulaDefinitions } from '../card-provider/template.js';

const CONNECTOR_ID = 'wise-cards';
const CHANNEL_LABEL = 'wise-cards';

function scalarText(args, helpers, index) {
  return String(
    helpers.firstScalar(args[index]) == null ? '' : helpers.firstScalar(args[index]),
  ).trim();
}

function scalarNumber(args, helpers, index) {
  return Number(helpers.firstScalar(args[index])) || 0;
}

function scalarJsonText(args, helpers, index) {
  return scalarText(args, helpers, index);
}

const FORMULA_SPECS = [
  {
    name: 'WISE_CARDS',
    signature: 'WISE_CARDS([profileId])',
    summary: 'Lists Wise cards for a profile or the configured default profile.',
    examples: ['`=WISE_CARDS()`', '`=WISE_CARDS(14575282)`'],
    buildPayload: ({ args, helpers }) => ({
      kind: 'list',
      profileId: scalarNumber(args, helpers, 0),
      channelLabel: CHANNEL_LABEL,
      statusText: 'Loading Wise cards...',
    }),
  },
  {
    name: 'WISE_CARD_DETAILS',
    signature: 'WISE_CARD_DETAILS(cardToken, [profileId])',
    summary: 'Shows Wise card details as a spill range.',
    examples: ['`=WISE_CARD_DETAILS(A2)`', '`=WISE_CARD_DETAILS("card-token", 14575282)`'],
    buildPayload: ({ args, helpers }) => {
      const cardToken = scalarText(args, helpers, 0);
      if (!cardToken) return null;
      return {
        kind: 'details',
        cardToken,
        profileId: scalarNumber(args, helpers, 1),
        channelLabel: CHANNEL_LABEL,
        statusText: 'Loading Wise card details...',
      };
    },
  },
  {
    name: 'WISE_CARD_STATUS',
    signature: 'WISE_CARD_STATUS(cardToken, [profileId])',
    summary: 'Shows compact Wise card status details.',
    examples: ['`=WISE_CARD_STATUS(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardToken = scalarText(args, helpers, 0);
      if (!cardToken) return null;
      return {
        kind: 'card-status',
        cardToken,
        profileId: scalarNumber(args, helpers, 1),
        channelLabel: CHANNEL_LABEL,
        statusText: 'Loading Wise card status...',
      };
    },
  },
  {
    name: 'WISE_TRANSACTIONS',
    signature: 'WISE_TRANSACTIONS(cardToken, [profileId])',
    summary: 'Lists Wise transactions for a card.',
    examples: ['`=WISE_TRANSACTIONS(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardToken = scalarText(args, helpers, 0);
      if (!cardToken) return null;
      return {
        kind: 'transactions',
        cardToken,
        profileId: scalarNumber(args, helpers, 1),
        channelLabel: CHANNEL_LABEL,
        statusText: 'Loading Wise transactions...',
      };
    },
  },
  {
    name: 'WISE_CARD_PERMISSIONS',
    signature: 'WISE_CARD_PERMISSIONS(cardToken, [profileId])',
    summary: 'Shows Wise spending permissions for a card.',
    examples: ['`=WISE_CARD_PERMISSIONS(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardToken = scalarText(args, helpers, 0);
      if (!cardToken) return null;
      return {
        kind: 'permissions',
        cardToken,
        profileId: scalarNumber(args, helpers, 1),
        channelLabel: CHANNEL_LABEL,
        statusText: 'Loading Wise permissions...',
      };
    },
  },
  {
    name: 'WISE_CARD_PROGRAMS',
    signature: 'WISE_CARD_PROGRAMS([profileId])',
    summary: 'Lists available Wise card programs for a profile.',
    examples: ['`=WISE_CARD_PROGRAMS()`', '`=WISE_CARD_PROGRAMS(14575282)`'],
    buildPayload: ({ args, helpers }) => ({
      kind: 'programs',
      profileId: scalarNumber(args, helpers, 0),
      channelLabel: CHANNEL_LABEL,
      statusText: 'Loading Wise card programs...',
    }),
  },
  {
    name: 'WISE_CARD_ORDERS',
    signature: 'WISE_CARD_ORDERS([profileId])',
    summary: 'Lists Wise card orders for a profile.',
    examples: ['`=WISE_CARD_ORDERS()`', '`=WISE_CARD_ORDERS(14575282)`'],
    buildPayload: ({ args, helpers }) => ({
      kind: 'orders',
      profileId: scalarNumber(args, helpers, 0),
      channelLabel: CHANNEL_LABEL,
      statusText: 'Loading Wise card orders...',
    }),
  },
  {
    name: 'WISE_CARD_ORDER_DETAILS',
    signature: 'WISE_CARD_ORDER_DETAILS(cardOrderId, [profileId])',
    summary: 'Shows Wise card order details as a spill range.',
    examples: ['`=WISE_CARD_ORDER_DETAILS(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardOrderId = scalarText(args, helpers, 0);
      if (!cardOrderId) return null;
      return {
        kind: 'order-details',
        cardOrderId,
        profileId: scalarNumber(args, helpers, 1),
        channelLabel: CHANNEL_LABEL,
        statusText: 'Loading Wise card order...',
      };
    },
  },
  {
    name: 'WISE_CARD_OPS',
    signature: 'WISE_CARD_OPS(cardToken, [profileId])',
    summary: 'Returns a clickable Wise operator page link for one card.',
    examples: ['`=WISE_CARD_OPS(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardToken = scalarText(args, helpers, 0);
      if (!cardToken) return null;
      return {
        kind: 'ops',
        cardToken,
        profileId: scalarNumber(args, helpers, 1),
        channelLabel: CHANNEL_LABEL,
        statusText: 'Preparing Wise card ops page...',
      };
    },
  },
  {
    name: 'WISE_ORDER_EDITOR',
    signature: 'WISE_ORDER_EDITOR([profileId])',
    summary: 'Returns a link to the Wise structured card-order editor page.',
    examples: ['`=WISE_ORDER_EDITOR()`', '`=WISE_ORDER_EDITOR(14575282)`'],
    buildPayload: ({ args, helpers }) => ({
      kind: 'order-editor',
      profileId: scalarNumber(args, helpers, 0),
      channelLabel: CHANNEL_LABEL,
      statusText: 'Preparing Wise order editor...',
    }),
  },
  {
    name: 'WISE_PERMISSIONS_EDITOR',
    signature: 'WISE_PERMISSIONS_EDITOR(cardToken, [profileId])',
    summary: 'Returns a link to the Wise structured permissions editor page.',
    examples: ['`=WISE_PERMISSIONS_EDITOR(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardToken = scalarText(args, helpers, 0);
      if (!cardToken) return null;
      return {
        kind: 'permissions-editor',
        cardToken,
        profileId: scalarNumber(args, helpers, 1),
        channelLabel: CHANNEL_LABEL,
        statusText: 'Preparing Wise permissions editor...',
      };
    },
  },
  {
    name: 'WISE_CARD_REVEAL',
    signature: 'WISE_CARD_REVEAL(cardToken, [profileId])',
    summary: 'Returns a local Wise sensitive-details page link for one card.',
    examples: ['`=WISE_CARD_REVEAL(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardToken = scalarText(args, helpers, 0);
      if (!cardToken) return null;
      return {
        kind: 'reveal',
        cardToken,
        profileId: scalarNumber(args, helpers, 1),
        channelLabel: CHANNEL_LABEL,
        statusText: 'Preparing Wise sensitive-details page...',
      };
    },
  },
  {
    name: 'WISE_RSA_KEY',
    signature: 'WISE_RSA_KEY()',
    summary: 'Fetches Wise RSA encryption key metadata for sensitive-card-data flows.',
    examples: ['`=WISE_RSA_KEY()`'],
    buildPayload: ({ args, helpers }) => ({
      kind: 'rsa-key',
      profileId: scalarNumber(args, helpers, 0),
      channelLabel: CHANNEL_LABEL,
      statusText: 'Loading Wise RSA key...',
    }),
  },
  {
    name: 'WISE_CARD_ORDER_REQUIREMENTS',
    signature: 'WISE_CARD_ORDER_REQUIREMENTS(cardOrderId, [profileId])',
    summary: 'Lists Wise requirement statuses for a card order.',
    examples: ['`=WISE_CARD_ORDER_REQUIREMENTS(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardOrderId = scalarText(args, helpers, 0);
      if (!cardOrderId) return null;
      return {
        kind: 'order-requirements',
        cardOrderId,
        profileId: scalarNumber(args, helpers, 1),
        channelLabel: CHANNEL_LABEL,
        statusText: 'Loading Wise order requirements...',
      };
    },
  },
  {
    name: 'WISE_CREATE_CARD_ORDER',
    signature:
      'WISE_CREATE_CARD_ORDER(program, cardHolderName, phoneNumber, addressJson, [profileId], [embossedName], [cardHolderProfileId], [lifetimeLimit])',
    summary: 'Creates a Wise card order.',
    examples: [
      '`=WISE_CREATE_CARD_ORDER("VISA_DEBIT_BUSINESS_UK_1_PHYSICAL_CARDS_API","John Smith","+441234567890",E2)`',
    ],
    buildPayload: ({ args, helpers }) => {
      const program = scalarText(args, helpers, 0);
      const cardHolderName = scalarText(args, helpers, 1);
      const phoneNumber = scalarText(args, helpers, 2);
      const addressJson = scalarJsonText(args, helpers, 3);
      if (!program || !cardHolderName || !phoneNumber || !addressJson) return null;
      return {
        kind: 'create-order',
        program,
        cardHolderName,
        phoneNumber,
        addressJson,
        profileId: scalarNumber(args, helpers, 4),
        embossedName: scalarText(args, helpers, 5),
        cardHolderProfileId: scalarNumber(args, helpers, 6),
        lifetimeLimit: scalarNumber(args, helpers, 7),
        channelLabel: CHANNEL_LABEL,
        statusText: 'Creating Wise card order...',
      };
    },
  },
  {
    name: 'WISE_CANCEL_CARD_ORDER',
    signature: 'WISE_CANCEL_CARD_ORDER(cardOrderId, [profileId])',
    summary: 'Cancels a Wise card order.',
    examples: ['`=WISE_CANCEL_CARD_ORDER(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardOrderId = scalarText(args, helpers, 0);
      if (!cardOrderId) return null;
      return {
        kind: 'cancel-order',
        cardOrderId,
        profileId: scalarNumber(args, helpers, 1),
        channelLabel: CHANNEL_LABEL,
        statusText: 'Cancelling Wise card order...',
      };
    },
  },
  {
    name: 'WISE_UPDATE_CARD_PERMISSIONS',
    signature: 'WISE_UPDATE_CARD_PERMISSIONS(cardToken, permissionsJson, [profileId])',
    summary: 'Bulk updates Wise spending permissions for a card.',
    examples: [
      '`=WISE_UPDATE_CARD_PERMISSIONS(A2,"[{""type"":""ECOM"",""isEnabled"":true},{""type"":""ATM_WITHDRAWAL"",""isEnabled"":false}]")`',
    ],
    buildPayload: ({ args, helpers }) => {
      const cardToken = scalarText(args, helpers, 0);
      const permissionsJson = scalarJsonText(args, helpers, 1);
      if (!cardToken || !permissionsJson) return null;
      return {
        kind: 'update-permissions',
        cardToken,
        permissionsJson,
        profileId: scalarNumber(args, helpers, 2),
        channelLabel: CHANNEL_LABEL,
        statusText: 'Updating Wise permissions...',
      };
    },
  },
  {
    name: 'WISE_CARD_PRODUCTION',
    signature: 'WISE_CARD_PRODUCTION(cardToken, [profileId])',
    summary: 'Shows Wise kiosk production status for a card.',
    examples: ['`=WISE_CARD_PRODUCTION(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardToken = scalarText(args, helpers, 0);
      if (!cardToken) return null;
      return {
        kind: 'production-status',
        cardToken,
        profileId: scalarNumber(args, helpers, 1),
        channelLabel: CHANNEL_LABEL,
        statusText: 'Loading Wise production status...',
      };
    },
  },
  {
    name: 'WISE_PRODUCE_CARD',
    signature: 'WISE_PRODUCE_CARD(cardToken, kioskId, [profileId])',
    summary: 'Sends a Wise card to kiosk production.',
    examples: ['`=WISE_PRODUCE_CARD(A2,"WIS00001")`'],
    buildPayload: ({ args, helpers }) => {
      const cardToken = scalarText(args, helpers, 0);
      const kioskId = scalarText(args, helpers, 1);
      if (!cardToken || !kioskId) return null;
      return {
        kind: 'produce-card',
        cardToken,
        kioskId,
        profileId: scalarNumber(args, helpers, 2),
        channelLabel: CHANNEL_LABEL,
        statusText: 'Sending Wise card to production...',
      };
    },
  },
  {
    name: 'WISE_FREEZE_CARD',
    signature: 'WISE_FREEZE_CARD(cardToken, [profileId])',
    summary: 'Updates a Wise card status to FROZEN.',
    examples: ['`=WISE_FREEZE_CARD(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardToken = scalarText(args, helpers, 0);
      if (!cardToken) return null;
      return {
        kind: 'freeze-card',
        cardToken,
        profileId: scalarNumber(args, helpers, 1),
        channelLabel: CHANNEL_LABEL,
        statusText: 'Freezing Wise card...',
      };
    },
  },
  {
    name: 'WISE_UNFREEZE_CARD',
    signature: 'WISE_UNFREEZE_CARD(cardToken, [profileId])',
    summary: 'Updates a Wise card status to ACTIVE.',
    examples: ['`=WISE_UNFREEZE_CARD(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardToken = scalarText(args, helpers, 0);
      if (!cardToken) return null;
      return {
        kind: 'unfreeze-card',
        cardToken,
        profileId: scalarNumber(args, helpers, 1),
        channelLabel: CHANNEL_LABEL,
        statusText: 'Unfreezing Wise card...',
      };
    },
  },
  {
    name: 'WISE_BLOCK_CARD',
    signature: 'WISE_BLOCK_CARD(cardToken, [profileId])',
    summary: 'Updates a Wise card status to BLOCKED.',
    examples: ['`=WISE_BLOCK_CARD(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardToken = scalarText(args, helpers, 0);
      if (!cardToken) return null;
      return {
        kind: 'block-card',
        cardToken,
        profileId: scalarNumber(args, helpers, 1),
        channelLabel: CHANNEL_LABEL,
        statusText: 'Blocking Wise card...',
      };
    },
  },
  {
    name: 'WISE_ACTIVATE_CARD',
    signature: 'WISE_ACTIVATE_CARD(cardToken, [profileId])',
    summary: 'Updates a Wise card status to ACTIVE.',
    examples: ['`=WISE_ACTIVATE_CARD(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardToken = scalarText(args, helpers, 0);
      if (!cardToken) return null;
      return {
        kind: 'activate-card',
        cardToken,
        profileId: scalarNumber(args, helpers, 1),
        channelLabel: CHANNEL_LABEL,
        statusText: 'Activating Wise card...',
      };
    },
  },
];

export const wiseCardsChannelFormulaDefinitions =
  createGenericCardProviderFormulaDefinitions({
    connectorId: CONNECTOR_ID,
    formulas: FORMULA_SPECS,
  });
