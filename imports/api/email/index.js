import crypto from 'node:crypto';

import { AppError } from '../../../lib/app-error.js';
import { defineModel } from '../../../lib/orm.js';
import { registerMethods } from '../../../lib/rpc.js';
import { getPublicAppBaseUrl, normalizeBaseUrl } from '../../../lib/service-defaults.js';
import { AppUsers, sanitizeAppUser } from '../auth/index.js';
import { enqueueDurableJob, registerJobHandler } from '../jobs/index.js';
import { renderEmailTemplate } from './render.js';
import { getEmailDeliveryConfig, sendRenderedEmail } from './sender.js';
import { listEmailTemplateIds } from './templates.js';
import { EMAIL_DELIVERY_STATUSES } from '../../lib/cell-state.js';

export const EmailNotifications = defineModel('email_notifications');
export const EmailEvents = defineModel('email_events');

const EMAIL_SEND_JOB_TYPE = 'email.send';

function normalizeText(value, maxLength = 50_000) {
  return String(value == null ? '' : value).trim().slice(0, maxLength);
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function buildNotificationId(templateId, userId, dedupeKey, variables) {
  const explicit = normalizeText(dedupeKey, 500);
  const source = explicit || JSON.stringify({
    templateId: normalizeText(templateId, 160),
    userId: normalizeText(userId, 240),
    variables,
  });
  return `email:${sha256(source).slice(0, 48)}`;
}

function getDefaultPublicAppUrl() {
  return (
    normalizeBaseUrl(process.env.METACELLS_EMAIL_PUBLIC_APP_URL) ||
    getPublicAppBaseUrl()
  );
}

function getSupportEmail() {
  return (
    normalizeText(process.env.METACELLS_EMAIL_REPLY_TO, 320) ||
    normalizeText(process.env.METACELLS_SUPPORT_EMAIL, 320) ||
    'support@metacells.dev'
  );
}

function applyDefaultVariables(user, variables) {
  const safeUser = sanitizeAppUser(user || {});
  const userName = normalizeText(safeUser.name || safeUser.email || 'there', 320);
  const appUrl = getDefaultPublicAppUrl();
  return {
    userName,
    appUrl,
    settingsUrl: `${appUrl}/settings`,
    billingUrl: `${appUrl}/billing`,
    supportEmail: getSupportEmail(),
    ...(variables && typeof variables === 'object' ? variables : {}),
  };
}

async function resolveEmailRecipient({ userId }) {
  const normalizedUserId = normalizeText(userId, 240);
  if (!normalizedUserId) {
    throw new AppError('email-recipient-required', 'Email notification requires userId.');
  }
  const user = await AppUsers.findOneAsync({ _id: normalizedUserId });
  if (!user) {
    throw new AppError('email-user-missing', 'Email notification user does not exist.');
  }
  const recipientEmail = normalizeText(user && user.email, 320).toLowerCase();
  if (!recipientEmail) {
    throw new AppError('email-recipient-missing', 'Email recipient has no email address.');
  }
  return {
    user,
    userId: normalizedUserId,
    email: recipientEmail,
  };
}

function normalizeMetadata(metadata) {
  const source = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
    ? metadata
    : {};
  const result = {};
  Object.entries(source).slice(0, 50).forEach(([key, value]) => {
    const normalizedKey = normalizeText(key, 120);
    if (!normalizedKey) return;
    if (value == null || ['string', 'number', 'boolean'].includes(typeof value)) {
      result[normalizedKey] = normalizeText(value, 1000);
    }
  });
  return result;
}

async function recordEmailEvent(notification, event, details = {}) {
  await EmailEvents.insertAsync({
    notificationId: normalizeText(notification && notification._id, 240),
    templateId: normalizeText(notification && notification.templateId, 160),
    userId: normalizeText(notification && notification.userId, 240),
    email: normalizeText(notification && notification.email, 320),
    event: normalizeText(event, 120),
    details: normalizeMetadata(details),
    createdAt: new Date(),
  });
}

async function updateNotificationStatus(notificationId, patch) {
  const now = new Date();
  await EmailNotifications.updateAsync(
    { _id: notificationId },
    {
      $set: {
        ...patch,
        updatedAt: now,
      },
    },
  );
  return EmailNotifications.findOneAsync(notificationId);
}

export async function enqueueEmailNotification(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const templateId = normalizeText(source.templateId, 160);
  const recipient = await resolveEmailRecipient({
    userId: source.userId,
  });
  const variables = applyDefaultVariables(recipient.user, source.variables);
  const rendered = renderEmailTemplate(templateId, variables);
  const notificationId = buildNotificationId(
    templateId,
    recipient.userId,
    source.dedupeKey,
    rendered.variables,
  );
  const existing = await EmailNotifications.findOneAsync(notificationId);
  if (existing) {
    return {
      notification: existing,
      deduped: true,
      job: null,
    };
  }

  const config = getEmailDeliveryConfig();
  const now = new Date();
  const doc = {
    _id: notificationId,
    templateId,
    userId: recipient.userId,
    email: recipient.email,
    dedupeKey: normalizeText(source.dedupeKey, 500),
    status: config.enabled
      ? EMAIL_DELIVERY_STATUSES.QUEUED
      : EMAIL_DELIVERY_STATUSES.SKIPPED,
    statusText: config.enabled ? 'Queued for delivery' : 'Email delivery is disabled',
    provider: normalizeText(config.provider, 80) || 'smtp',
    subject: rendered.subject,
    preheader: rendered.preheader,
    text: rendered.text,
    html: rendered.html,
    variables: rendered.variables,
    metadata: normalizeMetadata(source.metadata),
    attempts: 0,
    lastError: '',
    providerMessageId: '',
    enqueuedAt: now,
    sentAt: null,
    skippedAt: config.enabled ? null : now,
  };
  await EmailNotifications.insertAsync(doc);
  const notification = await EmailNotifications.findOneAsync(notificationId);
  await recordEmailEvent(
    notification || doc,
    config.enabled
      ? EMAIL_DELIVERY_STATUSES.QUEUED
      : EMAIL_DELIVERY_STATUSES.SKIPPED,
    {
      reason: config.enabled ? '' : 'email-disabled',
    },
  );
  if (!config.enabled) {
    return {
      notification: notification || doc,
      deduped: false,
      job: null,
    };
  }
  const job = await enqueueDurableJob({
    type: EMAIL_SEND_JOB_TYPE,
    payload: {
      notificationId,
    },
    dedupeKey: `email.send:${notificationId}`,
    maxAttempts: 3,
    retryDelayMs: 30_000,
  });
  return {
    notification: notification || doc,
    deduped: false,
    job,
  };
}

export async function sendEmailNotificationNow(notificationId, options = {}) {
  const normalizedId = normalizeText(notificationId, 240);
  const notification = await EmailNotifications.findOneAsync(normalizedId);
  if (!notification) {
    throw new AppError('email-notification-missing', 'Email notification does not exist.');
  }
  if (notification.status === EMAIL_DELIVERY_STATUSES.SENT) {
    return {
      alreadySent: true,
      notification,
    };
  }
  const now = new Date();
  await updateNotificationStatus(normalizedId, {
    status: EMAIL_DELIVERY_STATUSES.SENDING,
    statusText: 'Sending',
    attempts: Number(notification.attempts || 0) + 1,
    lastError: '',
  });
  try {
    const config = options.config || getEmailDeliveryConfig();
    const result = await sendRenderedEmail(
      {
        to: notification.email,
        subject: notification.subject,
        text: notification.text,
        html: notification.html,
      },
      { config },
    );
    const status = result && result.skipped
      ? EMAIL_DELIVERY_STATUSES.SKIPPED
      : EMAIL_DELIVERY_STATUSES.SENT;
    const updated = await updateNotificationStatus(normalizedId, {
      status,
      statusText: result && result.skipped ? normalizeText(result.reason) || 'Skipped' : 'Sent',
      provider: normalizeText(result && result.provider) || normalizeText(config.provider) || 'smtp',
      providerMessageId: normalizeText(result && result.providerMessageId, 240),
      sentAt: result && result.skipped ? null : now,
      skippedAt: result && result.skipped ? now : null,
    });
    await recordEmailEvent(updated || notification, status, {
      provider: normalizeText(result && result.provider),
      providerMessageId: normalizeText(result && result.providerMessageId),
      reason: normalizeText(result && result.reason),
    });
    return {
      notification: updated || notification,
      result,
    };
  } catch (error) {
    const message = normalizeText(error && (error.reason || error.message)) || 'Email delivery failed';
    const updated = await updateNotificationStatus(normalizedId, {
      status: EMAIL_DELIVERY_STATUSES.FAILED,
      statusText: message,
      lastError: message,
    });
    await recordEmailEvent(updated || notification, EMAIL_DELIVERY_STATUSES.FAILED, {
      message,
    });
    throw error;
  }
}

registerJobHandler(EMAIL_SEND_JOB_TYPE, {
  description: 'Send a rendered transactional email notification',
  concurrency: 4,
  retryPolicy: {
    maxAttempts: 3,
    retryDelayMs: 30_000,
  },
  timeoutMs: 60_000,
  leaseTimeoutMs: 90_000,
  heartbeatIntervalMs: 10_000,
  payloadSchema: {
    notificationId: String,
  },
  payloadSchemaDescription: 'Object with notificationId',
  idempotencyStrategy: 'one completed send job per email notification id',
  run: async (job) => {
    const payload = job && job.payload ? job.payload : {};
    return sendEmailNotificationNow(payload.notificationId);
  },
});

registerMethods({
  async 'email.listTemplates'() {
    return listEmailTemplateIds();
  },
});
