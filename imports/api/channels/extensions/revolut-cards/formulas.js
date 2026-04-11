import { createGenericCardProviderFormulaDefinitions } from '../card-provider/template.js';

const CONNECTOR_ID = 'revolut-cards';
const CHANNEL_LABEL = 'revolut-cards';

function scalarText(args, helpers, index) {
  return String(
    helpers.firstScalar(args[index]) == null ? '' : helpers.firstScalar(args[index]),
  ).trim();
}

const FORMULA_SPECS = [
  {
    name: 'REVOLUT_CARDS',
    signature: 'REVOLUT_CARDS()',
    summary: 'Lists Revolut Business cards.',
    examples: ['`=REVOLUT_CARDS()`'],
    buildPayload: () => ({
      kind: 'list',
      channelLabel: CHANNEL_LABEL,
      statusText: 'Loading Revolut cards...',
    }),
  },
  {
    name: 'REVOLUT_CARD_DETAILS',
    signature: 'REVOLUT_CARD_DETAILS(cardId)',
    summary: 'Shows Revolut card details as a spill range.',
    examples: ['`=REVOLUT_CARD_DETAILS(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return {
        kind: 'details',
        cardId,
        channelLabel: CHANNEL_LABEL,
        statusText: 'Loading Revolut card details...',
      };
    },
  },
  {
    name: 'REVOLUT_CARD_STATUS',
    signature: 'REVOLUT_CARD_STATUS(cardId)',
    summary: 'Shows compact Revolut card status.',
    examples: ['`=REVOLUT_CARD_STATUS(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return {
        kind: 'status',
        cardId,
        channelLabel: CHANNEL_LABEL,
        statusText: 'Loading Revolut card status...',
      };
    },
  },
  {
    name: 'REVOLUT_CARD_REVEAL',
    signature: 'REVOLUT_CARD_REVEAL(cardId)',
    summary: 'Returns a local Revolut sensitive-details page link.',
    examples: ['`=REVOLUT_CARD_REVEAL(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return {
        kind: 'reveal',
        cardId,
        channelLabel: CHANNEL_LABEL,
        statusText: 'Preparing Revolut sensitive-details page...',
      };
    },
  },
  {
    name: 'REVOLUT_CARD_SENSITIVE',
    signature: 'REVOLUT_CARD_SENSITIVE(cardId)',
    summary: 'Fetches sensitive Revolut card details directly into a spill range.',
    examples: ['`=REVOLUT_CARD_SENSITIVE(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return {
        kind: 'sensitive',
        cardId,
        channelLabel: CHANNEL_LABEL,
        statusText: 'Loading Revolut sensitive details...',
      };
    },
  },
  {
    name: 'REVOLUT_CARD_OPS',
    signature: 'REVOLUT_CARD_OPS(cardId)',
    summary: 'Returns a clickable Revolut operator page link.',
    examples: ['`=REVOLUT_CARD_OPS(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return {
        kind: 'ops',
        cardId,
        channelLabel: CHANNEL_LABEL,
        statusText: 'Preparing Revolut card ops page...',
      };
    },
  },
  {
    name: 'REVOLUT_CARD_EDITOR',
    signature: 'REVOLUT_CARD_EDITOR([cardId])',
    summary: 'Returns a link to the Revolut structured card editor page.',
    examples: ['`=REVOLUT_CARD_EDITOR()`', '`=REVOLUT_CARD_EDITOR(A2)`'],
    buildPayload: ({ args, helpers }) => ({
      kind: 'editor',
      cardId: scalarText(args, helpers, 0),
      channelLabel: CHANNEL_LABEL,
      statusText: 'Preparing Revolut card editor...',
    }),
  },
  {
    name: 'REVOLUT_CREATE_CARD',
    signature: 'REVOLUT_CREATE_CARD(payloadJson)',
    summary: 'Creates a Revolut card from a JSON payload.',
    examples: ['`=REVOLUT_CREATE_CARD("{""request_id"":""req-1"",""virtual"":true,""label"":""Travel""}")`'],
    buildPayload: ({ args, helpers }) => {
      const payloadJson = scalarText(args, helpers, 0);
      if (!payloadJson) return null;
      return {
        kind: 'create-card',
        payloadJson,
        channelLabel: CHANNEL_LABEL,
        statusText: 'Creating Revolut card...',
      };
    },
  },
  {
    name: 'REVOLUT_UPDATE_CARD',
    signature: 'REVOLUT_UPDATE_CARD(cardId, payloadJson)',
    summary: 'Updates Revolut card settings from a JSON payload.',
    examples: ['`=REVOLUT_UPDATE_CARD(A2,"{""label"":""Team Travel"",""spending_limits"":{""single"":null}}")`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      const payloadJson = scalarText(args, helpers, 1);
      if (!cardId || !payloadJson) return null;
      return {
        kind: 'update-card',
        cardId,
        payloadJson,
        channelLabel: CHANNEL_LABEL,
        statusText: 'Updating Revolut card...',
      };
    },
  },
  {
    name: 'REVOLUT_UPDATE_CARD_CONTACTS',
    signature: 'REVOLUT_UPDATE_CARD_CONTACTS(cardId, contactIdsJson)',
    summary: 'Replaces card contacts for a Revolut company card.',
    examples: ['`=REVOLUT_UPDATE_CARD_CONTACTS(A2,"[""uuid-1"",""uuid-2""]")`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      const contactIdsJson = scalarText(args, helpers, 1);
      if (!cardId || !contactIdsJson) return null;
      return {
        kind: 'update-contacts',
        cardId,
        contactIdsJson,
        channelLabel: CHANNEL_LABEL,
        statusText: 'Updating Revolut card contacts...',
      };
    },
  },
  {
    name: 'REVOLUT_UPDATE_CARD_REFERENCES',
    signature: 'REVOLUT_UPDATE_CARD_REFERENCES(cardId, referencesJson)',
    summary: 'Replaces card references for a Revolut card.',
    examples: ['`=REVOLUT_UPDATE_CARD_REFERENCES(A2,"[{""name"":""Budget"",""value"":""Ops""}]")`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      const referencesJson = scalarText(args, helpers, 1);
      if (!cardId || !referencesJson) return null;
      return {
        kind: 'update-references',
        cardId,
        referencesJson,
        channelLabel: CHANNEL_LABEL,
        statusText: 'Updating Revolut card references...',
      };
    },
  },
  {
    name: 'REVOLUT_FREEZE_CARD',
    signature: 'REVOLUT_FREEZE_CARD(cardId)',
    summary: 'Freezes a Revolut card.',
    examples: ['`=REVOLUT_FREEZE_CARD(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'freeze-card', cardId, channelLabel: CHANNEL_LABEL, statusText: 'Freezing Revolut card...' };
    },
  },
  {
    name: 'REVOLUT_UNFREEZE_CARD',
    signature: 'REVOLUT_UNFREEZE_CARD(cardId)',
    summary: 'Unfreezes a Revolut card.',
    examples: ['`=REVOLUT_UNFREEZE_CARD(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'unfreeze-card', cardId, channelLabel: CHANNEL_LABEL, statusText: 'Unfreezing Revolut card...' };
    },
  },
  {
    name: 'REVOLUT_LOCK_CARD',
    signature: 'REVOLUT_LOCK_CARD(cardId)',
    summary: 'Admin-locks a Revolut card.',
    examples: ['`=REVOLUT_LOCK_CARD(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'lock-card', cardId, channelLabel: CHANNEL_LABEL, statusText: 'Locking Revolut card...' };
    },
  },
  {
    name: 'REVOLUT_UNLOCK_CARD',
    signature: 'REVOLUT_UNLOCK_CARD(cardId)',
    summary: 'Unlocks an admin-locked Revolut card.',
    examples: ['`=REVOLUT_UNLOCK_CARD(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'unlock-card', cardId, channelLabel: CHANNEL_LABEL, statusText: 'Unlocking Revolut card...' };
    },
  },
  {
    name: 'REVOLUT_TERMINATE_CARD',
    signature: 'REVOLUT_TERMINATE_CARD(cardId)',
    summary: 'Terminates a Revolut card.',
    examples: ['`=REVOLUT_TERMINATE_CARD(A2)`'],
    buildPayload: ({ args, helpers }) => {
      const cardId = scalarText(args, helpers, 0);
      if (!cardId) return null;
      return { kind: 'terminate-card', cardId, channelLabel: CHANNEL_LABEL, statusText: 'Terminating Revolut card...' };
    },
  },
];

export const revolutCardsChannelFormulaDefinitions =
  createGenericCardProviderFormulaDefinitions({
    connectorId: CONNECTOR_ID,
    formulas: FORMULA_SPECS,
  });
