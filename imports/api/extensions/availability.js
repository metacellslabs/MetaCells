const DEFAULT_EXTENSION_PROFILE_ID = 'app-instagram';
const FULL_EXTENSION_PROFILE_ID = 'app-internal-full';

const FORMULA_PACKAGE_BY_NAME = {
  ABS: 'metacells.formulas.core-spreadsheet',
  AND: 'metacells.formulas.core-spreadsheet',
  AVERAGE: 'metacells.formulas.core-spreadsheet',
  COUNT: 'metacells.formulas.core-spreadsheet',
  COUNTA: 'metacells.formulas.core-spreadsheet',
  COUNTIF: 'metacells.formulas.core-spreadsheet',
  DATEDIF: 'metacells.formulas.core-spreadsheet',
  FILTER: 'metacells.formulas.core-spreadsheet',
  IF: 'metacells.formulas.core-spreadsheet',
  IFERROR: 'metacells.formulas.core-spreadsheet',
  INDEX: 'metacells.formulas.core-spreadsheet',
  LEFT: 'metacells.formulas.core-spreadsheet',
  LEN: 'metacells.formulas.core-spreadsheet',
  LOWER: 'metacells.formulas.core-spreadsheet',
  MATCH: 'metacells.formulas.core-spreadsheet',
  MAX: 'metacells.formulas.core-spreadsheet',
  MIN: 'metacells.formulas.core-spreadsheet',
  OR: 'metacells.formulas.core-spreadsheet',
  RIGHT: 'metacells.formulas.core-spreadsheet',
  ROUND: 'metacells.formulas.core-spreadsheet',
  SET_NAME: 'metacells.formulas.core-spreadsheet',
  STATS: 'metacells.formulas.core-spreadsheet',
  SUM: 'metacells.formulas.core-spreadsheet',
  SUMIF: 'metacells.formulas.core-spreadsheet',
  TODAY: 'metacells.formulas.core-spreadsheet',
  TRIM: 'metacells.formulas.core-spreadsheet',
  UPPER: 'metacells.formulas.core-spreadsheet',
  VECLOOKUPS: 'metacells.formulas.core-spreadsheet',
  VECSEARCH: 'metacells.formulas.core-spreadsheet',
  VLOOKUP: 'metacells.formulas.core-spreadsheet',
  XLOOKUP: 'metacells.formulas.core-spreadsheet',

  CONFIRM: 'metacells.formulas.runtime-protocols',
  INTERACT: 'metacells.formulas.runtime-protocols',
  NEWFORMULA: 'metacells.formulas.runtime-protocols',
  RUN_AT: 'metacells.formulas.runtime-protocols',
  RUN_ON: 'metacells.formulas.runtime-protocols',

  AUDIO: 'metacells.formulas.ai-media',
  BRAINSTORM: 'metacells.formulas.ai-workflows',
  CREATE_CONTENT: 'metacells.formulas.ai-media',
  IMAGE: 'metacells.formulas.ai-media',
  MUSIC: 'metacells.formulas.ai-media',
  PERSON: 'metacells.formulas.ai-workflows',
  SAY: 'metacells.formulas.ai-media',
  SPEAK: 'metacells.formulas.ai-media',
  VIDEO: 'metacells.formulas.ai-media',

  DOCX: 'metacells.formulas.documents',
  FILE: 'metacells.formulas.documents',
  PDF: 'metacells.formulas.documents',
  SHORT: 'metacells.formulas.documents',
  XLS: 'metacells.formulas.documents',
};

const CHANNEL_PACKAGE_BY_CONNECTOR_ID = {
  'claude-code': 'metacells.channels.claude-code',
  cards: 'metacells.channels.cards',
  facebook: 'metacells.channels.facebook',
  github: 'metacells.channels.github',
  gmail: 'metacells.channels.gmail',
  'google-drive': 'metacells.channels.google-drive',
  'google-places': 'metacells.channels.google-places',
  'imap-email': 'metacells.channels.imap-email',
  instagram: 'metacells.channels.instagram',
  linkedin: 'metacells.channels.linkedin',
  onedrive: 'metacells.channels.onedrive',
  reddit: 'metacells.channels.reddit',
  'revolut-cards': 'metacells.channels.revolut-cards',
  'sas-institute': 'metacells.channels.sas-institute',
  shell: 'metacells.channels.shell',
  sharepoint: 'metacells.channels.sharepoint',
  telegram: 'metacells.channels.telegram',
  tiktok: 'metacells.channels.tiktok',
  twitter: 'metacells.channels.twitter',
  voice: 'metacells.channels.voice',
  'wise-cards': 'metacells.channels.wise-cards',
};

