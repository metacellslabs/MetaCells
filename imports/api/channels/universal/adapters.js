import { getRegisteredChannelConnectorById } from '../connectors/index.js';
import { getRegisteredChannelHandlerById } from '../server/handlers/index.js';
import { UniversalChannel } from './base.js';
import {
  buildApiKeyConnectionSchema,
  buildOAuthConnectionSchema,
  buildSshConnectionSchema,
  buildTokenConnectionSchema,
  field,
} from './connection-schemas.js';
import {
  buildOperationResult,
  buildUnsupportedResult,
  normalizeChannelConnectionStatus,
  normalizeText,
  UNIVERSAL_EVENT_TYPES,
} from './models.js';

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeLegacyItem(item, fallbackType = 'record') {
  const source = asObject(item);
  return {
    id: normalizeText(source.id || source.eventId || source.messageId || source.threadId),
    type: normalizeText(source.type || fallbackType),
    title: normalizeText(source.title || source.subject || source.name || source.event),
    text: normalizeText(source.summary || source.text || source.body),
    status: normalizeText(source.status),
    url: normalizeText(source.url),
    threadId: normalizeText(source.threadId),
    data: source.raw && typeof source.raw === 'object' ? source.raw : source,
  };
}

class LegacyUniversalChannelAdapter extends UniversalChannel {
  constructor(definition = {}) {
    super(definition);
    this.connectorId = normalizeText(definition.connectorId || definition.id);
    this.connector = getRegisteredChannelConnectorById(this.connectorId);
    this.handler = getRegisteredChannelHandlerById(this.connectorId);
  }

  async validateConnection() {
    if (!this.handler || typeof this.handler.testConnection !== 'function') {
      return super.validateConnection();
    }
    try {
      const result = await this.handler.testConnection({
        channel: {
          id: this.id,
          label: normalizeText(this.connectionInput.label || this.connectorId),
          connectorId: this.connectorId,
        },
        settings: this.connectionInput,
      });
      return normalizeChannelConnectionStatus({
        connected: !!(result && result.ok !== false),
        valid: !!(result && result.ok !== false),
        accountLabel: normalizeText(
          result && (result.accountLabel || result.username || result.name || result.message),
        ),
        accountId: normalizeText(result && (result.accountId || result.id || '')),
        connectedAt: this.connectionStatus.connectedAt || new Date().toISOString(),
        lastCheckedAt: new Date().toISOString(),
        errorMessage: normalizeText(result && result.ok === false ? result.message : ''),
      });
    } catch (error) {
      return normalizeChannelConnectionStatus({
        connected: false,
        valid: false,
        accountLabel: '',
        accountId: '',
        connectedAt: '',
        lastCheckedAt: new Date().toISOString(),
        errorMessage: error instanceof Error ? error.message : String(error || 'Connection failed'),
      });
    }
  }

  async send(target, text, media, params = {}) {
    if (!this.handler || typeof this.handler.send !== 'function') {
      return buildUnsupportedResult('send', this);
    }
    const payload = {
      target,
      body: normalizeText(text),
      text: normalizeText(text),
      media,
      attachments: Array.isArray(media) ? media : media ? [media] : [],
      ...asObject(params),
    };
    const result = await this.handler.send({
      channel: {
        id: this.id,
        label: normalizeText(this.connectionInput.label || this.connectorId),
        connectorId: this.connectorId,
      },
      settings: this.connectionInput,
      payload,
    });
    return buildOperationResult({
      action: 'send',
      message: normalizeText(result && result.message) || `${this.name} send completed`,
      object: normalizeLegacyItem(result, 'message'),
      data: result,
    });
  }

  async reply(target, replyToId, text, media, params = {}) {
    return this.send(target, text, media, { ...params, replyToId });
  }

  async comment(eventId, text, media, params = {}) {
    return this.send('', text, media, { ...params, eventId, commentOn: eventId });
  }

  async search(query, filters = {}) {
    if (!this.handler || typeof this.handler.search !== 'function') {
      return buildUnsupportedResult('search', this);
    }
    const result = await this.handler.search({
      channel: {
        id: this.id,
        label: normalizeText(this.connectionInput.label || this.connectorId),
        connectorId: this.connectorId,
      },
      settings: this.connectionInput,
      query,
      options: filters,
    });
    return buildOperationResult({
      action: 'search',
      message: normalizeText(result && result.query) || normalizeText(query),
      objects: Array.isArray(result && result.items)
        ? result.items.map((item) => normalizeLegacyItem(item))
        : [],
      data: {
        source: normalizeText(result && result.source),
        total: Number.isFinite(Number(result && result.total)) ? Number(result.total) : 0,
      },
    });
  }

