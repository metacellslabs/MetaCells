import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import {
  AppSettings,
  DEFAULT_SETTINGS_ID,
  ensureDefaultSettings,
} from '../imports/api/settings/index.js';
import { Sheets } from '../imports/api/sheets/index.js';
import {
  Artifacts,
  createBinaryArtifact,
} from '../imports/api/artifacts/index.js';
import { getRegisteredChannelFormulaDefinitions } from '../imports/api/channels/extensions/formulas.js';
import { resolveChannelFormulaInvocation } from '../imports/api/channels/formula-runtime.js';
import { LinkedInFormulaState } from '../imports/api/channels/server/handlers/linkedin.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToDatabase({
    statePath: path.join(appRoot, '.data/sqlite/metacells-state.db'),
    runtimePath: path.join(appRoot, '.data/sqlite/metacells-runtime.db'),
    legacyPath: path.join(appRoot, '.data/sqlite/metacells.db'),
  });
}

test('LINKEDIN_POST formula is registered as a channel formula', () => {
  const definition = getRegisteredChannelFormulaDefinitions().find(
    (item) => String(item && item.name) === 'LINKEDIN_POST',
  );
  assert.ok(definition, 'expected LINKEDIN_POST to be registered');
  assert.equal(definition.signature, 'LINKEDIN_POST(text, [mediaUrl], [author])');

  const pagesDefinition = getRegisteredChannelFormulaDefinitions().find(
    (item) => String(item && item.name) === 'LINKEDIN_PAGES',
  );
  assert.ok(pagesDefinition, 'expected LINKEDIN_PAGES to be registered');
  assert.equal(pagesDefinition.signature, 'LINKEDIN_PAGES([channel])');
});

test('LINKEDIN_POST formula accepts Instagram-style workbook media reference', () => {
  const definition = getRegisteredChannelFormulaDefinitions().find(
    (item) => String(item && item.name) === 'LINKEDIN_POST',
  );
  assert.ok(definition, 'expected LINKEDIN_POST to be registered');

  const runtimeMeta = {};
  const mentionDependencies = [];
  const channelDependencies = [];
  const result = definition.execute({
    args: ['', 'Launch day'],
    helpers: {
      firstScalar(value) {
        return value;
      },
    },
    engine: {
      getCellSourceValue() {
        return '=LINKEDIN_POST(@B2, "Launch day")';
      },
      splitFormulaArgumentList(text) {
        return String(text || '').split(',').map((item) => item.trim().replace(/^"|"$/g, ''));
      },
      recordExplicitMentionDependenciesFromText(sheetId, text) {
        mentionDependencies.push({ sheetId, text });
      },
      recordDependencyChannel(_options, connectorId) {
        channelDependencies.push(connectorId);
      },
      getRuntimeMeta() {
        return runtimeMeta;
      },
    },
    options: {},
    sheetId: 'sheet-1',
    cellId: 'A1',
  });

  assert.equal(result, '...');
  assert.deepEqual(channelDependencies, ['linkedin']);
  assert.deepEqual(mentionDependencies, [{ sheetId: 'sheet-1', text: '@B2' }]);
  assert.equal(runtimeMeta.channelFormulaInvocation.mediaRef, '@B2');
  assert.equal(runtimeMeta.channelFormulaInvocation.body, 'Launch day');
});

test('LINKEDIN_POST formula accepts a page name as author argument', () => {
  const definition = getRegisteredChannelFormulaDefinitions().find(
    (item) => String(item && item.name) === 'LINKEDIN_POST',
  );
  assert.ok(definition, 'expected LINKEDIN_POST to be registered');

  const runtimeMeta = {};
  const result = definition.execute({
    args: ['Launch day', 'MetaCells Labs'],
    helpers: {
      firstScalar(value) {
        return value;
      },
    },
    engine: {
      getCellSourceValue() {
        return '=LINKEDIN_POST(A2, B2)';
      },
      splitFormulaArgumentList(text) {
        return String(text || '').split(',').map((item) => item.trim().replace(/^"|"$/g, ''));
      },
      recordExplicitMentionDependenciesFromText() {},
      recordDependencyChannel() {},
      getRuntimeMeta() {
        return runtimeMeta;
      },
    },
    options: {},
    sheetId: 'sheet-1',
    cellId: 'A1',
  });

  assert.equal(result, '...');
  assert.equal(runtimeMeta.channelFormulaInvocation.body, 'Launch day');
  assert.equal(runtimeMeta.channelFormulaInvocation.author, 'MetaCells Labs');
  assert.equal(runtimeMeta.channelFormulaInvocation.imageUrl, undefined);
});

