import { defineChannelConnector } from './definition.js';
import {
  buildGenericSocialProviderHelp,
  buildGenericSocialProviderSettingsFields,
} from '../extensions/social-provider/template.js';

export default defineChannelConnector({
  id: 'instagram',
  type: 'instagram',
  name: 'Instagram',
  providerTemplate: 'social-provider',
  providerFeatures: {
    supportsOAuth: true,
    supportsInteractiveOAuth: true,
    supportsPublishing: true,
    supportsImagePosts: true,
    supportsVideoPosts: true,
    supportsShortVideo: true,
    supportsComments: true,
    supportsCommentReplies: true,
    supportsInsights: true,
    supportsPolling: true,
    supportsMultiAccount: true,
  },
  description:
    'Instagram professional account channel with publishing, comment polling, replies, and post metrics search.',
  packageName: 'Instagram Platform API',
  supportsReceive: true,
  supportsSend: true,
  supportsSearch: true,
  capabilities: {
    test: true,
    send: true,
    receive: true,
    subscribe: false,
    poll: true,
    normalizeEvent: true,
    search: true,
    attachments: false,
    oauth: true,
    actions: ['test', 'publish', 'reply', 'poll', 'search'],
    entities: ['account', 'media', 'comment', 'reply', 'insight'],
  },
  settingsFields: buildGenericSocialProviderSettingsFields({
    providerName: 'Instagram',
    providerKey: 'instagram',
    defaultLabel: 'instagram',
    accountIdKey: 'instagramUserId',
    accountIdLabel: 'Instagram user ID',
    apiBaseUrl: 'https://graph.instagram.com/v23.0',
    hiddenKeys: [
      'enabled',
      'accessToken',
      'instagramUserId',
      'apiBaseUrl',
      'defaultCaption',
      'defaultImageUrl',
      'defaultVideoUrl',
      'pollLookbackDays',
      'mediaLimit',
      'commentsLimit',
      'oauthScopes',
      'webhookVerifyToken',
      'webhookSecret',
      'defaultPublishKind',
      'commentTextLimit',
      'connectedUsername',
      'accessTokenExpiresAt',
    ],
    fieldOverrides: {
      instagramAppId: {
        label: 'Meta app ID',
        helpText: 'Choose which Meta app this Instagram channel should use for OAuth.',
      },
      instagramAppSecret: {
        label: 'Meta app secret',
        helpText: 'Used server-side during the Connect Instagram flow.',
      },
      publicBaseUrl: {
        helpText:
          'Meta redirects to {publicBaseUrl}/channels/instagram/oauth/callback. This must be your public backend URL.',
      },
      connectedUsername: {
        readOnly: true,
      },
      accessTokenExpiresAt: {
        readOnly: true,
      },
    },
    extraFields: [
      {
        key: 'instagramAppId',
        type: 'text',
        placeholder: 'Meta app client ID',
        defaultValue: '',
      },
      {
        key: 'instagramAppSecret',
        type: 'password',
        placeholder: 'Meta app client secret',
        defaultValue: '',
      },
      {
        key: 'publicBaseUrl',
        label: 'Public backend base URL',
        type: 'text',
        placeholder: 'https://api.your-app.example.com',
        defaultValue: '',
      },
      {
        key: 'oauthScopes',
        type: 'text',
        defaultValue:
          'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments,instagram_business_manage_messages',
      },
      {
        key: 'webhookVerifyToken',
        type: 'password',
        defaultValue: '',
      },
      {
        key: 'webhookSecret',
        type: 'password',
        defaultValue: '',
      },
      {
        key: 'defaultPublishKind',
        type: 'select',
        defaultValue: 'image',
        options: [
          { value: 'image', label: 'Image post' },
          { value: 'video', label: 'Video / Reel' },
        ],
      },
      {
        key: 'commentTextLimit',
        type: 'number',
        defaultValue: 2000,
      },
      {
        key: 'connectedUsername',
        type: 'text',
        defaultValue: '',
      },
      {
        key: 'accessTokenExpiresAt',
        type: 'text',
        defaultValue: '',
      },
    ],
  }),
  sendParams: ['body', 'caption', 'imageUrl', 'videoUrl', 'commentId', 'parentCommentId'],
  searchParams: ['query', 'limit', 'includeComments', 'includeInsights'],
  help: buildGenericSocialProviderHelp({
    providerName: 'Instagram',
    connectOnly: true,
    extraHelp: [
      'Choose a Meta app, set the public backend callback URL, then use Connect Instagram to authorize a professional account.',
      'Send payloads with `imageUrl` or `videoUrl` to publish media. If `commentId` or `parentCommentId` is set, MetaCells posts a reply instead.',
      'Workbook image attachments for `INSTAGRAM_POST(@media, ...)` must end up as JPEG or video at publish time. PNG workbook images are converted to JPEG automatically before the Instagram publish request.',
      'Polling fetches recent media and comment threads and stores new comments as channel events.',
      'Search can inspect recent remote media by caption/permalink and surfaces lightweight metrics such as like/comment counts when available.',
    ],
  }),
});