  async list(container, filters = {}) {
    return this.search('', { ...filters, container });
  }

  async get(id, params = {}) {
    const result = await this.search(id, { ...params, limit: 1 });
    if (result.object) return result;
    if (Array.isArray(result.objects) && result.objects.length) {
      return buildOperationResult({
        action: 'get',
        object: result.objects[0],
        data: result.data,
      });
    }
    return buildOperationResult({
      ok: false,
      action: 'get',
      message: `${this.name} could not find ${normalizeText(id) || 'the requested item'}.`,
    });
  }

  async threads(id, filters = {}) {
    const result = await this.search(id, filters);
    return buildOperationResult({
      action: 'threads',
      threads: (result.objects || []).map((item) => ({
        id: item.threadId || item.id,
        title: item.title,
        data: item.data,
      })),
      data: result.data,
    });
  }

  async action(actionName, params = {}) {
    return this.send('', '', [], { ...params, action: normalizeText(actionName) });
  }
}

class ConfigDrivenUniversalChannelAdapter extends UniversalChannel {
  async send(target, text, media, params = {}) {
    if (!this.supports('send')) return buildUnsupportedResult('send', this);
    return buildOperationResult({
      action: 'send',
      message: `${this.name} prepared a normalized outbound request.`,
      object: {
        id: `${this.id}:draft:${Date.now()}`,
        type: 'message',
        title: normalizeText(params.title || target || this.name),
        text: normalizeText(text),
        files: Array.isArray(media) ? media : media ? [media] : [],
        data: { target, ...params },
      },
    });
  }

  async reply(target, replyToId, text, media, params = {}) {
    return this.send(target, text, media, { ...params, replyToId });
  }

  async comment(eventId, text, media, params = {}) {
    if (!this.supports('comment')) return buildUnsupportedResult('comment', this);
    return buildOperationResult({
      action: 'comment',
      comment: {
        id: `${this.id}:comment:${Date.now()}`,
        text,
        data: { eventId, media, ...params },
      },
    });
  }

  async get(id, params = {}) {
    return buildOperationResult({
      action: 'get',
      object: {
        id,
        type: normalizeText(params.type || this.definition.defaultObjectType || 'record'),
        title: normalizeText(params.title || `${this.name} item ${id}`),
        data: { ...params },
      },
    });
  }

  async search(query, filters = {}) {
    if (!this.supports('search')) return buildUnsupportedResult('search', this);
    return buildOperationResult({
      action: 'search',
      objects: [
        {
          id: `${this.id}:search:${Date.now()}`,
          type: normalizeText(this.definition.defaultObjectType || 'record'),
          title: normalizeText(query) || `${this.name} results`,
          text: `${this.name} normalized search placeholder`,
          data: { query: normalizeText(query), filters },
        },
      ],
    });
  }

  async list(container, filters = {}) {
    if (!this.supports('list') && !this.supports('search')) {
      return buildUnsupportedResult('list', this);
    }
    return this.search('', { ...filters, container });
  }

  async update(id, data = {}) {
    if (!this.supports('update')) return buildUnsupportedResult('update', this);
    return buildOperationResult({
      action: 'update',
      object: {
        id,
        type: normalizeText(this.definition.defaultObjectType || 'record'),
        title: normalizeText(data.title || `${this.name} ${id}`),
        text: normalizeText(data.text || data.description),
        status: normalizeText(data.status),
        data,
      },
    });
  }

  async delete(id) {
    if (!this.supports('delete')) return buildUnsupportedResult('delete', this);
    return buildOperationResult({
      action: 'delete',
      message: `${this.name} deleted ${normalizeText(id)}`,
      object: { id, type: normalizeText(this.definition.defaultObjectType || 'record') },
    });
  }

  async attach(id, file, params = {}) {
    if (!this.supports('attach')) return buildUnsupportedResult('attach', this);
    return buildOperationResult({
      action: 'attach',
      file: {
        id: `${this.id}:file:${Date.now()}`,
        name: normalizeText(file && file.name) || 'attachment',
        type: normalizeText(file && file.type),
        size: Number.isFinite(Number(file && file.size)) ? Number(file.size) : 0,
        data: { parentId: id, ...params },
      },
    });
  }

  async download(fileId, params = {}) {
    if (!this.supports('download')) return buildUnsupportedResult('download', this);
    return buildOperationResult({
      action: 'download',
      file: {
        id: fileId,
        name: normalizeText(params.name || `${this.name} file`),
        type: normalizeText(params.type),
        url: normalizeText(params.url || ''),
      },
    });
  }