test('LINKEDIN_POST publishes once and reuses the cached post on recalculation', async () => {
  await connectTestDb();
  await ensureDefaultSettings();

  const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
  const originalChannels = structuredClone(
    Array.isArray(current && current.communicationChannels)
      ? current.communicationChannels
      : [],
  );
  const channelId = 'linkedin-formula-test-channel';
  const stateId = 'linkedin:linkedin-formula-test:sheet-1:A1:post';
  const originalFetch = global.fetch;
  const fetchCalls = [];

  global.fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url || ''), options });
    assert.equal(String(url), 'https://api.linkedin.test/v2/ugcPosts');
    assert.equal(String(options.method || 'GET'), 'POST');
    const body = JSON.parse(String(options.body || '{}'));
    assert.equal(body.author, 'urn:li:person:test-member');
    assert.equal(
      body.specificContent['com.linkedin.ugc.ShareContent'].shareCommentary.text,
      'Our launch update is live.',
    );
    assert.equal(
      body.specificContent['com.linkedin.ugc.ShareContent'].shareMediaCategory,
      'NONE',
    );
    return {
      ok: true,
      status: 201,
      statusText: 'Created',
      async text() {
        return JSON.stringify({ id: 'urn:li:share:test-post' });
      },
    };
  };

  try {
    await LinkedInFormulaState.removeAsync({ _id: stateId });
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels.concat([
            {
              id: channelId,
              connectorId: 'linkedin',
              type: 'linkedin',
              label: 'linkedin-formula-test',
              enabled: true,
              status: 'connected',
              authState: 'connected',
              grantedScopes: [
                'openid',
                'profile',
                'w_member_social',
                'r_organization_social',
                'rw_organization_admin',
              ],
              settings: {
                accessToken: 'linkedin-access-token',
                authorUrn: 'urn:li:person:test-member',
                apiBaseUrl: 'https://api.linkedin.test',
              },
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ]),
          updatedAt: new Date(),
        },
      },
    );

    const input = {
      connectorId: 'linkedin',
      kind: 'post',
      channelLabel: 'linkedin-formula-test',
      body: 'Our launch update is live.',
      sheetDocumentId: 'linkedin-formula-test',
      activeSheetId: 'sheet-1',
      rootCellId: 'A1',
    };
    const firstResult = await resolveChannelFormulaInvocation(input);
    const secondResult = await resolveChannelFormulaInvocation(input);

    assert.equal(firstResult.state, 'resolved');
    assert.equal(firstResult.displayValue, 'urn:li:share:test-post');
    assert.equal(secondResult.state, 'resolved');
    assert.equal(secondResult.displayValue, 'urn:li:share:test-post');
    assert.equal(fetchCalls.length, 1);
  } finally {
    global.fetch = originalFetch;
    await LinkedInFormulaState.removeAsync({ _id: stateId });
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels,
          updatedAt: new Date(),
        },
      },
    );
  }
});

