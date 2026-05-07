import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import {
  AppSettings,
  DEFAULT_SETTINGS_ID,
  ensureDefaultSettings,
} from '../imports/api/settings/index.js';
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
    assert.equal(result.displayValue, 'urn:li:organization:12345');
    assert.deepEqual(result.spillMatrix, [
      ['urn:li:organization:12345', 'MetaCells Labs', 'ADMINISTRATOR', 'APPROVED'],
    ]);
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