  async members(id, params = {}) {
    if (!this.supports('members')) return buildUnsupportedResult('members', this);
    return buildOperationResult({
      action: 'members',
      object: {
        id,
        type: normalizeText(this.definition.defaultObjectType || 'record'),
        members: Array.isArray(params.members) ? params.members : [],
      },
    });
  }

  async permissions(id, user, role, params = {}) {
    if (!this.supports('permissions')) return buildUnsupportedResult('permissions', this);
    return buildOperationResult({
      action: 'permissions',
      object: {
        id,
        type: normalizeText(this.definition.defaultObjectType || 'record'),
        permissions: [{ user, role, granted: true }],
        data: params,
      },
    });
  }

  async comments(id, filters = {}) {
    if (!this.supports('comments')) return buildUnsupportedResult('comments', this);
    return buildOperationResult({
      action: 'comments',
      comments: [
        {
          id: `${this.id}:comment-list:${Date.now()}`,
          text: `${this.name} comment placeholder`,
          data: { id, filters },
        },
      ],
    });
  }

  async stats(id, metrics = [], params = {}) {
    if (!this.supports('stats')) return buildUnsupportedResult('stats', this);
    const stats = {};
    (Array.isArray(metrics) ? metrics : [metrics]).forEach((metric) => {
      const key = normalizeText(metric);
      if (!key) return;
      stats[key] = params[key] == null ? 0 : params[key];
    });
    return buildOperationResult({
      action: 'stats',
      object: { id, type: normalizeText(this.definition.defaultObjectType || 'record') },
      stats,
    });
  }

  async threads(id, filters = {}) {
    if (!this.supports('threads')) return buildUnsupportedResult('threads', this);
    return buildOperationResult({
      action: 'threads',
      threads: [
        {
          id: `${this.id}:thread:${Date.now()}`,
          title: normalizeText(filters.title || `${this.name} thread`),
          data: { id, filters },
        },
      ],
    });
  }

  async action(actionName, params = {}) {
    if (!this.supports('action')) return buildUnsupportedResult('action', this);
    return buildOperationResult({
      action: 'action',
      message: `${this.name} prepared action ${normalizeText(actionName)}.`,
      object: {
        id: `${this.id}:action:${Date.now()}`,
        type: 'action',
        title: normalizeText(actionName),
        data: params,
      },
    });
  }
}