test('LINKEDIN_POST publishes workbook attachment media by uploading its artifact', async () => {
  await connectTestDb();
  await ensureDefaultSettings();

  const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
  const originalChannels = structuredClone(
    Array.isArray(current && current.communicationChannels)
      ? current.communicationChannels
      : [],
  );
  const channelId = 'linkedin-attachment-formula-test-channel';
  const sheetDocumentId = 'linkedin-attachment-formula-test';
  const stateId = `${sheetDocumentId}:sheet-1:A1:post`;
  const fullStateId = `linkedin:${stateId}`;
  const originalFetch = global.fetch;
  const fetchCalls = [];
  const artifact = await createBinaryArtifact({
    base64Data: Buffer.from('fake image binary').toString('base64'),
    mimeType: 'image/png',
    fileName: 'poster.png',
  });
  const artifactId = String(artifact && artifact._id ? artifact._id : '');

  global.fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url || ''), options });
    if (String(url) === 'https://api.linkedin.test/v2/assets?action=registerUpload') {
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        async text() {
          return JSON.stringify({
            value: {
              asset: 'urn:li:digitalmediaAsset:test-image',
              uploadMechanism: {
                'com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest': {
                  uploadUrl: 'https://www.linkedin.com/dms-uploads/test-image',
                },
              },
            },
          });
        },
      };
    }
    if (String(url) === 'https://www.linkedin.com/dms-uploads/test-image') {
      assert.equal(String(options.method || 'GET'), 'PUT');
      assert.equal(options.headers.Authorization, 'Bearer linkedin-access-token');
      assert.equal(options.headers['Content-Type'], 'image/png');
      assert.ok(Buffer.isBuffer(options.body));
      return {
        ok: true,
        status: 201,
        statusText: 'Created',
        async text() {
          return '';
        },
      };
    }
    if (String(url) === 'https://api.linkedin.test/v2/ugcPosts') {
      assert.equal(String(options.method || 'GET'), 'POST');
      const body = JSON.parse(String(options.body || '{}'));
      const content = body.specificContent['com.linkedin.ugc.ShareContent'];
      assert.equal(body.author, 'urn:li:person:test-member');
      assert.equal(content.shareCommentary.text, 'Launch day');
      assert.equal(content.shareMediaCategory, 'IMAGE');
      assert.equal(content.media[0].media, 'urn:li:digitalmediaAsset:test-image');
      return {
        ok: true,
        status: 201,
        statusText: 'Created',
        async text() {
          return JSON.stringify({ id: 'urn:li:share:attachment-post' });
        },
      };
    }
    throw new Error(`Unexpected fetch URL in LinkedIn attachment formula test: ${url}`);
  };

  try {
    await LinkedInFormulaState.removeAsync({ _id: fullStateId });
    await Sheets.removeAsync({ _id: sheetDocumentId });
    await Sheets.insertAsync({
      _id: sheetDocumentId,
      name: 'LinkedIn attachment formula test',
      workbook: {
        version: 1,
        tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
        activeTabId: 'sheet-1',
        namedCells: {},
        sheets: {
          'sheet-1': {
            cells: {
              B2: {
                source: `__ATTACHMENT__:${JSON.stringify({
                  name: 'poster.png',
                  type: 'image/png',
                  binaryArtifactId: artifactId,
                  downloadUrl: `/artifacts/${artifactId}`,
                  previewUrl: `/artifacts/${artifactId}`,
                })}`,
                value: '',
                displayValue: 'poster.png',
                state: 'resolved',
              },
            },
          },
        },
      },
      runtimeWorkbook: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels.concat([
            {
              id: channelId,
              connectorId: 'linkedin',
              type: 'linkedin',
              label: 'linkedin-attachment-formula-test',
              enabled: true,
              status: 'connected',
              authState: 'connected',
              grantedScopes: ['openid', 'profile', 'w_member_social'],
              settings: {
                accessToken: 'linkedin-access-token',
                authorUrn: 'urn:li:person:test-member',
                apiBaseUrl: 'https://api.linkedin.test',
              },
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ]),
          updatedAt: new Date(),
        },
      },
    );

    const result = await resolveChannelFormulaInvocation({
      connectorId: 'linkedin',
      kind: 'post',
      channelLabel: 'linkedin-attachment-formula-test',
      mediaRef: '@B2',
      body: 'Launch day',
      sheetDocumentId,
      activeSheetId: 'sheet-1',
      rootCellId: 'A1',
    });

    assert.equal(result.state, 'resolved');
    assert.equal(result.displayValue, 'urn:li:share:attachment-post');
    assert.equal(fetchCalls.length, 3);
  } finally {
    global.fetch = originalFetch;
    await LinkedInFormulaState.removeAsync({ _id: fullStateId });
    await Sheets.removeAsync({ _id: sheetDocumentId });
    if (artifactId) await Artifacts.removeAsync({ _id: artifactId });
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels,
          updatedAt: new Date(),
        },
      },
    );
  }
});

