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
      'webhookSecret',
      'defaultPublishKind',
      'commentTextLimit',
      'connectedUsername',
      'accessTokenExpiresAt',
    ],
    fieldOverrides: {
      connectedUsername: {
        readOnly: true,
      },
      accessTokenExpiresAt: {
        readOnly: true,
      },
    },
    extraFields: [
      {
        key: 'oauthScopes',
        type: 'text',
        defaultValue:
          'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments,instagram_business_manage_messages',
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
      '**Connect an Instagram Business or Creator account** through the shared Meta app before publishing.',
      'Use **`=INSTAGRAM_POST(@media, caption, channel)`** to publish approved workbook images or videos.',
      'Workbook image attachments must publish as **JPEG or video**. PNG images are converted to JPEG automatically before the Instagram request.',
      'If `commentId` or `parentCommentId` is set, MetaCells posts a **comment reply** instead of a new post.',
      'Polling fetches **authorized recent media, comments, and lightweight metrics** such as like/comment counts.',
    ],
  }),
});