const ADAPTER_DEFINITIONS = {
  telegram: {
    adapterClass: LegacyUniversalChannelAdapter,
    id: 'telegram',
    connectorId: 'telegram',
    type: 'messenger',
    name: 'Telegram',
    description: 'Messenger channel for Telegram bots and chat replies.',
    capabilities: {
      send: true,
      reply: true,
      get: true,
      search: false,
      list: true,
      subscribe: true,
      action: true,
    },
    limitations: ['Business setup uses a bot token and one approved chat.'],
    connectionSchema: buildTokenConnectionSchema({
      channelType: 'messenger',
      title: 'Connect Telegram',
      description: 'Connect a Telegram bot so business teams can receive and send chat messages.',
      fields: [
        field({
          name: 'label',
          label: 'Channel label',
          type: 'text',
          required: true,
          placeholder: 'tg',
          description: 'Short workbook label used in formulas and automations.',
        }),
        field({
          name: 'token',
          label: 'Bot token',
          type: 'password',
          required: true,
          sensitive: true,
          placeholder: '123456:ABCDEF...',
          description: 'Paste the Telegram bot token from BotFather.',
        }),
        field({
          name: 'chatId',
          label: 'Chat ID',
          type: 'text',
          required: true,
          placeholder: '123456789',
          description: 'The Telegram chat or group where MetaCells should post and listen.',
        }),
      ],
      helpLinks: [{ label: 'Get Telegram bot token', url: 'https://core.telegram.org/bots#6-botfather' }],
      setupSteps: [
        'Create a Telegram bot in BotFather.',
        'Start a chat with the bot or add it to your group.',
        'Paste the bot token and the destination chat ID here.',
      ],
    }),
  },
  gmail: {
    adapterClass: LegacyUniversalChannelAdapter,
    id: 'gmail',
    connectorId: 'gmail',
    type: 'email',
    name: 'Gmail',
    description: 'Email channel for inbound Gmail threads, outbound replies, and attachment handling.',
    capabilities: {
      send: true,
      reply: true,
      get: true,
      search: true,
      list: true,
      attach: true,
      download: true,
      threads: true,
      subscribe: true,
    },
    connectionSchema: buildOAuthConnectionSchema({
      channelType: 'email',
      title: 'Connect Gmail',
      description: 'Let MetaCells read inbox messages, reply to threads, and work with attachments.',
      buttonLabel: 'Open Google authorization',
      authorizationUrl: 'https://console.cloud.google.com/apis/credentials',
      scopes: ['gmail.readonly', 'gmail.send', 'gmail.modify'],
      fields: [
        field({
          name: 'username',
          label: 'Gmail address',
          type: 'text',
          required: true,
          placeholder: 'team@example.com',
          description: 'The Gmail address MetaCells should access.',
        }),
        field({
          name: 'oauthClientId',
          label: 'Google app client ID',
          type: 'text',
          required: true,
          placeholder: 'Google OAuth client ID',
          description: 'Shown in your Google Cloud credentials page.',
        }),
        field({
          name: 'oauthClientSecret',
          label: 'Google app client secret',
          type: 'password',
          required: true,
          sensitive: true,
          placeholder: 'Google OAuth client secret',
          description: 'Used only to complete the Gmail authorization flow.',
        }),
        field({
          name: 'oauthRefreshToken',
          label: 'Refresh token',
          type: 'password',
          required: true,
          sensitive: true,
          placeholder: 'Refresh token',
          description: 'Paste the refresh token that keeps the mailbox connected.',
        }),
      ],
      helpLinks: [{ label: 'Open Google authorization', url: 'https://console.cloud.google.com/apis/credentials' }],
      setupSteps: [
        'Open the Google credentials page and create OAuth credentials.',
        'Approve the Gmail scopes for the mailbox you want to connect.',
        'Paste the client ID, secret, and refresh token into MetaCells.',
      ],
    }),
  },
  'google-drive': {
    adapterClass: LegacyUniversalChannelAdapter,
    id: 'google-drive',
    connectorId: 'google-drive',
    type: 'cloud-storage',
    name: 'Google Drive',
    description: 'Cloud storage channel for file search, uploads, downloads, and folder monitoring.',
    capabilities: {
      send: true,
      get: true,
      search: true,
      list: true,
      attach: true,
      download: true,
      members: true,
      permissions: true,
      subscribe: true,
    },
    connectionSchema: buildOAuthConnectionSchema({
      channelType: 'cloud-storage',
      title: 'Connect Google Drive',
      description: 'Connect Drive so teams can search files, upload outputs, and monitor folders.',
      buttonLabel: 'Open Google authorization',
      authorizationUrl: 'https://console.cloud.google.com/apis/credentials',
      scopes: ['drive.file', 'drive.readonly'],
      fields: [
        field({
          name: 'accessToken',
          label: 'Drive access token',
          type: 'password',
          required: true,
          sensitive: true,
          placeholder: 'OAuth access token',
          description: 'Paste the Google access token with Drive access.',
        }),
        field({
          name: 'folderId',
          label: 'Default folder',
          type: 'text',
          required: false,
          placeholder: 'Optional folder ID',
          description: 'Files are uploaded here by default.',
        }),
      ],
      helpLinks: [{ label: 'Open Google authorization', url: 'https://console.cloud.google.com/apis/credentials' }],
      setupSteps: [
        'Authorize Google Drive access for the business account.',
        'Paste the Drive access token here.',
        'Optionally set the default Drive folder for uploads.',
      ],
    }),
  },
  instagram: {
    adapterClass: LegacyUniversalChannelAdapter,
    id: 'instagram',
    connectorId: 'instagram',
    type: 'social-media',
    name: 'Instagram',
    description: 'Social channel for publishing Instagram posts, replying to comments, and reading insights.',
    capabilities: {
      send: true,
      reply: true,
      comment: true,
      get: true,
      search: true,
      list: true,
      comments: true,
      stats: true,
      subscribe: true,
      action: true,
    },
    connectionSchema: buildOAuthConnectionSchema({
      channelType: 'social-media',
      title: 'Connect Instagram',
      description: 'Connect an Instagram professional account for publishing and comment workflows.',
      buttonLabel: 'Open Meta authorization',
      authorizationUrl: 'https://developers.facebook.com/apps/',
      scopes: ['instagram_business_basic', 'instagram_business_content_publish'],
      fields: [
        field({
          name: 'instagramAppId',
          label: 'Meta app ID',
          type: 'text',
          required: true,
          placeholder: 'Meta app ID',
          description: 'The Meta app that owns the Instagram authorization flow.',
        }),
        field({
          name: 'instagramAppSecret',
          label: 'Meta app secret',
          type: 'password',
          required: true,
          sensitive: true,
          placeholder: 'Meta app secret',
          description: 'Used server-side when the business user clicks Connect Instagram.',
        }),
        field({
          name: 'publicBaseUrl',
          label: 'Public backend URL',
          type: 'text',
          required: true,
          placeholder: 'https://api.example.com',
          description: 'Meta redirects back to this public URL after authorization.',
        }),
      ],
      helpLinks: [{ label: 'Open Instagram authorization setup', url: 'https://developers.facebook.com/apps/' }],
      setupSteps: [
        'Choose the Meta app that will power Instagram access.',
        'Enter the public backend URL used for the callback.',
        'Click Connect Instagram and approve the business account.',
      ],
    }),
  },
  twitter: {
    adapterClass: LegacyUniversalChannelAdapter,
    id: 'twitter',
    connectorId: 'twitter',
    type: 'social-media',
    name: 'Twitter / X',
    description: 'Social channel for posting to X and routing outbound business updates.',
    capabilities: {
      send: true,
      reply: false,
      comment: false,
      get: true,
      search: false,
      list: false,
      stats: false,
      subscribe: false,
      action: true,
    },
    limitations: ['Current implementation posts text only.'],
    connectionSchema: buildOAuthConnectionSchema({
      channelType: 'social-media',
      title: 'Connect Twitter / X',
      description: 'Connect an X account so teams can publish approved updates from workflows.',
      buttonLabel: 'Open X developer access',
      authorizationUrl: 'https://developer.x.com/en/portal/dashboard',
      scopes: ['tweet.write'],
      fields: [
        field({
          name: 'accessToken',
          label: 'X access token',
          type: 'password',
          required: true,
          sensitive: true,
          placeholder: 'OAuth access token',
          description: 'Use a token with tweet publishing access.',
        }),
      ],
      helpLinks: [{ label: 'Open X developer access', url: 'https://developer.x.com/en/portal/dashboard' }],
      setupSteps: [
        'Create or open your X developer app.',
        'Generate a user token with tweet write permission.',
        'Paste the token into MetaCells.',
      ],
    }),
  },
  linkedin: {
    adapterClass: LegacyUniversalChannelAdapter,
    id: 'linkedin',
    connectorId: 'linkedin',
    type: 'social-media',
    name: 'LinkedIn',
    description: 'Social channel for LinkedIn publishing and business announcements.',
    capabilities: {
      send: true,
      get: true,
      action: true,
    },
    connectionSchema: buildOAuthConnectionSchema({
      channelType: 'social-media',
      title: 'Connect LinkedIn',
      description: 'Connect LinkedIn so business teams can publish posts without handling API details.',
      buttonLabel: 'Open LinkedIn authorization',
      authorizationUrl: 'https://www.linkedin.com/developers/apps',
      scopes: ['w_member_social'],
      fields: [
        field({
          name: 'accessToken',
          label: 'LinkedIn access token',
          type: 'password',
          required: true,
          sensitive: true,
          placeholder: 'LinkedIn member access token',
          description: 'Paste the token that can publish on behalf of the connected member or managed organization pages.',
        }),
        field({
          name: 'authorUrn',
          label: 'Author ID',
          type: 'text',
          required: false,
          placeholder: 'urn:li:person:...',
          description: 'Optional. Only needed when LinkedIn cannot discover the member automatically.',
        }),
      ],
      helpLinks: [{ label: 'Open LinkedIn app setup', url: 'https://www.linkedin.com/developers/apps' }],
      setupSteps: [
        'Open your LinkedIn app and generate an access token.',
        'Make sure the app has member social publishing and organization page permissions.',
        'Paste the token and optional author ID into MetaCells.',
      ],
    }),
  },
  github: {
    adapterClass: LegacyUniversalChannelAdapter,
    id: 'github',
    connectorId: 'github',
    type: 'repository-projects',
    name: 'GitHub',
    description: 'Repository and project channel for issues, pull requests, repository events, and repo actions.',
    capabilities: {
      send: true,
      comment: true,
      get: true,
      search: true,
      list: true,
      update: true,
      delete: false,
      members: true,
      permissions: true,
      comments: true,
      stats: true,
      threads: true,
      subscribe: true,
      action: true,
    },
    connectionSchema: buildTokenConnectionSchema({
      channelType: 'repository-projects',
      title: 'Connect GitHub',
      description: 'Connect a repository so MetaCells can search issues, follow events, and run repository actions.',
      fields: [
        field({
          name: 'accessToken',
          label: 'Personal access token',
          type: 'password',
          required: true,
          sensitive: true,
          placeholder: 'ghp_...',
          description: 'Use a GitHub token with repository access.',
        }),
        field({
          name: 'owner',
          label: 'Repository owner',
          type: 'text',
          required: true,
          placeholder: 'octocat',
          description: 'The GitHub user or organization that owns the repository.',
        }),
        field({
          name: 'repo',
          label: 'Repository name',
          type: 'text',
          required: true,
          placeholder: 'hello-world',
          description: 'The repository that MetaCells should monitor and act on.',
        }),
      ],
      helpLinks: [{ label: 'Create GitHub personal access token', url: 'https://github.com/settings/personal-access-tokens' }],
      setupSteps: [
        'Open GitHub token settings.',
        'Create a token with repository access.',
        'Paste the token, owner, and repository name into MetaCells.',
      ],
    }),
  },
  zendesk: {
    adapterClass: ConfigDrivenUniversalChannelAdapter,
    id: 'zendesk',
    type: 'support-system',
    name: 'Zendesk',
    description: 'Support channel for tickets, comments, agent assignments, and SLA monitoring.',
    defaultObjectType: 'ticket',
    capabilities: {
      get: true,
      search: true,
      list: true,
      update: true,
      comment: true,
      comments: true,
      members: true,
      permissions: true,
      stats: true,
      threads: true,
      subscribe: true,
      action: true,
    },
    connectionSchema: buildApiKeyConnectionSchema({
      channelType: 'support-system',
      title: 'Connect Zendesk',
      description: 'Connect a Zendesk workspace so support and operations teams can automate ticket handling.',
      fields: [
        field({
          name: 'subdomain',
          label: 'Zendesk subdomain',
          type: 'text',
          required: true,
          placeholder: 'your-company',
          description: 'This is the first part of your Zendesk URL.',
        }),
        field({
          name: 'email',
          label: 'Agent email',
          type: 'text',
          required: true,
          placeholder: 'support@example.com',
          description: 'The Zendesk user MetaCells should act as.',
        }),
        field({
          name: 'apiToken',
          label: 'API token',
          type: 'password',
          required: true,
          sensitive: true,
          placeholder: 'Zendesk API token',
          description: 'Create this token in Zendesk Admin Center.',
        }),
      ],
      helpLinks: [{ label: 'Get your Zendesk API token', url: 'https://support.zendesk.com/hc/en-us/articles/4408831452954' }],
      setupSteps: [
        'Open Zendesk Admin Center.',
        'Create an API token for the support workspace.',
        'Paste the subdomain, agent email, and token into MetaCells.',
      ],
    }),
  },
  stripe: {
    adapterClass: ConfigDrivenUniversalChannelAdapter,
    id: 'stripe',
    type: 'payments',
    name: 'Stripe',
    description: 'Payments channel for charges, subscriptions, invoices, refunds, and revenue alerts.',
    defaultObjectType: 'payment',
    capabilities: {
      get: true,
      search: true,
      list: true,
      update: true,
      stats: true,
      subscribe: true,
      action: true,
    },
    connectionSchema: buildApiKeyConnectionSchema({
      channelType: 'payments',
      title: 'Connect Stripe',
      description: 'Connect Stripe so finance and operations teams can react to payments and subscription events.',
      fields: [
        field({
          name: 'secretKey',
          label: 'Stripe secret key',
          type: 'password',
          required: true,
          sensitive: true,
          placeholder: 'sk_live_...',
          description: 'Paste the secret key from Stripe Developers.',
        }),
        field({
          name: 'webhookSecret',
          label: 'Webhook signing secret',
          type: 'password',
          required: false,
          sensitive: true,
          placeholder: 'whsec_...',
          description: 'Optional. Add this if you want Stripe webhooks verified.',
        }),
      ],
      helpLinks: [{ label: 'Get your Stripe API key', url: 'https://dashboard.stripe.com/apikeys' }],
      setupSteps: [
        'Open Stripe Developers in the Stripe dashboard.',
        'Copy the live or test secret key.',
        'Paste the key into MetaCells and optionally add the webhook secret.',
      ],
    }),
  },
  'google-calendar': {
    adapterClass: ConfigDrivenUniversalChannelAdapter,
    id: 'google-calendar',
    type: 'calendar',
    name: 'Google Calendar',
    description: 'Calendar channel for events, schedules, attendees, and availability automation.',
    defaultObjectType: 'calendar-event',
    capabilities: {
      send: true,
      get: true,
      search: true,
      list: true,
      update: true,
      delete: true,
      members: true,
      permissions: true,
      comments: false,
      stats: true,
      threads: false,
      subscribe: true,
      action: true,
    },
    connectionSchema: buildOAuthConnectionSchema({
      channelType: 'calendar',
      title: 'Connect Google Calendar',
      description: 'Connect Google Calendar to create meetings, read agendas, and monitor schedule changes.',
      buttonLabel: 'Open Google authorization',
      authorizationUrl: 'https://console.cloud.google.com/apis/credentials',
      scopes: ['calendar', 'calendar.events'],
      fields: [
        field({
          name: 'calendarId',
          label: 'Primary calendar',
          type: 'text',
          required: false,
          placeholder: 'primary',
          description: 'Leave as primary unless you want a shared calendar.',
        }),
        field({
          name: 'oauthClientId',
          label: 'Google app client ID',
          type: 'text',
          required: true,
          placeholder: 'Google OAuth client ID',
          description: 'Shown in the Google Cloud credentials page.',
        }),
        field({
          name: 'oauthClientSecret',
          label: 'Google app client secret',
          type: 'password',
          required: true,
          sensitive: true,
          placeholder: 'Google OAuth client secret',
          description: 'Used only for the OAuth exchange.',
        }),
        field({
          name: 'oauthRefreshToken',
          label: 'Refresh token',
          type: 'password',
          required: true,
          sensitive: true,
          placeholder: 'Refresh token',
          description: 'Keeps the calendar connected after the first approval.',
        }),
      ],
      helpLinks: [{ label: 'Open Google authorization', url: 'https://console.cloud.google.com/apis/credentials' }],
      setupSteps: [
        'Create Google OAuth credentials for Calendar access.',
        'Approve the calendar scopes for the account or shared calendar.',
        'Paste the client ID, secret, and refresh token into MetaCells.',
      ],
    }),
  },
  'google-meet': {
    adapterClass: ConfigDrivenUniversalChannelAdapter,
    id: 'google-meet',
    type: 'meeting',
    name: 'Google Meet',
    description: 'Meeting channel for Meet links, meeting metadata, and meeting lifecycle actions.',
    defaultObjectType: 'meeting',
    capabilities: {
      send: true,
      get: true,
      search: true,
      list: true,
      update: true,
      delete: true,
      members: true,
      permissions: true,
      stats: true,
      subscribe: true,
      action: true,
    },
    connectionSchema: buildOAuthConnectionSchema({
      channelType: 'meeting',
      title: 'Connect Google Meet',
      description: 'Connect Google Meet through Google Workspace so teams can create and manage meeting rooms.',
      buttonLabel: 'Open Google authorization',
      authorizationUrl: 'https://console.cloud.google.com/apis/credentials',
      scopes: ['calendar', 'meetings.space.created'],
      fields: [
        field({
          name: 'workspaceAccount',
          label: 'Workspace account',
          type: 'text',
          required: true,
          placeholder: 'ops@example.com',
          description: 'The Google Workspace account that owns meeting creation.',
        }),
        field({
          name: 'oauthRefreshToken',
          label: 'Refresh token',
          type: 'password',
          required: true,
          sensitive: true,
          placeholder: 'Refresh token',
          description: 'Keeps the Meet connection active after approval.',
        }),
      ],
      helpLinks: [{ label: 'Open Google authorization', url: 'https://console.cloud.google.com/apis/credentials' }],
      setupSteps: [
        'Create or reuse Google OAuth credentials for Workspace.',
        'Approve meeting-related access.',
        'Paste the Workspace account and refresh token into MetaCells.',
      ],
    }),
  },
  notion: {
    adapterClass: ConfigDrivenUniversalChannelAdapter,
    id: 'notion',
    type: 'documents-knowledge-base',
    name: 'Notion',
    description: 'Documents and knowledge-base channel for pages, databases, comments, and workspace search.',
    defaultObjectType: 'page',
    capabilities: {
      send: true,
      get: true,
      search: true,
      list: true,
      update: true,
      delete: true,
      attach: true,
      members: true,
      permissions: true,
      comments: true,
      stats: true,
      threads: true,
      subscribe: true,
      action: true,
    },
    connectionSchema: buildOAuthConnectionSchema({
      channelType: 'documents-knowledge-base',
      title: 'Connect Notion',
      description: 'Connect Notion so business teams can create docs, search notes, and sync knowledge workflows.',
      buttonLabel: 'Open Notion authorization',
      authorizationUrl: 'https://www.notion.so/my-integrations',
      scopes: ['read content', 'update content'],
      fields: [
        field({
          name: 'accessToken',
          label: 'Notion internal integration token',
          type: 'password',
          required: true,
          sensitive: true,
          placeholder: 'secret_...',
          description: 'Paste the token from your Notion integration.',
        }),
        field({
          name: 'workspaceName',
          label: 'Workspace name',
          type: 'text',
          required: false,
          placeholder: 'Operations',
          description: 'Shown in the connection summary for business users.',
        }),
      ],
      helpLinks: [{ label: 'Create Notion integration', url: 'https://www.notion.so/my-integrations' }],
      setupSteps: [
        'Create a Notion integration.',
        'Share the target pages or databases with that integration.',
        'Paste the integration token into MetaCells.',
      ],
    }),
  },
  ssh: {
    adapterClass: ConfigDrivenUniversalChannelAdapter,
    id: 'ssh',
    type: 'server-execution',
    name: 'SSH',
    description: 'Server execution channel for remote commands, deployment steps, and operational diagnostics.',
    defaultObjectType: 'command',
    capabilities: {
      send: true,
      get: true,
      list: true,
      action: true,
      subscribe: false,
    },
    connectionSchema: buildSshConnectionSchema({
      title: 'Connect SSH',
      description: 'Connect a server over SSH with a guided form that business operators can follow safely.',
      helpLinks: [{ label: 'OpenSSH key basics', url: 'https://www.ssh.com/academy/ssh/keygen' }],
      setupSteps: [
        'Enter the server address and login name from your infrastructure team.',
        'Paste the private key that should be used for the connection.',
        'Optionally add the default folder where commands should run.',
      ],
    }),
  },
};

