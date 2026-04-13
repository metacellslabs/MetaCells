import { defineChannelConnector } from './definition.js';

export default defineChannelConnector({
  id: 'google-drive',
  type: 'google-drive',
  name: 'Google Drive',
  description:
    'Connect Google Drive with OAuth, create a MetaCells workspace folder, search files, upload files, and fetch file content.',
  packageName: 'Google Drive API v3',
  supportsReceive: true,
  supportsSend: true,
  providerFeatures: {
    supportsOAuth: true,
    supportsInteractiveOAuth: true,
    supportsMultiAccount: true,
    supportsSearch: true,
    supportsAttachments: true,
    supportsWorkspaceFolder: true,
  },
  capabilities: {
    test: true,
    send: true,
    receive: true,
    poll: true,
    normalizeEvent: true,
    search: true,
    attachments: true,
    oauth: true,
    actions: ['test', 'upload', 'poll', 'search'],
    entities: ['file', 'folder', 'change'],
  },
  settingsFields: [
    {
      key: 'label',
      label: 'Channel label',
      type: 'text',
      placeholder: 'drive',
      defaultValue: 'drive',
    },
    { key: 'enabled', label: 'Enabled', type: 'checkbox', defaultValue: true },
    {
      key: 'oauthClientId',
      label: 'OAuth client ID',
      type: 'text',
      placeholder: 'Google OAuth client ID',
      defaultValue: '',
      helpText:
        'Create a Google Cloud OAuth client of type Web application and paste its client ID here.',
    },
    {
      key: 'oauthClientSecret',
      label: 'OAuth client secret',
      type: 'password',
      placeholder: 'Google OAuth client secret',
      defaultValue: '',
      helpText:
        'Paste the client secret from the same Google Cloud OAuth client.',
    },
    {
      key: 'oauthRefreshToken',
      label: 'OAuth refresh token',
      type: 'password',
      placeholder: 'Stored after browser connect',
      defaultValue: '',
      helpText:
        'Filled automatically after Connect. You normally do not paste this manually.',
    },
    {
      key: 'oauthAccessToken',
      label: 'OAuth access token',
      type: 'password',
      placeholder: 'Optional fallback access token',
      defaultValue: '',
    },
    {
      key: 'accessTokenExpiresAt',
      label: 'Access token expires at',
      type: 'text',
      placeholder: 'Optional ISO timestamp',
      defaultValue: '',
    },
    {
      key: 'accessToken',
      label: 'Legacy access token',
      type: 'password',
      placeholder: 'Optional bearer token fallback',
      defaultValue: '',
    },
    {
      key: 'folderId',
      label: 'Folder ID',
      type: 'text',
      placeholder: 'Workspace or target folder id',
      defaultValue: '',
      helpText:
        'Leave empty to let MetaCells create and reuse a workspace folder for this channel.',
    },
    {
      key: 'workspaceFolderName',
      label: 'Workspace folder name',
      type: 'text',
      placeholder: 'metacells-<channel-id>',
      defaultValue: '',
      helpText:
        'Optional custom folder name. Default is metacells-<channel-id>.',
    },
    {
      key: 'autoCreateWorkspaceFolder',
      label: 'Auto-create workspace folder',
      type: 'checkbox',
      defaultValue: true,
      helpText:
        'When enabled, the first successful connect or upload creates the workspace folder automatically.',
    },
    {
      key: 'oauthScopes',
      label: 'OAuth scopes',
      type: 'text',
      placeholder:
        'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file',
      defaultValue:
        'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file',
      helpText:
        'Recommended scopes for search, download, and uploads. Keep both unless you intentionally narrow access.',
    },
    {
      key: 'publicBaseUrl',
      label: 'Public backend base URL',
      type: 'text',
      placeholder: 'https://app.example.com',
      defaultValue: '',
      helpText:
        'Used to build the OAuth callback URL. Example: https://app.example.com',
    },
    {
      key: 'limit',
      label: 'Files per poll',
      type: 'number',
      placeholder: '20',
      defaultValue: 20,
    },
    {
      key: 'apiBaseUrl',
      label: 'API base URL',
      type: 'text',
      placeholder: 'https://www.googleapis.com/drive/v3',
      defaultValue: 'https://www.googleapis.com/drive/v3',
    },
    {
      key: 'uploadBaseUrl',
      label: 'Upload base URL',
      type: 'text',
      placeholder: 'https://www.googleapis.com/upload/drive/v3',
      defaultValue: 'https://www.googleapis.com/upload/drive/v3',
    },
  ],
  sendParams: ['name', 'body', 'mimeType', 'folderId', 'attachments'],
  mentioningFormulas: [
    '# /drive summarise each new file in one line',
    '/drive:send:{"name":"notes.txt","body":"hello from MetaCells","mimeType":"text/plain"}',
    '=DRIVE_SEARCH("invoice", "drive")',
    '=DRIVE_FILE(A2, "drive")',
  ],
  help: [
    'Browser OAuth stores refresh tokens for each configured Google Drive account.',
    'When auto-create is enabled, the channel creates a workspace folder named `metacells-<channel-id>` and reuses it for uploads.',
    'Use `DRIVE_SEARCH(query, [channelLabel])` to spill file ids, names, mime types, and links into cells.',
    'Use `DRIVE_FILE(fileId, [channelLabel])` to materialize a Drive file as a workbook attachment so `@thatCell` resolves to its content.',
    'If workbook attachments are passed to `/drive:send`, the first attachment is uploaded to the configured Drive folder.',
  ],
});