const CHANNEL_FORMULA_CONNECTOR_BY_NAME = {
  CARD: 'cards',
  CARDS: 'cards',
  CARD_DETAILS: 'cards',
  CARD_PAN: 'cards',
  CARD_REVEAL: 'cards',
  CARD_OPS: 'cards',
  TRANSACTIONS: 'cards',
  TOPUP_DETAILS: 'cards',
  USER_CARDS: 'cards',
  CARD_STATUS: 'cards',
  KYC_STATUS: 'cards',
  TRANSACTION_SUMMARY: 'cards',
  ACCOUNT_HOLDER: 'cards',
  TOPUP_CURRENCIES: 'cards',
  CARD_BALANCE: 'cards',
  CARD_3DS_STATUS: 'cards',
  CARD_LIMITS: 'cards',
  ACTIVATION_CODE: 'cards',
  ACTIVATE_CARD: 'cards',
  BLOCK_CARD: 'cards',
  UNBLOCK_CARD: 'cards',
  FREEZE_CARD: 'cards',
  UNFREEZE_CARD: 'cards',
  UPDATE_3DS_PHONE: 'cards',
  UPDATE_CARD_NAME: 'cards',
  DELETE_CARD: 'cards',
  UPDATE_CARD_PIN: 'cards',
  PENDING_REVIEW: 'cards',

  DRIVE_SEARCH: 'google-drive',
  DRIVE_FILE: 'google-drive',
  DRIVE_FILE_TEXT: 'google-drive',
  PLACES: 'google-places',
  GOOGLE_PLACES: 'google-places',
  GOOGLE_MAP: 'google-places',
  GOOGLE_MAPS: 'google-places',

  INSTAGRAM_POST: 'instagram',
  INSTAGRAN_POST: 'instagram',
  INSTAGRAM_COMMENTS: 'instagram',
  INSTAGRAM_COMMENT: 'instagram',
  FACEBOOK_POST: 'facebook',
  LINKEDIN_PAGES: 'linkedin',
  LINKEDIN_POST: 'linkedin',
  TIKTOK_POST: 'tiktok',

  REVOLUT_CARDS: 'revolut-cards',
  REVOLUT_CARD_DETAILS: 'revolut-cards',
  REVOLUT_CARD_STATUS: 'revolut-cards',
  REVOLUT_CARD_REVEAL: 'revolut-cards',
  REVOLUT_CARD_SENSITIVE: 'revolut-cards',
  REVOLUT_CARD_OPS: 'revolut-cards',
  REVOLUT_CARD_EDITOR: 'revolut-cards',
  REVOLUT_CREATE_CARD: 'revolut-cards',
  REVOLUT_UPDATE_CARD: 'revolut-cards',
  REVOLUT_UPDATE_CARD_CONTACTS: 'revolut-cards',
  REVOLUT_UPDATE_CARD_REFERENCES: 'revolut-cards',
  REVOLUT_FREEZE_CARD: 'revolut-cards',
  REVOLUT_UNFREEZE_CARD: 'revolut-cards',
  REVOLUT_LOCK_CARD: 'revolut-cards',
  REVOLUT_UNLOCK_CARD: 'revolut-cards',
  REVOLUT_TERMINATE_CARD: 'revolut-cards',

  SMS: 'voice',
  CALL: 'voice',

  WISE_CARDS: 'wise-cards',
  WISE_CARD_DETAILS: 'wise-cards',
  WISE_CARD_STATUS: 'wise-cards',
  WISE_TRANSACTIONS: 'wise-cards',
  WISE_CARD_PERMISSIONS: 'wise-cards',
  WISE_CARD_PROGRAMS: 'wise-cards',
  WISE_CARD_ORDERS: 'wise-cards',
  WISE_CARD_ORDER_DETAILS: 'wise-cards',
  WISE_CARD_OPS: 'wise-cards',
  WISE_ORDER_EDITOR: 'wise-cards',
  WISE_PERMISSIONS_EDITOR: 'wise-cards',
  WISE_CARD_REVEAL: 'wise-cards',
  WISE_RSA_KEY: 'wise-cards',
  WISE_CARD_ORDER_REQUIREMENTS: 'wise-cards',
  WISE_CREATE_CARD_ORDER: 'wise-cards',
  WISE_CANCEL_CARD_ORDER: 'wise-cards',
  WISE_UPDATE_CARD_PERMISSIONS: 'wise-cards',
  WISE_CARD_PRODUCTION: 'wise-cards',
  WISE_PRODUCE_CARD: 'wise-cards',
  WISE_FREEZE_CARD: 'wise-cards',
  WISE_UNFREEZE_CARD: 'wise-cards',
  WISE_BLOCK_CARD: 'wise-cards',
  WISE_ACTIVATE_CARD: 'wise-cards',
};