const ADAPTER_ALIASES = {
  messenger: 'telegram',
  email: 'gmail',
  cloud: 'google-drive',
  'cloud-storage': 'google-drive',
  social: 'instagram',
  'social-media': 'instagram',
  repository: 'github',
  'repository-projects': 'github',
  support: 'zendesk',
  'support-system': 'zendesk',
  payments: 'stripe',
  calendar: 'google-calendar',
  documents: 'notion',
  'documents-knowledge-base': 'notion',
  server: 'ssh',
  execution: 'ssh',
  'server-execution': 'ssh',
};

function resolveAdapterKey(type) {
  const normalized = normalizeText(type).toLowerCase();
  if (ADAPTER_DEFINITIONS[normalized]) return normalized;
  return ADAPTER_ALIASES[normalized] || normalized;
}

export function listUniversalChannelDefinitions() {
  return Object.values(ADAPTER_DEFINITIONS).map((item) => ({ ...item }));
}

export function createUniversalChannelAdapter(type, config = {}) {
  const key = resolveAdapterKey(type);
  const definition = ADAPTER_DEFINITIONS[key];
  if (!definition) {
    throw new Error(`Unsupported universal channel type: ${normalizeText(type)}`);
  }
  const AdapterClass = definition.adapterClass || ConfigDrivenUniversalChannelAdapter;
  const adapter = new AdapterClass({
    ...definition,
    connectionSchema:
      config && config.connectionSchema ? config.connectionSchema : definition.connectionSchema,
  });
  if (config && typeof config === 'object' && config.connectionInput) {
    adapter.connectionInput = { ...config.connectionInput };
  }
  return adapter;
}

