import { defineSocialProviderBlueprint } from './template.js';
import { BLUEPRINT_STATUSES } from '../../../../lib/cell-state.js';

export const instagramBusinessBlueprint = defineSocialProviderBlueprint({
  id: 'instagram-business',
  connectorId: 'instagram',
  providerKey: 'instagram',
  name: 'Instagram Business',
  provider: 'Instagram',
  status: BLUEPRINT_STATUSES.IMPLEMENTED,
  maturity: 'alpha',
  docs: [
    'https://developers.facebook.com/docs/instagram-platform/content-publishing',
    'https://developers.facebook.com/docs/instagram-platform/comment-moderation',
    'https://developers.facebook.com/docs/instagram-platform/insights',
  ],
  summary:
    'Professional-account Instagram channel with media publishing, comment polling, replies, and post-level metrics lookup.',
  popularMethods: [
    '/{ig-user-id}',
    '/{ig-user-id}/media',
    '/{ig-user-id}/media_publish',
    '/{ig-media-id}/comments',
    '/{ig-comment-id}/replies',
    '/{ig-media-id}/insights',
  ],
  entities: ['account', 'media', 'comment', 'reply', 'insight'],
  features: {
    supportsOAuth: true,
    supportsPublishing: true,
    supportsImagePosts: true,
    supportsVideoPosts: true,
    supportsShortVideo: true,
    supportsComments: true,
    supportsCommentReplies: true,
    supportsInsights: true,
    supportsPolling: true,
    supportsWebhooks: false,
    supportsMultiAccount: true,
  },
  notes: [
    'Current runtime supports publishing image/video media, polling comments, replying to comments, and remote media search with lightweight analytics fields.',
    'OAuth handoff metadata is modeled here, but interactive OAuth UI flow still needs a dedicated app-level auth surface.',
  ],
});

export const facebookPagesBlueprint = defineSocialProviderBlueprint({
  id: 'facebook-pages',
  connectorId: 'facebook',
  providerKey: 'facebook',
  name: 'Facebook Pages',
  provider: 'Facebook',
  status: BLUEPRINT_STATUSES.IMPLEMENTED,
  maturity: 'alpha',
  docs: ['https://developers.facebook.com/docs/pages-api/posts'],
  summary: 'Page publishing channel for Facebook Page posts.',
  popularMethods: ['/{page-id}', '/{page-id}/feed'],
  entities: ['page', 'post'],
  features: {
    supportsOAuth: true,
    supportsPublishing: true,
    supportsTextPosts: true,
  },
  notes: ['Current runtime is outbound posting only. Comments and insights are still planned.'],
});

export const linkedinMemberBlueprint = defineSocialProviderBlueprint({
  id: 'linkedin-member-posts',
  connectorId: 'linkedin',
  providerKey: 'linkedin',
  name: 'LinkedIn Member Posts',
  provider: 'LinkedIn',
  status: BLUEPRINT_STATUSES.IMPLEMENTED,
  maturity: 'alpha',
  docs: [
    'https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin',
  ],
  summary: 'Member posting channel for LinkedIn shares/posts.',
  popularMethods: ['ugcPosts', 'posts', 'userinfo'],
  entities: ['member', 'post'],
  features: {
    supportsOAuth: true,
    supportsPublishing: true,
    supportsTextPosts: true,
  },
  notes: ['Current runtime is outbound posting only. Media upload and comment sync are still planned.'],
});

export const youtubeStudioBlueprint = defineSocialProviderBlueprint({
  id: 'youtube-studio',
  connectorId: 'youtube',
  providerKey: 'youtube',
  name: 'YouTube Studio',
  provider: 'YouTube',
  status: BLUEPRINT_STATUSES.PLANNED,
  maturity: BLUEPRINT_STATUSES.PLANNED,
  docs: ['https://developers.google.com/youtube/v3'],
  summary:
    'Blueprint for authenticated YouTube upload, comment moderation, and video analytics channels.',
  popularMethods: ['videos.insert', 'commentThreads.list', 'comments.insert', 'reports.query'],
  entities: ['channel', 'video', 'comment', 'analytics-report'],
  features: {
    supportsOAuth: true,
    supportsPublishing: true,
    supportsVideoPosts: true,
    supportsComments: true,
    supportsCommentReplies: true,
    supportsInsights: true,
    supportsPolling: true,
    supportsWebhooks: true,
  },
});

export const tiktokBusinessBlueprint = defineSocialProviderBlueprint({
  id: 'tiktok-business',
  connectorId: 'tiktok',
  providerKey: 'tiktok',
  name: 'TikTok Business',
  provider: 'TikTok',
  status: BLUEPRINT_STATUSES.PLANNED,
  maturity: BLUEPRINT_STATUSES.PLANNED,
  docs: ['https://developers.tiktok.com/'],
  summary:
    'Blueprint for TikTok account authorization, video publishing, comment moderation, and analytics sync.',
  popularMethods: ['video.publish', 'comments.list', 'comments.reply', 'analytics.query'],
  entities: ['account', 'video', 'comment', 'analytics-report'],
  features: {
    supportsOAuth: true,
    supportsPublishing: true,
    supportsVideoPosts: true,
    supportsShortVideo: true,
    supportsComments: true,
    supportsCommentReplies: true,
    supportsInsights: true,
    supportsPolling: true,
    supportsWebhooks: true,
  },
});

const SOCIAL_PROVIDER_BLUEPRINTS = [
  instagramBusinessBlueprint,
  facebookPagesBlueprint,
  linkedinMemberBlueprint,
  youtubeStudioBlueprint,
  tiktokBusinessBlueprint,
];

export function getAvailableSocialProviderBlueprints() {
  return SOCIAL_PROVIDER_BLUEPRINTS.slice();
}

export function getSocialProviderBlueprintById(providerId) {
  const target = String(providerId || '').trim();
  return (
    SOCIAL_PROVIDER_BLUEPRINTS.find((item) => item.id === target || item.connectorId === target) ||
    null
  );
}