test('LINKEDIN_PAGES lists administered organization pages', async () => {
  await connectTestDb();
  await ensureDefaultSettings();

  const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
  const originalChannels = structuredClone(
    Array.isArray(current && current.communicationChannels)
      ? current.communicationChannels
      : [],
  );
  const channelId = 'linkedin-pages-test-channel';
  const stateId = 'linkedin:linkedin-pages-test:sheet-1:A2:pages';
  const originalFetch = global.fetch;

  global.fetch = async (url, options = {}) => {
    assert.equal(
      String(url),
      'https://api.linkedin.test/v2/organizationAcls?q=roleAssignee&state=APPROVED&projection=(elements*(*,organization~(localizedName,vanityName,name)))',
    );
    assert.equal(String(options.method || 'GET'), 'GET');
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return JSON.stringify({
          elements: [
            {
              role: 'ADMINISTRATOR',
              state: 'APPROVED',
              organization: 'urn:li:organization:12345',
              'organization~': { localizedName: 'MetaCells Labs' },
            },
          ],
        });
      },
    };
  };

  try {
    await LinkedInFormulaState.removeAsync({ _id: stateId });
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels.concat([
            {
              id: channelId,
              connectorId: 'linkedin',
              type: 'linkedin',
              label: 'linkedin-pages-test',
              enabled: true,
              status: 'connected',
              authState: 'connected',
              grantedScopes: [
                'openid',
                'profile',
                'w_member_social',
                'w_organization_social',
                'r_organization_social',
                'rw_organization_admin',
              ],
              settings: {
                accessToken: 'linkedin-access-token',
                authorUrn: 'urn:li:person:test-member',
                apiBaseUrl: 'https://api.linkedin.test',
              },
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ]),
          updatedAt: new Date(),
        },
      },
    );

    const result = await resolveChannelFormulaInvocation({
      connectorId: 'linkedin',
      kind: 'pages',
      channelLabel: 'linkedin-pages-test',
      sheetDocumentId: 'linkedin-pages-test',
      activeSheetId: 'sheet-1',
      rootCellId: 'A2',
    });

    assert.equal(result.state, 'resolved');
    assert.equal(result.displayValue, 'MetaCells Labs');
    assert.deepEqual(result.spillMatrix, [['MetaCells Labs']]);
    assert.equal(result.record.pages[0].author, 'urn:li:organization:12345');
    assert.equal(result.record.pages[0].name, 'MetaCells Labs');
  } finally {
    global.fetch = originalFetch;
    await LinkedInFormulaState.removeAsync({ _id: stateId });
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels,
          updatedAt: new Date(),
        },
      },
    );
  }
});

test('LINKEDIN_POST reports missing organization publish scope before calling LinkedIn', async () => {
  await connectTestDb();
  await ensureDefaultSettings();

  const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
  const originalChannels = structuredClone(
    Array.isArray(current && current.communicationChannels)
      ? current.communicationChannels
      : [],
  );
  const channelId = 'linkedin-org-post-missing-scope-test-channel';
  const stateId = 'linkedin:linkedin-org-post-missing-scope-test:sheet-1:A3:post';
  const originalFetch = global.fetch;
  let fetchCalled = false;

  global.fetch = async () => {
    fetchCalled = true;
    throw new Error('fetch should not be called');
  };

  try {
    await LinkedInFormulaState.removeAsync({ _id: stateId });
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels.concat([
            {
              id: channelId,
              connectorId: 'linkedin',
              type: 'linkedin',
              label: 'linkedin-org-post-missing-scope-test',
              enabled: true,
              status: 'connected',
              authState: 'connected',
              grantedScopes: [
                'openid',
                'profile',
                'w_member_social',
                'r_organization_social',
                'rw_organization_admin',
              ],
              settings: {
                accessToken: 'linkedin-access-token',
                authorUrn: 'urn:li:person:test-member',
                apiBaseUrl: 'https://api.linkedin.test',
              },
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ]),
          updatedAt: new Date(),
        },
      },
    );

    const result = await resolveChannelFormulaInvocation({
      connectorId: 'linkedin',
      kind: 'post',
      channelLabel: 'linkedin-org-post-missing-scope-test',
      body: 'Company update',
      authorUrn: JSON.stringify({
        author: 'urn:li:organization:12345',
        name: 'MetaCells Labs',
      }),
      sheetDocumentId: 'linkedin-org-post-missing-scope-test',
      activeSheetId: 'sheet-1',
      rootCellId: 'A3',
    });

    assert.equal(result.state, 'error');
    assert.match(result.error, /w_organization_social/);
    assert.equal(fetchCalled, false);
  } finally {
    global.fetch = originalFetch;
    await LinkedInFormulaState.removeAsync({ _id: stateId });
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels,
          updatedAt: new Date(),
        },
      },
    );
  }
});