const EXTENSION_PROFILES = {
  [DEFAULT_EXTENSION_PROFILE_ID]: {
    id: DEFAULT_EXTENSION_PROFILE_ID,
    packages: [
      'metacells.formulas.core-spreadsheet',
      'metacells.formulas.runtime-protocols',
      'metacells.formulas.ai-media',
      'metacells.formulas.ai-workflows',
      'metacells.formulas.documents',
      'metacells.channels.instagram',
      'metacells.channels.linkedin',
      'metacells.channels.facebook',
      'metacells.channels.tiktok',
      'metacells.channels.google-places',
      'metacells.channels.voice',
    ],
  },
  [FULL_EXTENSION_PROFILE_ID]: {
    id: FULL_EXTENSION_PROFILE_ID,
    allowAll: true,
    packages: [],
  },
};

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeListEnv(value) {
  return normalizeText(value)
    .split(',')
    .map((item) => normalizeText(item).toLowerCase())
    .filter(Boolean);
}

function getDisabledChannelConnectorIds() {
  if (typeof process === 'undefined' || !process || !process.env) return [];
  return normalizeListEnv(process.env.METACELLS_DISABLED_CHANNEL_CONNECTORS);
}

function getDisabledExtensionPackageIds() {
  if (typeof process === 'undefined' || !process || !process.env) return [];
  return normalizeListEnv(process.env.METACELLS_DISABLED_EXTENSION_PACKAGES);
}

function getProfileIdFromRuntime() {
  const globalProfile = normalizeText(
    globalThis &&
      (globalThis.__METACELLS_EXTENSION_PROFILE__ ||
        globalThis.__METACELLS_EXTENSION_PROFILE_ID__),
  );
  if (globalProfile) return globalProfile;

  if (typeof process !== 'undefined' && process && process.env) {
    const envProfile = normalizeText(process.env.METACELLS_EXTENSION_PROFILE);
    if (envProfile) return envProfile;
    const argv = Array.isArray(process.argv) ? process.argv : [];
    const isTestProcess = argv.some((item) =>
      /(?:^|\/)tests\/.*\.(?:mjs|js)$/i.test(String(item || '')),
    );
    if (isTestProcess) return FULL_EXTENSION_PROFILE_ID;
  }

  return DEFAULT_EXTENSION_PROFILE_ID;
}

export function getActiveExtensionProfileId() {
  const profileId = getProfileIdFromRuntime();
  return EXTENSION_PROFILES[profileId] ? profileId : DEFAULT_EXTENSION_PROFILE_ID;
}

export function getActiveExtensionProfile() {
  return EXTENSION_PROFILES[getActiveExtensionProfileId()];
}

export function isExtensionPackageAvailable(packageId) {
  const normalizedPackageId = normalizeText(packageId);
  if (!normalizedPackageId) return false;
  if (getDisabledExtensionPackageIds().includes(normalizedPackageId.toLowerCase())) {
    return false;
  }
  const profile = getActiveExtensionProfile();
  if (profile && profile.allowAll) return true;
  const packages = Array.isArray(profile && profile.packages) ? profile.packages : [];
  return packages.includes(normalizedPackageId);
}

export function getFormulaPackageId(formulaName) {
  const normalizedName = normalizeText(formulaName).toUpperCase();
  return FORMULA_PACKAGE_BY_NAME[normalizedName] || '';
}

export function getChannelPackageId(connectorId) {
  const normalizedConnectorId = normalizeText(connectorId).toLowerCase();
  return CHANNEL_PACKAGE_BY_CONNECTOR_ID[normalizedConnectorId] || '';
}

export function getChannelFormulaConnectorId(formulaName) {
  const normalizedName = normalizeText(formulaName).toUpperCase();
  return CHANNEL_FORMULA_CONNECTOR_BY_NAME[normalizedName] || '';
}

export function isFormulaDefinitionAvailable(definition) {
  const packageId = getFormulaPackageId(definition && definition.name);
  return !packageId || isExtensionPackageAvailable(packageId);
}

export function isChannelConnectorAvailable(connectorOrId) {
  const connectorId =
    connectorOrId && typeof connectorOrId === 'object'
      ? connectorOrId.id
      : connectorOrId;
  const normalizedConnectorId = normalizeText(connectorId).toLowerCase();
  if (normalizedConnectorId && getDisabledChannelConnectorIds().includes(normalizedConnectorId)) {
    return false;
  }
  const packageId = getChannelPackageId(connectorId);
  return !!packageId && isExtensionPackageAvailable(packageId);
}

export function isChannelFormulaDefinitionAvailable(definition) {
  const connectorId = getChannelFormulaConnectorId(definition && definition.name);
  return connectorId ? isChannelConnectorAvailable(connectorId) : true;
}