export function createUniversalChannelFromRecord(record = {}) {
  const source = asObject(record);
  const adapter = createUniversalChannelAdapter(
    source.connectorId || source.type || source.channelType,
    {
      connectionInput: asObject(source.settings || source.connectionInput),
    },
  );
  if (source.connectionStatus) {
    adapter.connectionStatus = normalizeChannelConnectionStatus(source.connectionStatus);
  }
  return adapter;
}

export function normalizeEventType(eventType) {
  const normalized = normalizeText(eventType).toLowerCase();
  if (!normalized) return UNIVERSAL_EVENT_TYPES.EVENT;
  if (/create|new/.test(normalized)) return UNIVERSAL_EVENT_TYPES.CREATE;
  if (/update|edit|change/.test(normalized)) return UNIVERSAL_EVENT_TYPES.UPDATE;
  if (/delete|remove/.test(normalized)) return UNIVERSAL_EVENT_TYPES.DELETE;
  if (/reply/.test(normalized)) return UNIVERSAL_EVENT_TYPES.REPLY;
  if (/comment/.test(normalized)) return UNIVERSAL_EVENT_TYPES.COMMENT;
  if (/reaction|like/.test(normalized)) return UNIVERSAL_EVENT_TYPES.REACTION;
  if (/message|mail|chat/.test(normalized)) return UNIVERSAL_EVENT_TYPES.MESSAGE;
  return UNIVERSAL_EVENT_TYPES.EVENT;
}