test('LINKEDIN_POST can publish as an organization page author by page name', async () => {
  await connectTestDb();
  await ensureDefaultSettings();

  const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
  const originalChannels = structuredClone(
    Array.isArray(current && current.communicationChannels)
      ? current.communicationChannels
      : [],
  );
  const channelId = 'linkedin-org-post-name-test-channel';
  const stateId = 'linkedin:linkedin-org-post-name-test:sheet-1:A3:post';
  const originalFetch = global.fetch;
  const fetchCalls = [];

  global.fetch = async (url, options = {}) => {
    fetchCalls.push(String(url));
    if (
      String(url) ===
      'https://api.linkedin.test/v2/organizationAcls?q=roleAssignee&state=APPROVED&projection=(elements*(*,organization~(localizedName,vanityName,name)))'
    ) {
      assert.equal(String(options.method || 'GET'), 'GET');
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        async text() {
          return JSON.stringify({
            elements: [
              {
                role: 'ADMINISTRATOR',
                state: 'APPROVED',
                organization: 'urn:li:organization:12345',
                'organization~': { localizedName: 'MetaCells Labs' },
              },
            ],
          });
        },
      };
    }
    if (String(url) === 'https://api.linkedin.test/v2/ugcPosts') {
      assert.equal(String(options.method || 'GET'), 'POST');
      const body = JSON.parse(String(options.body || '{}'));
      assert.equal(body.author, 'urn:li:organization:12345');
      return {
        ok: true,
        status: 201,
        statusText: 'Created',
        async text() {
          return JSON.stringify({ id: 'urn:li:share:org-name-post' });
        },
      };
    }
    throw new Error(`Unexpected fetch URL in LinkedIn page name test: ${url}`);
  };

  try {
    await LinkedInFormulaState.removeAsync({ _id: stateId });
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels.concat([
            {
              id: channelId,
              connectorId: 'linkedin',
              type: 'linkedin',
              label: 'linkedin-org-post-name-test',
              enabled: true,
              status: 'connected',
              authState: 'connected',
              grantedScopes: [
                'openid',
                'profile',
                'w_member_social',
                'w_organization_social',
                'r_organization_social',
                'rw_organization_admin',
              ],
              settings: {
                accessToken: 'linkedin-access-token',
                authorUrn: 'urn:li:person:test-member',
                apiBaseUrl: 'https://api.linkedin.test',
              },
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ]),
          updatedAt: new Date(),
        },
      },
    );

    const result = await resolveChannelFormulaInvocation({
      connectorId: 'linkedin',
      kind: 'post',
      channelLabel: 'linkedin-org-post-name-test',
      body: 'Company update',
      authorUrn: 'MetaCells Labs',
      sheetDocumentId: 'linkedin-org-post-name-test',
      activeSheetId: 'sheet-1',
      rootCellId: 'A3',
    });

    assert.equal(result.state, 'resolved');
    assert.equal(result.displayValue, 'urn:li:share:org-name-post');
    assert.equal(result.record.author, 'urn:li:organization:12345');
    assert.deepEqual(fetchCalls, [
      'https://api.linkedin.test/v2/organizationAcls?q=roleAssignee&state=APPROVED&projection=(elements*(*,organization~(localizedName,vanityName,name)))',
      'https://api.linkedin.test/v2/ugcPosts',
    ]);
  } finally {
    global.fetch = originalFetch;
    await LinkedInFormulaState.removeAsync({ _id: stateId });
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels,
          updatedAt: new Date(),
        },
      },
    );
  }
});

