import {
  normalizeChannelConnectionField,
  normalizeChannelConnectionSchema,
  normalizeHelpLinks,
  normalizeNotes,
} from './models.js';

function field(input) {
  return normalizeChannelConnectionField(input);
}

function buildSchema(input) {
  return normalizeChannelConnectionSchema(input);
}

export function buildOAuthConnectionSchema({
  channelType,
  title,
  description,
  buttonLabel,
  authorizationUrl,
  scopes = [],
  fields = [],
  helpLinks = [],
  setupSteps = [],
}) {
  return buildSchema({
    channelType,
    authType: 'oauth',
    title,
    description,
    fields,
    oauth: {
      buttonLabel,
      authorizationUrl,
      scopes,
    },
    helpLinks,
    setupSteps,
  });
}

export function buildApiKeyConnectionSchema({
  channelType,
  title,
  description,
  fields = [],
  helpLinks = [],
  setupSteps = [],
}) {
  return buildSchema({
    channelType,
    authType: 'api-key',
    title,
    description,
    fields,
    helpLinks,
    setupSteps,
  });
}

export function buildTokenConnectionSchema({
  channelType,
  title,
  description,
  fields = [],
  helpLinks = [],
  setupSteps = [],
}) {
  return buildSchema({
    channelType,
    authType: 'token',
    title,
    description,
    fields,
    helpLinks,
    setupSteps,
  });
}

export function buildSshConnectionSchema({
  channelType = 'server-execution',
  title,
  description,
  helpLinks = [],
  setupSteps = [],
}) {
  return buildSchema({
    channelType,
    authType: 'advanced-ssh',
    title,
    description,
    fields: [
      field({
        name: 'host',
        label: 'Server address',
        type: 'text',
        required: true,
        placeholder: 'server.example.com',
        description: 'The hostname or IP address of the server you want MetaCells to reach.',
      }),
      field({
        name: 'port',
        label: 'Port',
        type: 'number',
        required: false,
        placeholder: '22',
        description: 'The SSH port. Leave 22 unless your IT team gave you a different number.',
        uiHint: 'advanced',
      }),
      field({
        name: 'username',
        label: 'Login name',
        type: 'text',
        required: true,
        placeholder: 'deploy',
        description: 'The account name MetaCells should use when signing in to the server.',
      }),
      field({
        name: 'privateKey',
        label: 'Private key',
        type: 'password',
        required: true,
        sensitive: true,
        placeholder: '-----BEGIN OPENSSH PRIVATE KEY-----',
        description: 'Paste the private SSH key for the login above. This is stored as a secret.',
        uiHint: 'multiline',
      }),
      field({
        name: 'passphrase',
        label: 'Key passphrase',
        type: 'password',
        required: false,
        sensitive: true,
        placeholder: 'Optional',
        description: 'Only needed when the private key is protected with a passphrase.',
        uiHint: 'advanced',
      }),
      field({
        name: 'workingDirectory',
        label: 'Default folder',
        type: 'text',
        required: false,
        placeholder: '/srv/app',
        description: 'Commands run inside this folder by default.',
        uiHint: 'advanced',
      }),
    ],
    helpLinks: normalizeHelpLinks(helpLinks),
    setupSteps: normalizeNotes(setupSteps),
  });
}

export { field };
