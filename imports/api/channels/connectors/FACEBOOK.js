import { defineChannelConnector } from './definition.js';

export default defineChannelConnector({
  id: 'facebook',
  type: 'facebook',
  name: 'Facebook',
  description:
    'Publish outbound text posts to a Facebook Page through the Graph API.',
  packageName: 'Facebook Graph API',
  supportsReceive: false,
  supportsSend: true,
  providerFeatures: {
    supportsOAuth: true,
    supportsInteractiveOAuth: true,
    supportsPublishing: true,
    supportsMultiAccount: true,
  },
  capabilities: {
    test: true,
    send: true,
    receive: false,
    poll: false,
    normalizeEvent: false,
    search: false,
    attachments: false,
    oauth: true,
    actions: ['test', 'post'],
    entities: ['page', 'post'],
  },
  settingsFields: [
    {
      key: 'label',
      label: 'Channel label',
      type: 'text',
      placeholder: 'fb',
      defaultValue: 'fb',
    },
    { key: 'enabled', label: 'Enabled', type: 'checkbox', defaultValue: true },
    {
      key: 'pageAccessToken',
      label: 'Page access token',
      type: 'password',
      placeholder: 'Facebook Page access token',
      defaultValue: '',
    },
    {
      key: 'pageId',
      label: 'Page ID',
      type: 'text',
      placeholder: '1234567890',
      defaultValue: '',
    },
    {
      key: 'oauthScopes',
      label: 'OAuth scopes',
      type: 'text',
      placeholder: 'pages_show_list pages_manage_posts pages_read_engagement',
      defaultValue: 'pages_show_list pages_manage_posts pages_read_engagement',
    },
    {
      key: 'apiBaseUrl',
      label: 'API base URL',
      type: 'text',
      placeholder: 'https://graph.facebook.com/v23.0',
      defaultValue: 'https://graph.facebook.com/v23.0',
    },
  ],
  sendParams: ['body'],
  mentioningFormulas: [
    '/fb hello from MetaCells',
    '/fb:send:shipping update is live',
  ],
  help: [
    'Connect a Facebook account with the shared Meta app credentials, or paste a Page token manually if you need to rotate credentials.',
    'If one Facebook account manages multiple Pages, set `Page ID` before connect so MetaCells binds the channel to the intended Page.',
    'This first version posts plain text through the Graph API Page feed endpoint.',
    'Media upload, comments, reactions, and inbound event polling are not included yet.',
  ],
});