test('LINKEDIN_PAGES reports missing organization scopes before calling LinkedIn', async () => {
  await connectTestDb();
  await ensureDefaultSettings();

  const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
  const originalChannels = structuredClone(
    Array.isArray(current && current.communicationChannels)
      ? current.communicationChannels
      : [],
  );
  const channelId = 'linkedin-pages-missing-scope-test-channel';
  const stateId = 'linkedin:linkedin-pages-missing-scope-test:sheet-1:A2:pages';
  const originalFetch = global.fetch;
  let fetchCalled = false;

  global.fetch = async () => {
    fetchCalled = true;
    throw new Error('fetch should not be called');
  };

  try {
    await LinkedInFormulaState.removeAsync({ _id: stateId });
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels.concat([
            {
              id: channelId,
              connectorId: 'linkedin',
              type: 'linkedin',
              label: 'linkedin-pages-missing-scope-test',
              enabled: true,
              status: 'connected',
              authState: 'connected',
              grantedScopes: ['openid', 'profile', 'w_member_social'],
              settings: {
                accessToken: 'linkedin-access-token',
                authorUrn: 'urn:li:person:test-member',
                apiBaseUrl: 'https://api.linkedin.test',
              },
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ]),
          updatedAt: new Date(),
        },
      },
    );

    const result = await resolveChannelFormulaInvocation({
      connectorId: 'linkedin',
      kind: 'pages',
      channelLabel: 'linkedin-pages-missing-scope-test',
      sheetDocumentId: 'linkedin-pages-missing-scope-test',
      activeSheetId: 'sheet-1',
      rootCellId: 'A2',
    });

    assert.equal(result.state, 'error');
    assert.match(result.error, /organization pages are not enabled/);
    assert.match(result.error, /r_organization_social/);
    assert.equal(fetchCalled, false);
  } finally {
    global.fetch = originalFetch;
    await LinkedInFormulaState.removeAsync({ _id: stateId });
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels,
          updatedAt: new Date(),
        },
      },
    );
  }
});

test('LINKEDIN_POST can publish as an organization page author', async () => {
  await connectTestDb();
  await ensureDefaultSettings();

  const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
  const originalChannels = structuredClone(
    Array.isArray(current && current.communicationChannels)
      ? current.communicationChannels
      : [],
  );
  const channelId = 'linkedin-org-post-test-channel';
  const stateId = 'linkedin:linkedin-org-post-test:sheet-1:A3:post';
  const originalFetch = global.fetch;

  global.fetch = async (url, options = {}) => {
    assert.equal(String(url), 'https://api.linkedin.test/v2/ugcPosts');
    assert.equal(String(options.method || 'GET'), 'POST');
    const body = JSON.parse(String(options.body || '{}'));
    assert.equal(body.author, 'urn:li:organization:12345');
    return {
      ok: true,
      status: 201,
      statusText: 'Created',
      async text() {
        return JSON.stringify({ id: 'urn:li:share:org-post' });
      },
    };
  };

  try {
    await LinkedInFormulaState.removeAsync({ _id: stateId });
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels.concat([
            {
              id: channelId,
              connectorId: 'linkedin',
              type: 'linkedin',
              label: 'linkedin-org-post-test',
              enabled: true,
              status: 'connected',
              authState: 'connected',
              grantedScopes: [
                'openid',
                'profile',
                'w_member_social',
                'w_organization_social',
                'r_organization_social',
                'rw_organization_admin',
              ],
              settings: {
                accessToken: 'linkedin-access-token',
                authorUrn: 'urn:li:person:test-member',
                apiBaseUrl: 'https://api.linkedin.test',
              },
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ]),
          updatedAt: new Date(),
        },
      },
    );

    const result = await resolveChannelFormulaInvocation({
      connectorId: 'linkedin',
      kind: 'post',
      channelLabel: 'linkedin-org-post-test',
      body: 'Company update',
      authorUrn: JSON.stringify({
        author: 'urn:li:organization:12345',
        name: 'MetaCells Labs',
      }),
      sheetDocumentId: 'linkedin-org-post-test',
      activeSheetId: 'sheet-1',
      rootCellId: 'A3',
    });

    assert.equal(result.state, 'resolved');
    assert.equal(result.displayValue, 'urn:li:share:org-post');
    assert.equal(result.record.author, 'urn:li:organization:12345');
  } finally {
    global.fetch = originalFetch;
    await LinkedInFormulaState.removeAsync({ _id: stateId });
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: originalChannels,
          updatedAt: new Date(),
        },
      },
    );
  }
});
